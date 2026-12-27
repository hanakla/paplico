import { localAppearances } from "../../../document/appearancePresets";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import { sumExpansionMargins } from "../../../document/elementGeometry/filterCapabilities";
import {
	createDefaultColor,
	createIdentityTransform,
} from "../../../document/factory";
import {
	type AnyArtObject,
	type BlendObject,
	type BoundingBox,
	type CubicBezierSegment,
	colorToRawRGBA,
	type ElementTransform,
	type Filter,
	type Group,
	getTransform,
	isFilterEnabled,
	isIdentityTransform,
	type Path,
	type Solid3DBaseParams,
	type Vec3,
} from "../../../schema";
import {
	brandWorldBBox,
	unionBounds,
	type WorldBBox,
} from "../../../utils/geometry/primitives/box";
import { scaledDistanceRange } from "../../../utils/geometry/primitives/strokeRange";
import {
	applyTransformToPoint,
	composeAncestorTransform,
} from "../../../utils/geometry/space/coordinates";
import {
	type Mat4,
	mat4Multiply,
	mat4Orthographic,
	mat4PerspectiveDistanceFromFov,
	mat4RotationX,
	mat4RotationY,
	mat4RotationZ,
	mat4SimplePerspective,
	mat4TransformPoint,
	mat4Translation,
} from "../../../utils/geometry/space/mat4";
import {
	isSolid3DProcessor,
	SOLID_MESH_BUILDERS,
	type SolidMeshBuilder,
} from "../../geometry/solidMesh";
import {
	buildSolidOutline,
	collectBlendExtrudeInstances,
	resolveFillAppearance,
	resolveFillBaseColor,
	resolveStrokeBaseColor,
	type SolidOutline,
	type SolidTextOutline,
} from "../../geometry/solidOutline";
import { type BlitQuad, computeQuadBounds } from "../00_gpu/RenderSurface";
import {
	type AppearanceCache,
	instanceAppearanceUid,
} from "../01_caches/AppearanceCache";
import {
	buildExtrudeBakeKey,
	buildExtrudeMeshKey,
	computeElementPaintHash,
	type ElementPaintHashLookups,
} from "../01_caches/cacheKeys";
import {
	getOrBuildSolidMesh,
	getSolidMeshSettings,
	hasCurrentBake,
	type SolidMeshBake,
	type SolidMeshEntry,
	type SolidPattern,
	type SolidProjection,
} from "../02_primitives/bakeSolidMesh";
import {
	type FilterRenderer,
	resolveRenderConfigure,
} from "../02_primitives/FilterRenderer";

/** Looks up the handlers of every filter, the 3D solids included. */
export type SolidFilterLookup = Pick<FilterRenderer, "getHandler">;

/** Resolved values that the solids of a scene are built from. */
export interface SolidResources {
	/** Elements of the plan, whose blends carry the solid filters of their keys. */
	readonly elementsMap: ReadonlyMap<string, AnyArtObject>;
	readonly parentGroupMap: ReadonlyMap<string, string>;
	readonly compoundPaths: CompoundPathCache;
	readonly filterCapabilities: SolidFilterLookup;
	/** Cached glyph outlines by text id. Pass the cached objects themselves. */
	readonly textOutlines: ReadonlyMap<string, SolidTextOutline>;
	/** Tiles of the defs that `collectSolidPatternDefIds` returns. */
	readonly patterns: ReadonlyMap<string, SolidPattern>;
	readonly paintHashLookups: ElementPaintHashLookups;
	/** Texels per world unit of the bakes. */
	readonly rasterScale: number;
}

/** The flat look of a solid's surface, to be drawn into a texture. */
export interface SolidAlbedoSource {
	/** Stand-in for the solid's element. A path is already in the space of the
	 *  mesh, so it is drawn without any element or ancestor transform. */
	readonly element: Path | Group | BlendObject;
	/** Region that the texture has to cover, in the space of the mesh. Its uv spans
	 *  the same box. */
	readonly worldBounds: WorldBBox;
	/** Elements to draw in place of the document's own, by id. */
	readonly elementOverrides: ReadonlyMap<string, AnyArtObject>;
}

