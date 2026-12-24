import { resolveBrushTextureUid } from "../../../brush/brushSource";
import {
	type DrawableSegments,
	type PatternPlacement,
	type ResolvedAppearancePass,
	resolveAppearancePasses,
} from "../../../document/elementGeometry/appearancePasses";
import { createCompoundPathRenderPath } from "../../../document/elementGeometry/compoundPath";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import {
	type GeometricStrokeShape,
	resolveGeometricStrokeShape,
	tessellateGeometricStroke,
} from "../../../document/elementGeometry/geometricStroke";
import {
	bakeDrawnCompoundPathSegments,
	geometryFilters,
} from "../../../document/elementGeometry/preFilters";
import { createStrokeBrushSettings } from "../../../document/factory";
import {
	type AnyArtObject,
	type BrushSettings,
	type CompoundPath,
	colorToRawRGBA,
	type DocumentResource,
	type FillAppearance,
	type FillColor,
	isBinaryResource,
	type Path,
	type StrokeAppearance,
	type StrokeColor,
	type TexturedFill,
} from "../../../schema";
import { flattenBezierPath } from "../../../utils/geometry/generate/bezierFlatten";
import {
	deviceScaleBucket,
	localCurveTolerance,
} from "../../../utils/geometry/measure/curveTolerance";
import { hashSegments } from "../../../utils/geometry/measure/segmentHash";
import { splitIntoSubPaths } from "../../../utils/geometry/primitives/segment";
import { compileShaderModule } from "../../../utils/wgpu-utils";
import {
	appendFillLines,
	appendTriangleSoupLines,
	composeDeviceTransform,
} from "../../geometry/strips/deviceGeometry";
import { StripRasterizer } from "../../geometry/strips/stripRenderer";
import {
	type ClipRect,
	type DeviceTransform,
	type StripBatch,
	TILE_SIZE,
} from "../../geometry/strips/stripTypes";
import { binStrokeParams } from "../../geometry/strips/strokeParamsBinning";
import { hashStrokeGeometry } from "../../helpers";
import {
	createGeometryPipeline,
	RENDER_SAMPLE_COUNT,
} from "../../PipelineFactory";
import { PREMULTIPLIED_ALPHA_BLEND } from "../../shaders/bezierStrokePipeline";
import type { BufferArena, VertexSlice } from "../00_gpu/BufferArena";
import type { RenderPass } from "../00_gpu/RenderPass";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	UNIFIED_VERTEX_BYTES,
	UNIFIED_VERTEX_OFFSETS,
} from "../00_gpu/unifiedVertexLayout";
import type { CanvasTargetCaches } from "../01_caches/CanvasTargetCaches";
import {
	buildAppearancePartKey,
	buildStripVariantKey,
	buildStrokeOutlineKey,
	isDefTextureUid,
} from "../01_caches/cacheKeys";
import type { DocumentCaches } from "../01_caches/DocumentCaches";
import type {
	FillOutline,
	LocalBounds,
	OutlineEntry,
	StrokeOutline,
} from "../01_caches/OutlineCache";
import type {
	StripCacheVariant,
	StripRasterKey,
} from "../01_caches/StripCache";
import type { ResidentStrips } from "../01_caches/StripPagePool";
import {
	STRIP_DRAW_LAYOUT,
	STRIP_INSTANCE_LAYOUT,
} from "../01_caches/stripInstanceLayout";
import type { TransformTable } from "../01_caches/TransformTable";
import type {
	BrushDrawBindings,
	BrushRenderer,
} from "../02_primitives/brush/BrushRenderer";
import type { BrushTextureStore } from "../02_primitives/brush/BrushTextureStore";
import type {
	StripColor,
	StripRenderer,
} from "../02_primitives/strips/StripRenderer";
import { STRIP_SHADER } from "../02_primitives/strips/strip.wgsl";
import { acquirePaintBindGroup, type PaintResources } from "./paintBindGroup";
import { UNIFIED_GEOMETRY_SHADER } from "./unified.wgsl";

export interface PathPipelines {
	readonly device: GPUDevice;
	readonly sharedLayouts: SharedBindLayouts;
	readonly canvasFormat: GPUTextureFormat;

	readonly unifiedPipelineLayout: GPUPipelineLayout;
	readonly stripGeometryLayout: GPUBindGroupLayout;
	readonly stripPipelineLayout: GPUPipelineLayout;

	readonly unified: GPURenderPipeline;
	readonly unifiedRgba8: GPURenderPipeline;
	readonly unifiedRgba16Float: GPURenderPipeline;

	readonly strip: GPURenderPipeline;
}

/** Sub-pixel translation phase resolution for `StripRasterKey`. */
const PHASE_STEPS = 256;
/** Maximum finer scale-bucket delta reusable without re-flattening outlines. */
const OUTLINE_REUSE_BUCKETS = 3;

