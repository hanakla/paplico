import type { BezierPoint, CubicBezierSegment } from "../schema";
import {
	IncrementalStrokeFitter,
	type IncrementalStrokeFitterOptions,
} from "../utils/geometry/generate/strokeFitting";

type BrushStrokeSessionOptions = IncrementalStrokeFitterOptions;

type BrushStrokeSessionOutcome = "active" | "committed" | "aborted";

/** Contact samples remain revisable while the stylus pressure settles. */
const IMPACT_WINDOW_MS = 100;
/** Correction starts once the pointer has travelled this many screen pixels. */
const IMPACT_WINDOW_PX = 3;
/** Ignore small pressure noise without excluding light stylus contact. */
const IMPACT_MIN_EXCESS = 0.01;
const IMPACT_MIN_EXCESS_RATIO = 0.25;
/** Cap on how much a held sample's pressure can be lowered. */
const IMPACT_MAX_DROP = 0.5;
/** Samples within this tail before lift-off may belong to the release ramp. */
const RELEASE_TAIL_MS = 50;
/** Minimum downward slope (pressure/ms) that marks an active lift-off plunge. */
const RELEASE_MIN_SLOPE = 0.008;

/**
 * Owns the input record and its incremental preview fit. Contact samples
 * remain revisable for a bounded time window: once the pointer has moved
 * past the tap radius, each new reference pressure re-evaluates the original
 * samples and rebuilds only this short prefix. Travel alone does not end
 * correction. A tap that lifts
 * inside the window is committed as recorded. After contact settles, the
 * fitter only appends new samples.
 */
export class BrushStrokeSession {
	private readonly points: BezierPoint[] = [];
	private fitter: IncrementalStrokeFitter;
	private readonly options: BrushStrokeSessionOptions;
	private readonly impactWindowWorld: number;
	/** Original contact samples, so repeated correction never compounds. */
	private held: BezierPoint[] | null = [];
	/** Set once the pointer left the tap radius; correction then sticks. */
	private leftTapRadius = false;
	private sessionOutcome: BrushStrokeSessionOutcome = "active";

	public constructor(options: BrushStrokeSessionOptions) {
		this.options = options;
		this.impactWindowWorld = IMPACT_WINDOW_PX / options.zoom;
		this.fitter = new IncrementalStrokeFitter(options);
	}

	public get outcome(): BrushStrokeSessionOutcome {
		return this.sessionOutcome;
	}

	public get pointCount(): number {
		return this.points.length;
	}

	/** Raw point record (live view; commit() returns the same array). */
	public get rawPoints(): BezierPoint[] {
		return this.points;
	}

	/** Points touched by the last append+preview cycle (instrumentation). */
	public get lastProcessedPoints(): number {
		return this.fitter.lastProcessedPoints;
	}

	public append(point: BezierPoint): void {
		if (this.sessionOutcome !== "active") return;
		if (this.held === null) {
			this.points.push(point);
			this.fitter.push(point);
			return;
		}

		this.held.push(point);
		const corrected = this.held.map((sample) => ({ ...sample }));
		const settled = (point.deltaTime ?? 0) >= IMPACT_WINDOW_MS;
		const first = this.held[0];
		this.leftTapRadius ||=
			Math.hypot(point.x - first.x, point.y - first.y) >=
			this.impactWindowWorld;
		if (settled || this.leftTapRadius) {
			suppressImpactSpike(corrected);
		}
		this.points.splice(0, this.points.length, ...corrected);
		this.fitter = new IncrementalStrokeFitter(this.options);
		for (const sample of this.points) this.fitter.push(sample);
		if (settled) this.held = null;
	}

	/** Append a pointermove's coalesced batch in event order. */
	public appendCoalesced(points: readonly BezierPoint[]): void {
		for (const p of points) this.append(p);
	}

	/**
	 * Airbrush hold: while the pointer rests, time keeps flowing. The hold
	 * point repeats the last position with an advanced deltaTime and is part
	 * of the raw record, so replay/collaboration see identical timing.
	 */
	public injectHold(deltaTime: number): void {
		if (this.sessionOutcome !== "active") return;
		const last = this.points[this.points.length - 1];
		if (!last || (last.deltaTime ?? 0) >= deltaTime) return;
		this.append({ ...last, deltaTime });
	}

	public getPreviewSegments(): CubicBezierSegment[] {
		if (this.sessionOutcome !== "active") return [];
		return this.fitter.getSegments();
	}

	/** The preview fit without input knots: the geometry the committed path stores. */
	public getCommitSegments(): CubicBezierSegment[] {
		return this.fitter.getPlainSegments();
	}

	/** Exit 1: hand the raw record to the commit pipeline. */
	public commit(): BezierPoint[] {
		if (this.sessionOutcome === "active") this.sessionOutcome = "committed";
		return this.points;
	}

