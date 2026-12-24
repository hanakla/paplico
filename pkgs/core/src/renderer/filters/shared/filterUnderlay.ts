import { expandBounds } from "../../../utils/geometry/primitives/box";
import { computeQuadProjectiveWeights } from "../../../utils/geometry/space/quadProjection";
import {
	computeQuadBounds,
	createBorrowedTextureRef,
	createFrameTextureRef,
	FULL_BLIT_UV_RECT,
} from "../../canvas/00_gpu/RenderSurface";
import { getBytesPerTexel } from "../../canvas/00_gpu/TexturePool";
import type { AppearanceCacheEntry } from "../../canvas/01_caches/AppearanceCache";
import type {
	FilterCoverage,
	FilterUnderlay,
	FilterUnderlayPassBindings,
} from "../../canvas/02_primitives/FilterRenderer";
import { type FilterHost, FilterIO } from "./FilterHost";
import { COVERAGE_PLACE_SHADER } from "./filterUnderlay.wgsl";

/** Longest allowed side of an underlay, in texels. */
const MAX_UNDERLAY_TEXTURE_SIDE = 4096;

/** Cross-frame cached underlay: the texture and the world bounds it spans. */
interface UnderlayCacheEntry extends AppearanceCacheEntry {
	readonly kind: "filter-underlay";
	readonly texture: GPUTexture;
	readonly bounds: FilterUnderlay["bounds"];
}

/**
 * Make the function that draws what a filter adds beneath an element, from the
 * silhouette of the element.
 *
 * Every input is independent of the backdrop and of the position of the view, so
 * the result is kept in the appearance cache of the element: panning a glass
 * solid composites its refraction again, but does not blur its shadow again.
 */
export function createUnderlayBaker(host: FilterHost): (
	bindings: FilterUnderlayPassBindings,
	/** Appearance that the result is kept for. */
	uid: string,
	/** Identifies the filter and its parameters. */
	paramsHash: string,
	/** World distance that the result reaches past the silhouette. */
	getMargin: (bounds: { width: number; height: number }) => number,
	draw: (io: FilterIO) => void,
) => FilterUnderlay | null {
	const placeCoverage = createCoveragePlacer(host);
	return (bindings, uid, paramsHash, getMargin, draw) => {
		const { coverage, rasterScale, appearanceCache } = bindings;
		const quadBounds = computeQuadBounds(coverage.quad);
		const bounds = expandBounds(quadBounds, getMargin(quadBounds));
		if (!(bounds.width > 0) || !(bounds.height > 0)) return null;

		// One scale for both axes. A filter steps a blur in texels along each axis,
		// so axes of different densities would blur different world distances.
		// Clamping the long side of a wide solid therefore shrinks both sides.
		const spatialScale = Math.min(
			rasterScale,
			MAX_UNDERLAY_TEXTURE_SIDE / bounds.width,
			MAX_UNDERLAY_TEXTURE_SIDE / bounds.height,
		);
		const width = Math.max(Math.ceil(bounds.width * spatialScale), 1);
		const height = Math.max(Math.ceil(bounds.height * spatialScale), 1);

		const hash = [
			bindings.coverageHash,
			spatialScale.toFixed(4),
			coverage.quad
				.map(({ x, y }) => `${x.toFixed(3)},${y.toFixed(3)}`)
				.join(";"),
			paramsHash,
		].join("|");
		const cached = appearanceCache?.get(uid);
		if (isUnderlayEntry(cached) && cached.hash === hash) {
			return createUnderlay(cached.texture, cached.bounds);
		}

		const usage =
			GPUTextureUsage.RENDER_ATTACHMENT |
			GPUTextureUsage.TEXTURE_BINDING |
			GPUTextureUsage.COPY_SRC |
			GPUTextureUsage.COPY_DST;
		const { texturePool } = bindings;
		const borrow = (label: string) =>
			texturePool.acquireExact(width, height, host.format, 1, usage, label);
		// A cached texture outlives the frame, so it cannot come from the pool.
		const target = appearanceCache
			? bindings.device.createTexture({
					label: "Filter Underlay",
					size: { width, height },
					format: host.format,
					usage,
				})
			: borrow("Filter Underlay");
		const source = borrow("Filter Underlay Silhouette");
		const io = new FilterIO({
			device: bindings.device,
			commandEncoder: bindings.commandEncoder,
			bufferArena: bindings.bufferArena,
			texturePool: bindings.texturePool,
			profiler: bindings.profiler,
			timingLabel: bindings.timingLabel,
			sourceTexture: source,
			targetTexture: target,
			sceneInfo: { textureSize: { width, height }, dpiScale: spatialScale },
			sourceWorldSize: bounds,
			coordinateSpace: {
				worldSize: bounds,
				sourceOffset: { x: 0, y: 0 },
			},
		});
		try {
			placeCoverage(io, coverage, bounds);
			draw(io);
		} catch (error) {
			if (appearanceCache) target.destroy();
			else texturePool.release(target);
			throw error;
		} finally {
			io.releaseScratchTextures();
			texturePool.release(source);
		}

		if (!appearanceCache) {
			return {
				texture: createFrameTextureRef(target, (texture) =>
					texturePool.release(texture),
				),
				bounds,
				uvRect: FULL_BLIT_UV_RECT,
			};
		}
		const entry: UnderlayCacheEntry = {
			kind: "filter-underlay",
			hash,
			bytes: width * height * getBytesPerTexel(host.format),
			texture: target,
			bounds,
			destroy: () => target.destroy(),
		};
		appearanceCache.set(uid, entry);
		return createUnderlay(target, bounds);
	};
}

