import { Encoder } from "cbor-x";
import {
	type DocumentEvaluationPatch,
	type DocumentEvaluator,
	type DocumentEvaluatorHandle,
	SESSION_EVALUATOR_PRIORITY,
	type TransientElementEntry,
} from "../document/DocumentEvaluatorStack";
import { collectShownLayers } from "../document/layerTree";
import type {
	BezierPoint,
	Document,
	ElementTransform,
	Path,
	PathSegment,
	StrokeWidthPoint,
} from "../schema";
import type { ICollaboration } from "./ICollaboration";
import {
	decodeSegments,
	decodeStrokeWidths,
	encodeSegments,
	encodeStrokeWidths,
	segmentsEqual,
} from "./pathFieldCodec";

// 1. Main types and interfaces

type LiveStrokeStyle = Pick<
	Path,
	| "strokeWidthsBaked"
	| "strokeErasure"
	| "distanceStart"
	| "distanceEnd"
	| "opacity"
	| "blendMode"
	| "compositionMode"
	| "visible"
	| "filters"
	| "transform"
>;

type LiveStrokePacket =
	| {
			t: "start";
			id: string;
			layerId: string;
			style: LiveStrokeStyle;
			segments: PathSegment[];
			strokeWidths?: StrokeWidthPoint[];
	  }
	| {
			t: "update";
			id: string;
			prefixKeep: number;
			segments: PathSegment[];
			widthPrefixKeep?: number;
			widthScale?: number;
			strokeWidths?: StrokeWidthPoint[];
	  }
	| {
			t: "end";
			id: string;
			committed: boolean;
	  };

interface LiveStrokeSyncOptions {
	/** Minimum interval between outbound incremental stroke updates (ms). */
	sendIntervalMs?: number;
	/** Expiration time for an idle remote stroke that received no updates (ms). */
	staleTimeoutMs?: number;
	/** Grace window to hold a committed preview while awaiting Yjs sync (ms). */
	commitGraceMs?: number;
	/** Additional host readonly check (e.g. `roomSchemaNewer`). */
	isReadonly?: () => boolean;
}

interface SentStrokeState {
	id: string;
	layerId: string;
	segments: PathSegment[];
	strokeWidths: StrokeWidthPoint[] | undefined;
	lastSentAt: number;
}

interface RemoteStrokeEntry {
	id: string;
	clientId: number;
	layerId: string;
	style: LiveStrokeStyle;
	segments: PathSegment[];
	strokeWidths: StrokeWidthPoint[] | undefined;
	path: Path;
	expiresAt: number;
}

const DEFAULT_SEND_INTERVAL_MS = 40;
const DEFAULT_STALE_TIMEOUT_MS = 10_000;
const DEFAULT_COMMIT_GRACE_MS = 2_000;
const MAX_SEGMENTS_PER_PACKET = 16_384;
const MAX_ACTIVE_REMOTE_PEERS = 64;
const MAX_COMMITTED_GRACE_STROKES = 64;
const WIDTH_COMPARE_EPSILON = 1e-6;

const cbor = new Encoder({
	mapsAsObjects: true,
	useRecords: false,
});

// 2. Main class

/**
 * Coordinates outbound throttling/incremental diffing of the local uncommitted
 * stroke preview and inbound evaluation of peers' live strokes through a
 * `DocumentEvaluator`.
 */
export class LiveStrokeSync {
	private readonly collaboration: ICollaboration;
	private readonly sendIntervalMs: number;
	private readonly staleTimeoutMs: number;
	private readonly commitGraceMs: number;
	private readonly isHostReadonly: (() => boolean) | undefined;
	private readonly evaluatorHandle: DocumentEvaluatorHandle;

	private sentState: SentStrokeState | null = null;
	private pendingOutbound: { layerId: string; path: Path } | null = null;
	private sendTimer: ReturnType<typeof setTimeout> | null = null;

	private readonly activeRemoteStrokes = new Map<number, RemoteStrokeEntry>();
	private readonly committedGraceStrokes = new Map<string, RemoteStrokeEntry>();
	private expiryTimer: ReturnType<typeof setTimeout> | null = null;
	private destroyed = false;

