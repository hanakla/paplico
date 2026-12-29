import { readStoredBrushSize } from "../brush/access";
import { localAppearances } from "../document/appearancePresets";
import { isLayerNodeLocked, listLayers } from "../document/layerTree";
import {
	type DabBuffer,
	evaluateDabs,
} from "../renderer/canvas/02_primitives/brush/DabEvaluator";
import { readDabField } from "../renderer/canvas/02_primitives/brush/DabInstanceLayout";
import type { BooleanOperation } from "../schema";
import {
	type BoundingBox,
	type BrushSettings,
	type ElementTransform,
	type FillAppearance,
	getContainerChildIds,
	isCompoundPath,
	isGroup,
	isIdentityTransform,
	isMesh,
	isVisibleFill,
	type Layer,
	type Path,
	type StrokeWidthPoint,
	type Viewport,
} from "../schema";
import { getTopStroke } from "../utils/elementQuery";
import {
	interpolateStrokeWidths,
	sliceStrokeWidths,
	strokeWidthSamplePathTs,
} from "../utils/geometry/generate/strokeTessellator";
import { calculatePathBounds } from "../utils/geometry/measure/pathBounds";
import { measureSegmentsLength } from "../utils/geometry/primitives/strokeRange";
import { boundsIntersect } from "../utils/geometry/query/hitTest";
import {
	pointToSegmentDistanceSq,
	splitPathByNormalizedRanges,
	subtractEraserFromFilledPath,
} from "../utils/geometry/reshape/pathSplit";
import {
	composeTransforms,
	inverseTransform,
	screenToWorld,
	transformBounds,
} from "../utils/geometry/space/coordinates";
import type { PointerEventData, Tool } from "./Tool";
import type { ToolContext } from "./ToolContext";

export type EraserMode = "slice" | "width-adjust";

interface EraserToolOptions {
	width: number;
	mode: EraserMode;
	/** Erase across all unlocked layers instead of only the current layer */
	pierceAllLayers?: boolean;
}

interface Point {
	x: number;
	y: number;
}

interface PathPolylinePoint extends Point {
	startsSubpath: boolean;
}

/** The stamps of one stroke, in path order. */
interface StrokeStamps {
	stamps: Stamp[];
	/** Set for a dab stroke only. */
	dabWalk?: {
		/** Length DabEvaluator normalized the dabs' path ratios against. */
		length: number;
		settings: BrushSettings;
	};
}

/** One place the erasure is computed at, in the path's own units: a dab, or a band's cross-section. */
interface Stamp {
	/** Path ratio the renderer reads the stamp's erasure at. */
	t: number;
	centerX: number;
	centerY: number;
	normalX: number;
	normalY: number;
	radius: number;
	shape: StampShape;
}

/**
 * What the renderer draws at a stamp, which decides how the erasure removes
 * the swept area there.
 *
 * - `cut-disc`: a dab. Its disc stays in place and the erasure cuts it with
 *   one straight line per side.
 * - `fitted-disc`: a geometric stroke. Its round joins and caps draw the
 *   disc whose diameter is the erased cross-section, so the erasure moves
 *   and shrinks the disc.
 * - `centered-disc`: a corner of a geometric stroke. The renderer places
 *   the corner's disc along the bisector of the two chords and the positions
 *   next to it along each chord's normal, so a side means a different
 *   direction on each. Only a disc that keeps its centre reads the same on
 *   all of them.
 * - `cross-section`: any other band, which is drawn across the path only.
 */
type StampShape =
	| "cut-disc"
	| "fitted-disc"
	| "centered-disc"
	| "cross-section";

/**
 * Distance between the stamps a stroke without dabs is sampled at, as a
 * ratio of the brush half size and clamped to the range below, in path units.
 */
const ERASURE_SAMPLE_STEP_RATIO = 0.25;
const ERASURE_SAMPLE_STEP_MIN = 0.5;
const ERASURE_SAMPLE_STEP_MAX = 2;
/**
 * Cosine of the smallest turn between two chords of a geometric stroke's
 * polyline that gets a stamp of its own, placed the way the renderer places
 * that corner.
 */
const CORNER_TURN_COS = Math.cos(Math.PI / 18);
/** Steps of the search for the widest disc of a geometric stroke that clears the eraser. */
const FITTED_DISC_ITERATIONS = 24;
/** Smallest change of a side, in erasure units, that counts as erased. */
const ERASURE_CHANGE_EPSILON = 1e-4;
/**
 * How much less ink the other side has to cost before the cut leaves the
 * side the previous stamp was cut from, in erasure units.
 */
const ERASURE_SIDE_SWITCH_MARGIN = 0.1;
/**
 * How far past either end of a chord between two dabs the split's estimate
 * of a piece's start may lie for that chord to anchor the piece, in path
 * units.
 */
const DAB_WALK_SEARCH_DISTANCE = 8;
/**
 * How far a piece's first dab may lie from the dab of the uncut stroke it
 * continues, in path units.
 */
const DAB_MATCH_DISTANCE = 0.5;
/** Dabs past the best match that are still compared before the search for it stops. */
const DAB_MATCH_LOOKAHEAD = 64;
const NO_PINS: ReadonlySet<number> = new Set();
const ZERO_CROSSING_ITERATIONS = 50;
const SIMPLIFY_TOLERANCE = 0.02;

/**
 * 消しゴムストロークのAABBをeraserRadius分拡張して返す。
 */
function computeEraserBounds(
	stroke: Point[],
	eraserRadius: number,
): BoundingBox {
	let minX = stroke[0].x;
	let minY = stroke[0].y;
	let maxX = stroke[0].x;
	let maxY = stroke[0].y;

	for (let i = 1; i < stroke.length; i++) {
		const p = stroke[i];
		if (p.x < minX) minX = p.x;
		if (p.y < minY) minY = p.y;
		if (p.x > maxX) maxX = p.x;
		if (p.y > maxY) maxY = p.y;
	}

	return {
		minX: minX - eraserRadius,
		minY: minY - eraserRadius,
		maxX: maxX + eraserRadius,
		maxY: maxY + eraserRadius,
		width: maxX - minX + eraserRadius * 2,
		height: maxY - minY + eraserRadius * 2,
	};
}

/**
 * 分割の結果が
 * 元パスから変化したかを判定する。
 *
 * - 結果が0本 → 全消去で交差あり
 * - 結果が2本以上 → 分割で交差あり
 * - 結果が1本 → セグメント数か始点/終点座標が異なれば交差あり
 */
function hasEraserModifiedPath(resultPaths: Path[], original: Path): boolean {
	if (resultPaths.length !== 1) return true;

	const result = resultPaths[0];
	if (result.segments.length !== original.segments.length) return true;

	// 始点の比較
	const origFirst = original.segments[0];
	const resFirst = result.segments[0];
	const origStart = origFirst.start;
	const resStart = resFirst.start;
	if (origStart && resStart) {
		if (
			Math.abs(origStart.x - resStart.x) > 0.01 ||
			Math.abs(origStart.y - resStart.y) > 0.01
		) {
			return true;
		}
	}

	// 終点の比較
	const origLast = original.segments[original.segments.length - 1];
	const resLast = result.segments[result.segments.length - 1];
	if (
		Math.abs(origLast.end.x - resLast.end.x) > 0.01 ||
		Math.abs(origLast.end.y - resLast.end.y) > 0.01
	) {
		return true;
	}

	return false;
}