/** A solid whose mesh exists and whose projection is known. */
export interface PlannedSolid extends SolidMeshBake {
	readonly app: Filter;
	/** Null when the textures of the mesh are up to date, or a plain color is
	 *  enough. */
	readonly albedo: SolidAlbedoSource | null;
}

/** The solids of one element and one 3D filter, in paint order. */
export interface SolidPlan {
	readonly element: AnyArtObject;
	readonly filter: Filter;
	/** Glass is composed over the picture beneath it, with the functions
	 *  of `bakeSolid3D.ts` that take a backdrop. Other solids become layers of
	 *  `createSolidLayers`. */
	readonly isGlass: boolean;
	readonly solids: readonly PlannedSolid[];
	/** Texts that add nothing yet, because their outline is not resolved. */
	readonly pendingTextIds: ReadonlySet<string>;
	/** World bounds of the projected solids, or null without any solid. */
	readonly bounds: BoundingBox | null;
	/** Filters after the glass that build a layer beneath it from its shape. */
	readonly underlayFilters: readonly Filter[];
	/** Filters after the glass that process its composed picture. */
	readonly chainedFilters: readonly Filter[];
	readonly rasterScale: number;
}

/** One solid before its mesh is built. */
interface SolidShape {
	readonly app: Filter;
	readonly element: AnyArtObject;
	readonly outline: SolidOutline;
}

/** Longest allowed offscreen side in pixels. */
const MAX_TEXTURE_SIDE = 4096;
/** Padding around the projected bounds (AA fringe). */
const BOUNDS_PADDING = 1;
const NO_ELEMENT_OVERRIDES: ReadonlyMap<string, AnyArtObject> = new Map();

/**
 * The 3D filters of an element to plan, in stack order. All glass filters of one
 * processor and opacity share the plan of the first one, because their solids
 * refract together.
 */
export function listSolidFilters(
	filterLookup: SolidFilterLookup,
	element: AnyArtObject,
): Filter[] {
	const plannedGlass: Filter[] = [];
	return localAppearances(element.filters).filter((filter) => {
		if (!drawsSolid(filter)) return false;
		if (!isGlassFilter(filterLookup, filter)) return true;
		if (plannedGlass.some((other) => sharesGlassPlan(filter, other)))
			return false;
		plannedGlass.push(filter);
		return true;
	});
}

/** Pattern defs that the materials of an element's solids sample. */
export function collectSolidPatternDefIds(
	element: AnyArtObject,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
): Set<string> {
	const painted = [
		element,
		...(element.type === "blend"
			? element.objectIds.map((id) => elementsMap.get(id))
			: []),
	];
	const defIds = new Set<string>();
	for (const filter of painted.flatMap((item) =>
		localAppearances(item?.filters),
	)) {
		if (!drawsSolid(filter)) continue;
		const defId = (filter.paramData.params as Solid3DBaseParams).material
			.pattern?.defId;
		if (defId) defIds.add(defId);
	}
	return defIds;
}

/**
 * Plan the solids of `filter`, one of `listSolidFilters`. Meshes are built or
 * reused, and no commands are recorded. Bake the plan in the same recording.
 */