const UNIFIED_VERTEX_BUFFER_LAYOUT: GPUVertexBufferLayout = {
	arrayStride: UNIFIED_VERTEX_BYTES,
	attributes: [
		{
			shaderLocation: 0,
			offset: UNIFIED_VERTEX_OFFSETS.position * 4,
			format: "float32x2",
		},
		{
			shaderLocation: 1,
			offset: UNIFIED_VERTEX_OFFSETS.color * 4,
			format: "float32x4",
		},
		{
			shaderLocation: 2,
			offset: UNIFIED_VERTEX_OFFSETS.offset * 4,
			format: "float32x2",
		},
		{
			shaderLocation: 3,
			offset: UNIFIED_VERTEX_OFFSETS.elementIndex * 4,
			format: "uint32",
		},
	],
};

const _stripRasterizer = new StripRasterizer();

const _stripColorScratch: [number, number, number, number] = [0, 0, 0, 0];
const _localDeviceTransformScratch: DeviceTransform = {
	a: 1,
	b: 0,
	c: 0,
	d: 1,
	e: 0,
	f: 0,
};
const _stripKeyProbe: StripRasterKey = {
	geometryHash: 0,
	scaleBucket: 0,
	a: 1,
	b: 0,
	c: 0,
	d: 1,
	fracX: 0,
	fracY: 0,
	paramsMode: 0,
};
const _passRectProbe: ClipRect = {
	x0: 0,
	y0: 0,
	x1: 0,
	y1: 0,
};

/**
 * Compile the pipelines that live as long as the device: unified geometry
 * (`UNIFIED_GEOMETRY_SHADER`) for `canvasFormat`, `rgba8unorm` and
 * `rgba16float`, and sparse strips (`STRIP_SHADER`) for `canvasFormat`.
 */
export function createPathPipelines(
	device: GPUDevice,
	sharedLayouts: SharedBindLayouts,
	canvasFormat: GPUTextureFormat,
): PathPipelines {
	const unifiedPipelineLayout = device.createPipelineLayout({
		label: "Unified Geometry PipelineLayout",
		bindGroupLayouts: [
			sharedLayouts.viewport,
			sharedLayouts.transforms,
			sharedLayouts.paint,
			sharedLayouts.mask,
		],
	});

	const stripGeometryLayout = device.createBindGroupLayout({
		label: "Strip Geometry BindGroupLayout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX,
				buffer: { type: "read-only-storage" },
			},
			{
				binding: 1,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: "float" },
			},
			{
				binding: 2,
				visibility: GPUShaderStage.FRAGMENT,
				texture: { sampleType: "float" },
			},
		],
	});

	const stripPipelineLayout = device.createPipelineLayout({
		label: "Strip PipelineLayout",
		bindGroupLayouts: [
			sharedLayouts.viewport,
			stripGeometryLayout,
			sharedLayouts.paint,
			sharedLayouts.mask,
		],
	});

	const unifiedShaderModule = compileShaderModule(device, {
		label: "Unified Geometry Shader",
		code: UNIFIED_GEOMETRY_SHADER,
	}).module;
	const stripShaderModule = compileShaderModule(device, {
		label: "Strip Shader",
		code: STRIP_SHADER,
	}).module;

	const unified = createGeometryPipeline({
		device,
		label: "Unified Geometry Pipeline",
		shaderModule: unifiedShaderModule,
		vertexBufferLayout: UNIFIED_VERTEX_BUFFER_LAYOUT,
		pipelineLayout: unifiedPipelineLayout,
		topology: "triangle-list",
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
	});
	const unifiedRgba8 =
		canvasFormat === "rgba8unorm" && RENDER_SAMPLE_COUNT === 1
			? unified
			: createGeometryPipeline({
					device,
					label: "Unified Geometry Pipeline (RGBA8)",
					shaderModule: unifiedShaderModule,
					vertexBufferLayout: UNIFIED_VERTEX_BUFFER_LAYOUT,
					pipelineLayout: unifiedPipelineLayout,
					topology: "triangle-list",
					targetFormat: "rgba8unorm",
					blend: PREMULTIPLIED_ALPHA_BLEND,
					multisampleCount: 1,
				});
	const unifiedRgba16Float =
		canvasFormat === "rgba16float" && RENDER_SAMPLE_COUNT === 1
			? unified
			: createGeometryPipeline({
					device,
					label: "Unified Geometry Pipeline (RGBA16Float)",
					shaderModule: unifiedShaderModule,
					vertexBufferLayout: UNIFIED_VERTEX_BUFFER_LAYOUT,
					pipelineLayout: unifiedPipelineLayout,
					topology: "triangle-list",
					targetFormat: "rgba16float",
					blend: PREMULTIPLIED_ALPHA_BLEND,
					multisampleCount: 1,
				});

	const strip = createGeometryPipeline({
		device,
		label: "Strip Pipeline",
		shaderModule: stripShaderModule,
		vertexBufferLayouts: [STRIP_INSTANCE_LAYOUT, STRIP_DRAW_LAYOUT],
		pipelineLayout: stripPipelineLayout,
		topology: "triangle-strip",
		targetFormat: canvasFormat,
		blend: PREMULTIPLIED_ALPHA_BLEND,
	});
	return {
		device,
		sharedLayouts,
		canvasFormat,
		unifiedPipelineLayout,
		stripGeometryLayout,
		stripPipelineLayout,
		unified,
		unifiedRgba8,
		unifiedRgba16Float,
		strip,
	};
}

