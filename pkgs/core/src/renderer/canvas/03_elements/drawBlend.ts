import { localAppearances } from "../../../document/appearancePresets";
import {
	type FilterCapabilities,
	type FilterCapabilityLookup,
	isElementRenderReplaced,
	isGeometryFilter,
} from "../../../document/elementGeometry/filterCapabilities";
import { applyPreFilters } from "../../../document/elementGeometry/preFilters";
import {
	type AnyArtObject,
	type BlendObject,
	type DocumentResource,
	type Filter,
	getTransform,
	isFilterEnabled,
	type Path,
} from "../../../schema";
import {
	computeBlendIntermediates,
	resolveBlendSourcePath,
	resolveBlendSpinePath,
} from "../../../utils/geometry/generate/blendInterpolation";
import { toWorldPathWithGradients } from "../../../utils/geometry/reshape/resize";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import { buildBlendIntermediatesKey } from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type { StripCacheVariant } from "../01_caches/StripCache";
import type { TransformTable } from "../01_caches/TransformTable";
import type { BrushRenderer } from "../02_primitives/brush/BrushRenderer";
import type { StripRenderer } from "../02_primitives/strips/StripRenderer";
import { drawPath } from "./drawPath";
import type { PaintResources } from "./paintBindGroup";

interface HoistableFilterCapabilities extends FilterCapabilities {
	getRenderConfigure?(filter: Filter): { needsBackdrop?: boolean };
}

const NO_PATHS: readonly Path[] = [];

/**
 * Draw the key shapes of a blend and the shapes between them.
 *
 * Returns `true` when a brush texture that they need is still loading.
 */
export function drawBlend(
	device: GPUDevice,
	paintResources: PaintResources,
	filterCapabilities: FilterCapabilityLookup,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	resources: Readonly<Record<string, DocumentResource>>,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	pass: RenderPass,
	blend: BlendObject,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	cacheVariant: StripCacheVariant = "normal",
): boolean {
	const blendAlpha = alphaMultiplier * blend.opacity;
	let hasPendingAsyncResources = false;
	for (const path of resolveBlendDrawPaths(
		blend,
		elementsMap,
		docCaches,
		filterCapabilities,
	)) {
		const isPending = drawPath(
			device,
			paintResources,
			filterCapabilities,
			arena,
			stripRenderer,
			brushRenderer,
			docCaches,
			canvasTargetCaches,
			transforms,
			resources,
			pass,
			path,
			transformIndex,
			maskBindGroup,
			blendAlpha,
			false,
			cacheVariant,
		);
		hasPendingAsyncResources ||= isPending;
	}
	return hasPendingAsyncResources;
}

/**
 * The paths that a blend is drawn as, in paint order. They lie in the blend's
 * local space, so all of them are drawn with the blend's transform slot.
 *
 * The same path objects come back until the blend or an element that it reads
 * is replaced, which keeps the caches that `drawPath` holds per path object.
 */
export function resolveBlendDrawPaths(
	blend: BlendObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	docCaches: Pick<DocumentCaches, "blendMemo" | "blendDraws">,
	filterCapabilities: FilterCapabilityLookup,
): readonly Path[] {
	const retained = docCaches.blendDraws.get(blend);
	if (
		retained?.filterCapabilities === filterCapabilities &&
		areLookupsCurrent(retained.lookups, elementsMap)
	) {
		return retained.paths;
	}

	const lookups = new Map<string, AnyArtObject | undefined>();
	const lookUp = (id: string) => {
		const element = elementsMap.get(id);
		lookups.set(id, element);
		return element;
	};
	const paths = computeBlendDrawPaths(
		blend,
		lookUp,
		docCaches,
		filterCapabilities,
	);
	docCaches.blendDraws.set(blend, {
		lookups,
		filterCapabilities,
		paths,
	});
	return paths;
}

/**
 * Return `blend` with the appearances of a key that replace the element's own
 * drawing, such as an extrusion, so that every shape of the blend is drawn
 * through them. Returns `blend` itself when no key has one, or when the blend
 * already has one of its own.
 *
 * The first key that has such an appearance is used. A key whose appearance
 * reads the backdrop goes before it: the copied appearances also decide how
 * the whole blend is composited, and glass needs the backdrop.
 */
