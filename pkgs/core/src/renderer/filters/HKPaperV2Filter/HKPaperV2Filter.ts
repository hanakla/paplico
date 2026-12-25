import type { StructuredView } from "webgpu-utils";
import type { Appearance } from "../../../schema";
import { defineFilter, type InferFilterParams } from "../shared/defineFilter";
import type { CompiledFilterPass, FilterIO } from "../shared/FilterHost";
import { type FilterParamValues, p } from "../shared/filterParams";
import { HK_PAPER_V2_SHADER } from "./hk-paper-v2.wgsl";
import { buildFiberVertices } from "./hk-paper-v2-fibers";
import { HK_PAPER_V2_GEN_SHADER } from "./hk-paper-v2-gen.wgsl";
import { resolvePaperType } from "./hk-paper-v2-papers";

/** Position in world units, and gray level. */
const FIBER_VERTEX_BYTES = 3 * 4;

const PARAMS = {
	paperType: p.choice({
		options: [
			"woodfree",
			"art",
			"coated",
			"machine",
			"lightCoated",
			"kouzo",
			"mitsumata",
			"ganpi",
			"tengujou",
			"tousagami",
		],
		default: "woodfree",
	}),
	beatingDegree: p.number({ default: 0.5 }),
	fiberAmount: p.number({ default: 0.5, space: "world" }),
	fiberDarkness: p.number({ default: 0.3 }),
	seed: p.number({ default: 42, integer: true }),
	invert: p.boolean({ default: false }),
	lightingEnabled: p.boolean({ default: false }),
	lightIntensity: p.number({ default: 0.5 }),
	lightAngle: p.number({ default: 135 }),
	depthEffect: p.number({ default: 0.3 }),
	surfaceRoughness: p.number({ default: 0.5 }),
	maxFiberLength: p.number({ default: 100, space: "world" }),
	/** Formation mottle multiplier over the paper-type default. */
	formationStrength: p.number({ default: 1, missing: 1 }),
	/** Laid/chain line multiplier over the paper-type default. */
	laidLineStrength: p.number({ default: 1, missing: 1 }),
	/** Sheet opacity multiplier over the paper-type default. */
	sheerness: p.number({ default: 1, missing: 1 }),
};