/** A format that no pipeline was compiled for gets the one of the canvas. */
export function selectUnifiedPipeline(
	pipelines: PathPipelines,
	targetFormat: GPUTextureFormat,
): GPURenderPipeline {
	if (targetFormat === pipelines.canvasFormat) return pipelines.unified;
	if (targetFormat === "rgba8unorm") return pipelines.unifiedRgba8;
	if (targetFormat === "rgba16float") return pipelines.unifiedRgba16Float;
	return pipelines.unified;
}

/**
 * Derive the local -> pass-texel affine transform directly from the pre-composed
 * GPU transform slot `transforms.getGpuTransform(transformIndex)` and
 * `pass.viewportUniform`, matching `unified.wgsl` and `strip.wgsl`.
 */
export function computePassDeviceTransform(
	pass: RenderPass,
	transforms: TransformTable,
	transformIndex: number,
): DeviceTransform {
	return composeDeviceTransform(
		transforms.getGpuTransform(transformIndex),
		pass.viewportUniform,
	);
}

/**
 * Resolve and memoize a `Path`'s drawable appearance passes per
 * `(path, filterCapabilities)` reference pair.
 */
export function resolveElementAppearancePasses(
	docCaches: Pick<DocumentCaches, "appearancePasses">,
	path: Path,
	filterCapabilities: FilterCapabilityLookup,
): readonly ResolvedAppearancePass[] {
	let byCapabilities = docCaches.appearancePasses.get(path);
	if (!byCapabilities) {
		byCapabilities = new WeakMap();
		docCaches.appearancePasses.set(path, byCapabilities);
	}
	let passes = byCapabilities.get(filterCapabilities);
	if (!passes) {
		passes = resolveAppearancePasses(path, filterCapabilities);
		byCapabilities.set(filterCapabilities, passes);
	}
	return passes;
}

function getFillGeometryHash(
	docCaches: DocumentCaches,
	segments: DrawableSegments,
): number {
	let hash = docCaches.fillGeometryHashes.get(segments);
	if (hash === undefined) {
		hash = hashSegments(segments);
		docCaches.fillGeometryHashes.set(segments, hash);
	}
	return hash;
}

export function drawUnifiedVertices(
	pipelines: PathPipelines,
	pass: RenderPass,
	vertices: VertexSlice | null,
	paintBindGroup?: GPUBindGroup,
	maskBindGroup?: GPUBindGroup,
): void {
	if (!vertices || vertices.vertexCount <= 0) return;
	pass.encoder.setPipeline(selectUnifiedPipeline(pipelines, pass.targetFormat));
	pass.encoder.setBindGroup(0, pass.viewportUniform.bindGroup);
	pass.encoder.setBindGroup(1, pass.transformsBindGroup);
	pass.encoder.setBindGroup(
		2,
		paintBindGroup ?? pipelines.sharedLayouts.dummyPaintBindGroup,
	);
	pass.encoder.setBindGroup(
		3,
		maskBindGroup ?? pipelines.sharedLayouts.dummyMaskBindGroup,
	);
	pass.encoder.setVertexBuffer(
		0,
		vertices.buffer,
		vertices.byteOffset,
		vertices.byteLength,
	);
	pass.encoder.draw(vertices.vertexCount, 1, 0, 0);
}

/**
 * Fill a closed path under the nonzero winding rule using sparse coverage strips.
 */