export class EraserTool implements Tool {
	public readonly name = "eraser";

	private context: ToolContext;
	private options: EraserToolOptions;
	private currentStroke: Point[] | null = null;
	private eraserRadius: number;
	/** onPointerMove内での間引き最小距離（eraserRadius / 4） */
	private minMoveDistance: number;

	public constructor(context: ToolContext, options: EraserToolOptions) {
		this.context = context;
		this.options = { ...options, mode: options.mode ?? "slice" };
		this.eraserRadius = options.width / 2;
		this.minMoveDistance = this.eraserRadius / 4;
	}

	public setOptions(options: Partial<EraserToolOptions>): void {
		if (options.width != null) {
			this.options.width = options.width;
			this.eraserRadius = options.width / 2;
			this.minMoveDistance = this.eraserRadius / 4;
		}

		this.options.mode = options.mode ?? this.options.mode;

		if (options.pierceAllLayers != null) {
			this.options.pierceAllLayers = options.pierceAllLayers;
		}
	}

	/** Layers to erase across: all unlocked layers when piercing, else the current one unless it is locked.
	 *  Piercing would reach outside the editing scope, so it is ignored while one is active. */
	private resolveTargetLayers(): Layer[] {
		const layerList = this.context.getLayerList();
		const current = this.context.getCurrentLayer();
		const candidates =
			this.options.pierceAllLayers && !this.context.getEditingScopeId()
				? listLayers(layerList.layerNodes)
				: current
					? [current]
					: [];
		return candidates.filter(
			(layer) => !isLayerNodeLocked(layerList, layer.id),
		);
	}

	public onPointerDown(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (this.context.isReadonly()) return;
		// Piercing still erases the unlocked layers, so only a stroke with
		// nothing left to erase is refused. Inside an editing scope, piercing
		// does not apply and a locked scope blocks every element inside it.
		if (
			this.context.isCurrentLayerLocked() &&
			(this.context.getEditingScopeId() != null ||
				this.resolveTargetLayers().length === 0)
		) {
			this.context.onLayerLockedDrawAttempt();
			return;
		}

		const worldPos = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);

		this.currentStroke = [worldPos];
	}

	public onPointerMove(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		const stroke = this.currentStroke;
		if (!stroke) return;

		// A fast move carries several samples. Erasing along only the last one
		// would cut a straight chord across a curve.
		const samples = event.coalesced?.length ? event.coalesced : [event];
		for (const sample of samples) {
			const worldPos = screenToWorld(
				sample.x,
				sample.y,
				viewport,
				canvasWidth,
				canvasHeight,
			);

			// Skip samples closer to the previous point than minMoveDistance
			const last = stroke[stroke.length - 1];
			const dx = worldPos.x - last.x;
			const dy = worldPos.y - last.y;
			if (dx * dx + dy * dy < this.minMoveDistance * this.minMoveDistance) {
				continue;
			}

			stroke.push(worldPos);
		}
	}

	public onPointerUp(
		event: PointerEventData,
		viewport: Viewport,
		canvasWidth: number,
		canvasHeight: number,
	): void {
		if (!this.currentStroke || this.currentStroke.length === 0) {
			this.currentStroke = null;
			return;
		}

		// onPointerMove skips points close to the last one, so the stroke
		// stops short of where the pointer was released.
		const released = screenToWorld(
			event.x,
			event.y,
			viewport,
			canvasWidth,
			canvasHeight,
		);
		const last = this.currentStroke[this.currentStroke.length - 1];
		if (released.x !== last.x || released.y !== last.y) {
			this.currentStroke.push(released);
		}

		const targetLayers = this.resolveTargetLayers();
		if (targetLayers.length === 0) {
			this.currentStroke = null;
			return;
		}

		this.performUnifiedErase(targetLayers);

		this.currentStroke = null;
	}

	/**
	 * Unified erase: filled paths are face-cut, the rest get their stroke
	 * erasure moved (and split where it erases past zero width).
	 * All mutations happen in a single transact.
	 */
	private performUnifiedErase(layers: Layer[]): void {
		if (!this.currentStroke) return;

		const eraserBounds = computeEraserBounds(
			this.currentStroke,
			this.eraserRadius,
		);

		const objects = this.context.getObjects();
		const sliceResults: Array<{
			id: string;
			layerId: string;
			splitPaths: Path[];
		}> = [];
		const erasureUpdates: Array<{
			id: string;
			layerId: string;
			strokeErasure: StrokeWidthPoint[];
		}> = [];

		const targets = layers.flatMap((layer) =>
			this.getTargetElementIds(layer).map((id) => ({ id, layer })),
		);

		for (const { id: elementId, layer } of targets) {
			if (this.context.isElementLocked(elementId)) continue;
			// A guide shows no paint to erase.
			if (this.context.isElementGuide(elementId)) continue;

			const element = objects[elementId];
			if (element?.type !== "path") continue;

			// Preset-provided strokes and fills decide the erase mode and reach.
			const pathEl = this.context.resolveElementAppearance(element);
			const composedT = resolveComposedTransform(
				this.context,
				elementId,
				element,
			);

			const localBounds = calculatePathBounds(pathEl);
			const brushHalfSize = getBrushHalfSize(pathEl);

			// AABB check in world space (expand by brush half-size for thick stroke edges)
			const expandedBounds = {
				minX: localBounds.minX - brushHalfSize,
				minY: localBounds.minY - brushHalfSize,
				maxX: localBounds.maxX + brushHalfSize,
				maxY: localBounds.maxY + brushHalfSize,
				width: localBounds.width + brushHalfSize * 2,
				height: localBounds.height + brushHalfSize * 2,
			};
			const worldBounds = transformBounds(expandedBounds, composedT);
			if (!boundsIntersect(worldBounds, eraserBounds)) continue;

			// Convert eraser to local space once for both face-cut and erasure
			const localStroke = worldToLocalFull(this.currentStroke, composedT);
			const avgScale =
				(Math.abs(composedT.scaleX) + Math.abs(composedT.scaleY)) / 2;
			const localEraserRadius =
				avgScale > 0 ? this.eraserRadius / avgScale : this.eraserRadius;
			// Only a fill that actually shows pixels switches the eraser into
			// surface-cut mode; an invisible fill (disabled / fully transparent)
			// would silently cut a path the user perceives as stroke-only.
			const hasFill = localAppearances(pathEl.filters).some(
				(f) => f.processor === "fill" && isVisibleFill(f as FillAppearance),
			);

			if (hasFill) {
				const splitResult = subtractEraserFromFilledPath(
					pathEl,
					localStroke,
					localEraserRadius,
				);
				if (hasEraserModifiedPath(splitResult, pathEl)) {
					sliceResults.push({
						id: elementId,
						layerId: layer.id,
						splitPaths: splitResult,
					});
				}
				continue;
			}

			const strokeStamps = collectStrokeStamps(pathEl, brushHalfSize);
			const newErasure = computeErasureAdjustment(
				pathEl,
				strokeStamps,
				localStroke,
				localEraserRadius,
			);
			if (!newErasure) continue;

			const cutRanges = findNegativeWidthRanges(newErasure);
			if (cutRanges.length === 0) {
				erasureUpdates.push({
					id: elementId,
					layerId: layer.id,
					strokeErasure: newErasure,
				});
				continue;
			}

			const erasedPath = { ...pathEl, strokeErasure: newErasure };
			const splitPaths = alignPiecesToDabWalk(
				splitPathByNormalizedRanges(erasedPath, cutRanges),
				erasedPath,
				strokeStamps,
			);
			sliceResults.push({ id: elementId, layerId: layer.id, splitPaths });
		}

		if (sliceResults.length === 0 && erasureUpdates.length === 0) return;

		const layerById = new Map(
			layers.map((layer) => [layer.id, layer] as const),
		);
		const splitLocations = new Map<
			string,
			{ parentId: string | null; index: number; sourceOp?: BooleanOperation }
		>();
		for (const { id, layerId } of sliceResults) {
			for (const obj of Object.values(objects)) {
				if (!obj) continue;
				if (isGroup(obj) || isMesh(obj)) {
					const index = obj.childIds.indexOf(id);
					if (index === -1) continue;
					splitLocations.set(id, { parentId: obj.id, index });
					break;
				}
				if (isCompoundPath(obj)) {
					const index = obj.sources.findIndex((s) => s.id === id);
					if (index === -1) continue;
					// Pieces of the base source union with each other; its own op is ignored.
					const sourceOp = index === 0 ? "union" : obj.sources[index].op;
					splitLocations.set(id, { parentId: obj.id, index, sourceOp });
					break;
				}
			}
			if (!splitLocations.has(id)) {
				const index = layerById.get(layerId)?.elementIds.indexOf(id) ?? -1;
				if (index !== -1) {
					splitLocations.set(id, { parentId: null, index });
				}
			}
		}
		// A path whose parent cannot take the pieces back is left uncut.
		const orderedSliceResults = sliceResults
			.filter(({ id }) => splitLocations.has(id))
			.sort((a, b) => {
				const aLocation = splitLocations.get(a.id);
				const bLocation = splitLocations.get(b.id);
				const aParent = aLocation?.parentId ?? a.layerId;
				const bParent = bLocation?.parentId ?? b.layerId;
				return (
					aParent.localeCompare(bParent) ||
					(aLocation?.index ?? 0) - (bLocation?.index ?? 0)
				);
			});

		this.context.transact((commands) => {
			// Delete all sliced elements in one batch to avoid stale Valtio reads
			// overwriting Yjs child lists when multiple container children are processed
			if (orderedSliceResults.length > 0) {
				commands.deleteElements(orderedSliceResults.map(({ id }) => id));
			}

			const insertionOffsets = new Map<
				string,
				{ removed: number; inserted: number }
			>();
			for (const { id, layerId, splitPaths } of orderedSliceResults) {
				const location = splitLocations.get(id);
				if (!location) continue;

				const parentKey = location.parentId ?? layerId;
				const offsets = insertionOffsets.get(parentKey) ?? {
					removed: 0,
					inserted: 0,
				};
				const insertIndex = location.index - offsets.removed + offsets.inserted;
				if (location.parentId) {
					commands.addPathsToContainer(
						splitPaths,
						location.parentId,
						insertIndex,
						layerId,
						location.sourceOp,
					);
				} else {
					commands.addPaths(splitPaths, insertIndex, layerId);
				}
				offsets.removed++;
				offsets.inserted += splitPaths.length;
				insertionOffsets.set(parentKey, offsets);
			}

			for (const { id, layerId, strokeErasure } of erasureUpdates) {
				commands.updateElement(layerId, id, { strokeErasure });
			}
		});
	}

	/**
	 * Return target element IDs: selected elements if any, otherwise all reachable
	 * elements. Reachable means the editing scope's members when a scope is active,
	 * otherwise the layer's top-level elements.
	 * Groups are expanded recursively so that their children are included as targets.
	 */
	private getTargetElementIds(
		layer: NonNullable<ReturnType<ToolContext["getCurrentLayer"]>>,
	): string[] {
		const objects = this.context.getObjects();

		// Mesh containers are NOT expanded: their children
		// render warped, so erasing the stored (unwarped) geometry would cut
		// somewhere else than under the eraser.
		const expandGroups = (ids: string[]): string[] => {
			const result: string[] = [];
			for (const id of ids) {
				const obj = objects[id];
				if (obj && isGroup(obj)) {
					result.push(...expandGroups(obj.childIds));
				} else {
					result.push(id);
				}
			}
			return result;
		};

		const baseIds = this.resolveScopedElementIds(layer);
		const selected = this.context.getSelectedElementIds();
		if (selected.length > 0) {
			const baseSet = new Set(baseIds);
			return expandGroups(selected.filter((id) => baseSet.has(id)));
		}
		return expandGroups(baseIds);
	}

	/** Same membership rule as PaplicoSelection.isElementEditable: layer-id scope
	 *  exposes the scoped layer's elements, a container scope its direct children,
	 *  and a single-element scope only the element itself. */
	private resolveScopedElementIds(layer: Layer): string[] {
		const scopeId = this.context.getEditingScopeId();
		if (!scopeId || layer.id === scopeId) return layer.elementIds;

		const scopeElement = this.context.getObjects()[scopeId];
		if (!scopeElement) return [];
		return getContainerChildIds(scopeElement) ?? [scopeId];
	}

	public onCancel(): void {
		this.currentStroke = null;
	}

	public getCursor(): string {
		return "none";
	}

	// lint-unused-ignore: lets tests read the state
	public getCurrentStroke(): Point[] | null {
		return this.currentStroke;
	}
}