export function planSolids(
	device: GPUDevice,
	cache: AppearanceCache,
	element: AnyArtObject,
	filter: Filter,
	resources: SolidResources,
): SolidPlan {
	const { rasterScale, filterCapabilities } = resources;
	const filters = localAppearances(element.filters);
	const isGlass = isGlassFilter(filterCapabilities, filter);
	const downstream = isGlass
		? splitFiltersAfterGlass(filters, filter.processor, filterCapabilities)
		: null;
	const outputMargin = isGlass
		? 0
		: computeDownstreamExpansion(filters, filter.uid, filterCapabilities);

	const { shapes, pendingTextIds } = collectSolidShapes(
		cache,
		element,
		filter,
		resources,
	);
	const solids = shapes.flatMap(
		(shape) =>
			planSolid(
				device,
				cache,
				element.id,
				shape,
				isGlass,
				outputMargin,
				resources,
			) ?? [],
	);
	return {
		element,
		filter,
		isGlass,
		solids,
		pendingTextIds,
		bounds: unionBounds(
			solids.map(({ projection, quad }) => ({
				bounds: getSolidWorldBounds({ bounds: projection.bounds, quad }),
			})),
		),
		underlayFilters: downstream?.underlay ?? [],
		chainedFilters: downstream?.chained ?? [],
		rasterScale,
	};
}

/** World bounds of a projected solid with the transform of its element. */
export function getSolidWorldBounds({
	bounds,
	quad,
}: {
	readonly bounds: BoundingBox;
	readonly quad?: BlitQuad;
}): BoundingBox {
	return quad ? computeQuadBounds(quad) : bounds;
}

/**
 * The filters stacked after the first enabled glass appearance of `processor`,
 * split by how they can be evaluated. Those that process no picture, or that read
 * the backdrop, are in neither part.
 *
 * `underlay` holds AT MOST the FIRST filter, and only when it can build itself
 * from the solid's coverage alone (drop shadow). Every later one of the rest stays in
 * `chained`, because the chain is sequential: a second drop shadow is cast by
 * the alpha of "solid over the first shadow", not by the solid again. By the
 * time `chained` runs, the first shadow is already composited into the glass
 * texture it reads, so that stacking still holds.
 */
export function splitFiltersAfterGlass(
	filters: readonly Filter[],
	processor: string,
	filterLookup: SolidFilterLookup,
): { underlay: Filter[]; chained: Filter[] } {
	const glassIndex = filters.findIndex(
		(filter) =>
			filter.processor === processor &&
			isFilterEnabled(filter) &&
			isGlassFilter(filterLookup, filter),
	);
	if (glassIndex < 0) return { underlay: [], chained: [] };

	const downstream = filters.slice(glassIndex + 1).filter((filter) => {
		if (!isFilterEnabled(filter)) return false;
		const handler = filterLookup.getHandler(filter.processor);
		return (
			!!handler?.postProcess &&
			!resolveRenderConfigure(handler, filter).needsBackdrop
		);
	});
	const leadsWithUnderlay =
		downstream.length > 0 &&
		!!filterLookup.getHandler(downstream[0].processor)?.postProcessUnderlay;
	return {
		underlay: leadsWithUnderlay ? downstream.slice(0, 1) : [],
		chained: leadsWithUnderlay ? downstream.slice(1) : downstream,
	};
}

/** Margin that the raster filters after `filterUid` add together. */
function computeDownstreamExpansion(
	filters: readonly Filter[],
	filterUid: string,
	filterLookup: SolidFilterLookup,
): number {
	const filterIndex = filters.findIndex(({ uid }) => uid === filterUid);
	if (filterIndex < 0) return 0;

	const downstream = filters
		.slice(filterIndex + 1)
		.filter(({ processor }) => filterLookup.getHandler(processor)?.postProcess);
	return sumExpansionMargins(downstream, "raster", filterLookup);
}

function collectSolidShapes(
	cache: AppearanceCache,
	element: AnyArtObject,
	filter: Filter,
	{
		elementsMap,
		parentGroupMap,
		textOutlines,
		compoundPaths,
		filterCapabilities,
	}: SolidResources,
): { shapes: SolidShape[]; pendingTextIds: ReadonlySet<string> } {
	if (element.type === "blend") {
		const shapes = collectBlendInstanceShapes(
			cache,
			element,
			filter,
			elementsMap,
			filterCapabilities,
		);
		// Glass without any instance falls back to one solid of the whole blend.
		if (shapes.length > 0 || !isGlassFilter(filterCapabilities, filter)) {
			return { shapes, pendingTextIds: new Set() };
		}
	}

	const { outline, pendingTextIds } = buildSolidOutline(
		element,
		elementsMap,
		parentGroupMap,
		compoundPaths,
		textOutlines,
		filterCapabilities,
	);
	if (!outline) return { shapes: [], pendingTextIds };
	const apps = isGlassFilter(filterCapabilities, filter)
		? localAppearances(element.filters).filter(
				(candidate) =>
					sharesGlassPlan(candidate, filter) &&
					isFilterEnabled(candidate) &&
					isGlassFilter(filterCapabilities, candidate),
			)
		: [filter];
	return {
		shapes: apps.map((app) => ({ app, element, outline })),
		pendingTextIds,
	};
}

