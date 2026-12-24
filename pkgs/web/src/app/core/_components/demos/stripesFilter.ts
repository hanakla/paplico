import {
	type CompiledFilterPass,
	defineFilter,
	p,
} from "@paplico/core/filters";
import { colorToRawRGBA } from "@paplico/core/schema";

/** Paints slanted stripes over an element and keeps the element's shape. */
export const stripesFilter = defineFilter({
	abi: 1,
	id: "my-app:stripes",
	params: {
		// A world-space length grows with the element and stays put on zoom
		width: p.number({ default: 10, slider: [2, 40], min: 1, space: "world" }),
		angle: p.number({ default: 45, slider: [0, 180] }),
		color: p.color({ default: { type: "rgb", r: 1, g: 1, b: 1, a: 0.6 } }),
	},
	attributes: {
		sourceRenderArea: "visible-part",
	},
	setup() {
		let pass: CompiledFilterPass | null = null;
		return {
			initialize(host) {
				pass = host.compileFullscreenPass({ label: "Stripes", wgsl: WGSL });
			},
			postProcess(io, { width, angle, color }) {
				const { r, g, b, a } = colorToRawRGBA(color);
				const radians = (angle * Math.PI) / 180;
				pass?.draw(io, {
					input: io.source,
					output: io.target,
					uniforms: {
						color: [r, g, b, a],
						direction: [Math.cos(radians), Math.sin(radians)],
						width,
					},
				});
			},
		};
	},
});

// The engine declares papInput, papFragToWorld and VertexOutput before this
const WGSL = /* wgsl */ `
	struct Uniforms {
		color: vec4f,
		direction: vec2f,
		width: f32,
	}

	@group(1) @binding(0) var<uniform> uniforms: Uniforms;

	@fragment
	fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
		let source = textureLoad(papInput, vec2i(input.position.xy), 0);
		let across = dot(papFragToWorld(input.position), uniforms.direction);
		let isStripe = fract(across / (uniforms.width * 2.0)) < 0.5;
		let amount = select(0.0, uniforms.color.a, isStripe);
		// Pixels are premultiplied, so the stripe takes the alpha of the source
		return vec4f(mix(source.rgb, uniforms.color.rgb * source.a, amount), source.a);
	}
`;
