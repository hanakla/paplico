import { describe, expect, it } from "vitest";
import { isConvertiblePluginEffect, pluginEffectFilter } from "./pluginEffects";

describe("pluginEffectFilter", () => {
	it("should copy the settings that mean the same in the filter", () => {
		const filter = pluginEffectFilter({
			id: "wave-distortion-v1",
			params: { amplitude: 38.7, frequency: 5, angleValue: 30, time: 14 },
		});

		expect(filter).toMatchObject({
			processor: "hk:wave",
			paramData: {
				params: {
					amplitude: 38.7,
					frequency: 5,
					angleValue: 30,
					crossWave: false,
					time: 14,
				},
			},
		});
	});

	it("should turn Illustrator's pucker and bloat percentage into the filter's amount", () => {
		const filter = pluginEffectFilter({
			id: "Adobe Punk and Bloat",
			params: { d_factor: -40 },
		});

		expect(filter).toMatchObject({
			processor: "pucker-bloat",
			paramData: { params: { amount: -0.4 } },
		});
	});

	it("should turn Illustrator's scribble into the filter, its curviness as a percent", () => {
		const filter = pluginEffectFilter({
			id: "Adobe Scribble Fill",
			params: {
				Angle: 30,
				EdgeOverlap: 0,
				EdgeOverlapVariation: 1.7,
				StrokeWidth: 1.13,
				Scribbliness: 0.05,
				ScribbleVariation: 0.01,
				Spacing: 0.43,
				SpacingVariation: 0.51,
			},
		});

		expect(filter).toMatchObject({
			processor: "scribble",
			paramData: {
				params: {
					angle: 30,
					overlap: 0,
					overlapVariation: 1.7,
					strokeWidth: 1.13,
					curviness: 5,
					curvinessVariation: 1,
					spacing: 0.43,
					spacingVariation: 0.51,
				},
			},
		});
	});

	it("should give a Gaussian blur the radius its pixels come to at the resolution it was set at", () => {
		const filter = pluginEffectFilter({
			id: "Adobe PSL Gaussian Blur",
			params: { blur: 25, PrevDres: 500, PrevDocScale: 1 },
		});

		// 25 pixels at 500 per inch spread 3.6 points; the filter's radius is twice that.
		expect(filter).toMatchObject({
			processor: "blur",
			paramData: { params: { radius: expect.closeTo(7.2, 5) } },
		});
	});

	it("should take a Gaussian blur without a resolution to be set in points", () => {
		const filter = pluginEffectFilter({
			id: "Adobe PSL Gaussian Blur",
			params: { blur: 4 },
		});

		expect(filter).toMatchObject({ paramData: { params: { radius: 8 } } });
	});

	it("should give Illustrator's transform effect its scale, move and reference point", () => {
		const filter = pluginEffectFilter({
			id: "Adobe Transform",
			params: {
				scaleH_Factor: 1.1,
				scaleV_Factor: 0.5,
				moveH_Pts: 4,
				rotate_Degrees: -10,
				numCopies: 2,
				pinPoint: 0,
			},
		});

		expect(filter).toMatchObject({
			processor: "transform",
			paramData: {
				params: {
					scaleX: 1.1,
					scaleY: 0.5,
					moveX: 4,
					angle: -10,
					copies: 2,
					origin: "top-left",
				},
			},
		});
	});

	it("should glow with the color and opacity of Illustrator's glow effect", () => {
		const filter = pluginEffectFilter({
			id: "Adobe Outer Glow",
			params: { blur: 6, opac: 0.8, color: { r: 1, g: 0, b: 0, a: 1 } },
		});

		expect(filter).toMatchObject({
			processor: "hk:inner-glow",
			opacity: 0.8,
			paramData: {
				params: {
					glowType: "outer",
					weight: 6,
					glowColor: { r: 1, g: 0, b: 0 },
				},
			},
		});
	});

	it("should take a setting the file leaves out to be the plugin's default", () => {
		const filter = pluginEffectFilter({
			id: "kirakira-blur-v1",
			params: { radius: 225 },
		});

		// The filter's own defaults are a strength of 0.5 without sparkle alpha.
		expect(filter?.paramData.params).toMatchObject({
			radius: 225,
			strength: 1,
			sparkleAlpha: true,
		});
	});

	it("should bring a percentage down to the filter's fraction", () => {
		const filter = pluginEffectFilter({
			id: "directional-blur-v1",
			params: { strength: 12, opacity: 80 },
		});

		expect(filter?.paramData.params).toMatchObject({
			strength: 12,
			opacity: 0.8,
		});
	});

	it("should give a blur the radius that spreads as far as the plugin's", () => {
		const filter = pluginEffectFilter({
			id: "gaussian-blur-v1",
			params: { radius: 34, sigma: 0.5 },
		});

		expect(filter).toMatchObject({
			processor: "blur",
			paramData: { params: { radius: 34 } },
		});
	});

	it("should count the scales of a color correction from 1", () => {
		const filter = pluginEffectFilter({
			id: "color-correction-v1",
			params: { saturationScale: 0.2, brightnessScale: 0, contrast: -0.38 },
		});

		expect(filter?.paramData.params).toMatchObject({
			saturationScale: 1.2,
			brightnessScale: 1,
			contrast: -0.38,
			vibrance: 0,
		});
	});

	it("should write a color in the filter's form", () => {
		const filter = pluginEffectFilter({
			id: "halftone-effect-v1",
			params: { color: { r: 0.2, g: 0.4, b: 0.6, a: 0.8 } },
		});

		expect(filter?.paramData.params).toMatchObject({
			color: { type: "rgb", r: 0.2, g: 0.4, b: 0.6, a: 0.8 },
		});
	});

	it("should turn the stops of a gradient map into the filter's stops", () => {
		const filter = pluginEffectFilter({
			id: "gradient-map",
			params: {
				colorStops: '[["hsv(0, 100%, 100%)", 1], ["hsv(0, 0%, 0%)", 0]]',
				strength: 50,
			},
		});

		const { colorStops, strength } = filter?.paramData.params as {
			colorStops: string;
			strength: number;
		};
		expect(strength).toBe(0.5);
		expect(JSON.parse(colorStops)).toMatchObject([
			{ offset: 0, color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } },
			{ offset: 1, color: { type: "rgb", r: 1, g: 0, b: 0, a: 1 } },
		]);
	});

	it("should turn off what the filter adds to the plugin's effect", () => {
		const filter = pluginEffectFilter({
			id: "vhs-interlace-effect-v1",
			params: { colorShift: 3, trackingError: 1.4 },
		});

		expect(filter?.paramData.params).toMatchObject({
			colorShift: 0.05,
			trackingError: 1.4,
			chromaBleed: 0,
			dropouts: 0,
		});
	});

	it("should have no filter for an effect nothing does the same as", () => {
		expect(isConvertiblePluginEffect("datamosh-filter")).toBe(false);
		expect(
			pluginEffectFilter({ id: "datamosh-filter", params: {} }),
		).toBeUndefined();
	});
});