	public constructor(
		collaboration: ICollaboration,
		addDocumentEvaluator: (
			evaluator: DocumentEvaluator,
		) => DocumentEvaluatorHandle,
		options: LiveStrokeSyncOptions = {},
	) {
		this.collaboration = collaboration;
		this.sendIntervalMs = options.sendIntervalMs ?? DEFAULT_SEND_INTERVAL_MS;
		this.staleTimeoutMs = options.staleTimeoutMs ?? DEFAULT_STALE_TIMEOUT_MS;
		this.commitGraceMs = options.commitGraceMs ?? DEFAULT_COMMIT_GRACE_MS;
		this.isHostReadonly = options.isReadonly;

		this.evaluatorHandle = addDocumentEvaluator({
			priority: SESSION_EVALUATOR_PRIORITY,
			evaluate: (inputDoc) => this.evaluateRemoteStrokes(inputDoc),
		});

		this.collaboration.on("transientMessage", this.handleTransientMessage);
		this.collaboration.on("status", this.handleStatusChange);
		this.collaboration.awareness.on("update", this.handleAwarenessUpdate);
	}

	public updateLocalPreview(layerId: string, path: Path): void {
		if (this.destroyed || this.isReadonly()) return;

		const now = performance.now();
		const needsFreshStart =
			!this.sentState ||
			this.sentState.id !== path.id ||
			this.sentState.layerId !== layerId ||
			now - this.sentState.lastSentAt >= this.staleTimeoutMs * 0.5;
		if (needsFreshStart) {
			if (this.sentState && this.sentState.id !== path.id) {
				this.sendPacket({
					t: "end",
					id: this.sentState.id,
					committed: false,
				});
			}
			this.clearOutboundTimer();
			this.pendingOutbound = null;
			this.sendStart(layerId, path, now);
			this.armOutboundCooldown();
			return;
		}

		this.pendingOutbound = { layerId, path };
		if (this.sendTimer === null) {
			this.flushPendingOutbound();
		}
	}

	public finishLocalPreview(mode: "commit" | "cancel"): void {
		if (this.destroyed) return;
		const pending = this.pendingOutbound;
		this.pendingOutbound = null;
		this.clearOutboundTimer();

		if (!this.sentState) return;
		const activeId = this.sentState.id;
		const readonly = this.isReadonly();

		// Flush the final preview geometry on commit when throttled updates are
		// still queued, so peers hold the complete stroke during Yjs sync grace.
		if (
			mode === "commit" &&
			pending &&
			pending.path.id === activeId &&
			!readonly
		) {
			this.sendIncrementalUpdate(pending.path);
		}

		this.sentState = null;
		if (!readonly) {
			this.sendPacket({
				t: "end",
				id: activeId,
				committed: mode === "commit",
			});
		}
	}

	public destroy(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.finishLocalPreview("cancel");
		this.clearExpiryTimer();
		this.collaboration.off("transientMessage", this.handleTransientMessage);
		this.collaboration.off("status", this.handleStatusChange);
		this.collaboration.awareness.off("update", this.handleAwarenessUpdate);
		this.activeRemoteStrokes.clear();
		this.committedGraceStrokes.clear();
		this.evaluatorHandle.dispose();
	}

	// --- Private outbound helpers ---

	private isReadonly(): boolean {
		return this.collaboration.isReadonly || (this.isHostReadonly?.() ?? false);
	}

	private sendStart(layerId: string, path: Path, now: number): void {
		const segments = path.segments;
		const strokeWidths = path.strokeWidths;
		this.sentState = {
			id: path.id,
			layerId,
			segments,
			strokeWidths,
			lastSentAt: now,
		};
		this.sendPacket({
			t: "start",
			id: path.id,
			layerId,
			style: extractStrokeStyle(path),
			segments,
			strokeWidths,
		});
	}

	private flushPendingOutbound(): void {
		const pending = this.pendingOutbound;
		if (!pending || !this.sentState || pending.path.id !== this.sentState.id) {
			this.pendingOutbound = null;
			return;
		}
		this.pendingOutbound = null;
		if (this.isReadonly()) return;
		const now = performance.now();
		if (now - this.sentState.lastSentAt >= this.staleTimeoutMs * 0.5) {
			this.sendStart(pending.layerId, pending.path, now);
		} else {
			this.sendIncrementalUpdate(pending.path);
		}
		this.armOutboundCooldown();
	}