// Helpers

/** The cache entry owns the texture, so the end of the frame must leave it. */
function createUnderlay(
	texture: GPUTexture,
	bounds: FilterUnderlay["bounds"],
): FilterUnderlay {
	return {
		texture: createBorrowedTextureRef(texture, "appearance-cache"),
		bounds,
		uvRect: FULL_BLIT_UV_RECT,
	};
}

function isUnderlayEntry(
	entry: AppearanceCacheEntry | undefined,
): entry is UnderlayCacheEntry {
	return (
		entry !== undefined && "kind" in entry && entry.kind === "filter-underlay"
	);
}

/**
 * Draws the world quad of a silhouette into the source of `io`, which spans
 * `bounds`. Drawing the quad as geometry keeps the mask of a rotated solid
 * projective, and leaves the margin around it transparent.
 */
function createCoveragePlacer(
	host: FilterHost,
): (
	io: FilterIO,
	coverage: FilterCoverage,
	bounds: FilterUnderlay["bounds"],
) => void {
	const { device } = host;
	const { module, uniformViews } = host.compileShader(
		"Filter Underlay Place",
		COVERAGE_PLACE_SHADER,
	);
	const layout = device.createBindGroupLayout({
		label: "Filter Underlay Place Bind Group Layout",
		entries: [
			{
				binding: 0,
				visibility: GPUShaderStage.VERTEX,
				buffer: { type: "uniform" },
			},
		],
	});
	const pipeline = device.createRenderPipeline({
		label: "Filter Underlay Place Pipeline",
		layout: device.createPipelineLayout({
			bindGroupLayouts: [host.frameBindGroupLayout, layout],
		}),
		vertex: { module, entryPoint: "placeVertexMain" },
		fragment: {
			module,
			entryPoint: "fragmentMain",
			targets: [{ format: host.format }],
		},
		primitive: { topology: "triangle-list" },
	});
	return (io, { quad, uvRect, texture }, bounds) => {
		const ndc = quad.map(({ x, y }): [number, number] => [
			((x - bounds.minX) / bounds.width) * 2 - 1,
			1 - ((bounds.maxY - y) / bounds.height) * 2,
		]);
		uniformViews.uniforms.set({
			cornersTlTr: [...ndc[0], ...ndc[1]],
			cornersBrBl: [...ndc[2], ...ndc[3]],
			uvRect: [uvRect.minU, uvRect.minV, uvRect.maxU, uvRect.maxV],
			quadQ: computeQuadProjectiveWeights(quad),
		});
		const pass = io.commandEncoder.beginRenderPass({
			label: "Filter Underlay Place Pass",
			colorAttachments: [
				{
					view: io.source.createView(),
					loadOp: "clear",
					storeOp: "store",
					clearValue: { r: 0, g: 0, b: 0, a: 0 },
				},
			],
		});
		pass.setPipeline(pipeline);
		pass.setBindGroup(0, io.createFrameBindGroup(texture, io.source));
		pass.setBindGroup(
			1,
			device.createBindGroup({
				label: "Filter Underlay Place Bind Group",
				layout,
				entries: [
					{
						binding: 0,
						resource: {
							buffer: io.writeUniform(uniformViews.uniforms.arrayBuffer),
						},
					},
				],
			}),
		);
		pass.draw(6);
		pass.end();
	};
}