/**
 * Compute the path's new strokeErasure from the area the eraser swept.
 * strokeWidths is only read: the erasure is measured across the stamp it
 * draws. Null when the eraser removes nothing.
 *
 * The renderer cuts every dab with one straight line per side, parallel to
 * the stroke direction and placed by the erasure at the dab's own path
 * ratio. So the erasure is computed the same way: each eraser capsule that
 * overlaps a stamp's disc moves one side's boundary to the overlap's extent
 * along the normal. Every stamp then loses all of the swept area it covers.
 * StampShape lists what the other strokes draw at a stamp instead.
 *
 * Unchanged stamps keep their value: the profile is rebuilt from the stamps
 * around a change, so the change cannot spread along the path.
 */
function computeErasureAdjustment(
	path: Path,
	{ stamps }: StrokeStamps,
	eraserStroke: Point[],
	eraserRadius: number,
): StrokeWidthPoint[] | null {
	const existing = path.strokeErasure ?? [];
	const eraserBounds = computeEraserBounds(eraserStroke, eraserRadius);
	const capsuleCount = Math.max(eraserStroke.length - 1, 1);

	const samples: Array<StrokeWidthPoint & { changed: boolean }> = [];
	let preferredSide: "side1" | "side2" | null = null;
	for (const {
		t,
		centerX,
		centerY,
		normalX,
		normalY,
		radius,
		shape,
	} of stamps) {
		const current = interpolateStrokeWidths(existing, t);
		const sample = { t, ...current, changed: false };
		samples.push(sample);

		if (
			radius <= 1e-6 ||
			centerX + radius < eraserBounds.minX ||
			centerX - radius > eraserBounds.maxX ||
			centerY + radius < eraserBounds.minY ||
			centerY - radius > eraserBounds.maxY
		) {
			preferredSide = null;
			continue;
		}

		for (let ci = 0; ci < capsuleCount; ci++) {
			const capsuleStart = eraserStroke[ci];
			const capsuleEnd = eraserStroke[ci + 1] ?? capsuleStart;
			if (shape === "centered-disc") {
				const half = (sample.side1 + sample.side2) / 2;
				if (half <= 0) continue;
				const middle = ((sample.side1 - sample.side2) / 2) * radius;
				// How much of the disc's radius the capsule leaves. Below
				// zero the centre itself is erased, and the negative width
				// marks the stamp as cut out.
				const clearHalf =
					(Math.sqrt(
						pointToSegmentDistanceSq(
							{
								x: centerX + normalX * middle,
								y: centerY + normalY * middle,
							},
							capsuleStart,
							capsuleEnd,
						),
					) -
						eraserRadius) /
					radius;
				if (clearHalf >= half) continue;
				sample.side1 += clearHalf - half;
				sample.side2 += clearHalf - half;
				continue;
			}
			if (shape === "fitted-disc") {
				const fitted = fitDiscClearOfCapsule(
					capsuleStart,
					capsuleEnd,
					eraserRadius,
					centerX,
					centerY,
					radius,
					normalX,
					normalY,
					sample.side1,
					sample.side2,
				);
				if (!fitted) continue;
				const fittedSide = sideToCut(
					preferredSide,
					sample.side1 - fitted.side1,
					sample.side2 - fitted.side2,
				);
				preferredSide ??= fittedSide;
				sample[fittedSide] = fitted[fittedSide];
				continue;
			}

			// A dab loses the swept area anywhere on its disc. A band drawn
			// across the path only is cut on the cross-section.
			const overlap = (
				shape === "cut-disc"
					? capsuleDiscNormalRange
					: capsuleCrossSectionNormalRange
			)(
				capsuleStart,
				capsuleEnd,
				eraserRadius,
				centerX,
				centerY,
				radius,
				normalX,
				normalY,
			);
			// The overlap only matters where the stamp still shows.
			if (
				!overlap ||
				overlap.min >= sample.side1 ||
				overlap.max <= -sample.side2
			) {
				continue;
			}

			const side = sideToCut(
				preferredSide,
				sample.side1 - overlap.min,
				sample.side2 + overlap.max,
			);
			preferredSide ??= side;

			const direction = side === "side1" ? 1 : -1;
			const opposite = side === "side1" ? sample.side2 : sample.side1;
			const boundary =
				direction * (side === "side1" ? overlap.min : overlap.max);
			if (boundary > -opposite) {
				sample[side] = boundary;
				continue;
			}
			// The overlap reaches the opposite boundary, so nothing is left
			// of this stamp. How far the eraser goes past that boundary makes
			// the sum negative, which is what marks the stamp as cut out.
			const past =
				eraserRadius -
				Math.sqrt(
					pointToSegmentDistanceSq(
						{
							x: centerX - direction * normalX * opposite * radius,
							y: centerY - direction * normalY * opposite * radius,
						},
						capsuleStart,
						capsuleEnd,
					),
				);
			sample[side] = -opposite - Math.max(past, 0) / radius;
		}

		sample.changed =
			sample.side1 < current.side1 - ERASURE_CHANGE_EPSILON ||
			sample.side2 < current.side2 - ERASURE_CHANGE_EPSILON;
		if (!sample.changed) preferredSide = null;
	}

	if (!samples.some(({ changed }) => changed)) return null;

	// Between two neighbouring profile points the profile is one curve, and a
	// point added on it bends the rest of that curve. So every stretch
	// between profile points that holds a changed stamp is rebuilt whole from
	// its stamps, and a profile point stays only next to an untouched stretch.
	const affected = new Array<boolean>(existing.length + 1).fill(false);
	let stretch = 0;
	for (const sample of samples) {
		while (stretch < existing.length && existing[stretch].t < sample.t) {
			stretch++;
		}
		if (!sample.changed) continue;
		affected[stretch] = true;
		// A stamp on a profile point changes the stretches on both sides.
		if (existing[stretch]?.t === sample.t) affected[stretch + 1] = true;
	}

	// The unchanged stamp next to a changed one marks where the change ends.
	const changeEnds = new Set<number>();
	for (let index = 0; index < samples.length; index++) {
		if (samples[index].changed) continue;
		if (samples[index - 1]?.changed || samples[index + 1]?.changed) {
			changeEnds.add(samples[index].t);
		}
	}

	const newErasure = existing.filter(
		(_, index) => !(affected[index] && affected[index + 1]),
	);
	for (let first = 0; first <= existing.length; first++) {
		if (!affected[first]) continue;
		let last = first;
		while (affected[last + 1]) last++;

		const lower = existing[first - 1]?.t ?? Number.NEGATIVE_INFINITY;
		const upper = existing[last]?.t ?? Number.POSITIVE_INFINITY;
		const rebuilt: StrokeWidthPoint[] = [];
		for (const { t, side1, side2 } of samples) {
			if (t <= lower || t >= upper) continue;
			const previous = rebuilt.at(-1);
			// Stamps laid at one path ratio share one profile point.
			if (previous?.t === t) {
				previous.side1 = Math.min(previous.side1, side1);
				previous.side2 = Math.min(previous.side2, side2);
			} else {
				rebuilt.push({ t, side1, side2 });
			}
		}
		// Past the last profile point the profile returns to "nothing erased"
		// at the path's end, which a dab laid a hair off that end would read.
		// The outermost stamps hold their value up to the ends instead.
		const head = rebuilt[0];
		if (lower === Number.NEGATIVE_INFINITY && head && head.t > 0) {
			rebuilt.unshift({ ...head, t: 0 });
		}
		const tail = rebuilt.at(-1);
		if (upper === Number.POSITIVE_INFINITY && tail && tail.t < 1) {
			rebuilt.push({ ...tail, t: 1 });
		}
		newErasure.push(...simplifyStrokeWidths(rebuilt, changeEnds));
		first = last;
	}

	newErasure.sort((a, b) => a.t - b.t);
	return newErasure;
}