/** One solid per key and per interpolated step, each with its own params. */
function collectBlendInstanceShapes(
	cache: AppearanceCache,
	blend: BlendObject,
	filter: Filter,
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterCapabilities: SolidFilterLookup,
): SolidShape[] {
	const instances = collectBlendExtrudeInstances(
		blend,
		elementsMap,
		filterCapabilities,
		filter.processor,
	);
	const uids = instances.map((_, index) =>
		instanceAppearanceUid(filter.uid, index),
	);
	// Nothing asks again for the bakes of the steps that a blend lost.
	cache.keepOnly(blend.id, `instances::${filter.uid}`, new Set(uids));

	return instances.map((instance, index) => {
		const path: Path = {
			type: "path",
			id: `${blend.id}:instance-${index}`,
			opacity: 1,
			blendMode: "normal",
			transform: createIdentityTransform(),
			segments: instance.flatSegments,
			filters: instance.filters,
		};
		return {
			app: {
				...filter,
				uid: uids[index],
				paramData: { ...filter.paramData, params: instance.params },
			},
			element: path,
			outline: {
				segments: instance.segments,
				flatSegments: instance.flatSegments,
				worldSpace: true,
			},
		};
	});
}

/** Build or reuse the mesh of one solid and project it. Null when the outline,
 *  the params or the projection leave nothing to draw. */
function planSolid(
	device: GPUDevice,
	cache: AppearanceCache,
	ownerId: string,
	{ app, element, outline }: SolidShape,
	needsNormal: boolean,
	outputMargin: number,
	resources: SolidResources,
): PlannedSolid | null {
	if (!isSolid3DProcessor(app.processor)) return null;
	const { elementsMap, parentGroupMap, patterns, rasterScale } = resources;
	const meshBuilder: SolidMeshBuilder = SOLID_MESH_BUILDERS[app.processor];
	const params = app.paramData.params as Solid3DBaseParams;
	if (!meshBuilder.isEnabled(params)) return null;

	const settings = getSolidMeshSettings(meshBuilder, params, rasterScale);
	const mesh = getOrBuildSolidMesh(
		device,
		cache,
		ownerId,
		app.uid,
		buildExtrudeMeshKey(ownerId, app.uid, {
			segments: outline.segments,
			...settings,
		}),
		meshBuilder,
		outline.segments,
		params,
		settings,
	);
	if (!mesh) return null;
	const projection = projectSolid(
		mesh.bounds3d,
		params,
		rasterScale,
		outputMargin,
	);
	if (!projection) return null;

	const { material } = params;
	const pattern =
		(material.pattern?.defId && patterns.get(material.pattern.defId)) || null;
	const bakeKey = buildExtrudeBakeKey(ownerId, app.uid, {
		solidParams: params,
		dpiScale: rasterScale,
		patternRevision: pattern?.revision,
		outputMargin,
		paintHash: computeElementPaintHash(
			element,
			elementsMap,
			resources.paintHashLookups,
		),
	});
	const filters = localAppearances(element.filters);
	return {
		app,
		mesh,
		projection,
		quad: outline.worldSpace
			? undefined
			: placeProjectedBounds(
					projection.bounds,
					composeAncestorTransform(element, elementsMap, parentGroupMap),
				),
		material,
		baseColor: colorToRawRGBA(
			resolveFillBaseColor(filters) ??
				resolveStrokeBaseColor(filters) ??
				createDefaultColor(),
		),
		pattern,
		bakeKey,
		needsNormal,
		albedo: hasCurrentBake(mesh, bakeKey, needsNormal)
			? null
			: buildAlbedoSource(
					element,
					app.uid,
					outline.flatSegments,
					mesh.bounds2d,
					elementsMap,
					resources.filterCapabilities,
				),
	};
}