	private sendIncrementalUpdate(path: Path): void {
		if (!this.sentState) return;
		const packet = buildStrokeUpdatePacket(this.sentState, path);
		this.sentState = {
			...this.sentState,
			segments: path.segments,
			strokeWidths: path.strokeWidths,
		};
		if (
			packet.segments.length === 0 &&
			packet.prefixKeep === this.sentState.segments.length &&
			packet.strokeWidths === undefined &&
			packet.widthPrefixKeep === undefined
		) {
			return;
		}
		this.sentState.lastSentAt = performance.now();
		this.sendPacket(packet);
	}

	private armOutboundCooldown(): void {
		if (this.sendIntervalMs <= 0) {
			if (this.pendingOutbound) this.flushPendingOutbound();
			return;
		}
		this.sendTimer = setTimeout(() => {
			this.sendTimer = null;
			if (this.pendingOutbound) {
				this.flushPendingOutbound();
			}
		}, this.sendIntervalMs);
	}

	private clearOutboundTimer(): void {
		if (this.sendTimer !== null) {
			clearTimeout(this.sendTimer);
			this.sendTimer = null;
		}
	}

	private sendPacket(packet: LiveStrokePacket): void {
		this.collaboration.sendTransientMessage(encodeLiveStrokePacket(packet));
	}

	// --- Private inbound / evaluator helpers ---

	private readonly handleTransientMessage = ({
		clientId,
		payload,
	}: {
		clientId: number;
		payload: Uint8Array;
	}): void => {
		if (this.destroyed || clientId === this.collaboration.localClientId) return;
		const packet = decodeLiveStrokePacket(payload);
		if (!packet) return;

		const now = performance.now();
		if (packet.t === "start") {
			if (
				!this.activeRemoteStrokes.has(clientId) &&
				this.activeRemoteStrokes.size >= MAX_ACTIVE_REMOTE_PEERS
			) {
				return;
			}
			this.committedGraceStrokes.delete(packet.id);
			const path = buildRemotePath(
				packet.id,
				packet.style,
				packet.segments,
				packet.strokeWidths,
			);
			this.activeRemoteStrokes.set(clientId, {
				id: packet.id,
				clientId,
				layerId: packet.layerId,
				style: packet.style,
				segments: packet.segments,
				strokeWidths: packet.strokeWidths,
				path,
				expiresAt: now + this.staleTimeoutMs,
			});
			this.scheduleNextExpiry();
			this.evaluatorHandle.invalidate();
			return;
		}

		const current = this.activeRemoteStrokes.get(clientId);
		if (packet.t === "update") {
			if (!current || current.id !== packet.id) return;
			if (packet.prefixKeep > current.segments.length) return;
			const nextSegments = [
				...current.segments.slice(0, packet.prefixKeep),
				...packet.segments,
			];
			if (nextSegments.length > MAX_SEGMENTS_PER_PACKET) return;

			const nextWidths = applyWidthDelta(current.strokeWidths, packet);
			if (nextWidths && nextWidths.length > MAX_SEGMENTS_PER_PACKET) return;
			current.segments = nextSegments;
			current.strokeWidths = nextWidths;
			current.path = buildRemotePath(
				current.id,
				current.style,
				nextSegments,
				nextWidths,
			);
			current.expiresAt = now + this.staleTimeoutMs;
			this.scheduleNextExpiry();
			this.evaluatorHandle.invalidate();
			return;
		}

		if (packet.t === "end") {
			if (!current || current.id !== packet.id) {
				const grace = this.committedGraceStrokes.get(packet.id);
				if (!packet.committed && grace?.clientId === clientId) {
					this.committedGraceStrokes.delete(packet.id);
					this.scheduleNextExpiry();
					this.evaluatorHandle.invalidate();
				}
				return;
			}

			this.activeRemoteStrokes.delete(clientId);
			if (!packet.committed || this.commitGraceMs <= 0) {
				this.scheduleNextExpiry();
				this.evaluatorHandle.invalidate();
				return;
			}

			if (
				!this.committedGraceStrokes.has(current.id) &&
				this.committedGraceStrokes.size >= MAX_COMMITTED_GRACE_STROKES
			) {
				const oldestKey = this.committedGraceStrokes.keys().next().value;
				if (oldestKey !== undefined) {
					this.committedGraceStrokes.delete(oldestKey);
				}
			}
			current.expiresAt = now + this.commitGraceMs;
			this.committedGraceStrokes.set(current.id, current);
			this.scheduleNextExpiry();
		}
	};