/**
 * The stamps a stroke's erasure is computed on, in path order.
 *
 * A dab stroke yields the dabs the renderer draws, so each one is cut where
 * it really sits. The tip is taken as square: a tip image's aspect ratio is
 * only known to the renderer. Every other stroke is a band, sampled a fixed
 * distance apart.
 */
function collectStrokeStamps(path: Path, brushHalfSize: number): StrokeStamps {
	const settings = getTopStroke(path.filters)?.paramData.params.brushSettings;
	if (settings?.engine !== "dab") {
		return {
			stamps: collectBandStamps(
				path,
				brushHalfSize,
				settings?.engine === "geometric" ? "fitted-disc" : "cross-section",
			),
		};
	}

	const dabs = evaluatePathDabs(path, settings);
	const stamps: Stamp[] = [];
	for (let i = 0; i < dabs.count; i++) {
		const normalX = readDabField(dabs.data, i, "normalX");
		const normalY = readDabField(dabs.data, i, "normalY");
		const rotation = readDabField(dabs.data, i, "rotation");
		// Half extent of the rotated tip along the normal, as the dab shader
		// measures it.
		const radius = Math.hypot(
			(readDabField(dabs.data, i, "sizeX") / 2) *
				(normalX * Math.cos(rotation) + normalY * Math.sin(rotation)),
			(readDabField(dabs.data, i, "sizeY") / 2) *
				(normalY * Math.cos(rotation) - normalX * Math.sin(rotation)),
		);
		stamps.push({
			t: readDabField(dabs.data, i, "pathT"),
			centerX: readDabField(dabs.data, i, "positionX"),
			centerY: readDabField(dabs.data, i, "positionY"),
			normalX,
			normalY,
			radius,
			shape: "cut-disc",
		});
	}
	return { stamps, dabWalk: { length: dabs.totalLength, settings } };
}