export function drawPathFill(
	device: GPUDevice,
	paintResources: PaintResources,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	pass: RenderPass,
	segments: DrawableSegments,
	fill: FillColor,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	cacheKey: string,
	paintKey: string,
	cacheVariant: StripCacheVariant = "normal",
	pattern?: PatternPlacement,
): void {
	if (segments.length === 0) return;
	brushRenderer?.ribbons.flush();

	const deviceTransform = computePassDeviceTransform(
		pass,
		transforms,
		transformIndex,
	);
	const scaleBucket = deviceScaleBucket(deviceTransform);
	const geometryHash = getFillGeometryHash(docCaches, segments);

	let outline = docCaches.outline.get(cacheKey, "fill");
	if (
		outline?.kind !== "fill" ||
		outline.geometryHash !== geometryHash ||
		!servesScaleBucket(outline.scaleBucket, scaleBucket)
	) {
		outline = flattenFillOutline(segments, geometryHash, scaleBucket);
		docCaches.outline.set(cacheKey, "fill", outline);
	}
	if (outline.subpathOffsets.length < 2) return;

	let paintBindGroup: GPUBindGroup;
	if (fill.type === "solid") {
		const rgba = colorToRawRGBA(fill.color);
		_stripColorScratch[0] = rgba.r;
		_stripColorScratch[1] = rgba.g;
		_stripColorScratch[2] = rgba.b;
		_stripColorScratch[3] = rgba.a * alphaMultiplier;
		paintBindGroup = paintResources.sharedLayouts.dummyPaintBindGroup;
	} else {
		const resolvedPaintBindGroup = resolveTexturedPaintBindGroup(
			device,
			paintResources,
			arena,
			docCaches,
			canvasTargetCaches,
			fill,
			outline.localBounds,
			buildAppearancePartKey(paintKey, "fill"),
			geometryHash,
			transformIndex,
			0,
			pattern,
		);
		if (!resolvedPaintBindGroup) return;
		_stripColorScratch[0] = 0;
		_stripColorScratch[1] = 0;
		_stripColorScratch[2] = 0;
		_stripColorScratch[3] = alphaMultiplier;
		paintBindGroup = resolvedPaintBindGroup;
	}

	drawOutlineStrips(
		stripRenderer,
		canvasTargetCaches,
		transforms,
		pass,
		outline,
		_stripColorScratch,
		paintBindGroup,
		cacheKey,
		buildStripVariantKey(cacheVariant, "fill"),
		0,
		transformIndex,
		maskBindGroup,
		deviceTransform,
	);
}

/**
 * Tessellate and draw a geometric stroke appearance as nonzero-union coverage strips.
 */
export function drawGeometricStroke(
	device: GPUDevice,
	paintResources: PaintResources,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	pass: RenderPass,
	segments: DrawableSegments,
	strokeColor: StrokeColor,
	shape: GeometricStrokeShape,
	elementId: string,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	cacheKey: string,
	paintKey: string,
	cacheVariant: StripCacheVariant = "normal",
	pattern?: PatternPlacement,
): void {
	if (segments.length === 0) return;
	brushRenderer?.ribbons.flush();

	const deviceTransform = computePassDeviceTransform(
		pass,
		transforms,
		transformIndex,
	);
	const scaleBucket = deviceScaleBucket(deviceTransform);
	const computeStrokeHashAtBucket = (bucket: number): number =>
		hashStrokeGeometry(
			segments,
			shape.width,
			shape.sizeByPressure,
			shape.lineCap,
			shape.lineJoin,
			shape.miterLimit,
			shape.dashArray,
			shape.dashOffset,
			shape.strokeWidths,
			shape.strokeErasure,
			shape.distanceStart,
			shape.distanceEnd,
			bucket,
			shape.align,
		);

	const paramsMode =
		strokeColor.type === "stroke-gradient"
			? strokeColor.mode === "along"
				? 1
				: strokeColor.mode === "across"
					? 2
					: 0
			: 0;
	const outlineKey = buildStrokeOutlineKey(cacheKey, paramsMode !== 0);

	let outline = docCaches.outline.get(elementId, outlineKey);
	let geometryHash = computeStrokeHashAtBucket(
		outline?.kind === "stroke" &&
			servesScaleBucket(outline.scaleBucket, scaleBucket)
			? outline.scaleBucket
			: scaleBucket,
	);
	if (outline?.kind !== "stroke" || outline.geometryHash !== geometryHash) {
		geometryHash = computeStrokeHashAtBucket(scaleBucket);
		outline = tessellateStrokeOutline(
			segments,
			shape,
			paramsMode !== 0,
			geometryHash,
			scaleBucket,
		);
		docCaches.outline.set(elementId, outlineKey, outline);
	}
	if (outline.triangles.length === 0) return;

	let paintBindGroup: GPUBindGroup;
	if (strokeColor.type === "solid") {
		const rgba = colorToRawRGBA(strokeColor.color);
		_stripColorScratch[0] = rgba.r;
		_stripColorScratch[1] = rgba.g;
		_stripColorScratch[2] = rgba.b;
		_stripColorScratch[3] = rgba.a * alphaMultiplier;
		paintBindGroup = paintResources.sharedLayouts.dummyPaintBindGroup;
	} else if (strokeColor.type === "stroke-pattern") {
		const resolvedPaintBindGroup = resolveTexturedPaintBindGroup(
			device,
			paintResources,
			arena,
			docCaches,
			canvasTargetCaches,
			strokeColor.pattern,
			outline.localBounds,
			null,
			geometryHash,
			transformIndex,
			0,
			pattern,
		);
		if (!resolvedPaintBindGroup) return;
		_stripColorScratch[0] = 0;
		_stripColorScratch[1] = 0;
		_stripColorScratch[2] = 0;
		_stripColorScratch[3] = alphaMultiplier;
		paintBindGroup = resolvedPaintBindGroup;
	} else {
		const resolvedPaintBindGroup = resolveTexturedPaintBindGroup(
			device,
			paintResources,
			arena,
			docCaches,
			canvasTargetCaches,
			strokeColor.gradient,
			outline.localBounds,
			`${paintKey}:grad`,
			geometryHash,
			transformIndex,
			paramsMode,
			undefined,
		);
		if (!resolvedPaintBindGroup) return;
		_stripColorScratch[0] = 0;
		_stripColorScratch[1] = 0;
		_stripColorScratch[2] = 0;
		_stripColorScratch[3] = alphaMultiplier;
		paintBindGroup = resolvedPaintBindGroup;
	}

	drawOutlineStrips(
		stripRenderer,
		canvasTargetCaches,
		transforms,
		pass,
		outline,
		_stripColorScratch,
		paintBindGroup,
		elementId,
		buildStripVariantKey(cacheVariant, cacheKey),
		paramsMode,
		transformIndex,
		maskBindGroup,
		deviceTransform,
	);
}