	private readonly handleAwarenessUpdate = ({
		removed,
	}: {
		added: number[];
		updated: number[];
		removed: number[];
	}): void => {
		if (this.destroyed || removed.length === 0) return;
		const removedSet = new Set(removed);
		let changed = false;
		for (const clientId of removedSet) {
			if (this.activeRemoteStrokes.delete(clientId)) {
				changed = true;
			}
		}
		for (const [strokeId, entry] of this.committedGraceStrokes) {
			if (removedSet.has(entry.clientId)) {
				this.committedGraceStrokes.delete(strokeId);
				changed = true;
			}
		}
		if (changed) {
			this.scheduleNextExpiry();
			this.evaluatorHandle.invalidate();
		}
	};

	private readonly handleStatusChange = (
		status: "connected" | "disconnected",
	): void => {
		if (this.destroyed || status !== "disconnected") return;
		if (
			this.activeRemoteStrokes.size === 0 &&
			this.committedGraceStrokes.size === 0
		) {
			return;
		}
		this.activeRemoteStrokes.clear();
		this.committedGraceStrokes.clear();
		this.clearExpiryTimer();
		this.evaluatorHandle.invalidate();
	};

	private evaluateRemoteStrokes(
		inputDoc: Document,
	): DocumentEvaluationPatch | null {
		if (
			this.activeRemoteStrokes.size === 0 &&
			this.committedGraceStrokes.size === 0
		) {
			return null;
		}

		const now = performance.now();
		let shownLayerIds: Set<string> | null = null;
		let transientElements: Map<string, TransientElementEntry> | null = null;

		const collectEntry = (entry: RemoteStrokeEntry): boolean => {
			if (entry.id in inputDoc.objects || now >= entry.expiresAt) {
				return false;
			}
			shownLayerIds ??= new Set(
				collectShownLayers(inputDoc).map((layer) => layer.id),
			);
			if (!shownLayerIds.has(entry.layerId)) {
				return true;
			}
			transientElements ??= new Map();
			transientElements.set(entry.id, {
				layerId: entry.layerId,
				element: entry.path,
				liveGeometry: true,
			});
			return true;
		};

		for (const [strokeId, entry] of this.committedGraceStrokes) {
			if (!collectEntry(entry)) {
				this.committedGraceStrokes.delete(strokeId);
			}
		}
		for (const [clientId, entry] of this.activeRemoteStrokes) {
			if (!collectEntry(entry)) {
				this.activeRemoteStrokes.delete(clientId);
			}
		}

		if (
			this.activeRemoteStrokes.size === 0 &&
			this.committedGraceStrokes.size === 0
		) {
			this.clearExpiryTimer();
		}

		return transientElements ? { transientElements } : null;
	}

	private scheduleNextExpiry(): void {
		this.clearExpiryTimer();
		if (
			this.activeRemoteStrokes.size === 0 &&
			this.committedGraceStrokes.size === 0
		) {
			return;
		}

		let earliest = Number.POSITIVE_INFINITY;
		for (const entry of this.committedGraceStrokes.values()) {
			if (entry.expiresAt < earliest) earliest = entry.expiresAt;
		}
		for (const entry of this.activeRemoteStrokes.values()) {
			if (entry.expiresAt < earliest) earliest = entry.expiresAt;
		}
		if (!Number.isFinite(earliest)) return;

		const delay = Math.max(0, earliest - performance.now()) + 5;
		this.expiryTimer = setTimeout(() => {
			this.expiryTimer = null;
			if (this.destroyed) return;
			const now = performance.now();
			let expired = false;
			for (const [strokeId, entry] of this.committedGraceStrokes) {
				if (now >= entry.expiresAt) {
					this.committedGraceStrokes.delete(strokeId);
					expired = true;
				}
			}
			for (const [clientId, entry] of this.activeRemoteStrokes) {
				if (now >= entry.expiresAt) {
					this.activeRemoteStrokes.delete(clientId);
					expired = true;
				}
			}
			this.scheduleNextExpiry();
			if (expired) this.evaluatorHandle.invalidate();
		}, delay);
	}