/**
 * Give each piece cut from a dab stroke the distanceStart that makes
 * DabEvaluator continue the stroke's dab sequence on it, so the dabs of the
 * pieces stay where the stroke had them.
 *
 * The split measures where a piece starts along the curve, which drifts from
 * the distances the dab walk measured. So the distances and the profiles are
 * taken again from the dabs next to the piece's start.
 */
function alignPiecesToDabWalk(
	pieces: Path[],
	original: Path,
	{ stamps, dabWalk }: StrokeStamps,
): Path[] {
	if (!dabWalk || dabWalk.length <= 0) return pieces;
	const { length: dabWalkLength, settings } = dabWalk;

	const originalBefore = original.distanceStart ?? 0;
	const originalAfter = original.distanceEnd ?? 0;

	return pieces.flatMap((piece) => {
		// Where the piece starts on the stroke, as the path ratio the dabs
		// carry. A piece that starts where the stroke starts needs no dab.
		let startT = 0;
		const head = piece.segments[0].start;
		const splitBefore = (piece.distanceStart ?? 0) - originalBefore;
		if (splitBefore > 0) {
			if (!head) return piece;
			// The dab walk measures along the chords between its dabs, so the
			// start is placed on the chord it lies closest to, among the
			// chords around where the split put it. Where the stroke folds
			// back, the chords of the other pass lie just as close, so only
			// chords that run the way the piece sets off count.
			const first = piece.segments[0];
			const hasHandle = first.cp1.x !== 0 || first.cp1.y !== 0;
			const headingX = hasHandle ? first.cp1.x : first.end.x - head.x;
			const headingY = hasHandle ? first.cp1.y : first.end.y - head.y;
			let nearestDistanceSq = Number.POSITIVE_INFINITY;
			for (let index = 0; index < stamps.length - 1; index++) {
				const from = stamps[index];
				const to = stamps[index + 1];
				if (
					splitBefore < from.t * dabWalkLength - DAB_WALK_SEARCH_DISTANCE ||
					splitBefore > to.t * dabWalkLength + DAB_WALK_SEARCH_DISTANCE
				) {
					continue;
				}
				const chordX = to.centerX - from.centerX;
				const chordY = to.centerY - from.centerY;
				const chordLengthSq = chordX * chordX + chordY * chordY;
				if (chordLengthSq === 0) continue;
				if (chordX * headingX + chordY * headingY < 0) continue;
				const along = Math.min(
					Math.max(
						((head.x - from.centerX) * chordX +
							(head.y - from.centerY) * chordY) /
							chordLengthSq,
						0,
					),
					1,
				);
				const distanceSq =
					(from.centerX + chordX * along - head.x) ** 2 +
					(from.centerY + chordY * along - head.y) ** 2;
				if (distanceSq < nearestDistanceSq) {
					nearestDistanceSq = distanceSq;
					startT = from.t + (to.t - from.t) * along;
				}
			}
			if (nearestDistanceSq === Number.POSITIVE_INFINITY) return piece;
		}

		// The profiles are read at the dabs' path ratios, so they are cut
		// out by the same measure.
		const length = measureSegmentsLength(piece.segments);
		const endT = startT + length / dabWalkLength;
		// A piece too short to cover any length of the stroke lays no dab
		// of it.
		if (endT <= startT) return [];

		const distanceStart = originalBefore + startT * dabWalkLength;
		// A piece that ends where the stroke ends keeps what the stroke had
		// left after it.
		const distanceEnd =
			(piece.distanceEnd ?? 0) <= originalAfter
				? originalAfter
				: originalAfter + Math.max(1 - endT, 0) * dabWalkLength;
		const placed: Path = {
			...piece,
			strokeWidths: sliceStrokeWidths(original.strokeWidths, startT, endT),
			strokeErasure: sliceStrokeWidths(original.strokeErasure, startT, endT),
			distanceStart: distanceStart > 0 ? distanceStart : undefined,
			distanceEnd: distanceEnd > 0 ? distanceEnd : undefined,
		};
		const dabs = evaluatePathDabs(placed, settings);
		// A piece shorter than what is left of the stroke's spacing lays no
		// dab, so it would stay in the document without drawing anything.
		if (dabs.count === 0) return [];

		// Where the stroke bends between two dabs, the chord the start was
		// placed on is shorter than the walk between them, which leaves the
		// piece's dabs a little off the stroke's. The first dab shows by how
		// much, so the start is moved by that along the stroke.
		const lead = distanceStart > 0 ? firstDabLead(dabs, stamps, startT) : 0;
		if (distanceStart <= lead || Math.abs(lead) <= 1e-6) {
			return withErasureOnOwnDabs(placed, dabs, original, stamps, startT);
		}
		const aligned = { ...placed, distanceStart: distanceStart - lead };
		const alignedDabs = evaluatePathDabs(aligned, settings);
		if (alignedDabs.count === 0) return [];
		return withErasureOnOwnDabs(aligned, alignedDabs, original, stamps, startT);
	});
}

/**
 * How far ahead of a piece's first dab the stroke's dab it continues sits,
 * along the piece's direction of travel. 0 when the piece starts no later
 * than the stroke's first dab.
 */
function firstDabLead(
	dabs: DabBuffer,
	stamps: Stamp[],
	startT: number,
): number {
	const x = readDabField(dabs.data, 0, "positionX");
	const y = readDabField(dabs.data, 0, "positionY");
	const target =
		stamps[continuedStamp(stamps, startT, x, y, Number.POSITIVE_INFINITY, 2)];
	if (!target) return 0;
	return (
		(target.centerX - x) * readDabField(dabs.data, 0, "normalY") -
		(target.centerY - y) * readDabField(dabs.data, 0, "normalX")
	);
}

/**
 * Rewrite a piece's strokeErasure so each of its dabs reads the erasure of
 * the dab of the uncut stroke it continues, at the path ratio the piece's
 * own dab walk gives it. `dabs` are the piece's own.
 *
 * Where the stroke turns, neighbouring dabs are cut from opposite sides. A
 * profile that is only sliced out of the stroke's sits a hair off the
 * piece's dabs, and a dab between two such profile points reads a blend of
 * both cuts, which uncovers ink the eraser removed.
 */
function withErasureOnOwnDabs(
	piece: Path,
	dabs: DabBuffer,
	original: Path,
	stamps: Stamp[],
	startT: number,
): Path {
	const first = continuedStamp(
		stamps,
		startT,
		readDabField(dabs.data, 0, "positionX"),
		readDabField(dabs.data, 0, "positionY"),
		DAB_MATCH_DISTANCE,
		DAB_MATCH_LOOKAHEAD,
	);
	if (first < 0) return piece;

	const points: StrokeWidthPoint[] = [];
	for (let index = 0; index < dabs.count; index++) {
		const stamp = stamps[first + index];
		if (!stamp) break;
		const t = readDabField(dabs.data, index, "pathT");
		const sides = interpolateStrokeWidths(
			original.strokeErasure ?? [],
			stamp.t,
		);
		const previous = points.at(-1);
		if (previous?.t === t) {
			previous.side1 = Math.min(previous.side1, sides.side1);
			previous.side2 = Math.min(previous.side2, sides.side2);
		} else {
			points.push({ t, ...sides });
		}
	}
	const head = points[0];
	if (head.t > 0) points.unshift({ ...head, t: 0 });
	const tail = points.at(-1)!;
	if (tail.t < 1) points.push({ ...tail, t: 1 });
	return { ...piece, strokeErasure: simplifyStrokeWidths(points, NO_PINS) };
}