/**
 * The flat look to bake as a solid's surface, or null when the base color
 * already is that look. `bounds2d` is the exact box the mesh UVs span, and
 * the texture covers that same box, so the mesh samples it directly.
 */
function buildAlbedoSource(
	element: AnyArtObject,
	appearanceUid: string,
	flatSegments: CubicBezierSegment[],
	bounds2d: SolidMeshEntry["bounds2d"],
	elementsMap: ReadonlyMap<string, AnyArtObject>,
	filterLookup: SolidFilterLookup,
): SolidAlbedoSource | null {
	const width = bounds2d.maxX - bounds2d.minX;
	const height = bounds2d.maxY - bounds2d.minY;
	if (!(width > 0 && height > 0)) return null;
	const worldBounds = brandWorldBBox({
		minX: bounds2d.minX,
		minY: bounds2d.minY,
		maxX: bounds2d.maxX,
		maxY: bounds2d.maxY,
		width,
		height,
	});
	const appearances = localAppearances(element.filters);

	switch (element.type) {
		case "group": {
			// The group without the 3D solid filter draws its plain flat look. Its
			// children keep their own world transforms, matching the world-space
			// mesh and bounds. A group with its own appearances (path-union/offset
			// pre-filters, fill/stroke) keeps them so its combined painted surface
			// matches the outline; a plain group stays filterless.
			const flatApps = appearances.filter(
				(f) => !replacesElementRender(f, filterLookup),
			);
			return {
				element: {
					type: "group",
					id: element.id,
					opacity: 1,
					blendMode: "normal",
					transform: getTransform(element),
					childIds: element.childIds,
					clipPathId: element.clipPathId,
					...(flatApps.length > 0 && { filters: flatApps }),
				},
				worldBounds,
				elementOverrides: NO_ELEMENT_OVERRIDES,
			};
		}
		case "path":
		case "text":
		case "compound-path": {
			// flatSegments is the fill outline in the space worldBounds spans:
			//   - path: its own flat geometry;
			//   - text: the glyphs' fill shapes offset into the element's local
			//     frame (buildTextGlyphOutline), as glyph paths carry no paint;
			//   - compound-path: the sources' boolean-combined outline in world.
			// A plain solid fill needs no texture, as the base color is that fill.
			const flatApps = appearances.filter(
				(f) =>
					(f.processor === "fill" || f.processor === "stroke") &&
					f.enabled !== false,
			);
			const fillApp = resolveFillAppearance(appearances);
			const needsBake =
				flatApps.some((f) => f.processor === "stroke") ||
				(fillApp !== null && fillApp.paramData.params.fill?.type !== "solid");
			if (!needsBake) return null;
			return {
				element: {
					type: "path",
					id: `${element.id}:extrude-fill:${appearanceUid}`,
					opacity: 1,
					blendMode: "normal",
					segments: flatSegments,
					filters: flatApps,
					transform: createIdentityTransform(),
					...(element.type === "path" && {
						strokeWidths: element.strokeWidths,
						strokeWidthsBaked: element.strokeWidthsBaked,
						strokeErasure: element.strokeErasure,
						...scaledDistanceRange(element, flatSegments),
					}),
				},
				worldBounds,
				elementOverrides: NO_ELEMENT_OVERRIDES,
			};
		}
		case "blend": {
			// A blend's colors live on its interpolated keys, so there is no
			// single fill to sample. Its flat look is the surface; without it the
			// mesh would fall back to the default (black) base color. The keys lose
			// their 3D appearances too, or they would be suppressed as
			// render-replaced instead of drawing their flat fill.
			const elementOverrides = new Map<string, AnyArtObject>();
			for (const keyId of element.objectIds) {
				const key = elementsMap.get(keyId);
				if (!key) continue;
				const keyFilters = localAppearances(key.filters);
				const flatFilters = keyFilters.filter(
					(f) => !replacesElementRender(f, filterLookup),
				);
				if (flatFilters.length === keyFilters.length) continue;
				elementOverrides.set(keyId, { ...key, filters: flatFilters });
			}
			return {
				element: {
					...element,
					id: `${element.id}:extrude-fill:${appearanceUid}`,
					filters: appearances.filter(
						(f) => !replacesElementRender(f, filterLookup),
					),
				},
				worldBounds,
				elementOverrides,
			};
		}
		default:
			return null;
	}
}