/**
 * Draw pre-resolved appearance passes of `path` in paint order, routing fills
 * and geometric strokes to sparse strips. Ribbon strokes are batched, and the
 * batch is drawn before anything of another kind.
 *
 * Returns `true` while the texture of a brush is on its way: a file that is
 * decoded, or a def that is not drawn yet.
 */
export function drawPathAppearances(
	device: GPUDevice,
	paintResources: PaintResources,
	arena: BufferArena,
	stripRenderer: StripRenderer,
	brushRenderer: BrushRenderer | null,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	resources: Readonly<Record<string, DocumentResource>>,
	pass: RenderPass,
	path: Path,
	passes: readonly ResolvedAppearancePass[],
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	isTransient: boolean,
	cacheVariant: StripCacheVariant = "normal",
): boolean {
	let hasPendingAsyncResources = false;

	for (const {
		appearance,
		path: drawn,
		cacheKey,
		paintKey,
		pattern,
	} of passes) {
		const appAlpha = alphaMultiplier * appearance.opacity;
		const segments = drawn.segments;

		if (appearance.processor === "fill") {
			const fillColor = (appearance as FillAppearance).paramData.params.fill;
			if (!fillColor) continue;
			drawPathFill(
				device,
				paintResources,
				arena,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				pass,
				segments,
				fillColor,
				transformIndex,
				maskBindGroup,
				appAlpha,
				cacheKey,
				paintKey,
				cacheVariant,
				pattern,
			);
			continue;
		}

		const strokeApp = appearance as StrokeAppearance;
		const strokeColor = strokeApp.paramData.params.strokeColor;
		if (!strokeColor) continue;

		const settings =
			strokeApp.paramData.params.brushSettings ?? createStrokeBrushSettings(1);
		if (settings.engine === "geometric") {
			drawGeometricStroke(
				device,
				paintResources,
				arena,
				stripRenderer,
				brushRenderer,
				docCaches,
				canvasTargetCaches,
				transforms,
				pass,
				segments,
				strokeColor,
				resolveGeometricStrokeShape(drawn, settings),
				path.id,
				transformIndex,
				maskBindGroup,
				appAlpha,
				buildAppearancePartKey(cacheKey, "stroke"),
				buildAppearancePartKey(paintKey, "stroke"),
				cacheVariant,
				pattern,
			);
			continue;
		}

		if (!brushRenderer) continue;

		const { isTipPending, isPending } = requestBrushTextures(
			brushRenderer.textures,
			settings,
			resources,
		);
		hasPendingAsyncResources ||= isPending;
		if (isTipPending) continue;

		const bindings: BrushDrawBindings = {
			uniformBuffer: pass.viewportUniform.buffer,
			transformsBindGroup: pass.transformsBindGroup,
			maskBindGroup,
		};
		const stroke = {
			path,
			segments,
			strokeColor,
			settings,
			alphaMultiplier: appAlpha,
			transformIndex,
			appearanceUid: strokeApp.uid,
			isTransient,
		};
		if (settings.engine === "ribbon") {
			brushRenderer.ribbons.enqueue(pass.encoder, stroke, bindings);
		} else {
			brushRenderer.ribbons.flush();
			brushRenderer.dabs.render(pass.encoder, stroke, bindings, docCaches);
		}
	}

	return hasPendingAsyncResources;
}

export function drawPath(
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
	pass: RenderPass,
	path: Path,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	isTransient: boolean,
	cacheVariant: StripCacheVariant = "normal",
): boolean {
	const passes = resolveElementAppearancePasses(
		docCaches,
		path,
		filterCapabilities,
	);
	if (passes.length === 0) return false;
	return drawPathAppearances(
		device,
		paintResources,
		arena,
		stripRenderer,
		brushRenderer,
		docCaches,
		canvasTargetCaches,
		transforms,
		resources,
		pass,
		path,
		passes,
		transformIndex,
		maskBindGroup,
		alphaMultiplier,
		isTransient,
		cacheVariant,
	);
}