/**
 * The stroke's dab a dab at (x, y) continues: the one laid closest to it
 * within `reach`, among the `lookahead` dabs at or after the piece's start.
 * -1 when there is none.
 */
function continuedStamp(
	stamps: Stamp[],
	startT: number,
	x: number,
	y: number,
	reach: number,
	lookahead: number,
): number {
	let nearest = -1;
	let nearestDistanceSq = reach * reach;
	let seen = 0;
	for (let index = 0; index < stamps.length; index++) {
		if (stamps[index].t < startT - 1e-6) continue;
		if (seen++ >= lookahead) break;
		const distanceSq =
			(stamps[index].centerX - x) ** 2 + (stamps[index].centerY - y) ** 2;
		if (distanceSq < nearestDistanceSq) {
			nearestDistanceSq = distanceSq;
			nearest = index;
		}
	}
	return nearest;
}

/** The dabs the renderer lays on a dab stroke. */
function evaluatePathDabs(path: Path, settings: BrushSettings): DabBuffer {
	return evaluateDabs(path.segments, settings, {
		distanceStart: path.distanceStart,
		distanceEnd: path.distanceEnd,
		strokeWidths: path.strokeWidths,
		strokeWidthsBaked: path.strokeWidthsBaked,
	});
}

/**
 * The stamps of a band stroke a fixed distance apart, in path order. The
 * radius is the band's half width at that position.
 *
 * A geometric stroke also gets a stamp on each corner of its path, placed
 * along the bisector of the two chords as the renderer places it.
 */
function collectBandStamps(
	path: Path,
	brushHalfSize: number,
	shape: StampShape,
): Stamp[] {
	const pathPoints = flattenPathToPolyline(path);
	const totalSegs = pathPoints.length - 1;
	if (totalSegs < 1) return [];

	const segLengths = new Float64Array(totalSegs);
	const cumulativeLengths = new Float64Array(pathPoints.length);
	let totalLength = 0;
	for (let i = 0; i < totalSegs; i++) {
		// The jump between subpaths is not part of the stroke.
		const length = pathPoints[i + 1].startsSubpath
			? 0
			: Math.hypot(
					pathPoints[i + 1].x - pathPoints[i].x,
					pathPoints[i + 1].y - pathPoints[i].y,
				);
		segLengths[i] = length;
		totalLength += length;
		cumulativeLengths[i + 1] = totalLength;
	}
	if (totalLength <= 0) return [];

	const widths = path.strokeWidths ?? [];
	const stampAt = (
		x: number,
		y: number,
		normalX: number,
		normalY: number,
		t: number,
		stampShape: StampShape,
	): Stamp => {
		// strokeWidths scales the band and shifts its centre along the normal.
		const width = interpolateStrokeWidths(widths, t);
		const centerShift = (brushHalfSize * (width.side1 - width.side2)) / 2;
		return {
			t,
			centerX: x + normalX * centerShift,
			centerY: y + normalY * centerShift,
			normalX,
			normalY,
			radius: (brushHalfSize * (width.side1 + width.side2)) / 2,
			shape: stampShape,
		};
	};
	const chordNormal = (index: number): Point => ({
		x: -(pathPoints[index + 1].y - pathPoints[index].y) / segLengths[index],
		y: (pathPoints[index + 1].x - pathPoints[index].x) / segLengths[index],
	});

	const cornerStamps: Stamp[] = [];
	if (shape === "fitted-disc") {
		for (let i = 1; i < totalSegs; i++) {
			if (segLengths[i - 1] === 0 || segLengths[i] === 0) continue;
			const previous = chordNormal(i - 1);
			const next = chordNormal(i);
			if (previous.x * next.x + previous.y * next.y > CORNER_TURN_COS) {
				continue;
			}
			// Where the path folds back the bisector has no direction, and
			// the renderer takes the next chord's normal.
			const length = Math.hypot(previous.x + next.x, previous.y + next.y);
			const normal =
				length > 1e-10
					? {
							x: (previous.x + next.x) / length,
							y: (previous.y + next.y) / length,
						}
					: next;
			cornerStamps.push(
				stampAt(
					pathPoints[i].x,
					pathPoints[i].y,
					normal.x,
					normal.y,
					cumulativeLengths[i] / totalLength,
					"centered-disc",
				),
			);
		}
	}

	const step = Math.min(
		Math.max(
			brushHalfSize * ERASURE_SAMPLE_STEP_RATIO,
			ERASURE_SAMPLE_STEP_MIN,
		),
		ERASURE_SAMPLE_STEP_MAX,
	);
	const sampleCount = Math.max(1, Math.ceil(totalLength / step));
	const stamps: Stamp[] = [];
	let segIndex = 0;
	let cornerIndex = 0;
	for (let si = 0; si <= sampleCount; si++) {
		const distance = (totalLength * si) / sampleCount;
		const t = distance / totalLength;
		while (
			cornerIndex < cornerStamps.length &&
			cornerStamps[cornerIndex].t <= t + 1e-9
		) {
			stamps.push(cornerStamps[cornerIndex++]);
		}
		// The corner's own stamp stands for this position.
		if (cornerIndex > 0 && t - cornerStamps[cornerIndex - 1].t <= 1e-9) {
			continue;
		}

		while (
			segIndex < totalSegs - 1 &&
			(segLengths[segIndex] === 0 || cumulativeLengths[segIndex + 1] < distance)
		) {
			segIndex++;
		}
		const segLength = segLengths[segIndex];
		if (segLength === 0) continue;

		const from = pathPoints[segIndex];
		const to = pathPoints[segIndex + 1];
		const along = (distance - cumulativeLengths[segIndex]) / segLength;
		const normal = chordNormal(segIndex);
		stamps.push(
			stampAt(
				from.x + (to.x - from.x) * along,
				from.y + (to.y - from.y) * along,
				normal.x,
				normal.y,
				t,
				shape,
			),
		);
	}
	return stamps;
}

/**
 * Where each side of a geometric stroke's stamp has to move for the disc
 * drawn there to clear one eraser capsule. Null when the disc is clear
 * already.
 *
 * The disc's diameter is the erased cross-section, from -side2 to side1
 * along the normal in stamp radii. Moving one side in keeps the disc
 * touching the other side's boundary, so the discs nest and the widest
 * clear one is found by bisection. A side whose opposite boundary lies
 * inside the capsule has no clear disc: its value goes past that boundary
 * by how deep the boundary is in the capsule, which marks the stamp as cut
 * out.
 */
