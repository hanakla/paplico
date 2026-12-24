import { describe, expect, it, vi } from "vitest";
import { createDefaultDocument } from "../../../document/factory";
import type { Document, Filter } from "../../../schema";
import {
	mockDocument,
	mockGroup,
	mockLayer,
} from "../../../testUtils/mockElements";
import { rectPath, solidFillAppearance } from "../../../testUtils/svgFixtures";
import {
	captureTexturePixels,
	createTestRenderer,
} from "../../../testUtils/visualRegression";
import { defineFilter } from "./defineFilter";
import type { CompiledFilterPass } from "./FilterHost";
import { p } from "./filterParams";

const SIZE = 200;

describe("postProcessUnderlay of a filter of the host app", () => {
	it("should draw the group over what the filter makes of its silhouette", async () => {
		const { renderer } = await createTestRenderer();
		const { filter, postProcess } = createCopyFilter();
		await renderer.registerFilter(filter);
		const document = createDocument();

		const texture = await renderer.renderViewportToTexture(
			{ x: 0, y: 0, zoom: 1, rotation: 0 },
			document,
			SIZE,
			SIZE,
		);
		const device = renderer.getDevice();
		if (!texture || !device) throw new Error("Expected a rendered texture");
		const pixels = await captureTexturePixels(device, texture, SIZE, SIZE);
		const at = (x: number, y: number) => [
			...pixels.slice((y * SIZE + x) * 4, (y * SIZE + x) * 4 + 3),
		];

		// The group reaches 30 from the center, and its copy lies 20 to the right.
		expect(at(100, 100)).toEqual([255, 0, 0]);
		expect(at(140, 100)).toEqual([0, 0, 255]);
		expect(at(160, 100)).toEqual([255, 255, 255]);
		expect(at(60, 100)).toEqual([255, 255, 255]);
		expect(postProcess).not.toHaveBeenCalled();
	});
});

// Helpers

/** A filter that puts a blue copy of the silhouette `distance` to the right. */
function createCopyFilter() {
	const postProcess = vi.fn();
	const filter = defineFilter({
		abi: 1,
		id: "test:copy",
		params: { distance: p.number({ default: 20, space: "world" }) },
		getExpansionWorldMargin: ({ distance }) => distance,
		setup() {
			let pass: CompiledFilterPass | null = null;
			return {
				initialize(host) {
					pass = host.compileFullscreenPass({
						label: "Copy",
						wgsl: /* wgsl */ `
							struct Uniforms { distance: f32 }
							@group(1) @binding(0) var<uniform> uniforms: Uniforms;

							@fragment
							fn fragmentMain(input: VertexOutput) -> @location(0) vec4f {
								let world = papFragToWorld(input.position) - vec2f(uniforms.distance, 0.0);
								let alpha = papSampleInputWorldLinear(world).a;
								return vec4f(0.0, 0.0, alpha, alpha);
							}
						`,
					});
				},
				postProcess,
				postProcessUnderlay: (io, { distance }) =>
					pass?.draw(io, {
						input: io.source,
						output: io.target,
						uniforms: { distance },
					}),
			};
		},
	});
	return { filter, postProcess };
}

function createDocument(): Document {
	const copy: Filter = {
		uid: "copy",
		processor: "test:copy",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: { distance: 20 } },
	};
	return {
		...createDefaultDocument("doc"),
		...mockDocument(
			[
				rectPath("child", { x: 0, y: 0 }, 60, 60, [
					solidFillAppearance(1, 0, 0),
				]),
				{ ...mockGroup("group", ["child"]), filters: [copy] },
			],
			[mockLayer("layer", ["group"])],
		),
	};
}