export function drawCompoundPath(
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
	compoundPath: CompoundPath,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	alphaMultiplier: number,
	isTransient: boolean,
	isMaskRender = false,
	cacheVariant: StripCacheVariant = isMaskRender ? "mask" : "normal",
): boolean {
	const segments = bakeDrawnCompoundPathSegments(
		compoundPath,
		(id) => elementsMap.get(id),
		filterCapabilities,
	);
	if (segments.length === 0) return false;

	const renderPath = createCompoundPathRenderPath(
		compoundPath,
		segments,
		geometryFilters(compoundPath, filterCapabilities),
		isMaskRender,
	);
	renderPath.id = `${compoundPath.id}::render`;

	return drawPath(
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
		renderPath,
		transformIndex,
		maskBindGroup,
		alphaMultiplier,
		isTransient,
		cacheVariant,
	);
}

/**
 * Start to load every picture that a brush paints with. A stroke without its tip
 * cannot be drawn. `isPending` tells of the others too, such as the grain.
 */
export function requestBrushTextures(
	textures: BrushTextureStore,
	settings: BrushSettings,
	resources?: Readonly<Record<string, DocumentResource>>,
): { readonly isTipPending: boolean; readonly isPending: boolean } {
	const isMissing = (uid: string | null) =>
		uid !== null && !ensureBrushTexture(textures, uid, resources);
	const isTipPending = isMissing(resolveBrushTextureUid(settings, textures));
	const { tip, grain } = settings;
	// Only a file can stand for the other sources of a tip.
	const others = [
		...(tip?.kind === "image"
			? [...tip.sources.slice(1), tip.startSource, tip.endSource]
			: []),
		grain?.source,
	].flatMap((source) => (source?.kind === "file" ? [source.resourceUid] : []));
	const missing = others.filter(isMissing);
	return { isTipPending, isPending: isTipPending || missing.length > 0 };
}

/**
 * Ensure a brush tip/ribbon/grain texture is resident in `textureStore`.
 * Returns `false` while the texture is on its way. It returns `true` when there
 * is nothing to wait for, also when the document lacks the file or it cannot be
 * read.
 */
export function ensureBrushTexture(
	textureStore: BrushTextureStore,
	textureResourceUid: string,
	resources?: Readonly<Record<string, DocumentResource>>,
): boolean {
	if (textureStore.hasTexture(textureResourceUid)) return true;
	if (isDefTextureUid(textureResourceUid)) return false;

	const resource = resources?.[textureResourceUid];
	if (!resource || !isBinaryResource(resource)) {
		return true;
	}

	return !textureStore.requestEmbeddedFile(
		textureResourceUid,
		resource.bin as Uint8Array<ArrayBuffer>,
		resource.mimeType,
	);
}

// Helpers

function resolveTexturedPaintBindGroup(
	device: GPUDevice,
	paintResources: PaintResources,
	arena: BufferArena,
	docCaches: DocumentCaches,
	canvasTargetCaches: CanvasTargetCaches | null,
	fill: TexturedFill,
	bounds: LocalBounds,
	cacheKey: string | null,
	geometryHash: number,
	transformIndex: number,
	strokeGradientMode: number,
	pattern: PatternPlacement | undefined,
): GPUBindGroup | null {
	const gradientCache = canvasTargetCaches?.gradient ?? null;
	if (fill.type === "pattern") {
		if (!fill.defId) return null;
		const defEntry = docCaches.defs.getPattern(fill.defId);
		if (!defEntry) return null;
		return acquirePaintBindGroup(
			device,
			paintResources,
			arena,
			gradientCache,
			fill,
			bounds[0],
			bounds[1],
			bounds[2],
			bounds[3],
			null,
			geometryHash,
			transformIndex,
			0,
			defEntry.texture,
			defEntry.tileWorldSize.width,
			defEntry.tileWorldSize.height,
			pattern?.anchor,
			pattern?.transform,
		);
	}

	return acquirePaintBindGroup(
		device,
		paintResources,
		arena,
		gradientCache,
		fill,
		bounds[0],
		bounds[1],
		bounds[2],
		bounds[3],
		cacheKey,
		geometryHash,
		transformIndex,
		strokeGradientMode,
	);
}

