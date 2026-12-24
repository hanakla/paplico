/**
 * Transform Pre-Filter Processor
 *
 * Scales, reflects, rotates and moves the geometry around a reference point
 * on the input's bounding box, optionally
 * emitting cumulative copies (copy k is the transform applied k times).
 * With `random` on, every step draws its own scale / move / angle from a
 * seeded PRNG in the range [0, specified value], so the result is stable
 * across renders for the same seed. With `transformPatterns` or
 * `scaleStrokes` on, each appearance is drawn once per copy so its pattern
 * paint or stroke width can follow the copy's placement.
 */

import { appearancePaintsPattern } from "../../../document/elementGeometry/filterCapabilities";
import type {
	Appearance,
	BezierPoint,
	CubicBezierSegment,
	StrokeAppearance,
} from "../../../schema";
import { calculateSegmentListBounds } from "../../../utils/geometry/measure/pathBounds";
import {
	getStartAnchor,
	splitIntoSubPaths,
} from "../../../utils/geometry/primitives/segment";
import { scaleStrokeAppearance } from "../../../utils/geometry/reshape/resize";
import { reverseSubPath } from "../../../utils/geometry/reshape/segment";
import {
	type Affine2D,
	applyAffineToPoint,
	composeAffine,
	elementTransformToAffine,
	IDENTITY_AFFINE,
	invertAffine,
} from "../../../utils/geometry/space/affine";
import { degToRad, mulberry32 } from "../../../utils/math";
import { defineFilter } from "../shared/defineFilter";
import {
	type FilterParamSchema,
	p,
	type SavedFilterParams,
} from "../shared/filterParams";

const PARAMS = {
	/** Horizontal scale ratio. 1 = 100%. */
	scaleX: p.number({ default: 1 }),
	/** Vertical scale ratio. 1 = 100%. */
	scaleY: p.number({ default: 1 }),
	moveX: p.number({ default: 0, space: "world-x" }),
	/** Positive downward, as on screen. */
	moveY: p.number({ default: 0, space: "world-y" }),
	/** In degrees, counter-clockwise. */
	angle: p.number({ default: 0 }),
	/** Mirror across the vertical axis through the origin. */
	reflectX: p.boolean({ default: false }),
	/** Mirror across the horizontal axis through the origin. */
	reflectY: p.boolean({ default: false }),
	/** Cumulative copies appended after the original. 0 = transform in
	 *  place. */
	copies: p.number({ default: 0, min: 0, max: 100, integer: true }),
	/** Reference point on the bounding box of the input. */
	origin: p.choice({
		options: [
			"top-left",
			"top",
			"top-right",
			"left",
			"center",
			"right",
			"bottom-left",
			"bottom",
			"bottom-right",
		],
		default: "center",
	}),
	/** Draw each step's scale / move / angle from [0, value] using `seed`. */
	random: p.boolean({ default: false }),
	seed: p.number({ default: 42, integer: true, interpolate: "step" }),
	/** Whether pattern paints follow each copy's placement. */
	transformPatterns: p.boolean({ default: false }),
	/** Whether stroke widths scale with each copy's placement. */
	scaleStrokes: p.boolean({ default: false }),
} satisfies FilterParamSchema;

export type TransformParams = SavedFilterParams<typeof PARAMS>;
export interface TransformFilter extends Appearance<TransformParams> {
	processor: "transform";
}
export type TransformOrigin = TransformParams["origin"];