	/** Exit 2: discard everything. */
	public abort(): void {
		if (this.sessionOutcome !== "active") return;
		this.sessionOutcome = "aborted";
		this.points.length = 0;
	}
}

/**
 * Lower the held pressures toward the reference where they stick out above
 * it. Pressure that the reference explains is kept, so a stroke that starts
 * hard and stays hard is untouched.
 */
function excessThreshold(reference: number): number {
	return Math.max(IMPACT_MIN_EXCESS, reference * IMPACT_MIN_EXCESS_RATIO);
}

function suppressImpactSpike(held: BezierPoint[]): void {
	for (const point of held) {
		if (point.pressure === undefined) return;
	}
	if (held.length < 2) return;

	// An impact spike decays from initial contact; once pressure rises
	// meaningfully above the preceding valley, the hand is actively pressing
	// and later samples are no longer part of any pen-down spike.
	let valley = held[0].pressure ?? 0;
	let riseIndex = held.length;
	for (let i = 1; i < held.length; i++) {
		const p = held[i].pressure ?? 0;
		if (p === 0) continue;
		if (p - valley > excessThreshold(valley)) {
			riseIndex = i;
			break;
		}
		if (p < valley) valley = p;
	}

	const reference = resolveImpactReference(held, riseIndex, valley);
	if (reference === undefined) return;

	let peak = 0;
	for (let i = 0; i < riseIndex; i++) {
		peak = Math.max(peak, held[i].pressure ?? 0);
	}
	if (peak - reference <= excessThreshold(reference)) return;

	for (let i = 0; i < riseIndex; i++) {
		const pressure = held[i].pressure ?? reference;
		held[i].pressure = Math.min(
			pressure,
			Math.max(reference, pressure - IMPACT_MAX_DROP),
		);
	}
}

function resolveImpactReference(
	held: BezierPoint[],
	riseIndex: number,
	valley: number,
): number | undefined {
	if (riseIndex < held.length) {
		let maxAfterRise = valley;
		for (let i = riseIndex; i < held.length; i++) {
			maxAfterRise = Math.max(maxAfterRise, held[i].pressure ?? 0);
		}
		return maxAfterRise;
	}

	let lastNonZero = -1;
	for (let i = held.length - 1; i >= 0; i--) {
		if ((held[i].pressure ?? 0) > 0) {
			lastNonZero = i;
			break;
		}
	}
	if (lastNonZero < 0) return undefined;
	if (lastNonZero === 0) return held[0].pressure;

	// When the tip lifts off inside the window, a real stylus emits a falling
	// ramp of non-zero samples before hitting zero. Peel that release tail
	// back to the pre-lift plateau unless the first step itself was steeper
	// (an L-shaped contact spike followed immediately by lift-off).
	const hasZeroTail = lastNonZero < held.length - 1;
	if (hasZeroTail) {
		const endTime = held[lastNonZero + 1].deltaTime ?? 0;
		let refIdx = lastNonZero;
		while (refIdx > 0) {
			const curr = held[refIdx];
			const prev = held[refIdx - 1];
			const currP = curr.pressure ?? 0;
			const prevP = prev.pressure ?? 0;
			const currT = curr.deltaTime ?? 0;
			if (endTime - currT > RELEASE_TAIL_MS) break;
			if (prevP - currP <= excessThreshold(currP)) break;
			if (refIdx === 1) {
				const dt01 = currT - (prev.deltaTime ?? 0);
				const dt1End = endTime - currT;
				if (
					dt01 > 0 &&
					dt1End > 0 &&
					(prevP - currP) / dt01 >= currP / dt1End
				) {
					break;
				}
			}
			refIdx--;
		}
		return held[refIdx].pressure;
	}

	// Before zero arrives (mid-release preview or pointerup right after the
	// last low-pressure move), a settled step followed by an accelerating
	// downward plunge marks the start of lift-off rather than settling.
	const endSample = held[lastNonZero];
	const endTime = endSample.deltaTime ?? 0;
	const endP = endSample.pressure ?? 0;
	for (let j = 1; j < lastNonZero; j++) {
		const curr = held[j];
		const prev = held[j - 1];
		const currT = curr.deltaTime ?? 0;
		const tailDt = endTime - currT;
		if (tailDt <= 0 || tailDt > RELEASE_TAIL_MS) continue;
		const prevDt = currT - (prev.deltaTime ?? 0);
		if (prevDt <= 0) continue;
		const currP = curr.pressure ?? 0;
		const prevStepDrop = (prev.pressure ?? 0) - currP;
		if (prevStepDrop > excessThreshold(currP)) continue;
		const tailDrop = currP - endP;
		const prevRate = Math.max(prevStepDrop, 0) / prevDt;
		if (
			tailDrop > excessThreshold(endP) &&
			tailDrop / tailDt > Math.max(prevRate * 2, RELEASE_MIN_SLOPE)
		) {
			return currP;
		}
	}

	return endSample.pressure;
}