export function hoistBlendKeyAppearances(
	blend: BlendObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: FilterCapabilityLookup,
): BlendObject {
	if (isElementRenderReplaced(blend, filterCapabilities)) return blend;

	let hoisted: Filter[] | null = null;
	for (const keyId of blend.objectIds) {
		const replacing = localAppearances(elementsMap.get(keyId)?.filters).filter(
			(filter) =>
				isFilterEnabled(filter) &&
				filterCapabilities
					.getHandler(filter.processor)
					?.replacesElementRender?.(filter),
		);
		if (replacing.length === 0) continue;
		if (
			replacing.some((filter) =>
				readsBackdrop(filter, filterCapabilities.getHandler(filter.processor)),
			)
		) {
			hoisted = replacing;
			break;
		}
		hoisted ??= replacing;
	}
	if (!hoisted) return blend;
	return {
		...blend,
		filters: [...localAppearances(blend.filters), ...hoisted],
	};
}

// Helpers

function computeBlendDrawPaths(
	blend: BlendObject,
	lookUp: (id: string) => AnyArtObject | undefined,
	docCaches: Pick<DocumentCaches, "blendMemo">,
	filterCapabilities: FilterCapabilityLookup,
): readonly Path[] {
	if (blend.objectIds.length < 2) return NO_PATHS;

	const keys: Path[] = [];
	for (const id of blend.objectIds) {
		const element = lookUp(id);
		const key = element && resolveBlendSourcePath(element, lookUp);
		if (!key) continue;
		// The transform of a key goes into its points, because everything is
		// drawn with the blend's own transform slot.
		keys.push(
			toWorldPathWithGradients(bakeGeometryFilters(key, filterCapabilities)),
		);
	}
	if (keys.length < 2) return NO_PATHS;

	const spine = resolveBlendSpinePath(blend, lookUp);
	const intermediates = docCaches.blendMemo.getOrCompute(
		buildBlendIntermediatesKey(blend.id),
		computeBlendFingerprint(blend, keys, spine),
		() => computeBlendIntermediates(blend, keys, spine),
	);
	// A key drawn here has other geometry than the element it comes from, so it
	// gets an id of its own and never shares cache entries with that element.
	const drawnKeys = keys.map((key, i) => ({
		...key,
		id: `${blend.id}::src${i}`,
	}));

	const paths: Path[] = [];
	for (const i of orderKeyIndices(blend, drawnKeys.length)) {
		paths.push(drawnKeys[i], ...(intermediates[i] ?? []));
	}
	return paths;
}

function areLookupsCurrent(
	lookups: ReadonlyMap<string, AnyArtObject | undefined>,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): boolean {
	for (const [id, element] of lookups) {
		if (elementsMap.get(id) !== element) return false;
	}
	return true;
}

/**
 * The paint order of the keys. Each key is painted together with the shapes
 * that follow it. Keys that `renderOrder` misses are painted last.
 */
function orderKeyIndices(
	blend: BlendObject,
	keyCount: number,
): ReadonlySet<number> {
	const order = new Set<number>();
	const indexById = new Map(blend.objectIds.map((id, i) => [id, i]));
	for (const id of blend.renderOrder ?? blend.objectIds) {
		const index = indexById.get(id);
		if (index !== undefined && index < keyCount) order.add(index);
	}
	for (let i = 0; i < keyCount; i++) order.add(i);
	return order;
}

/**
 * Move the geometry filters of a key into its segments, so that the blend
 * interpolates the deformed shape and no later step applies them again.
 */
function bakeGeometryFilters(
	path: Path,
	filterCapabilities: FilterCapabilityLookup,
): Path {
	const filters = localAppearances(path.filters);
	if (!filters.some((filter) => isGeometryFilter(filter, filterCapabilities))) {
		return path;
	}
	return {
		...path,
		segments: applyPreFilters(path.segments, filters, filterCapabilities),
		filters: filters.filter(
			(filter) => !isGeometryFilter(filter, filterCapabilities),
		),
	};
}

function computeBlendFingerprint(
	blend: BlendObject,
	keys: readonly Path[],
	spine: Path | null,
): string {
	return JSON.stringify({
		objectIds: blend.objectIds,
		spacing: blend.spacing,
		placementEasing: blend.placementEasing,
		appearanceEasing: blend.appearanceEasing,
		spineSourceId: blend.spineSourceId,
		tiltToSpine: blend.tiltToSpine,
		spine: spine
			? { transform: getTransform(spine), segments: spine.segments }
			: null,
		keys: keys.map((key) => ({
			id: key.id,
			filters: key.filters,
			transform: getTransform(key),
			segments: key.segments,
			opacity: key.opacity,
		})),
	});
}

function readsBackdrop(
	filter: Filter,
	handler: HoistableFilterCapabilities | undefined,
): boolean {
	if (
		filter.applyToBackdrop &&
		handler?.postProcess &&
		!handler.replacesElementRender?.(filter)
	) {
		return true;
	}
	return handler?.getRenderConfigure?.(filter).needsBackdrop === true;
}