export const transformFilter = defineFilter({
	abi: 1,
	id: "transform",
	params: PARAMS,
	getExpansionWorldMargin(params, { bounds }) {
		const steps = Math.max(1, Math.floor(params.copies));
		if (!bounds) {
			return Math.hypot(params.moveX, params.moveY) * steps;
		}

		// Track how far the box corners travel over every step; random draws
		// stay within [0, value], so the full values bound the displacement,
		// except that a random angle may land anywhere below the maximum —
		// then any corner can swing a full radius around the origin.
		const box = {
			minX: 0,
			minY: 0,
			maxX: bounds.width,
			maxY: bounds.height,
			width: bounds.width,
			height: bounds.height,
		};
		const origin = resolveOrigin(params.origin, box);
		const step = stepAffine(params, origin);
		const swings = params.random && params.angle !== 0;
		let corners = [
			{ x: box.minX, y: box.minY },
			{ x: box.maxX, y: box.minY },
			{ x: box.maxX, y: box.maxY },
			{ x: box.minX, y: box.maxY },
		];
		let margin = 0;
		for (let k = 0; k < steps; k++) {
			corners = corners.map((c) => applyAffineToPoint(step, c));
			for (const c of corners) {
				margin = Math.max(
					margin,
					box.minX - c.x,
					c.x - box.maxX,
					box.minY - c.y,
					c.y - box.maxY,
					swings ? Math.hypot(c.x - origin.x, c.y - origin.y) : 0,
				);
			}
		}
		return margin;
	},
	setup() {
		return {
			preProcessAppearance(geometry, params) {
				const copies = computeCopies(geometry.path.segments, params);
				if (!copies) return [geometry];
				const patternsFollow =
					params.transformPatterns &&
					appearancePaintsPattern(geometry.appearance);
				const strokesScale =
					params.scaleStrokes && geometry.appearance?.processor === "stroke";
				// Only a paint that follows the copies needs a draw per copy; the rest
				// keeps one draw so overlapping copies still union under nonzero fill.
				if (!patternsFollow && !strokesScale) {
					return [
						{
							...geometry,
							path: {
								...geometry.path,
								segments: copies.flatMap((copy) => copy.segments),
							},
						},
					];
				}
				return copies.map((copy) => ({
					appearance: strokesScale
						? scaleStrokeAppearance(
								geometry.appearance as StrokeAppearance,
								uniformScale(copy.transform),
							)
						: geometry.appearance,
					path: { ...geometry.path, segments: copy.segments },
					patternTransform: patternsFollow
						? composeAffine(
								geometry.patternTransform ?? IDENTITY_AFFINE,
								invertAffine(copy.transform),
							)
						: geometry.patternTransform,
				}));
			},
		};
	},
});

// ---------------------------------------------------------------------------
// Algorithm
// ---------------------------------------------------------------------------

/** One output subpath group with the affine that placed it. */
interface PlacedCopy {
	segments: CubicBezierSegment[];
	transform: Affine2D;
}

function computeCopies(
	segments: CubicBezierSegment[],
	params: TransformParams,
): PlacedCopy[] | null {
	if (segments.length === 0) return null;

	const copies = Math.max(0, Math.floor(params.copies));
	if (copies === 0 && !params.random && isIdentityStep(params)) {
		return null;
	}

	const bounds = calculateSegmentListBounds(segments);
	if (!bounds) return null;
	const origin = resolveOrigin(params.origin, bounds);
	const nextStep = createStepSource(params, origin);

	const result: PlacedCopy[] =
		copies === 0 ? [] : [{ segments, transform: IDENTITY_AFFINE }];
	let current = segments;
	let placement = IDENTITY_AFFINE;
	for (let k = 0; k < Math.max(1, copies); k++) {
		const step = nextStep();
		current = transformSegments(current, step);
		placement = composeAffine(step, placement);
		result.push({ segments: current, transform: placement });
	}
	return result;
}

function isIdentityStep(params: TransformParams): boolean {
	return (
		params.scaleX === 1 &&
		params.scaleY === 1 &&
		params.moveX === 0 &&
		params.moveY === 0 &&
		params.angle === 0 &&
		!params.reflectX &&
		!params.reflectY
	);
}

