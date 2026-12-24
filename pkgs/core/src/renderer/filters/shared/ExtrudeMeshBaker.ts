import { localAppearances } from "../../../document/appearancePresets";
import type { CompoundPathCache } from "../../../document/elementGeometry/CompoundPathCache";
import { resolveElementGeometry } from "../../../document/elementGeometry/preFilters";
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
	type Extrude3DParams,
	type Filter,
	type Group,
	getTransform,
	isIdentityTransform,
	type Material3D,
	type Path,
	type Solid3DBaseParams,
	type Vec3,
} from "../../../schema";
import { hashSegments } from "../../../utils/geometry/measure/segmentHash";
import {
	brandWorldBBox,
	type WorldBBox,
} from "../../../utils/geometry/primitives/box";
import { scaledDistanceRange } from "../../../utils/geometry/primitives/strokeRange";
import {
	applyTransformToPoint,
	composeAncestorMatrix,
	composeAncestorTransform,
	placeElement,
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
import { neverReached } from "../../../utils/lang";
import {
	MeshLitPass,
	type MeshPassGeometry,
} from "../../canvas/00_gpu/MeshLitPass";
import {
	type BlitUVRect,
	createBorrowedTextureRef,
	createFrameTextureRef,
	type RenderSurface,
	type TextureRef,
} from "../../canvas/00_gpu/RenderSurface";
import {
	getBytesPerTexel,
	quantizeSize,
	type TexturePool,
} from "../../canvas/00_gpu/TexturePool";
import type { AppearanceCacheEntry } from "../../canvas/01_caches/AppearanceCache";
import type { FilterGeometryContext } from "../../canvas/pipeline/FilterRenderer";
import type { GPUTimingProfiler } from "../../GPUTimingProfiler";
import {
	buildExtrudeMesh,
	type ExtrudeMeshData,
} from "../../geometry/extrudeMesh";
import { computePaintHash, hashRenderParams } from "./ExtrudeRenderCache";
import type { Solid3DFilterLookup } from "./solidCompositing";
import {
	buildExtrudeOutline,
	buildImageRectOutline,
	buildTextGlyphOutline,
	collectBlendExtrudeOutline,
	collectCompoundPathFillOutline,
	collectGroupExtrudeOutline,
	resolveFillAppearance,
	resolveFillBaseColor,
	resolveStrokeBaseColor,
} from "./solidOutline";

/** Element-scoped appearance cache view (element id pre-bound). */
export interface ScopedAppearanceCache {
	get(appearanceUid: string): AppearanceCacheEntry | undefined;
	set(appearanceUid: string, entry: AppearanceCacheEntry): void;
	/** Drop the entries of per-instance appearances beyond `liveCount` — see
	 *  AppearanceCache.pruneInstances. Absent on no-op scopes. */
	pruneInstances?(baseUid: string, liveCount: number): void;
}

/** The extrusion outline in the space its mesh lives in (element-local for a
 *  path, world for a group). */
export interface ExtrudeOutline {
	segments: CubicBezierSegment[];
	/** Original flat geometry (without the stroke sweep) — the bake draws
	 *  fill/stroke appearances on this so they land at their true spots. */
	flatSegments: CubicBezierSegment[];
	/** `segments` are already in world space (groups); skip the element
	 *  transform on both the blit and the bake. */
	worldSpace: boolean;
}

/**
 * Per-processor strategy shaping a 3D solid appearance's mesh. Everything else
 * in the baker (outline building, albedo bake, projection, lighting, glass,
 * caching) is shared and reads only Solid3DBaseParams. Extrude and revolve
 * each define one and hand it to their own ExtrudeMeshBaker instance.
 */
export interface Solid3DMeshStrategy {
	/** The appearance processor this strategy serves ("extrude3d" / "revolve3d"). */
	readonly processor: string;
	/** False when the params produce no solid (depth <= 0 / angleDeg <= 0). */
	isEnabled(params: Solid3DBaseParams): boolean;
	/**
	 * Mesh-hash fragment for the mesh-shaping params only — rotation/lighting/
	 * material stay out (uniforms/render-hash side), so rotating or relighting
	 * reuses the mesh.
	 */
	meshParamsHash(params: Solid3DBaseParams): string;
	/** Build the center-rebased CPU mesh. Null on degenerate input. */
	buildMesh(args: {
		segments: CubicBezierSegment[];
		params: Solid3DBaseParams;
		tolerance: number;
		uvInset: number;
	}): ExtrudeMeshData | null;
}

/** The extrude3d mesh strategy. The hash fragment is byte-compatible with the
 *  pre-strategy hash (`${depth}:${bevelSize}`), keeping warm caches valid. */
export const EXTRUDE_SOLID_STRATEGY: Solid3DMeshStrategy = {
	processor: "extrude3d",
	isEnabled: (params) => (params as Extrude3DParams).depth > 0,
	meshParamsHash: (params) => {
		const p = params as Extrude3DParams;
		return `${p.depth}:${p.bevel?.size ?? 0}`;
	},
	buildMesh: ({ segments, params, tolerance, uvInset }) => {
		const p = params as Extrude3DParams;
		return buildExtrudeMesh({
			segments,
			depth: p.depth,
			tolerance,
			bevelSize: p.bevel?.size ?? 0,
			uvInset,
			// Store positions center-relative so large world coordinates keep
			// their fp32 depth bits; the baker compensates with T(center).
			rebaseToCenter: true,
		});
	},
};

/** Glyph outlines of a text element, as the text path cache holds them. */
export interface SolidTextOutline {
	readonly paths: Path[];
	readonly localBounds: BoundingBox;
}

/** A tiled surface pattern that a material samples. */
export interface SolidPattern {
	readonly texture: GPUTexture;
	readonly tileWorldSize: { readonly width: number; readonly height: number };
	readonly revision: number | string;
}

/** The flat look of a solid's surface, to be drawn into a texture. */
export interface SolidAlbedoSource {
	/** Stand-in for the solid's element. A path is already in the space of the
	 *  mesh, so it is drawn without any element or ancestor transform. */
	readonly element: Path | Group | BlendObject;
	/** Region that the texture has to cover, in the space of the mesh. */
	readonly worldBounds: WorldBBox;
	/** Elements to draw in place of the document's own, by id. */
	readonly elementOverrides: ReadonlyMap<string, AnyArtObject>;
}

/** Everything that decides one solid, as resolved values. */
export interface SolidSource {
	readonly app: Filter;
	readonly element: AnyArtObject;
	readonly outline: ExtrudeOutline;
	readonly elementsMap: ReadonlyMap<string, AnyArtObject>;
	readonly parentGroupMap: ReadonlyMap<string, string>;
	readonly pattern: SolidPattern | null;
	readonly meshKey: string;
	readonly bakeKey: string;
	readonly rasterScale: number;
	/** Room for the filters that run on the baked solid. */
	readonly outputMargin: number;
	/** Bake the normals that refraction reads. */
	readonly needsNormal: boolean;
}

/** A solid whose mesh exists and whose projection is known. */
export interface PlannedSolid extends SolidPlacement {
	readonly app: Filter;
	readonly element: AnyArtObject;
	readonly mesh: ExtrudeMeshCacheEntry;
	readonly projection: SolidProjection;
	readonly pattern: SolidPattern | null;
	readonly bakeKey: string;
	readonly needsNormal: boolean;
	/** Textures of the cached bake, or null when the solid has to be rendered. */
	readonly cachedBake: SolidBakeTextures | null;
	/** Null when the bake is cached, or a plain color is enough. */
	readonly albedo: SolidAlbedoSource | null;
}

interface SolidBakeTextures {
	readonly color: GPUTexture;
	readonly normal: GPUTexture | null;
}

/** Where a projected solid lands. */
interface SolidPlacement {
	/** Projected bounds before the element's transform. */
	readonly bounds: BoundingBox;
	/** World corners (TL, TR, BR, BL) when the element has a transform. */
	readonly quad?: ExtrudeFrameEntry["quad"];
}

interface SolidProjection {
	readonly model: Mat4;
	readonly mvp: Mat4;
	readonly bounds: BoundingBox;
	/** Texels that the solid is rendered into. */
	readonly width: number;
	readonly height: number;
}

type OutlineSource = Pick<
	FilterGeometryContext,
	"element" | "compoundPathCache" | "getParentGroupMap" | "requestTextOutline"
> & {
	readonly elementsMap: ReadonlyMap<string, AnyArtObject>;
	readonly resolveTextOutline: (
		element: Parameters<FilterGeometryContext["resolveTextOutline"]>[0],
	) => SolidTextOutline | null;
};

/** Flattening tolerance at bucket 1 (world units). */
const BASE_FLATTEN_TOLERANCE = 0.25;
/** Longest allowed offscreen side in pixels. */
const MAX_TEXTURE_SIDE = 4096;
/** Padding around the projected bounds (AA fringe). */
const BOUNDS_PADDING = 1;
const NO_ELEMENT_OVERRIDES: ReadonlyMap<string, AnyArtObject> = new Map();
// Glass distortion tuning. The offset is a screen-uv fraction of the region;
// the blur sigma is in region texels. Tuned on device.
export const REFRACTION_OFFSET_SCALE = 0.02;
export const ABERRATION_SCALE = 0.5;

/**
 * The 3D-solid rendering core: builds one appearance's outline mesh through
 * the injected per-processor strategy (cached in the AppearanceCache —
 * rotation/lighting/transform stay out of the hash so rotating or moving
 * reuses the mesh) and encodes one depth-tested offscreen pass through the
 * shared MeshLitPass.
 */
export class ExtrudeMeshBaker {
	public constructor(
		private readonly device: GPUDevice,
		private readonly filterRenderer: Solid3DFilterLookup,
		private readonly strategy: Solid3DMeshStrategy,
	) {}

	/**
	 * Build the extrude outline for an element, or null when there is nothing
	 * to extrude. A path/text element extrudes its own outline in
	 * element-local space (the blit re-applies the element transform). A
	 * group extrudes the combined outline of every descendant in WORLD space,
	 * so its mesh, its baked texture, and its blit all live in one frame — no
	 * per-face uv remap needed.
	 *
	 * Exhaustively switches over every AnyArtObject variant so adding a new
	 * element type without deciding its extrude behavior here is a type
	 * error, not a silently-empty outline (the bug class this guards:
	 * Blend/Text were once unhandled group-child cases that contributed
	 * nothing, with no compiler signal).
	 */
	public buildOutline(geom: OutlineSource): ExtrudeOutline | null {
		const element = geom.element;

		switch (element.type) {
			case "path": {
				const flatSegments = resolveElementGeometry(
					element.segments,
					localAppearances(element.filters),
					this.filterRenderer,
				);
				// Fold the stroke's swept outline into the extruded shape so stroked
				// paths — including open ones, which have no fill area at all —
				// extrude their painted region, Illustrator-style.
				const segments = buildExtrudeOutline(
					localAppearances(element.filters),
					flatSegments,
				);
				if (segments.length === 0) return null;
				return { segments, flatSegments, worldSpace: false };
			}
			case "group": {
				const childrenMatrix = placeElement(
					composeAncestorMatrix(
						element,
						geom.elementsMap,
						geom.getParentGroupMap(),
					),
					element,
				);
				const segments = collectGroupExtrudeOutline(
					element,
					geom.elementsMap,
					geom.compoundPathCache,
					childrenMatrix,
					this.filterRenderer,
					geom.resolveTextOutline,
					geom.requestTextOutline,
				);
				if (segments.length === 0) return null;
				return { segments, flatSegments: segments, worldSpace: true };
			}
			case "text": {
				const cached = geom.resolveTextOutline(element);
				if (!cached) {
					// Font/layout still loading — nothing to extrude yet; warm the
					// cache for a later frame (same flicker-prevention gap normal
					// text rendering already tolerates).
					geom.requestTextOutline(element);
					return null;
				}
				const { segments, flatSegments } = buildTextGlyphOutline(
					cached,
					element,
					this.filterRenderer,
				);
				if (segments.length === 0) return null;
				return { segments, flatSegments, worldSpace: false };
			}
			case "blend": {
				// Already fully composed (own transform folded in, no ancestor) —
				// same worldSpace:true convention as a group's pre-baked outline.
				const segments = collectBlendExtrudeOutline(
					element,
					geom.elementsMap,
					null,
					this.filterRenderer,
				);
				if (segments.length === 0) return null;
				return { segments, flatSegments: segments, worldSpace: true };
			}
			case "image": {
				// No vector geometry of its own — extrude the flat rectangular
				// plane its texture is painted onto.
				const segments = buildExtrudeOutline(
					localAppearances(element.filters),
					buildImageRectOutline(element),
				);
				if (segments.length === 0) return null;
				return { segments, flatSegments: segments, worldSpace: false };
			}
			case "compound-path": {
				// Boolean-combine the sources into their world-space fill outline
				// (same as normal compound-path rendering); the compound's own
				// transform is already folded into the sources. Sweep in any
				// stroke for the mesh silhouette while keeping the fill outline
				// for the albedo bake.
				const flatSegments = collectCompoundPathFillOutline(
					element,
					geom.elementsMap,
					geom.compoundPathCache,
					this.filterRenderer,
				);
				if (flatSegments.length === 0) return null;
				const segments = buildExtrudeOutline(
					localAppearances(element.filters),
					flatSegments,
				);
				if (segments.length === 0) return null;
				return { segments, flatSegments, worldSpace: true };
			}
			case "mesh":
			case "scene3d":
			case "repeat":
				// Not extrudable directly (yet) — no outline.
				return null;
			default:
				return neverReached(element);
		}
	}

	/**
	 * Build the outline from text outlines that are already resolved, by element
	 * id. A text without one adds nothing, and its id is returned as pending.
	 * Pass the cached outline objects themselves: their identity is what keeps
	 * the stroke sweep of an unchanged text from running again.
	 */
	public buildOutlineFromTexts(
		element: AnyArtObject,
		elementsMap: ReadonlyMap<string, AnyArtObject>,
		parentGroupMap: ReadonlyMap<string, string>,
		compoundPathCache: CompoundPathCache,
		textOutlines: ReadonlyMap<string, SolidTextOutline>,
	): {
		outline: ExtrudeOutline | null;
		pendingTextIds: ReadonlySet<string>;
	} {
		const pendingTextIds = new Set<string>();
		const outline = this.buildOutline({
			element,
			elementsMap,
			compoundPathCache,
			getParentGroupMap: () => parentGroupMap,
			resolveTextOutline: (text) => textOutlines.get(text.id) ?? null,
			requestTextOutline: (text) => {
				pendingTextIds.add(text.id);
			},
		});
		return { outline, pendingTextIds };
	}

	/** What shapes the mesh besides its outline. */
	public getMeshSettings(
		params: Solid3DBaseParams,
		rasterScale: number,
	): { meshParamsHash: string; toleranceBucket: number; uvInset: number } {
		return {
			meshParamsHash: this.strategy.meshParamsHash(params),
			toleranceBucket: computeToleranceBucket(rasterScale),
			// Pull wall/bevel UV samples ~1.5 bake texels inside the outline so
			// they read the fill color instead of its antialiased coverage edge.
			uvInset: 1.5 / rasterScale,
		};
	}

	/**
	 * Build or reuse the mesh of one solid and project it. Records no commands.
	 * Null when the outline, the params or the projection leave nothing to draw.
	 */
	public planSolid(
		source: SolidSource,
		cache: ScopedAppearanceCache,
	): PlannedSolid | null {
		const { app, element, outline, bakeKey, rasterScale, needsNormal } = source;
		const params = app.paramData.params as Solid3DBaseParams;
		if (!this.strategy.isEnabled(params)) return null;

		const { toleranceBucket, uvInset } = this.getMeshSettings(
			params,
			rasterScale,
		);
		// Several texture pools draw one document and share this entry, so its
		// textures belong to no pool.
		const mesh = this.getOrBuildMesh(
			cache,
			app.uid,
			source.meshKey,
			outline.segments,
			params,
			toleranceBucket,
			uvInset,
			(texture) => texture.destroy(),
		);
		if (!mesh) return null;
		const projection = projectSolid(
			mesh.bounds3d,
			params,
			rasterScale,
			source.outputMargin,
		);
		if (!projection) return null;
		const cachedBake = getCurrentBake(mesh, bakeKey, needsNormal);

		return {
			app,
			element,
			mesh,
			projection,
			bounds: projection.bounds,
			quad: outline.worldSpace
				? undefined
				: placeProjectedBounds(
						projection.bounds,
						composeAncestorTransform(
							element,
							source.elementsMap,
							source.parentGroupMap,
						),
					),
			pattern: source.pattern,
			bakeKey,
			needsNormal,
			cachedBake,
			albedo: cachedBake
				? null
				: this.buildAlbedoSource(
						element,
						app.uid,
						outline.flatSegments,
						mesh.bounds2d,
						source.elementsMap,
					),
		};
	}

	/**
	 * Render a planned solid, or reuse its cached bake. `albedo` is the finished
	 * texture of `solid.albedo`. The returned textures belong to the cache and
	 * must not be written. Those of a bake that is replaced are pushed to
	 * `replacedTextures`, to be destroyed after the submit.
	 */
	public bakePlannedSolid(
		encoder: GPUCommandEncoder,
		meshPass: MeshLitPass,
		texturePool: TexturePool,
		solid: PlannedSolid,
		albedo: RenderSurface | null,
		replacedTextures: GPUTexture[],
		profiler?: GPUTimingProfiler | null,
	): ExtrudeFrameEntry {
		const { app, mesh, projection, bakeKey, needsNormal } = solid;
		const { material } = app.paramData.params as Solid3DBaseParams;
		const bake =
			solid.cachedBake ??
			getCurrentBake(mesh, bakeKey, needsNormal) ??
			this.renderSolid(
				encoder,
				meshPass,
				texturePool,
				solid,
				albedo,
				replacedTextures,
				profiler,
			);
		return createFrameEntry(
			createBorrowedTextureRef(bake.color, "appearance-cache"),
			needsNormal && bake.normal
				? createBorrowedTextureRef(bake.normal, "appearance-cache")
				: null,
			material,
			projection,
			solid.quad,
			`${mesh.hash}::${bakeKey}`,
		);
	}

	private renderSolid(
		encoder: GPUCommandEncoder,
		meshPass: MeshLitPass,
		texturePool: TexturePool,
		{ app, element, mesh, projection, pattern, ...solid }: PlannedSolid,
		albedo: RenderSurface | null,
		replacedTextures: GPUTexture[],
		profiler?: GPUTimingProfiler | null,
	): SolidBakeTextures {
		// The mesh pass takes its multisampled attachments from the pool at the
		// size of these textures, so they need a size that the pool hands out.
		const size = {
			width: quantizeSize(projection.width),
			height: quantizeSize(projection.height),
		};
		const color = this.device.createTexture({
			label: "Solid 3D Color",
			size,
			format: meshPass.colorFormat,
			usage:
				GPUTextureUsage.RENDER_ATTACHMENT |
				GPUTextureUsage.TEXTURE_BINDING |
				GPUTextureUsage.COPY_SRC,
		});
		const normal = solid.needsNormal
			? this.device.createTexture({
					label: "Solid 3D Normal",
					size,
					format: MeshLitPass.NORMAL_FORMAT,
					usage:
						GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
				})
			: null;
		this.encodeMesh(
			encoder,
			meshPass,
			texturePool,
			color,
			normal,
			mesh.geometry,
			projection,
			element,
			(app.paramData.params as Solid3DBaseParams).material,
			albedo && {
				texture: albedo.texture.texture,
				uvRect: albedo.placement.uvRect,
			},
			pattern,
			profiler,
		);
		replaceBake(mesh, solid.bakeKey, color, normal, replacedTextures);
		return { color, normal };
	}

	/**
	 * Encode one enabled extrude3d appearance into a frame-local texture via the
	 * shared mesh pass. Intermediate textures (bake albedo, glass normal MRT) are
	 * pushed to `sink` for frame-end release; the returned entry's output color
	 * texture is the caller's to release. Returns null when the appearance has no
	 * depth / projects to a degenerate region.
	 */
	public bakeAppearance(
		encoder: GPUCommandEncoder,
		meshPass: MeshLitPass,
		app: Filter,
		outline: ExtrudeOutline,
		geom: FilterGeometryContext,
		cache: ScopedAppearanceCache,
		dpiScale: number,
		sink: GPUTexture[],
		glassOnly = false,
		enableRenderCache = false,
		// Bake the normal MRT and return a refraction entry even for a
		// non-distorting material (its refractScale/aberration/blur come out 0,
		// so the composite is a plain solid-over-backdrop draw). Lets a mixed
		// glass/opaque blend run every instance through one backdrop-composite
		// path in paint order.
		forceBackdropComposite = false,
		profiler?: GPUTimingProfiler | null,
		outputMargin = 0,
	): ExtrudeFrameEntry | null {
		const params = app.paramData.params as Solid3DBaseParams;
		if (!this.strategy.isEnabled(params)) return null;
		// The prepare pre-pass only bakes glass; opaque solids render through
		// the postProcess filter path.
		if (glassOnly && !extrudeNeedsBackdrop(params.material)) return null;

		const element = geom.element;
		const { segments, flatSegments, worldSpace } = outline;
		const { meshParamsHash, toleranceBucket, uvInset } = this.getMeshSettings(
			params,
			dpiScale,
		);

		// Composed element transform (ancestor groups included). The blit
		// follows it so the 3D result moves exactly like the flat geometry
		// would. World-space outlines (groups) already have every transform
		// baked in, so they stay at identity.
		const composedTransform = worldSpace
			? createIdentityTransform()
			: composeAncestorTransform(
					element,
					geom.elementsMap,
					geom.getParentGroupMap(),
				);

		// The entry keeps this closure, which must not hold the elements of the
		// frame that built it.
		const { texturePool } = geom;
		const entry = this.getOrBuildMesh(
			cache,
			app.uid,
			`${hashSegments(segments)}:${meshParamsHash}:${toleranceBucket}:${uvInset}`,
			segments,
			params,
			toleranceBucket,
			uvInset,
			(texture) => texturePool.release(texture),
		);
		if (!entry) return null;

		// Material surface pattern: tile a pattern def across the mesh as the
		// albedo, independent of the element's own fill. Cold/missing = null.
		// Computed here, before encodePass, since its revision feeds the
		// render-cache hash below.
		const material = params.material;
		const pattern = material.pattern;
		const patternResolved = pattern?.defId
			? geom.resolvePatternTexture(pattern.defId)
			: null;

		// Cross-frame cache of this appearance's rendered output (color+normal),
		// gated by a content hash covering everything the bake depends on beyond
		// the mesh (already covered by entry.hash): rotation/perspective/material/
		// pattern-revision/dpiScale, plus the element's own paint content — recursively
		// for a group's descendants. Computed fresh every call (this codebase's
		// established idiom: no push-type dirty flags exist anywhere, so every
		// cache here self-validates via a recomputed content hash compared against
		// the stored one — see AppearanceCache/GradientCache/etc). backdrop
		// compositing (refractOne) always runs live per-frame regardless of this
		// cache, so caching the backdrop-independent bake here cannot go stale
		// with respect to what's behind the glass.
		const cachingActive = enableRenderCache;
		const renderHash = cachingActive
			? `${hashRenderParams(params, dpiScale, patternResolved?.revision ?? null)}::margin:${outputMargin}::${computePaintHash(
					element,
					geom.elementsMap,
					{
						resolvePatternTexture: geom.resolvePatternTexture,
						resolveTextOutline: geom.resolveTextOutline,
						imageLoadState: geom.imageLoadState,
						filterRenderer: this.filterRenderer,
					},
				)}`
			: null;
		const cacheHit =
			cachingActive &&
			entry.renderHash === renderHash &&
			entry.colorTexture !== undefined;

		const projection = projectSolid(
			entry.bounds3d,
			params,
			dpiScale,
			outputMargin,
		);
		if (!projection) return null;
		const { width, height } = projection;

		// A cache hit reuses last frame's color/normal textures verbatim,
		// skipping texture acquisition, the albedo bake, and encodePass entirely
		// — this branch and its `else` counterpart (closed further below, right
		// before the cache-bookkeeping block) span everything that depends on
		// backdrop-independent render inputs.
		let colorTexture: GPUTexture;
		let normalTexture: GPUTexture | null = null;
		if (cacheHit) {
			colorTexture = entry.colorTexture!;
			normalTexture = entry.normalTexture ?? null;
		} else {
			// The color texture is the returned output — its lifetime is owned by the
			// caller (frame entries / filtered textures), not the intermediate sink.
			// COPY_SRC lets the opaque postProcess path clone a cache-held bake into
			// a frame-owned texture (see Extrude3DFilterHandler.copyBakeForCaller).
			colorTexture = geom.texturePool.acquire(
				width,
				height,
				meshPass.colorFormat,
				1,
				GPUTextureUsage.RENDER_ATTACHMENT |
					GPUTextureUsage.TEXTURE_BINDING |
					GPUTextureUsage.COPY_SRC,
				"Extrude Appearance Color",
			);

			// Glass distortion needs the screen-space normal (MRT) to warp the
			// backdrop at composite time. The capture region is the quad's world
			// AABB, so rotated glass refracts too (through a larger capture region).
			const needsRefraction =
				forceBackdropComposite || extrudeNeedsBackdrop(params.material);
			normalTexture = needsRefraction
				? geom.texturePool.acquire(
						width,
						height,
						MeshLitPass.NORMAL_FORMAT,
						1,
						GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
						"Extrude Appearance Normal",
					)
				: null;

			const albedo = this.buildAlbedoSource(
				element,
				app.uid,
				flatSegments,
				entry.bounds2d,
				geom.elementsMap,
			);
			const baked =
				albedo &&
				geom.renderElementToTexture(
					encoder,
					albedo.element,
					albedo.worldBounds,
					albedo.element.type === "path"
						? undefined
						: albedo.elementOverrides.size > 0
							? new Map([...geom.elementsMap, ...albedo.elementOverrides])
							: geom.elementsMap,
					dpiScale,
				);
			if (baked) sink.push(baked.texture.texture);

			this.encodeMesh(
				encoder,
				meshPass,
				geom.texturePool,
				colorTexture,
				normalTexture,
				entry.geometry,
				projection,
				element,
				material,
				baked && {
					texture: baked.texture.texture,
					uvRect: baked.placement.uvRect,
				},
				patternResolved,
				profiler,
			);

			if (cachingActive) {
				replaceBake(
					entry,
					renderHash ?? undefined,
					colorTexture,
					normalTexture,
					sink,
				);
			}
		}

		const createTextureRef = (texture: GPUTexture): TextureRef =>
			cachingActive
				? createBorrowedTextureRef(texture, "appearance-cache")
				: createFrameTextureRef(texture, (released) =>
						geom.texturePool.release(released),
					);
		return createFrameEntry(
			createTextureRef(colorTexture),
			normalTexture && createTextureRef(normalTexture),
			material,
			projection,
			placeProjectedBounds(projection.bounds, composedTransform),
			`${entry.hash}::${renderHash ?? "uncached"}`,
		);
	}

	/**
	 * The flat look to bake as a solid's surface, or null when the base color
	 * already is that look. `bounds2d` is the exact box the mesh UVs span, and
	 * the texture covers that same box, so the mesh samples it directly.
	 */
	private buildAlbedoSource(
		element: AnyArtObject,
		appearanceUid: string,
		flatSegments: CubicBezierSegment[],
		bounds2d: ExtrudeMeshCacheEntry["bounds2d"],
		elementsMap: ReadonlyMap<string, AnyArtObject>,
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
					(f) => !this.isRenderReplacingFilter(f),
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
						(f) => !this.isRenderReplacingFilter(f),
					);
					if (flatFilters.length === keyFilters.length) continue;
					elementOverrides.set(keyId, { ...key, filters: flatFilters });
				}
				return {
					element: {
						...element,
						id: `${element.id}:extrude-fill:${appearanceUid}`,
						filters: appearances.filter(
							(f) => !this.isRenderReplacingFilter(f),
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

	private encodeMesh(
		encoder: GPUCommandEncoder,
		meshPass: MeshLitPass,
		texturePool: TexturePool,
		colorTexture: GPUTexture,
		normalTexture: GPUTexture | null,
		geometry: MeshPassGeometry,
		projection: SolidProjection,
		element: AnyArtObject,
		material: Material3D,
		albedo: { texture: GPUTexture; uvRect: BlitUVRect } | null,
		patternTile: SolidPattern | null,
		profiler?: GPUTimingProfiler | null,
	): void {
		const { pattern } = material;
		const baseColor = colorToRawRGBA(
			resolveFillBaseColor(localAppearances(element.filters)) ??
				resolveStrokeBaseColor(localAppearances(element.filters)) ??
				createDefaultColor(),
		);
		const lightColor = material.lightColor
			? colorToRawRGBA(material.lightColor)
			: null;
		const shadowColor = material.shadowColor
			? colorToRawRGBA(material.shadowColor)
			: null;
		const fresnelColor = material.fresnelColor
			? colorToRawRGBA(material.fresnelColor)
			: null;
		meshPass.encodePass(
			encoder,
			texturePool,
			colorTexture,
			{ width: projection.width, height: projection.height },
			geometry,
			{
				mvp: projection.mvp,
				model: projection.model,
				baseColor: [baseColor.r, baseColor.g, baseColor.b, baseColor.a],
				lightDir: normalizeLightDir(material.lightDir),
				...(lightColor && {
					lightColor: [
						lightColor.r,
						lightColor.g,
						lightColor.b,
						lightColor.a,
					] satisfies [number, number, number, number],
				}),
				...(shadowColor && {
					shadowColor: [
						shadowColor.r,
						shadowColor.g,
						shadowColor.b,
						shadowColor.a,
					] satisfies [number, number, number, number],
				}),
				shadingMode:
					material.shading === "flat"
						? 0
						: material.shading === "lambert"
							? 1
							: 2,
				specularPower: material.specularPower ?? 32,
				pbr: {
					roughness: material.roughness ?? 0.5,
					metalness: material.metalness ?? 0,
					reflectivity: material.reflectivity ?? 0,
					glass: material.glass ?? 0,
				},
				...(material.fresnelEnabled && {
					fresnel: {
						color: (fresnelColor
							? [fresnelColor.r, fresnelColor.g, fresnelColor.b]
							: [1, 1, 1]) satisfies [number, number, number],
						bias: material.fresnelBias ?? 0,
						scale: material.fresnelScale ?? 1,
						intensity: material.fresnelIntensity ?? 1,
						factor: material.fresnelFactor ?? 5,
					},
				}),
				...(albedo && {
					fillTexture: albedo.texture,
					texUvRect: [
						albedo.uvRect.minU,
						albedo.uvRect.minV,
						albedo.uvRect.maxU,
						albedo.uvRect.maxV,
					] satisfies [number, number, number, number],
				}),
				...(patternTile &&
					pattern && {
						patternTexture: patternTile.texture,
						patternInvTile: [
							invTileSize(patternTile.tileWorldSize.width * pattern.scaleX),
							invTileSize(patternTile.tileWorldSize.height * pattern.scaleY),
						] satisfies [number, number],
						patternRotation: pattern.rotation,
						patternOffset: [pattern.offsetX, pattern.offsetY] satisfies [
							number,
							number,
						],
						patternOpacity: material.patternOpacity ?? 1,
					}),
			},
			normalTexture,
			profiler,
		);
	}

	/**
	 * Whether the filter is a render-replacing appearance (extrude3d /
	 * revolve3d): the albedo bake strips these so the flat look renders
	 * underneath the 3D surface instead of recursing into another solid.
	 * Matches the historical `processor !== "extrude3d"` strip, which also
	 * ignored the enabled flag.
	 */
	private isRenderReplacingFilter(f: Filter): boolean {
		return !!this.filterRenderer
			.getHandler(f.processor)
			?.replacesElementRender?.(f);
	}

	/**
	 * Mesh lookup through the element-scoped AppearanceCache. The hash covers
	 * the outline geometry, the strategy's mesh-shaping params (depth/bevel for
	 * extrude, angle/offset/axis/cap for revolve), the tolerance bucket, and
	 * the UV inset — rotation/lighting/transform are uniforms or blit-side, so
	 * rotating or moving the solid reuses the mesh.
	 */
	private getOrBuildMesh(
		cache: ScopedAppearanceCache,
		appearanceUid: string,
		hash: string,
		segments: CubicBezierSegment[],
		params: Solid3DBaseParams,
		toleranceBucket: number,
		uvInset: number,
		/** Disposes of the textures that the entry holds when it is dropped. */
		releaseTexture: (texture: GPUTexture) => void,
	): ExtrudeMeshCacheEntry | null {
		const cached = cache.get(appearanceUid) as
			| ExtrudeMeshCacheEntry
			| undefined;
		if (cached && cached.hash === hash) return cached;

		const mesh = this.strategy.buildMesh({
			segments,
			params,
			tolerance: BASE_FLATTEN_TOLERANCE / toleranceBucket,
			uvInset,
		});
		if (!mesh) return null;

		const device = this.device;
		const vertexBuffer = device.createBuffer({
			label: "Extrude Mesh Vertices",
			size: mesh.vertices.byteLength,
			usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(vertexBuffer, 0, mesh.vertices);
		const indexBuffer = device.createBuffer({
			label: "Extrude Mesh Indices",
			size: mesh.indices.byteLength,
			usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(indexBuffer, 0, mesh.indices);

		const entry: ExtrudeMeshCacheEntry = {
			hash,
			geometry: {
				vertexBuffer,
				indexBuffer,
				indexCount: mesh.indices.length,
			},
			bounds2d: mesh.bounds2d,
			bounds3d: mesh.bounds3d,
			get bytes() {
				return (
					vertexBuffer.size +
					indexBuffer.size +
					countTextureBytes(entry.colorTexture) +
					countTextureBytes(entry.normalTexture) +
					countTextureBytes(entry.callerClone)
				);
			},
			// Reads colorTexture/normalTexture off `entry` itself (not a local
			// captured at construction time), so bakeAppearance can populate or
			// replace them on this same entry across many frames — a render-hash-
			// only change never needs a second cache.set() call (which would
			// wrongly re-trigger AppearanceCache's deferDestroy-the-previous-entry
			// path against this very entry).
			destroy: () => {
				vertexBuffer.destroy();
				indexBuffer.destroy();
				if (entry.colorTexture) releaseTexture(entry.colorTexture);
				if (entry.normalTexture) releaseTexture(entry.normalTexture);
				if (entry.callerClone) releaseTexture(entry.callerClone);
			},
		};
		cache.set(appearanceUid, entry);
		return entry;
	}
}

function countTextureBytes(texture: GPUTexture | null | undefined): number {
	return texture
		? texture.width * texture.height * getBytesPerTexel(texture.format)
		: 0;
}

/**
 * Project a solid's 3D box and size the texture that it is rendered into. The
 * true 3D extent decides the rotation/perspective center and the projected
 * bounds. For an extrusion this box equals the profile x [-depth, 0]; a
 * revolved solid grows past the profile in X and Z. The XY center is also the
 * mesh's rebase origin (see strategy.buildMesh). Null when the box projects
 * through the projection plane.
 */
function projectSolid(
	bounds3d: ExtrudeMeshCacheEntry["bounds3d"],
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
): ExtrudeFrameEntry["quad"] {
	if (isIdentityTransform(transform)) return undefined;
	return [
		applyTransformToPoint(minX, maxY, transform),
		applyTransformToPoint(maxX, maxY, transform),
		applyTransformToPoint(maxX, minY, transform),
		applyTransformToPoint(minX, minY, transform),
	];
}

/** The bake that `mesh` holds, when it was rendered for `bakeKey` and has the
 *  normals that are needed. */
function getCurrentBake(
	{ renderHash, colorTexture, normalTexture = null }: ExtrudeMeshCacheEntry,
	bakeKey: string,
	needsNormal: boolean,
): SolidBakeTextures | null {
	if (renderHash !== bakeKey || !colorTexture) return null;
	if (needsNormal && !normalTexture) return null;
	return { color: colorTexture, normal: normalTexture };
}

/** Store a bake on its mesh entry and hand over the textures it replaces. */
function replaceBake(
	mesh: ExtrudeMeshCacheEntry,
	renderHash: string | undefined,
	colorTexture: GPUTexture,
	normalTexture: GPUTexture | null,
	replacedTextures: GPUTexture[],
): void {
	if (mesh.colorTexture) replacedTextures.push(mesh.colorTexture);
	if (mesh.normalTexture) replacedTextures.push(mesh.normalTexture);
	mesh.renderHash = renderHash;
	mesh.colorTexture = colorTexture;
	mesh.normalTexture = normalTexture;
}

function createFrameEntry(
	texture: TextureRef,
	normalTexture: TextureRef | null,
	material: Material3D,
	{ bounds, width, height }: SolidProjection,
	quad: ExtrudeFrameEntry["quad"],
	contentHash: string,
): ExtrudeFrameEntry {
	return {
		texture,
		...(normalTexture && {
			refraction: {
				normalTexture,
				refractScale:
					((material.refraction ?? 1) - 1) *
					(material.thickness ?? 10) *
					REFRACTION_OFFSET_SCALE,
				aberration: (material.aberration ?? 0) * ABERRATION_SCALE,
				blurWorld: material.blur ?? 0,
			},
		}),
		contentHash,
		bounds,
		quad,
		uvRect: {
			minU: 0,
			minV: 0,
			maxU: width / texture.texture.width,
			maxV: height / texture.texture.height,
		},
	};
}

/** Distortion glass = any backdrop-warping param set (ior > 1 / aberration / blur). */
export function extrudeNeedsBackdrop(material: {
	refraction?: number;
	aberration?: number;
	blur?: number;
}): boolean {
	return (
		(material.refraction ?? 1) > 1 ||
		(material.aberration ?? 0) > 0 ||
		(material.blur ?? 0) > 0
	);
}

/**
 * GPU mesh cached per (elementId, appearanceUid) in the AppearanceCache.
 * `hash` (inherited) covers geometry only (segments/depth/bevel/tolerance/
 * uvInset) and never changes meaning — it stays the sole gate for mesh
 * rebuilds. `renderHash`/`colorTexture`/`normalTexture` are a SEPARATE,
 * independently-gated cache of this appearance's rendered bake output,
 * populated only once a caller passes enableRenderCache=true to
 * bakeAppearance; otherwise they stay undefined forever and behavior is
 * identical to before this cache existed.
 */
export interface ExtrudeMeshCacheEntry extends AppearanceCacheEntry {
	geometry: MeshPassGeometry;
	bounds2d: { minX: number; minY: number; maxX: number; maxY: number };
	bounds3d: ExtrudeMeshData["bounds3d"];
	renderHash?: string;
	colorTexture?: GPUTexture;
	normalTexture?: GPUTexture | null;
	/** Caller-owned clone of colorTexture reused across frames (see
	 *  Solid3DFilterHandlerBase.copyBakeForCaller) and the colorTexture
	 *  generation it was copied from. */
	callerClone?: GPUTexture;
	callerCloneSource?: GPUTexture;
}

/** A rendered solid to draw in the main pass. Its textures can belong to a cache. */
export interface ExtrudeFrameEntry {
	texture: TextureRef;
	/** Projected bounds of the rotated solid in the element's untransformed
	 *  space (blit destination when no element transform applies). */
	bounds: {
		minX: number;
		minY: number;
		maxX: number;
		maxY: number;
		width: number;
		height: number;
	};
	/**
	 * Blit corners (TL → TR → BR → BL, world space) with the element's
	 * composed transform applied — present when the transform is not
	 * identity. Keeps the 3D result following element/group moves exactly
	 * like the GPU-transformed fill/stroke geometry.
	 */
	quad?: readonly [
		{ x: number; y: number },
		{ x: number; y: number },
		{ x: number; y: number },
		{ x: number; y: number },
	];
	/** Used sub-rect of the pool-quantized texture. */
	uvRect: BlitUVRect;
	/**
	 * Content hash of everything this bake was produced from (mesh geometry +
	 * render params + the element's paint). Lets a consumer that derives its
	 * own cached artifact from the bake (the coverage-driven drop shadow) key
	 * on the bake generation without re-deriving those inputs.
	 */
	contentHash: string;
	/**
	 * Glass distortion: the screen-space normal MRT + refraction params. When
	 * present, the element is composited post-pass by the refraction compositor
	 * (needs the backdrop). Produced for any glass material; rotated glass
	 * refracts through its projected quad.
	 */
	refraction?: {
		normalTexture: TextureRef;
		refractScale: number;
		aberration: number;
		/** Backdrop blur radius in world px. */
		blurWorld: number;
	};
}

function computeToleranceBucket(dpiScale: number): number {
	const bucket = 2 ** Math.ceil(Math.log2(dpiScale));
	return Math.min(Math.max(bucket, 0.25), 4);
}

/** The 8 corners of a solid's 3D bounding box (mesh bounds3d) — the inputs to
 *  the projected-bounds/offscreen sizing in the baker. */
export function boxCorners3d(bounds: {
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

function normalizeLightDir(dir: Vec3): [number, number, number] {
	const len = Math.hypot(dir[0], dir[1], dir[2]);
	if (len < 1e-9) return [0, 0, 1];
	return [dir[0] / len, dir[1] / len, dir[2] / len];
}

/** Inverse of an effective tile size (0 for degenerate sizes = no tiling). */
function invTileSize(size: number): number {
	return size > 0 ? 1 / size : 0;
}