function drawOutlineStrips(
	stripRenderer: StripRenderer,
	canvasTargetCaches: CanvasTargetCaches | null,
	transforms: TransformTable,
	pass: RenderPass,
	outline: OutlineEntry,
	color: StripColor,
	paintBindGroup: GPUBindGroup,
	elementId: string,
	variantKey: string,
	paramsMode: number,
	transformIndex: number,
	maskBindGroup: GPUBindGroup,
	deviceTransform: DeviceTransform,
): void {
	const transformsBuffer = transforms.transformsBuffer;
	if (!transformsBuffer) return;

	const anchorX = Math.floor(deviceTransform.e);
	const anchorY = Math.floor(deviceTransform.f);
	_localDeviceTransformScratch.a = deviceTransform.a;
	_localDeviceTransformScratch.b = deviceTransform.b;
	_localDeviceTransformScratch.c = deviceTransform.c;
	_localDeviceTransformScratch.d = deviceTransform.d;
	_localDeviceTransformScratch.e = deviceTransform.e - anchorX;
	_localDeviceTransformScratch.f = deviceTransform.f - anchorY;

	_passRectProbe.x0 = -anchorX;
	_passRectProbe.y0 = -anchorY;
	_passRectProbe.x1 = pass.viewportUniform.width - anchorX;
	_passRectProbe.y1 = pass.viewportUniform.height - anchorY;

	const stripCache = canvasTargetCaches?.strip ?? null;
	let strips: ResidentStrips | null = null;
	if (stripCache) {
		_stripKeyProbe.geometryHash = outline.geometryHash;
		_stripKeyProbe.scaleBucket = outline.scaleBucket;
		_stripKeyProbe.a = _localDeviceTransformScratch.a;
		_stripKeyProbe.b = _localDeviceTransformScratch.b;
		_stripKeyProbe.c = _localDeviceTransformScratch.c;
		_stripKeyProbe.d = _localDeviceTransformScratch.d;
		_stripKeyProbe.fracX = Math.round(
			_localDeviceTransformScratch.e * PHASE_STEPS,
		);
		_stripKeyProbe.fracY = Math.round(
			_localDeviceTransformScratch.f * PHASE_STEPS,
		);
		_stripKeyProbe.paramsMode = paramsMode;

		const cached = stripCache.find(
			elementId,
			variantKey,
			_stripKeyProbe,
			_passRectProbe,
		);
		if (cached) {
			strips = cached.strips;
		} else {
			const grown = computeStripGenerationClip(
				_passRectProbe,
				outline.localBounds,
				_localDeviceTransformScratch,
				true,
			);
			const capacity = estimateStripLayoutCapacity(grown.clip);
			const { coverage, clip } = stripRenderer.canHold(
				capacity.slots,
				capacity.strips,
				paramsMode !== 0,
			)
				? grown
				: computeStripGenerationClip(
						_passRectProbe,
						outline.localBounds,
						_localDeviceTransformScratch,
						false,
					);
			strips = stripRenderer.upload(
				rasterizeOutlineToStrips(
					outline,
					_localDeviceTransformScratch,
					clip,
					paramsMode,
				),
			);
			if (!strips) return;
			stripCache.set(elementId, variantKey, {
				key: { ..._stripKeyProbe },
				coverage,
				strips,
			});
		}
	} else {
		const { clip } = computeStripGenerationClip(
			_passRectProbe,
			outline.localBounds,
			_localDeviceTransformScratch,
			false,
		);
		strips = stripRenderer.upload(
			rasterizeOutlineToStrips(
				outline,
				_localDeviceTransformScratch,
				clip,
				paramsMode,
			),
		);
		if (!strips) return;
	}

	stripRenderer.draw(
		pass.encoder,
		strips,
		anchorX,
		anchorY,
		transformIndex,
		color,
		pass.viewportUniform.bindGroup,
		transformsBuffer,
		paintBindGroup,
		maskBindGroup,
	);
}

function rasterizeOutlineToStrips(
	outline: OutlineEntry,
	transform: DeviceTransform,
	clip: ClipRect,
	paramsMode: number,
): StripBatch {
	const lines = _stripRasterizer.lines;
	lines.reset();
	if (outline.kind === "fill") {
		appendFillLines(
			lines,
			outline.points,
			outline.subpathOffsets,
			transform,
			clip,
		);
	} else {
		appendTriangleSoupLines(lines, outline.triangles, transform, clip);
	}
	const batch = _stripRasterizer.rasterize(clip, {
		denseOnly: paramsMode !== 0,
	});
	if (paramsMode !== 0 && outline.kind === "stroke" && outline.params) {
		binStrokeParams(batch, outline.triangles, outline.params, transform, clip);
	}
	return batch;
}

function flattenFillOutline(
	segments: DrawableSegments,
	geometryHash: number,
	scaleBucket: number,
): FillOutline {
	const curveTolerance = localCurveTolerance(scaleBucket);
	const points: number[] = [];
	const offsets: number[] = [0];
	for (const subPath of splitIntoSubPaths(segments)) {
		const flat = cleanupPolygonPoints(
			flattenBezierPath(subPath, { curveTolerance }),
		);
		if (flat.length < 6) continue;
		for (const v of flat) points.push(v);
		offsets.push(points.length / 2);
	}
	return {
		kind: "fill",
		geometryHash,
		scaleBucket,
		localBounds: computeOutlineBounds(points),
		points: Float32Array.from(points),
		subpathOffsets: Int32Array.from(offsets),
	};
}