function resolveOrigin(
	origin: TransformOrigin,
	bounds: { minX: number; minY: number; maxX: number; maxY: number },
): { x: number; y: number } {
	const midX = (bounds.minX + bounds.maxX) / 2;
	const midY = (bounds.minY + bounds.maxY) / 2;
	const x = origin.endsWith("left")
		? bounds.minX
		: origin.endsWith("right")
			? bounds.maxX
			: midX;
	const y = origin.startsWith("top")
		? bounds.maxY
		: origin.startsWith("bottom")
			? bounds.minY
			: midY;
	return { x, y };
}

/** Returns a step generator: fixed values, or a fresh random draw per call. */
function createStepSource(
	params: TransformParams,
	origin: { x: number; y: number },
): () => Affine2D {
	if (!params.random) {
		const step = stepAffine(params, origin);
		return () => step;
	}
	const rand = mulberry32(params.seed);
	return () =>
		stepAffine(
			{
				...params,
				scaleX: 1 + (params.scaleX - 1) * rand(),
				scaleY: 1 + (params.scaleY - 1) * rand(),
				moveX: params.moveX * rand(),
				moveY: params.moveY * rand(),
				angle: params.angle * rand(),
			},
			origin,
		);
}

/**
 * One application of the transform as a local affine: scale (with
 * reflection) then rotate about the origin, then move. Move Y reads as on
 * screen while world Y points up, so it is flipped here.
 */
function stepAffine(
	params: TransformParams,
	origin: { x: number; y: number },
): Affine2D {
	const step = elementTransformToAffine({
		x: params.moveX,
		y: -params.moveY,
		rotation: degToRad(params.angle),
		scaleX: params.scaleX * (params.reflectX ? -1 : 1),
		scaleY: params.scaleY * (params.reflectY ? -1 : 1),
	});
	// The step turns and scales about the filter's origin, not the local one.
	return {
		...step,
		e: step.e + origin.x - step.a * origin.x - step.c * origin.y,
		f: step.f + origin.y - step.b * origin.x - step.d * origin.y,
	};
}

/** Square root of the affine's area factor: what a stroke width scales by. */
function uniformScale(m: Affine2D): number {
	return Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
}

/** The linear part of `m` applied to a relative offset. */
function applyLinear(p: BezierPoint, m: Affine2D): { x: number; y: number } {
	return {
		x: m.a * p.x + m.c * p.y,
		y: m.b * p.x + m.d * p.y,
	};
}

/**
 * Transform a whole segment list as one copy. The first segment always
 * carries an explicit start so the copy stands as its own subpath. A
 * reflecting step flips the winding, so closed subpaths are reversed back
 * to keep filling with the original under the nonzero rule; open ones keep
 * their direction so dashes, profiles and trims read from the same end.
 */
function transformSegments(
	segments: CubicBezierSegment[],
	step: Affine2D,
): CubicBezierSegment[] {
	const moved = moveSegments(segments, step);
	if (step.a * step.d - step.b * step.c >= 0) return moved;
	return splitIntoSubPaths(moved).flatMap((sub) => {
		if (sub.at(-1)?.isClosed !== true || sub.length < 2) return sub;
		const reversed = reverseSubPath(sub);
		return [{ ...reversed[0], isMoved: true }, ...reversed.slice(1)];
	});
}

function moveSegments(
	segments: CubicBezierSegment[],
	step: Affine2D,
): CubicBezierSegment[] {
	return segments.map((seg, i) => {
		const start = getStartAnchor(seg, i > 0 ? segments[i - 1].end : undefined);
		const needsStart = i === 0 || seg.start !== undefined;
		return {
			...seg,
			...(needsStart
				? { start: { ...start, ...applyAffineToPoint(step, start) } }
				: {}),
			...(i === 0 ? { isMoved: true } : {}),
			cp1: { ...seg.cp1, ...applyLinear(seg.cp1, step) },
			cp2: { ...seg.cp2, ...applyLinear(seg.cp2, step) },
			end: { ...seg.end, ...applyAffineToPoint(step, seg.end) },
		};
	});
}
