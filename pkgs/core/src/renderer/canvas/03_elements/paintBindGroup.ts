import type { StructuredView } from "webgpu-utils";
import {
	colorToRawRGBA,
	type PatternFill,
	type TexturedFill,
} from "../../../schema";
import {
	type Affine2D,
	composeAffine,
	IDENTITY_AFFINE,
} from "../../../utils/geometry/space/affine";
import type { GradientTextureGenerator } from "../../generators/GradientTextureGenerator";
import type { MeshGradientTextureGenerator } from "../../generators/MeshGradientTextureGenerator";
import type { BufferArena } from "../00_gpu/BufferArena";
import type { SharedBindLayouts } from "../00_gpu/SharedBindLayouts";
import {
	type GradientCache,
	hashGradientDraw,
} from "../01_caches/GradientCache";

export interface PaintResources {
	readonly sharedLayouts: SharedBindLayouts;
	readonly uniformView: StructuredView;
	readonly stopsView: StructuredView;
	readonly freeGradientGenerator: GradientTextureGenerator | null;
	readonly meshGradientGenerator: MeshGradientTextureGenerator | null;
}

const MAX_GRADIENT_STOPS = 16;
const FREE_GRADIENT_TEXTURE_SIZE = 256;

const GRADIENT_TYPE_INDEX: Record<TexturedFill["type"], number> = {
	linear: 1,
	radial: 2,
	free: 3,
	mesh: 4,
	pattern: 5,
};

const _boundsMinScratch: [number, number] = [0, 0];
const _boundsMaxScratch: [number, number] = [0, 0];
const _patternAnchorScratch: [number, number] = [0, 0];
const _linearStartScratch: [number, number] = [0, 0];
const _linearEndScratch: [number, number] = [0, 0];
const _radialCenterScratch: [number, number] = [0, 0];
const _radialFocalScratch: [number, number] = [0, 0];
const _patternCol0Scratch: [number, number] = [0, 0];
const _patternCol1Scratch: [number, number] = [0, 0];
const _patternCol2Scratch: [number, number] = [0, 0];

export function createPaintResources(
	sharedLayouts: SharedBindLayouts,
	freeGradientGenerator: GradientTextureGenerator | null = null,
	meshGradientGenerator: MeshGradientTextureGenerator | null = null,
): PaintResources {
	return {
		sharedLayouts,
		uniformView: sharedLayouts.paintReflection.createUniformView(),
		stopsView:
			sharedLayouts.paintReflection.createColorStopsView(MAX_GRADIENT_STOPS),
		freeGradientGenerator,
		meshGradientGenerator,
	};
}

/**
 * Build or reuse the `@group(2)` paint bind group for a textured fill or stroke
 * over `(boundsMinX, boundsMinY)..(boundsMaxX, boundsMaxY)` in element-local
 * coordinates.
 *
 * Linear and radial gradients keep their buffers in `gradientCache` where there
 * is one. The buffers of every other draw last for one submit.
 */