function fitDiscClearOfCapsule(
	capsuleStart: Point,
	capsuleEnd: Point,
	capsuleRadius: number,
	centerX: number,
	centerY: number,
	radius: number,
	normalX: number,
	normalY: number,
	side1: number,
	side2: number,
): { side1: number; side2: number } | null {
	if (side1 + side2 <= 0) return null;

	// Signed gap between the capsule and the disc spanning `from`..`to`
	// along the normal.
	const gap = (from: number, to: number): number => {
		const middle = ((from + to) / 2) * radius;
		return (
			Math.sqrt(
				pointToSegmentDistanceSq(
					{ x: centerX + normalX * middle, y: centerY + normalY * middle },
					capsuleStart,
					capsuleEnd,
				),
			) -
			capsuleRadius -
			(Math.abs(to - from) / 2) * radius
		);
	};
	if (gap(-side2, side1) >= 0) return null;

	// The boundary that stays, and the one that moves toward it.
	const fit = (fixed: number, moving: number): number => {
		const fixedGap = gap(fixed, fixed);
		if (fixedGap < 0) {
			return fixed + (Math.sign(fixed - moving) * -fixedGap) / radius;
		}
		let clear = fixed;
		let blocked = moving;
		for (let i = 0; i < FITTED_DISC_ITERATIONS; i++) {
			const middle = (clear + blocked) / 2;
			if (gap(fixed, middle) >= 0) clear = middle;
			else blocked = middle;
		}
		return clear;
	};
	return { side1: fit(-side2, side1), side2: -fit(side1, -side2) };
}

/**
 * Extent along the normal of the overlap between a stamp disc and one eraser
 * capsule, in stamp radii from the stamp's centre. Null when they do not
 * overlap.
 *
 * Both shapes are convex, so the extent is reached at an extreme point of
 * one shape that lies inside the other, or where their outlines cross.
 */
function capsuleDiscNormalRange(
	capsuleStart: Point,
	capsuleEnd: Point,
	capsuleRadius: number,
	centerX: number,
	centerY: number,
	radius: number,
	normalX: number,
	normalY: number,
): { min: number; max: number } | null {
	const reach = capsuleRadius + radius;
	if (
		pointToSegmentDistanceSq(
			{ x: centerX, y: centerY },
			capsuleStart,
			capsuleEnd,
		) >=
		reach * reach
	) {
		return null;
	}

	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	const add = (x: number, y: number): void => {
		const along = ((x - centerX) * normalX + (y - centerY) * normalY) / radius;
		if (along < min) min = along;
		if (along > max) max = along;
	};
	const capsuleRadiusSq = capsuleRadius * capsuleRadius;
	const radiusSq = radius * radius;
	const axisX = capsuleEnd.x - capsuleStart.x;
	const axisY = capsuleEnd.y - capsuleStart.y;
	const axisLength = Math.hypot(axisX, axisY);
	const capCenters =
		axisLength > 0 ? [capsuleStart, capsuleEnd] : [capsuleStart];

	for (const direction of [-1, 1]) {
		// The disc's extreme point along the normal.
		const discX = centerX + direction * normalX * radius;
		const discY = centerY + direction * normalY * radius;
		if (
			pointToSegmentDistanceSq(
				{ x: discX, y: discY },
				capsuleStart,
				capsuleEnd,
			) <= capsuleRadiusSq
		) {
			add(discX, discY);
		}

		// The capsule's extreme points along the normal.
		for (const cap of capCenters) {
			const capX = cap.x + direction * normalX * capsuleRadius;
			const capY = cap.y + direction * normalY * capsuleRadius;
			if ((capX - centerX) ** 2 + (capY - centerY) ** 2 <= radiusSq) {
				add(capX, capY);
			}
		}
	}

	// Where the disc's outline crosses a cap's circle. A crossing on the
	// half of the circle that faces the other cap is inside the capsule, so
	// it still belongs to the overlap.
	for (const cap of capCenters) {
		const toCapX = cap.x - centerX;
		const toCapY = cap.y - centerY;
		const distance = Math.hypot(toCapX, toCapY);
		if (
			distance === 0 ||
			distance > reach ||
			distance < Math.abs(radius - capsuleRadius)
		) {
			continue;
		}
		const alongCenters =
			(radiusSq - capsuleRadiusSq + distance * distance) / (2 * distance);
		const offset = Math.sqrt(
			Math.max(radiusSq - alongCenters * alongCenters, 0),
		);
		const baseX = centerX + (toCapX * alongCenters) / distance;
		const baseY = centerY + (toCapY * alongCenters) / distance;
		add(
			baseX - (toCapY * offset) / distance,
			baseY + (toCapX * offset) / distance,
		);
		add(
			baseX + (toCapY * offset) / distance,
			baseY - (toCapX * offset) / distance,
		);
	}

	// Where the disc's outline crosses the capsule's two straight edges.
	if (axisLength > 0) {
		for (const direction of [-1, 1]) {
			const edgeX =
				capsuleStart.x - (direction * axisY * capsuleRadius) / axisLength;
			const edgeY =
				capsuleStart.y + (direction * axisX * capsuleRadius) / axisLength;
			const toEdgeX = edgeX - centerX;
			const toEdgeY = edgeY - centerY;
			// |edge + axis * u - center|² = radius², solved for u in [0, 1].
			const a = axisLength * axisLength;
			const b = 2 * (toEdgeX * axisX + toEdgeY * axisY);
			const c = toEdgeX * toEdgeX + toEdgeY * toEdgeY - radiusSq;
			const discriminant = b * b - 4 * a * c;
			if (discriminant < 0) continue;
			const root = Math.sqrt(discriminant);
			for (const u of [(-b - root) / (2 * a), (-b + root) / (2 * a)]) {
				if (u >= 0 && u <= 1) add(edgeX + axisX * u, edgeY + axisY * u);
			}
		}
	}

	return min <= max ? { min, max } : null;
}

/**
 * Part of a band's cross-section that one eraser capsule covers, in half
 * widths from the cross-section's centre. Null when the capsule misses it.
 *
 * The cross-section is the line through the centre along the normal, and a
 * capsule covers one stretch of a line, so the stretch ends at the
 * cross-section's own ends or where the line crosses the capsule's outline.
 */
function capsuleCrossSectionNormalRange(
	capsuleStart: Point,
	capsuleEnd: Point,
	capsuleRadius: number,
	centerX: number,
	centerY: number,
	radius: number,
	normalX: number,
	normalY: number,
): { min: number; max: number } | null {
	let min = Number.POSITIVE_INFINITY;
	let max = Number.NEGATIVE_INFINITY;
	const add = (along: number): void => {
		if (Math.abs(along) > radius) return;
		if (along < min) min = along;
		if (along > max) max = along;
	};
	const capsuleRadiusSq = capsuleRadius * capsuleRadius;
	const axisX = capsuleEnd.x - capsuleStart.x;
	const axisY = capsuleEnd.y - capsuleStart.y;
	const axisLength = Math.hypot(axisX, axisY);

	for (const end of [-radius, radius]) {
		if (
			pointToSegmentDistanceSq(
				{ x: centerX + normalX * end, y: centerY + normalY * end },
				capsuleStart,
				capsuleEnd,
			) <= capsuleRadiusSq
		) {
			add(end);
		}
	}

	// Where the line crosses a cap's circle. A crossing on the half that
	// faces the other cap is inside the capsule, so it is still covered.
	for (const cap of axisLength > 0
		? [capsuleStart, capsuleEnd]
		: [capsuleStart]) {
		const toCapX = cap.x - centerX;
		const toCapY = cap.y - centerY;
		const alongNormal = toCapX * normalX + toCapY * normalY;
		const discriminant =
			alongNormal * alongNormal -
			(toCapX * toCapX + toCapY * toCapY - capsuleRadiusSq);
		if (discriminant < 0) continue;
		const root = Math.sqrt(discriminant);
		add(alongNormal - root);
		add(alongNormal + root);
	}

	// Where the line crosses the capsule's two straight edges.
	const cross = normalX * axisY - normalY * axisX;
	if (Math.abs(cross) > 1e-12) {
		for (const direction of [-1, 1]) {
			const toEdgeX =
				capsuleStart.x -
				(direction * axisY * capsuleRadius) / axisLength -
				centerX;
			const toEdgeY =
				capsuleStart.y +
				(direction * axisX * capsuleRadius) / axisLength -
				centerY;
			// centre + normal * along = edge + axis * u, solved for u in [0, 1].
			const u = (normalX * toEdgeY - normalY * toEdgeX) / -cross;
			if (u < 0 || u > 1) continue;
			add((toEdgeX * axisY - toEdgeY * axisX) / cross);
		}
	}

	return min <= max ? { min: min / radius, max: max / radius } : null;
}