/** Whether the filter draws the element itself. The flat look leaves such
 *  filters out, enabled or not, or the bake would never end. */
function replacesElementRender(
	filter: Filter,
	filterLookup: SolidFilterLookup,
): boolean {
	return !!filterLookup
		.getHandler(filter.processor)
		?.replacesElementRender?.(filter);
}

/**
 * Project a solid's 3D box and size the texture that it is rendered into. The
 * true 3D extent decides the rotation/perspective center and the projected
 * bounds. For an extrusion this box equals the profile x [-depth, 0]; a
 * revolved solid grows past the profile in X and Z. The XY center is also the
 * mesh's rebase origin (see `SolidMeshBuilder.buildMesh`). Null when the box projects
 * through the projection plane.
 */
function projectSolid(
	bounds3d: SolidMeshEntry["bounds3d"],
	params: Solid3DBaseParams,
	rasterScale: number,
	outputMargin: number,
): SolidProjection | null {
	const [rxDeg, ryDeg, rzDeg] = params.rotationDeg;
	const rx = (rxDeg * Math.PI) / 180;
	const ry = (ryDeg * Math.PI) / 180;
	const rz = (rzDeg * Math.PI) / 180;
	const centerX = (bounds3d.minX + bounds3d.maxX) / 2;
	const centerY = (bounds3d.minY + bounds3d.maxY) / 2;
	const centerZ = (bounds3d.minZ + bounds3d.maxZ) / 2;
	const corners = boxCorners3d(bounds3d);

	// Model: rotate (Z·Y·X) around the solid's 3D center, so rotation never
	// orbits the solid.
	const rotation = mat4Multiply(
		mat4RotationZ(rz),
		mat4Multiply(mat4RotationY(ry), mat4RotationX(rx)),
	);
	const model = mat4Multiply(
		mat4Translation(centerX, centerY, centerZ),
		mat4Multiply(rotation, mat4Translation(-centerX, -centerY, -centerZ)),
	);
	const halfDiagonal =
		Math.hypot(bounds3d.maxX - bounds3d.minX, bounds3d.maxY - bounds3d.minY) /
		2;
	const perspectiveDistance =
		params.perspective > 0 && halfDiagonal > 1e-9
			? ensureExtrudePerspectiveDistance(
					corners,
					model,
					mat4PerspectiveDistanceFromFov(params.perspective, halfDiagonal),
					halfDiagonal,
				)
			: 0;
	const projected =
		perspectiveDistance > 0
			? mat4Multiply(
					mat4SimplePerspective(perspectiveDistance, centerX, centerY),
					model,
				)
			: model;

	// True projected bounds: the rotated (and perspective-divided) corners
	// of the outline box decide the offscreen size.
	let pMinX = Infinity;
	let pMinY = Infinity;
	let pMinZ = Infinity;
	let pMaxX = -Infinity;
	let pMaxY = -Infinity;
	let pMaxZ = -Infinity;
	for (const corner of corners) {
		const [x, y, z] = mat4TransformPoint(projected, corner);
		pMinX = Math.min(pMinX, x);
		pMinY = Math.min(pMinY, y);
		pMinZ = Math.min(pMinZ, z);
		pMaxX = Math.max(pMaxX, x);
		pMaxY = Math.max(pMaxY, y);
		pMaxZ = Math.max(pMaxZ, z);
	}
	// Free rotation + perspective can push geometry through the projection
	// plane (w → 0); skip the appearance instead of feeding NaN/Infinity
	// into texture allocation.
	if (
		!Number.isFinite(pMinX) ||
		!Number.isFinite(pMinY) ||
		!Number.isFinite(pMaxX) ||
		!Number.isFinite(pMaxY) ||
		!Number.isFinite(pMinZ) ||
		!Number.isFinite(pMaxZ)
	) {
		return null;
	}
	const outputPadding = BOUNDS_PADDING + outputMargin;
	pMinX -= outputPadding;
	pMinY -= outputPadding;
	pMaxX += outputPadding;
	pMaxY += outputPadding;

	const width = Math.min(
		Math.max(Math.ceil((pMaxX - pMinX) * rasterScale), 1),
		MAX_TEXTURE_SIDE,
	);
	const height = Math.min(
		Math.max(Math.ceil((pMaxY - pMinY) * rasterScale), 1),
		MAX_TEXTURE_SIDE,
	);

	const mvp = mat4Multiply(
		mat4Multiply(
			mat4Orthographic(pMinX, pMaxX, pMinY, pMaxY, pMaxZ + 1, pMinZ - 1),
			projected,
		),
		// extrudeMesh rebases stored positions to the outline center for fp32
		// depth precision; translate them back to world before the projection
		// so the rendered result is unchanged.
		mat4Translation(centerX, centerY, 0),
	);

	return {
		model,
		mvp,
		bounds: {
			minX: pMinX,
			minY: pMinY,
			maxX: pMaxX,
			maxY: pMaxY,
			width: pMaxX - pMinX,
			height: pMaxY - pMinY,
		},
		width,
		height,
	};
}