	private clearExpiryTimer(): void {
		if (this.expiryTimer !== null) {
			clearTimeout(this.expiryTimer);
			this.expiryTimer = null;
		}
	}
}

// 3. Helper functions and codec utilities

export function encodeLiveStrokePacket(packet: LiveStrokePacket): Uint8Array {
	if (packet.t === "start") {
		const wire: Record<string, unknown> = {
			t: "start",
			id: packet.id,
			layerId: packet.layerId,
			style: packet.style,
			segments: encodeSegments(packet.segments),
		};
		if (packet.strokeWidths !== undefined) {
			wire.strokeWidths = encodeStrokeWidths(packet.strokeWidths);
		}
		return new Uint8Array(cbor.encode(wire));
	}
	if (packet.t === "update") {
		const wire: Record<string, unknown> = {
			t: "update",
			id: packet.id,
			prefixKeep: packet.prefixKeep,
			segments: encodeSegments(packet.segments),
		};
		if (packet.widthPrefixKeep !== undefined) {
			wire.widthPrefixKeep = packet.widthPrefixKeep;
		}
		if (packet.widthScale !== undefined) {
			wire.widthScale = packet.widthScale;
		}
		if (packet.strokeWidths !== undefined) {
			wire.strokeWidths = encodeStrokeWidths(packet.strokeWidths);
		}
		return new Uint8Array(cbor.encode(wire));
	}
	return new Uint8Array(cbor.encode(packet));
}

export function decodeLiveStrokePacket(
	bytes: Uint8Array,
): LiveStrokePacket | null {
	try {
		const raw: unknown = cbor.decode(bytes);
		if (
			!isRecord(raw) ||
			typeof raw.t !== "string" ||
			typeof raw.id !== "string"
		) {
			return null;
		}
		if (raw.id.length === 0 || raw.id.length > 128) return null;

		if (raw.t === "start") {
			if (
				typeof raw.layerId !== "string" ||
				raw.layerId.length === 0 ||
				raw.layerId.length > 128
			) {
				return null;
			}
			const style = parseStrokeStyle(raw.style);
			if (!style) return null;
			const segments = decodePacketSegments(raw.segments, true);
			if (!segments) return null;
			const strokeWidths = decodePacketWidths(raw.strokeWidths);
			if (strokeWidths === null) return null;
			return {
				t: "start",
				id: raw.id,
				layerId: raw.layerId,
				style,
				segments,
				...(strokeWidths !== undefined ? { strokeWidths } : {}),
			};
		}

		if (raw.t === "update") {
			if (
				typeof raw.prefixKeep !== "number" ||
				!Number.isInteger(raw.prefixKeep) ||
				raw.prefixKeep < 0 ||
				raw.prefixKeep > MAX_SEGMENTS_PER_PACKET
			) {
				return null;
			}
			if (
				raw.widthPrefixKeep !== undefined &&
				(typeof raw.widthPrefixKeep !== "number" ||
					!Number.isInteger(raw.widthPrefixKeep) ||
					raw.widthPrefixKeep < 0 ||
					raw.widthPrefixKeep > MAX_SEGMENTS_PER_PACKET)
			) {
				return null;
			}
			if (
				raw.widthScale !== undefined &&
				(typeof raw.widthScale !== "number" || !Number.isFinite(raw.widthScale))
			) {
				return null;
			}
			const segments = decodePacketSegments(raw.segments, raw.prefixKeep === 0);
			if (!segments) return null;
			const strokeWidths = decodePacketWidths(raw.strokeWidths);
			if (strokeWidths === null) return null;
			return {
				t: "update",
				id: raw.id,
				prefixKeep: raw.prefixKeep,
				segments,
				...(raw.widthPrefixKeep !== undefined
					? { widthPrefixKeep: raw.widthPrefixKeep }
					: {}),
				...(raw.widthScale !== undefined ? { widthScale: raw.widthScale } : {}),
				...(strokeWidths !== undefined ? { strokeWidths } : {}),
			};
		}

		if (raw.t === "end") {
			if (typeof raw.committed !== "boolean") return null;
			return { t: "end", id: raw.id, committed: raw.committed };
		}

		return null;
	} catch {
		return null;
	}
}