export const hkPaperV2Filter = defineFilter({
	abi: 1,
	id: "hk:paper-v2",
	params: PARAMS,
	attributes: {
		// The sheet is kept per bake, so it has to be the whole one.
		sourceRenderArea: "full-element",
	},
	setup() {
		let sheet: {
			basePipeline: GPURenderPipeline;
			fiberPipeline: GPURenderPipeline;
			layout: GPUBindGroupLayout;
			uniforms: StructuredView;
		} | null = null;
		let lightPass: CompiledFilterPass | null = null;

		/** Draw the unlit height field: the base, and the fibers over it. */
		const drawSheet = (
			io: FilterIO,
			params: FilterParamValues<typeof PARAMS>,
			texture: GPUTexture,
		) => {
			if (!sheet) return;
			const paper = resolvePaperType(params.paperType);
			const { formationStrength, laidLineStrength, seed } = params;
			sheet.uniforms.set({
				seed,
				roughnessAmp: paper.roughness,
				formationAmp:
					paper.formation *
					(1 - 0.5 * params.beatingDegree) *
					formationStrength,
				laidAmp: paper.laid ? paper.laid.amp * laidLineStrength : 0,
				laidSpacingPx: paper.laid?.spacingPx ?? 3,
				chainSpacingPx: paper.laid?.chainSpacingPx ?? 85,
				chainAmp: paper.laid ? paper.laid.chainAmp * laidLineStrength : 0,
				wireAmp: paper.wireMark?.amp ?? 0,
				wireSpacingPx: paper.wireMark?.spacingPx ?? 2,
				mdStretch: paper.wireMark?.mdStretch ?? 1,
				speckDensity: paper.speck.density,
				speckDarkness: paper.speck.darkness,
			});
			// Planned over the whole region, or a bake cut to the view would confine
			// the fibers to it and roll them anew.
			const fibers = io.uploadVertices(
				buildFiberVertices({
					worldWidth: io.frame.regionSize.width,
					worldHeight: io.frame.regionSize.height,
					paper,
					beatingDegree: params.beatingDegree,
					fiberAmount: params.fiberAmount,
					fiberDarkness: params.fiberDarkness,
					maxFiberLength: params.maxFiberLength,
					seed,
				}),
				FIBER_VERTEX_BYTES,
			);

			const pass = io.commandEncoder.beginRenderPass({
				label: "HK Paper V2 Gen Pass",
				colorAttachments: [
					{
						view: texture.createView(),
						loadOp: "clear",
						storeOp: "store",
						clearValue: { r: 1, g: 1, b: 1, a: 1 },
					},
				],
			});
			pass.setBindGroup(0, io.createFrameBindGroup(undefined, texture));
			pass.setBindGroup(
				1,
				io.device.createBindGroup({
					label: "HK Paper V2 Gen Bind Group",
					layout: sheet.layout,
					entries: [
						{
							binding: 0,
							resource: { buffer: io.writeUniform(sheet.uniforms.arrayBuffer) },
						},
					],
				}),
			);
			pass.setPipeline(sheet.basePipeline);
			pass.draw(3);
			if (fibers) {
				pass.setPipeline(sheet.fiberPipeline);
				pass.setVertexBuffer(0, fibers.buffer, fibers.byteOffset);
				pass.draw(fibers.vertexCount);
			}
			pass.end();
		};

		return {
			initialize(host) {
				const { module, uniformViews } = host.compileShader(
					"HK Paper V2 Gen",
					HK_PAPER_V2_GEN_SHADER,
				);
				const { device } = host;
				const layout = device.createBindGroupLayout({
					label: "HK Paper V2 Gen Bind Group Layout",
					entries: [
						{
							binding: 0,
							visibility: GPUShaderStage.FRAGMENT,
							buffer: { type: "uniform" },
						},
					],
				});
				const createPipeline = (
					label: string,
					vertex: Omit<GPUVertexState, "module">,
					fragmentEntryPoint: string,
				) =>
					device.createRenderPipeline({
						label,
						layout: device.createPipelineLayout({
							bindGroupLayouts: [host.frameBindGroupLayout, layout],
						}),
						vertex: { module, ...vertex },
						fragment: {
							module,
							entryPoint: fragmentEntryPoint,
							targets: [{ format: host.format }],
						},
						primitive: { topology: "triangle-list" },
					});
				sheet = {
					layout,
					uniforms: uniformViews.uniforms,
					basePipeline: createPipeline(
						"HK Paper V2 Gen Base Pipeline",
						{ entryPoint: "vertexMain" },
						"baseFragmentMain",
					),
					fiberPipeline: createPipeline(
						"HK Paper V2 Gen Fiber Pipeline",
						{
							entryPoint: "fiberVertexMain",
							buffers: [
								{
									arrayStride: FIBER_VERTEX_BYTES,
									attributes: [
										{ shaderLocation: 0, offset: 0, format: "float32x2" },
										{ shaderLocation: 1, offset: 8, format: "float32" },
									],
								},
							],
						},
						"fiberFragmentMain",
					),
				};
				lightPass = host.compileFullscreenPass({
					label: "HK Paper V2 Light",
					wgsl: HK_PAPER_V2_SHADER,
					textures: ["float"],
				});
			},
			postProcess(io, params) {
				const paper = resolvePaperType(params.paperType);
				// Lighting stays out of the key, so that it can change without a new
				// sheet.
				const sheetTexture = io.memo(
					{
						name: "HK Paper V2 Paper Texture",
						key: [
							params.paperType,
							params.beatingDegree,
							params.fiberAmount,
							params.fiberDarkness,
							params.seed,
							params.maxFiberLength,
							params.formationStrength,
							params.laidLineStrength,
							hashFrame(io),
							io.target.format,
						],
					},
					() => {
						const texture = io.device.createTexture({
							label: "HK Paper V2 Paper Texture",
							size: io.frame.sourceSize,
							format: io.target.format,
							usage:
								GPUTextureUsage.RENDER_ATTACHMENT |
								GPUTextureUsage.TEXTURE_BINDING,
						});
						drawSheet(io, params, texture);
						return { value: texture, destroy: () => texture.destroy() };
					},
				);
				lightPass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						baseColor: paper.baseColor,
						lightingEnabled: params.lightingEnabled ? 1 : 0,
						lightIntensity: params.lightIntensity,
						lightAngle: params.lightAngle,
						depthEffect: params.depthEffect,
						surfaceRoughness: params.surfaceRoughness,
						invert: params.invert ? 1 : 0,
						coating: paper.coating,
						gloss: paper.gloss,
						paperOpacity: paper.opacity * params.sheerness,
					},
					textures: [sheetTexture],
				});
			},
		};
	},
});

export type HKPaperV2Params = InferFilterParams<typeof hkPaperV2Filter>;
export interface HKPaperV2Filter extends Appearance<HKPaperV2Params> {
	processor: "hk:paper-v2";
}

/** What the sheet depends on besides the parameters. */
function hashFrame({ frame }: FilterIO): number[] {
	const round = (value: number) => Math.round(value * 1000) / 1000;
	return [
		frame.sourceSize.width,
		frame.sourceSize.height,
		frame.texelsPerWorld,
		round(frame.regionSize.width),
		round(frame.regionSize.height),
		round(frame.contentOrigin.x),
		round(frame.contentOrigin.y),
		round(frame.contentOffset.x),
		round(frame.contentOffset.y),
	];
}