/**
 * The side to cut from: the one that loses less ink, staying on the side the
 * previous stamp was cut from when the two are close.
 */
function sideToCut(
	preferred: "side1" | "side2" | null,
	side1Cost: number,
	side2Cost: number,
): "side1" | "side2" {
	if (preferred === "side2") {
		return side1Cost < side2Cost - ERASURE_SIDE_SWITCH_MARGIN
			? "side1"
			: "side2";
	}
	return side2Cost < side1Cost - ERASURE_SIDE_SWITCH_MARGIN ? "side2" : "side1";
}

function findNegativeWidthRanges(
	strokeWidths: StrokeWidthPoint[],
): Array<{ start: number; end: number }> {
	const signedTotalAt = (t: number): number => {
		const { side1, side2 } = interpolateStrokeWidths(strokeWidths, t);
		return side1 + side2;
	};
	const pathTs = [
		0,
		...strokeWidthSamplePathTs(strokeWidths).filter((t) => t > 0 && t < 1),
		1,
	];
	const ranges: Array<{ start: number; end: number }> = [];
	let rangeStart: number | null = signedTotalAt(0) < 0 ? 0 : null;

	for (let i = 1; i < pathTs.length; i++) {
		const previousT = pathTs[i - 1];
		const currentT = pathTs[i];
		const previousSum = signedTotalAt(previousT);
		const currentSum = signedTotalAt(currentT);

		if (previousSum >= 0 && currentSum < 0) {
			rangeStart = findZeroCrossing(signedTotalAt, previousT, currentT);
		} else if (previousSum < 0 && currentSum >= 0 && rangeStart != null) {
			ranges.push({
				start: rangeStart,
				end: findZeroCrossing(signedTotalAt, previousT, currentT),
			});
			rangeStart = null;
		}
	}

	if (rangeStart != null) {
		ranges.push({ start: rangeStart, end: 1 });
	}

	return ranges;
}

/**
 * Bisect the sign change of `signedTotalAt` between two path ratios and
 * return the bound on the non-negative side, so the pieces cut there never
 * start or end with a negative total width.
 */
function findZeroCrossing(
	signedTotalAt: (t: number) => number,
	startT: number,
	endT: number,
): number {
	let negativeT = signedTotalAt(startT) < 0 ? startT : endT;
	let nonNegativeT = negativeT === startT ? endT : startT;
	for (let i = 0; i < ZERO_CROSSING_ITERATIONS; i++) {
		const middleT = (negativeT + nonNegativeT) / 2;
		if (signedTotalAt(middleT) < 0) negativeT = middleT;
		else nonNegativeT = middleT;
	}
	return nonNegativeT;
}

/**
 * Keep the points a straight line between the kept neighbours cannot
 * reproduce within SIMPLIFY_TOLERANCE. The ends always stay, and so do the
 * points at `pinnedTs`.
 */
function simplifyStrokeWidths(
	widths: StrokeWidthPoint[],
	pinnedTs: ReadonlySet<number>,
): StrokeWidthPoint[] {
	if (widths.length <= 2) return widths;

	const lastIndex = widths.length - 1;
	const keep = new Uint8Array(widths.length);
	const spans: Array<[number, number]> = [];
	let spanStart = 0;
	for (let index = 0; index <= lastIndex; index++) {
		if (index !== 0 && index !== lastIndex && !pinnedTs.has(widths[index].t)) {
			continue;
		}
		keep[index] = 1;
		if (index > spanStart) spans.push([spanStart, index]);
		spanStart = index;
	}
	while (spans.length > 0) {
		const [from, to] = spans.pop()!;
		const start = widths[from];
		const end = widths[to];
		let worst = -1;
		let worstError = SIMPLIFY_TOLERANCE;
		for (let i = from + 1; i < to; i++) {
			const frac = (widths[i].t - start.t) / (end.t - start.t);
			const error = Math.max(
				Math.abs(
					widths[i].side1 - (start.side1 + (end.side1 - start.side1) * frac),
				),
				Math.abs(
					widths[i].side2 - (start.side2 + (end.side2 - start.side2) * frac),
				),
			);
			if (error > worstError) {
				worstError = error;
				worst = i;
			}
		}
		if (worst >= 0) {
			keep[worst] = 1;
			spans.push([from, worst], [worst, to]);
		}
	}

	return widths.filter((_, index) => keep[index] === 1);
}

/** Extract brush half-size from a path's stroke appearance filter. */
function getBrushHalfSize(path: Path): number {
	const strokeFilter = getTopStroke(path.filters);
	const size =
		readStoredBrushSize(strokeFilter?.paramData.params.brushSettings) ?? 2;
	return size / 2;
}

function flattenPathToPolyline(path: Path): PathPolylinePoint[] {
	const points: PathPolylinePoint[] = [];
	let prevX = 0;
	let prevY = 0;

	for (const seg of path.segments) {
		const sx = seg.start ? seg.start.x : prevX;
		const sy = seg.start ? seg.start.y : prevY;
		if (points.length === 0 || seg.start) {
			points.push({ x: sx, y: sy, startsSubpath: true });
		}

		// Sample cubic bezier
		const c1x = sx + seg.cp1.x;
		const c1y = sy + seg.cp1.y;
		const c2x = seg.end.x + seg.cp2.x;
		const c2y = seg.end.y + seg.cp2.y;
		const ex = seg.end.x;
		const ey = seg.end.y;

		const steps = 10;
		for (let i = 1; i <= steps; i++) {
			const t = i / steps;
			const t1 = 1 - t;
			const x =
				t1 * t1 * t1 * sx +
				3 * t1 * t1 * t * c1x +
				3 * t1 * t * t * c2x +
				t * t * t * ex;
			const y =
				t1 * t1 * t1 * sy +
				3 * t1 * t1 * t * c1y +
				3 * t1 * t * t * c2y +
				t * t * t * ey;
			points.push({ x, y, startsSubpath: false });
		}

		prevX = ex;
		prevY = ey;
	}

	return points;
}

/**
 * Resolve full world transform (ancestor chain + own transform).
 * Returns composed transform for converting between world and local space.
 */
function resolveComposedTransform(
	context: ToolContext,
	elementId: string,
	element: { transform: ElementTransform },
): ElementTransform {
	const ancestorT = context.getAncestorTransform(elementId);
	return ancestorT
		? composeTransforms(ancestorT, element.transform)
		: element.transform;
}

/**
 * Convert world-space points to element's local space using full transform chain.
 * Returns the original points if composedT is identity (no allocation).
 */
function worldToLocalFull(
	points: Point[],
	composedT: ElementTransform,
): Point[] {
	if (isIdentityTransform(composedT)) return points;
	return points.map((p) => inverseTransform(p.x, p.y, composedT));
}