export function acquirePaintBindGroup(
	device: GPUDevice,
	paintResources: PaintResources,
	arena: BufferArena,
	gradientCache: GradientCache | null,
	fill: TexturedFill,
	boundsMinX: number,
	boundsMinY: number,
	boundsMaxX: number,
	boundsMaxY: number,
	cacheKey: string | null,
	geometryHash: number | null,
	transformIndex: number,
	strokeGradientMode: number,
	patternTexture: GPUTexture | null = null,
	patternTileWidth = 1,
	patternTileHeight = 1,
	patternAnchor?: [number, number],
	patternLocalTransform?: Affine2D,
): GPUBindGroup {
	_boundsMinScratch[0] = boundsMinX;
	_boundsMinScratch[1] = boundsMinY;
	_boundsMaxScratch[0] = boundsMaxX;
	_boundsMaxScratch[1] = boundsMaxY;

	const cacheable =
		gradientCache !== null &&
		cacheKey !== null &&
		geometryHash !== null &&
		fill.type !== "free" &&
		fill.type !== "mesh" &&
		fill.type !== "pattern";
	const fingerprint = cacheable
		? hashGradientDraw(
				fill,
				_boundsMinScratch,
				_boundsMaxScratch,
				(geometryHash * 31 + strokeGradientMode) | 0,
				transformIndex,
			)
		: 0;

	if (cacheable) {
		const cached = gradientCache.get(cacheKey);
		if (cached && cached.fingerprint === fingerprint) {
			return cached.bindGroup;
		}
	}

	const { sharedLayouts, uniformView, stopsView } = paintResources;
	const isPattern = fill.type === "pattern";
	let anchor: [number, number];
	if (patternAnchor) {
		anchor = patternAnchor;
	} else {
		_patternAnchorScratch[0] = boundsMinX;
		_patternAnchorScratch[1] = boundsMaxY;
		anchor = _patternAnchorScratch;
	}
	const patternMatrix = isPattern
		? computePatternTileMatrix(fill, anchor, patternLocalTransform)
		: IDENTITY_AFFINE;
	const stopCount =
		fill.type === "linear" || fill.type === "radial"
			? Math.min(fill.stops.length, MAX_GRADIENT_STOPS)
			: 0;

	if (fill.type === "linear") {
		_linearStartScratch[0] = fill.x1;
		_linearStartScratch[1] = fill.y1;
		_linearEndScratch[0] = fill.x2;
		_linearEndScratch[1] = fill.y2;
	} else {
		_linearStartScratch[0] = 0;
		_linearStartScratch[1] = 0;
		_linearEndScratch[0] = 0;
		_linearEndScratch[1] = 0;
	}

	if (fill.type === "radial") {
		_radialCenterScratch[0] = fill.cx;
		_radialCenterScratch[1] = fill.cy;
		_radialFocalScratch[0] = fill.focalX ?? fill.cx;
		_radialFocalScratch[1] = fill.focalY ?? fill.cy;
	} else {
		_radialCenterScratch[0] = 0;
		_radialCenterScratch[1] = 0;
		_radialFocalScratch[0] = 0;
		_radialFocalScratch[1] = 0;
	}

	_patternCol0Scratch[0] = patternMatrix.a;
	_patternCol0Scratch[1] = patternMatrix.b;
	_patternCol1Scratch[0] = patternMatrix.c;
	_patternCol1Scratch[1] = patternMatrix.d;
	_patternCol2Scratch[0] = patternMatrix.e;
	_patternCol2Scratch[1] = patternMatrix.f;

	uniformView.set({
		gradientType: GRADIENT_TYPE_INDEX[fill.type] ?? 0,
		stopCount,
		meshFaceCount: fill.type === "mesh" ? fill.faces.length : 0,
		strokeGradientMode,
		linearStart: _linearStartScratch,
		linearEnd: _linearEndScratch,
		radialCenter: _radialCenterScratch,
		radialRadiusX: fill.type === "radial" ? fill.radiusX : 0,
		radialRadiusY: fill.type === "radial" ? fill.radiusY : 0,
		radialRotation: fill.type === "radial" ? fill.rotation : 0,
		radialFocal: _radialFocalScratch,
		boundsMin: _boundsMinScratch,
		boundsMax: _boundsMaxScratch,
		patternMatrixCol0: _patternCol0Scratch,
		patternMatrixCol1: _patternCol1Scratch,
		patternMatrixCol2: _patternCol2Scratch,
		patternTileWidth: isPattern ? Math.max(1e-6, patternTileWidth) : 1,
		patternTileHeight: isPattern ? Math.max(1e-6, patternTileHeight) : 1,
	});

	new Uint8Array(stopsView.arrayBuffer).fill(0);
	if (fill.type === "linear" || fill.type === "radial") {
		const stopsData: Array<{
			offset: number;
			r: number;
			g: number;
			b: number;
			a: number;
			midpoint: number;
		}> = [];
		for (let i = 0; i < stopCount; i++) {
			const stop = fill.stops[i];
			const rgba = colorToRawRGBA(stop.color);
			stopsData.push({
				offset: stop.offset,
				r: rgba.r,
				g: rgba.g,
				b: rgba.b,
				a: rgba.a,
				midpoint: stop.midpoint,
			});
		}
		stopsView.set(stopsData);
	}

	let uniformBuffer: GPUBuffer;
	let stopsBuffer: GPUBuffer;
	if (cacheable) {
		uniformBuffer = device.createBuffer({
			label: `Gradient Cache Uniform [${cacheKey}]`,
			size: uniformView.arrayBuffer.byteLength,
			usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
		});
		stopsBuffer = device.createBuffer({
			label: `Gradient Cache Stops [${cacheKey}]`,
			size: stopsView.arrayBuffer.byteLength,
			usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
		});
		device.queue.writeBuffer(uniformBuffer, 0, uniformView.arrayBuffer);
		device.queue.writeBuffer(stopsBuffer, 0, stopsView.arrayBuffer);
	} else {
		uniformBuffer = arena.writeUniform(uniformView.arrayBuffer).buffer;
		stopsBuffer = arena.writeStorage(stopsView.arrayBuffer).buffer;
	}

	const meshPreparedData =
		fill.type === "mesh"
			? (paintResources.meshGradientGenerator?.prepareMeshGradientData(fill) ??
				null)
			: null;
	const customTexture =
		fill.type === "free"
			? (paintResources.freeGradientGenerator?.generateMeshTexture(
					fill,
					FREE_GRADIENT_TEXTURE_SIZE,
					FREE_GRADIENT_TEXTURE_SIZE,
				) ?? null)
			: fill.type === "pattern" && patternTexture
				? patternTexture
				: null;
	const textureView = customTexture
		? customTexture.createView()
		: sharedLayouts.dummyPaintTextureView;

	const bindGroup = device.createBindGroup({
		label: "Paint BindGroup",
		layout: sharedLayouts.paint,
		entries: [
			{ binding: 0, resource: { buffer: uniformBuffer } },
			{ binding: 1, resource: { buffer: stopsBuffer } },
			{ binding: 2, resource: textureView },
			{ binding: 3, resource: sharedLayouts.linearSampler },
			{
				binding: 4,
				resource: {
					buffer:
						meshPreparedData?.vertexBuffer ??
						sharedLayouts.dummyPaintStorageBuffer,
				},
			},
			{
				binding: 5,
				resource: {
					buffer:
						meshPreparedData?.faceBuffer ??
						sharedLayouts.dummyPaintStorageBuffer,
				},
			},
			{
				binding: 6,
				resource: {
					buffer:
						meshPreparedData?.edgeCurveBuffer ??
						sharedLayouts.dummyPaintStorageBuffer,
				},
			},
		],
	});

	if (cacheable) {
		gradientCache.set(cacheKey, {
			uniformBuffer,
			stopsBuffer,
			bindGroup,
			fingerprint,
		});
	}

	return bindGroup;
}

// Helpers

/**
 * Affine mapping local geometry coordinates to pattern tile space: anchor at
 * `anchor`, flip Y so tile rows run top-to-bottom, and apply the fill's offset,
 * rotation, and scale. `localTransform` runs first when present.
 */
function computePatternTileMatrix(
	fill: PatternFill,
	anchor: [number, number],
	localTransform: Affine2D | undefined,
): Affine2D {
	const cos = Math.cos(-fill.rotation);
	const sin = Math.sin(-fill.rotation);
	const sx = 1 / Math.max(Math.abs(fill.scaleX), 1e-6);
	const sy = 1 / Math.max(Math.abs(fill.scaleY), 1e-6);
	const placement: Affine2D = {
		a: sx * cos,
		b: sy * sin,
		c: sx * sin,
		d: -sy * cos,
		e:
			sx *
			(cos * (-anchor[0] - fill.offsetX) - sin * (anchor[1] - fill.offsetY)),
		f:
			sy *
			(sin * (-anchor[0] - fill.offsetX) + cos * (anchor[1] - fill.offsetY)),
	};
	return localTransform ? composeAffine(placement, localTransform) : placement;
}