function servesScaleBucket(kept: number, wanted: number): boolean {
	return kept >= wanted && kept - wanted <= OUTLINE_REUSE_BUCKETS;
}

function tessellateStrokeOutline(
	segments: DrawableSegments,
	shape: GeometricStrokeShape,
	wantArcParams: boolean,
	geometryHash: number,
	scaleBucket: number,
): StrokeOutline {
	const { triangles, params } = tessellateGeometricStroke(
		segments,
		shape,
		scaleBucket,
		wantArcParams,
	);
	return {
		kind: "stroke",
		geometryHash,
		scaleBucket,
		localBounds: computeOutlineBounds(triangles),
		triangles: Float32Array.from(triangles),
		params: wantArcParams ? Float32Array.from(params) : null,
	};
}

function computeOutlineBounds(points: readonly number[]): LocalBounds {
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (let i = 0; i + 1 < points.length; i += 2) {
		const x = points[i];
		const y = points[i + 1];
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	return points.length < 2 ? [0, 0, 0, 0] : [minX, minY, maxX, maxY];
}

function computeStripGenerationClip(
	passRect: ClipRect,
	localBounds: LocalBounds,
	transform: DeviceTransform,
	grow: boolean,
): { coverage: ClipRect; clip: ClipRect } {
	const passWidth = grow ? passRect.x1 - passRect.x0 : 0;
	const passHeight = grow ? passRect.y1 - passRect.y0 : 0;
	const coverage = alignRectToTiles({
		x0: passRect.x0 - passWidth,
		y0: passRect.y0 - passHeight,
		x1: passRect.x1 + passWidth,
		y1: passRect.y1 + passHeight,
	});
	let minX = Number.POSITIVE_INFINITY;
	let minY = Number.POSITIVE_INFINITY;
	let maxX = Number.NEGATIVE_INFINITY;
	let maxY = Number.NEGATIVE_INFINITY;
	for (const [lx, ly] of [
		[localBounds[0], localBounds[1]],
		[localBounds[2], localBounds[1]],
		[localBounds[0], localBounds[3]],
		[localBounds[2], localBounds[3]],
	]) {
		const x = transform.a * lx + transform.c * ly + transform.e;
		const y = transform.b * lx + transform.d * ly + transform.f;
		if (x < minX) minX = x;
		if (y < minY) minY = y;
		if (x > maxX) maxX = x;
		if (y > maxY) maxY = y;
	}
	const clip = alignRectToTiles({
		x0: Math.max(coverage.x0, minX - 1),
		y0: Math.max(coverage.y0, minY - 1),
		x1: Math.min(coverage.x1, maxX + 1),
		y1: Math.min(coverage.y1, maxY + 1),
	});
	return { coverage, clip };
}

function estimateStripLayoutCapacity(clip: ClipRect): {
	slots: number;
	strips: number;
} {
	const tiles =
		((clip.x1 - clip.x0) / TILE_SIZE) * ((clip.y1 - clip.y0) / TILE_SIZE);
	return { slots: tiles * TILE_SIZE, strips: tiles };
}

function alignRectToTiles(rect: ClipRect): ClipRect {
	const x0 = Math.floor(rect.x0 / TILE_SIZE) * TILE_SIZE;
	const y0 = Math.floor(rect.y0 / TILE_SIZE) * TILE_SIZE;
	return {
		x0,
		y0,
		x1: Math.max(x0 + TILE_SIZE, Math.ceil(rect.x1 / TILE_SIZE) * TILE_SIZE),
		y1: Math.max(y0 + TILE_SIZE, Math.ceil(rect.y1 / TILE_SIZE) * TILE_SIZE),
	};
}

function cleanupPolygonPoints(points: number[]): number[] {
	if (points.length < 4) return points;

	const EPSILON = 0.001;
	const result: number[] = [];
	let lastX: number | null = null;
	let lastY: number | null = null;

	for (let i = 0; i < points.length / 2; i++) {
		const x = points[i * 2];
		const y = points[i * 2 + 1];
		if (
			lastX === null ||
			lastY === null ||
			Math.abs(x - lastX) > EPSILON ||
			Math.abs(y - lastY) > EPSILON
		) {
			result.push(x, y);
			lastX = x;
			lastY = y;
		}
	}

	const count = result.length / 2;
	if (
		count >= 2 &&
		Math.abs(result[0] - result[(count - 1) * 2]) < EPSILON &&
		Math.abs(result[1] - result[(count - 1) * 2 + 1]) < EPSILON
	) {
		result.pop();
		result.pop();
	}

	return result;
}