/** World corners of the projected bounds, or undefined without a transform. */
function placeProjectedBounds(
	{ minX, minY, maxX, maxY }: BoundingBox,
	transform: ElementTransform,
): BlitQuad | undefined {
	if (isIdentityTransform(transform)) return undefined;
	return [
		applyTransformToPoint(minX, maxY, transform),
		applyTransformToPoint(maxX, maxY, transform),
		applyTransformToPoint(maxX, minY, transform),
		applyTransformToPoint(minX, minY, transform),
	];
}

/** The 8 corners of a solid's 3D bounding box. */
function boxCorners3d(bounds: {
	minX: number;
	minY: number;
	minZ: number;
	maxX: number;
	maxY: number;
	maxZ: number;
}): Vec3[] {
	const corners: Vec3[] = [];
	for (const x of [bounds.minX, bounds.maxX]) {
		for (const y of [bounds.minY, bounds.maxY]) {
			for (const z of [bounds.minZ, bounds.maxZ]) {
				corners.push([x, y, z]);
			}
		}
	}
	return corners;
}

function ensureExtrudePerspectiveDistance(
	corners: Vec3[],
	model: Mat4,
	distance: number,
	halfDiagonal: number,
): number {
	let maxZ = -Infinity;
	for (const corner of corners) {
		maxZ = Math.max(maxZ, mat4TransformPoint(model, corner)[2]);
	}
	const nearPlaneMargin = Math.max(halfDiagonal * 0.05, 1e-3);
	return Math.max(distance, maxZ + nearPlaneMargin);
}

function drawsSolid(filter: Filter): boolean {
	return isFilterEnabled(filter) && isSolid3DProcessor(filter.processor);
}

function isGlassFilter(
	filterLookup: SolidFilterLookup,
	filter: Filter,
): boolean {
	return resolveRenderConfigure(
		filterLookup.getHandler(filter.processor),
		filter,
	).needsBackdrop;
}

function sharesGlassPlan(a: Filter, b: Filter): boolean {
	return a.processor === b.processor && a.opacity === b.opacity;
}