export function buildStrokeUpdatePacket(
	prev: Pick<SentStrokeState, "segments" | "strokeWidths"> & {
		id?: string;
		layerId?: string;
	},
	next: Path,
): Extract<LiveStrokePacket, { t: "update" }> {
	const maxShared = Math.min(prev.segments.length, next.segments.length);
	let prefixKeep = 0;
	while (
		prefixKeep < maxShared &&
		segmentsEqual(prev.segments[prefixKeep], next.segments[prefixKeep])
	) {
		prefixKeep++;
	}

	const widthDelta = computeWidthDelta(prev.strokeWidths, next.strokeWidths);
	return {
		t: "update",
		id: next.id,
		prefixKeep,
		segments: next.segments.slice(prefixKeep),
		...widthDelta,
	};
}

function decodePacketSegments(
	rawSegments: unknown,
	requireFirstStart: boolean,
): PathSegment[] | null {
	if (!(rawSegments instanceof Uint8Array)) return null;
	const segments = decodeSegments(rawSegments);
	if (segments.length > MAX_SEGMENTS_PER_PACKET) return null;
	if (
		requireFirstStart &&
		segments.length > 0 &&
		!isValidPoint(segments[0].start)
	) {
		return null;
	}
	for (const seg of segments) {
		if (seg.start !== undefined && !isValidPoint(seg.start)) return null;
		if (
			!isValidPoint(seg.cp1) ||
			!isValidPoint(seg.cp2) ||
			!isValidPoint(seg.end)
		) {
			return null;
		}
	}
	return segments;
}

function decodePacketWidths(
	rawWidths: unknown,
): StrokeWidthPoint[] | undefined | null {
	if (rawWidths === undefined) return undefined;
	if (!(rawWidths instanceof Uint8Array)) return null;
	const widths = decodeStrokeWidths(rawWidths);
	if (widths.length > MAX_SEGMENTS_PER_PACKET) return null;
	for (const pt of widths) {
		if (
			!Number.isFinite(pt.t) ||
			!Number.isFinite(pt.side1) ||
			!Number.isFinite(pt.side2)
		) {
			return null;
		}
	}
	return widths;
}

function isValidPoint(point: BezierPoint | undefined): point is BezierPoint {
	return (
		point !== undefined && Number.isFinite(point.x) && Number.isFinite(point.y)
	);
}

function parseStrokeStyle(raw: unknown): LiveStrokeStyle | null {
	if (!isRecord(raw)) return null;
	if (!isFiniteNumber(raw.opacity)) return null;
	if (typeof raw.blendMode !== "string" || raw.blendMode.length === 0) {
		return null;
	}
	if (
		raw.compositionMode !== undefined &&
		typeof raw.compositionMode !== "string"
	) {
		return null;
	}
	if (raw.visible !== undefined && typeof raw.visible !== "boolean") {
		return null;
	}
	if (
		raw.strokeWidthsBaked !== undefined &&
		typeof raw.strokeWidthsBaked !== "boolean"
	) {
		return null;
	}
	if (raw.distanceStart !== undefined && !isFiniteNumber(raw.distanceStart)) {
		return null;
	}
	if (raw.distanceEnd !== undefined && !isFiniteNumber(raw.distanceEnd)) {
		return null;
	}
	if (
		!Array.isArray(raw.filters) ||
		raw.filters.length > 256 ||
		!raw.filters.every((f) => isRecord(f) && isValidFilterEntry(f))
	) {
		return null;
	}
	if (!isValidTransform(raw.transform)) return null;
	if (
		raw.strokeErasure !== undefined &&
		(!Array.isArray(raw.strokeErasure) ||
			raw.strokeErasure.length > MAX_SEGMENTS_PER_PACKET ||
			!raw.strokeErasure.every(
				(pt) =>
					isRecord(pt) &&
					isFiniteNumber(pt.t) &&
					isFiniteNumber(pt.side1) &&
					isFiniteNumber(pt.side2),
			))
	) {
		return null;
	}
	return raw as unknown as LiveStrokeStyle;
}

function isValidFilterEntry(filter: Record<string, unknown>): boolean {
	if (filter.type === "preset") {
		return (
			typeof filter.uid === "string" && typeof filter.presetUid === "string"
		);
	}
	return typeof filter.processor === "string" && isRecord(filter.paramData);
}

function isValidTransform(value: unknown): value is ElementTransform {
	if (!isRecord(value)) return false;
	return (
		isFiniteNumber(value.x) &&
		isFiniteNumber(value.y) &&
		isFiniteNumber(value.scaleX) &&
		isFiniteNumber(value.scaleY) &&
		isFiniteNumber(value.rotation)
	);
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value);
}

function extractStrokeStyle(path: Path): LiveStrokeStyle {
	return {
		strokeWidthsBaked: path.strokeWidthsBaked,
		strokeErasure: path.strokeErasure,
		distanceStart: path.distanceStart,
		distanceEnd: path.distanceEnd,
		opacity: path.opacity,
		blendMode: path.blendMode,
		compositionMode: path.compositionMode,
		visible: path.visible,
		filters: path.filters,
		transform: path.transform,
	};
}

function buildRemotePath(
	id: string,
	style: LiveStrokeStyle,
	segments: PathSegment[],
	strokeWidths: StrokeWidthPoint[] | undefined,
): Path {
	return {
		type: "path",
		id,
		segments,
		strokeWidths,
		strokeWidthsBaked: style.strokeWidthsBaked,
		strokeErasure: style.strokeErasure,
		distanceStart: style.distanceStart,
		distanceEnd: style.distanceEnd,
		opacity: style.opacity,
		blendMode: style.blendMode,
		compositionMode: style.compositionMode,
		visible: style.visible ?? true,
		locked: false,
		filters: style.filters,
		transform: style.transform,
	};
}

function computeWidthDelta(
	prev: StrokeWidthPoint[] | undefined,
	next: StrokeWidthPoint[] | undefined,
): {
	widthPrefixKeep?: number;
	widthScale?: number;
	strokeWidths?: StrokeWidthPoint[];
} {
	if (!next) {
		return prev ? { widthPrefixKeep: 0, strokeWidths: [] } : {};
	}
	if (!prev || prev.length === 0 || next.length === 0) {
		return { widthPrefixKeep: 0, widthScale: 1, strokeWidths: next };
	}

	// Determine the uniform t-rescale factor from the latest non-zero shared point.
	const maxShared = Math.min(prev.length, next.length);
	let sideMatchLen = 0;
	while (
		sideMatchLen < maxShared &&
		Math.abs(prev[sideMatchLen].side1 - next[sideMatchLen].side1) <=
			WIDTH_COMPARE_EPSILON &&
		Math.abs(prev[sideMatchLen].side2 - next[sideMatchLen].side2) <=
			WIDTH_COMPARE_EPSILON
	) {
		sideMatchLen++;
	}

	if (sideMatchLen === 0) {
		return { widthPrefixKeep: 0, widthScale: 1, strokeWidths: next };
	}

	let anchorIdx = sideMatchLen - 1;
	while (anchorIdx > 0 && prev[anchorIdx].t <= WIDTH_COMPARE_EPSILON) {
		anchorIdx--;
	}
	const widthScale =
		prev[anchorIdx].t > WIDTH_COMPARE_EPSILON
			? next[anchorIdx].t / prev[anchorIdx].t
			: 1;

	let widthPrefixKeep = 0;
	while (
		widthPrefixKeep < sideMatchLen &&
		Math.abs(prev[widthPrefixKeep].t * widthScale - next[widthPrefixKeep].t) <=
			WIDTH_COMPARE_EPSILON
	) {
		widthPrefixKeep++;
	}

	return {
		widthPrefixKeep,
		widthScale,
		strokeWidths: next.slice(widthPrefixKeep),
	};
}

function applyWidthDelta(
	prev: StrokeWidthPoint[] | undefined,
	packet: Extract<LiveStrokePacket, { t: "update" }>,
): StrokeWidthPoint[] | undefined {
	if (
		packet.widthPrefixKeep === undefined &&
		packet.strokeWidths === undefined
	) {
		return prev;
	}
	const keep = Math.min(packet.widthPrefixKeep ?? 0, prev?.length ?? 0);
	const scale = packet.widthScale ?? 1;
	const prefix =
		keep > 0 && prev
			? prev.slice(0, keep).map((pt) => ({
					t: pt.t * scale,
					side1: pt.side1,
					side2: pt.side2,
				}))
			: [];
	const appended = packet.strokeWidths ?? [];
	const combined = [...prefix, ...appended];
	return combined.length > 0 || prev !== undefined ? combined : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}
