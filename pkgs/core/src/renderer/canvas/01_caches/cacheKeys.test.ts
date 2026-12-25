import { describe, expect, it } from "vitest";
import type { FilterCapabilityLookup } from "../../../document/elementGeometry/filterCapabilities";
import { createDefaultTransform } from "../../../document/factory";
import type {
	AnyArtObject,
	BoundingBox,
	CubicBezierSegment,
	Filter,
	Path,
	Scene3DDef,
	Solid3DBaseParams,
} from "../../../schema";
import {
	buildAppearanceKey,
	buildAppearancePartKey,
	buildBackdropContentKey,
	buildBlendIntermediatesKey,
	buildClipMaskKey,
	buildDabStampKey,
	buildDefSlotKey,
	buildDefTextureUid,
	buildExtrudeBakeKey,
	buildExtrudeMeshKey,
	buildFilteredElementKey,
	buildFilterSourceKey,
	buildGroupContentKey,
	buildGroupPathUnionKey,
	buildIsolatedAppearancesKey,
	buildMeshWarpKey,
	buildMixStrokeResultKey,
	buildObjectMaskKey,
	buildOutlineViewGlyphKey,
	buildScene3DTextureKey,
	buildStrokeOutlineKey,
	buildWashResultKey,
	computeDabPathGeometryHash,
	computeElementPaintHash,
	computeMaskFingerprint,
	isDefTextureUid,
	parseKeyOwnerId,
	scopedKey,
} from "./cacheKeys";

const TEST_BOUNDS: BoundingBox = {
	minX: -10,
	minY: -20,
	maxX: 30,
	maxY: 40,
	width: 40,
	height: 60,
};

const TEST_SEGMENTS: readonly CubicBezierSegment[] = [
	{
		start: { x: 0, y: 0 },
		cp1: { x: 0, y: 0 },
		cp2: { x: 0, y: 0 },
		end: { x: 10, y: 20 },
		startTiltX: 0,
		startTiltY: 0,
		endTiltX: 0,
		endTiltY: 0,
		startDeltaTime: 0,
		endDeltaTime: 0,
		isMoved: true,
	},
];

describe("cacheKeys", () => {
	describe("scopedKey and parseKeyOwnerId", () => {
		it("should format scoped keys with :: and extract the owner ID across all key shapes", () => {
			expect(scopedKey("el1", "fill")).toBe("el1::fill");
			expect(scopedKey("el1", "dab", "fp", 1.5, 4)).toBe("el1::dab:fp:1.5:4");

			expect(parseKeyOwnerId("el1")).toBe("el1");
			expect(parseKeyOwnerId("el1::fill")).toBe("el1");
			expect(parseKeyOwnerId("el1::dab:fp:1.5:4")).toBe("el1");
			// Blend intermediate synthetic owner IDs
			expect(parseKeyOwnerId("blend1::s0_1")).toBe("blend1");
			expect(parseKeyOwnerId("blend1::s0_1::dab:fp:1:2")).toBe("blend1");
			expect(parseKeyOwnerId("blend1::s0_1:scatterFp:1.0:abc")).toBe("blend1");
			// Keys that put a single colon after the owner
			expect(parseKeyOwnerId("el1:scatterFp:1.0:abc123")).toBe("el1");
			expect(parseKeyOwnerId("el1:filter-a,filter-b:app-1:sub-1")).toBe("el1");
		});

		it("should preserve owner ID on every build*Key helper", () => {
			const keys = [
				buildDabStampKey("owner-a", {
					settingsFingerprint: "fp",
					textureAspectRatio: 1,
					variantCount: 1,
					startLayerIndex: 0,
					endLayerIndex: -1,
					geometryHash: "abc",
				}),
				buildAppearancePartKey("owner-a:f1:app1", "fill"),
				buildStrokeOutlineKey("owner-a:f1:app1", true),
				buildOutlineViewGlyphKey("owner-a", "text", 0),
				buildAppearanceKey("owner-a", "app1"),
				buildDefSlotKey("owner-a", 16, 16),
				buildClipMaskKey("owner-a"),
				buildObjectMaskKey("owner-a"),
				buildFilteredElementKey("owner-a", {
					textureBounds: TEST_BOUNDS,
					postFilters: [],
					paintHash: "ph",
					density: 2,
				}),
				buildIsolatedAppearancesKey("owner-a", {
					textureBounds: TEST_BOUNDS,
					postFilters: [],
					appearances: [],
					paintHash: "ph",
					rasterScale: 1,
				}),
				buildWashResultKey("owner-a", {
					segments: TEST_SEGMENTS,
					filtersFingerprint: "[]",
					opacity: 1,
					transform: undefined,
					rasterScale: 1,
					textureBounds: TEST_BOUNDS,
				}),
				buildMixStrokeResultKey("owner-a", {
					segments: TEST_SEGMENTS,
					filter: "{}",
					opacity: 1,
					transform: undefined,
					rasterScale: 1,
					backdropKey: "bg",
				}),
				buildBackdropContentKey("owner-a", [
					{ kind: "layer", layerId: "l1", opacity: 1, blendMode: "normal" },
				]),
				buildExtrudeMeshKey("owner-a", "app1", {
					segments: TEST_SEGMENTS,
					meshParamsHash: "mp",
					toleranceBucket: 1,
					uvInset: 0.5,
				}),
				buildExtrudeBakeKey("owner-a", "app1", {
					solidParams: makeSolid3DParams(),
					dpiScale: 1,
					paintHash: "ph",
				}),
				buildGroupContentKey("owner-a", true),
				buildGroupPathUnionKey("owner-a"),
				buildBlendIntermediatesKey("owner-a"),
				buildBlendIntermediatesKey("owner-a", 0, 2),
				buildMeshWarpKey("owner-a", "child1"),
				buildScene3DTextureKey("owner-a", {
					nodes: [],
					camera: {
						projection: "perspective",
						position: [0, 0, 5],
						target: [0, 0, 0],
						fovDeg: 45,
					},
					displayMode: "flat",
					textureWidth: 256,
					textureHeight: 256,
					rasterScale: 1,
					contextEpoch: 1,
					assetsEpoch: 0,
				}),
			];

			for (const key of keys) {
				expect(parseKeyOwnerId(key)).toBe("owner-a");
			}
		});
	});

	describe("outline, strip, dab, and mask key builders", () => {
		it("should tell a def texture from a resource", () => {
			expect(
				isDefTextureUid(buildDefTextureUid("doc-1", "def-1", 4, 128, 64)),
			).toBe(true);
			expect(isDefTextureUid("resource-1")).toBe(false);
		});

		it("should hash dab path geometry including distance range and width profiles", () => {
			const base = computeDabPathGeometryHash(
				{
					distanceStart: 0,
					distanceEnd: 100,
					strokeWidthsBaked: false,
					strokeWidths: [{ t: 0.5, side1: 2, side2: 2 }],
					strokeErasure: undefined,
				},
				TEST_SEGMENTS,
			);
			const altered = computeDabPathGeometryHash(
				{
					distanceStart: 0,
					distanceEnd: 100,
					strokeWidthsBaked: false,
					strokeWidths: [{ t: 0.5, side1: 4, side2: 2 }],
					strokeErasure: undefined,
				},
				TEST_SEGMENTS,
			);
			expect(base).not.toBe(altered);
		});

		it("should include source paint hashes only for appearance masks in computeMaskFingerprint", () => {
			const silhouetteA = computeMaskFingerprint({
				maskKey: buildObjectMaskKey("el1"),
				mode: "silhouette",
				sources: [{ id: "m1", paintHash: "red" }],
				texWidth: 128,
				texHeight: 128,
				effectiveZoom: 1,
				coverageBounds: TEST_BOUNDS,
			});
			const silhouetteB = computeMaskFingerprint({
				maskKey: buildObjectMaskKey("el1"),
				mode: "silhouette",
				sources: [{ id: "m1", paintHash: "blue" }],
				texWidth: 128,
				texHeight: 128,
				effectiveZoom: 1,
				coverageBounds: TEST_BOUNDS,
			});
			const appearanceB = computeMaskFingerprint({
				maskKey: buildObjectMaskKey("el1"),
				mode: "appearance",
				sources: [{ id: "m1", paintHash: "blue" }],
				texWidth: 128,
				texHeight: 128,
				effectiveZoom: 1,
				coverageBounds: TEST_BOUNDS,
			});

			expect(silhouetteA).toBe(silhouetteB);
			expect(appearanceB).not.toBe(silhouetteA);
		});
	});

	describe("computeElementPaintHash and pure lookups", () => {
		it("should fold pattern revisions, text readiness, image load states, and group pre-filters without callbacks", () => {
			const capabilities = makeCapabilities(["path-union"]);
			const patternFill = makePatternFillFilter("pat-def");
			const pathEl = {
				id: "p1",
				type: "path",
				filters: [patternFill],
			} as unknown as AnyArtObject;
			const textEl = {
				id: "t1",
				type: "text",
				filters: [],
			} as unknown as AnyArtObject;
			const imgEl = {
				id: "img1",
				type: "image",
				resourceUid: "res-1",
				cornerRadius: [4, 4, 4, 4],
			} as unknown as AnyArtObject;
			const groupEl = {
				id: "g1",
				type: "group",
				childIds: ["p1", "t1", "img1"],
				filters: [
					{
						uid: "u1",
						processor: "path-union",
						enabled: true,
						opacity: 1,
						blendMode: "normal",
						paramData: { version: 1, params: {} },
					},
				],
			} as unknown as AnyArtObject;

			const elementsMap = new Map<string, AnyArtObject>([
				["p1", pathEl],
				["t1", textEl],
				["img1", imgEl],
				["g1", groupEl],
			]);

			const hashRev1 = computeElementPaintHash(groupEl, elementsMap, {
				filterCapabilities: capabilities,
				patternRevisions: new Map([["pat-def", 1]]),
				loadedTextIds: new Set(),
				imageStates: new Map([["res-1", "preview"]]),
			});
			const hashRev2 = computeElementPaintHash(groupEl, elementsMap, {
				filterCapabilities: capabilities,
				patternRevisions: new Map([["pat-def", 2]]),
				loadedTextIds: new Set(),
				imageStates: new Map([["res-1", "preview"]]),
			});
			const hashTextLoaded = computeElementPaintHash(groupEl, elementsMap, {
				filterCapabilities: capabilities,
				patternRevisions: new Map([["pat-def", 2]]),
				loadedTextIds: new Set(["t1"]),
				imageStates: new Map([["res-1", "preview"]]),
			});
			const hashImageWhole = computeElementPaintHash(groupEl, elementsMap, {
				filterCapabilities: capabilities,
				patternRevisions: new Map([["pat-def", 2]]),
				loadedTextIds: new Set(["t1"]),
				imageStates: new Map([["res-1", "whole"]]),
			});

			expect(hashRev1).toContain("combined:");
			expect(hashRev1).not.toBe(hashRev2);
			expect(hashRev2).not.toBe(hashTextLoaded);
			expect(hashTextLoaded).not.toBe(hashImageWhole);
		});

		it("should change the paint hash of a 3D view when a node of its scene moves", () => {
			const view = {
				id: "view",
				type: "scene3d",
				sceneId: "scene",
				displayMode: "flat",
			} as AnyArtObject;
			const hashWithNodes = (nodes: Scene3DDef["nodes"]) =>
				computeElementPaintHash(view, new Map([["view", view]]), {
					filterCapabilities: makeCapabilities([]),
					scenes3d: { scene: { id: "scene", nodes } },
				});

			expect(hashWithNodes([])).toBe(hashWithNodes([]));
			expect(hashWithNodes([])).not.toBe(
				hashWithNodes([{ id: "box" } as Scene3DDef["nodes"][number]]),
			);
		});
	});

	describe("buildFilterSourceKey", () => {
		const filter = (uid: string, params: object): Filter => ({
			uid,
			processor: uid,
			opacity: 1,
			blendMode: "normal",
			paramData: { version: "1", params },
		});
		const path = (changes: Partial<Path> = {}): Path => ({
			id: "path",
			type: "path",
			opacity: 1,
			blendMode: "normal",
			transform: createDefaultTransform(),
			segments: [...TEST_SEGMENTS],
			filters: [filter("fill", { gain: 1 }), filter("blur", { radius: 1 })],
			...changes,
		});
		const keyOf = (
			element: AnyArtObject,
			others: AnyArtObject[] = [],
			drawing: readonly unknown[] = [],
		) => {
			const elements = new Map(
				[element, ...others].map((entry) => [entry.id, entry]),
			);
			return buildFilterSourceKey(
				element,
				(element.filters ?? []).flatMap((entry) =>
					"processor" in entry && entry.processor === "blur" ? entry : [],
				),
				new Set(elements.keys()),
				elements,
				{ filterCapabilities: { getHandler: () => undefined } },
				drawing,
			);
		};

		it("should hold while a filter of the chain is edited", () => {
			const edited = path({
				filters: [filter("fill", { gain: 1 }), filter("blur", { radius: 9 })],
			});
			expect(keyOf(edited)).toBe(keyOf(path()));
		});

		it.each<[string, Partial<Path>]>([
			[
				"a point",
				{ segments: [{ ...TEST_SEGMENTS[0], end: { x: 11, y: 20 } }] },
			],
			[
				"the radius of a corner",
				{ segments: [{ ...TEST_SEGMENTS[0], cornerRadius: 3 }] },
			],
			["the opacity", { opacity: 0.5 }],
			[
				"a filter outside the chain",
				{ filters: [filter("fill", { gain: 2 }), filter("blur", {})] },
			],
		])("should change with %s", (_name, changes) => {
			expect(keyOf(path(changes))).not.toBe(keyOf(path()));
		});

		it("should change when an element that is drawn with it is replaced", () => {
			const child = path({ id: "child" });
			expect(keyOf(path(), [child])).toBe(keyOf(path(), [child]));
			expect(keyOf(path(), [{ ...child }])).not.toBe(keyOf(path(), [child]));
		});

		it("should change with what was drawn that no element holds", () => {
			expect(keyOf(path(), [], [2])).not.toBe(keyOf(path(), [], [1]));
		});
	});

	describe("mix stroke keys", () => {
		it("should tell an erased stroke from a whole one", () => {
			const buildKey = (strokeErasure?: Path["strokeErasure"]) =>
				buildMixStrokeResultKey("stroke-1", {
					segments: TEST_SEGMENTS,
					filter: "{}",
					opacity: 1,
					transform: undefined,
					strokeErasure,
					rasterScale: 1,
					backdropKey: "bd1",
				});

			expect(buildKey([{ t: 0, side1: 0.5, side2: 1 }])).not.toBe(buildKey());
		});

		it("should separate stable mix stroke keys from viewport-clamped keys", () => {
			const stableKey = buildMixStrokeResultKey("stroke-1", {
				segments: TEST_SEGMENTS,
				filter: '{"uid":"f1"}',
				opacity: 0.8,
				transform: undefined,
				rasterScale: 2,
				backdropKey: "bd1",
			});
			const viewKey = buildMixStrokeResultKey("stroke-1", {
				segments: TEST_SEGMENTS,
				filter: '{"uid":"f1"}',
				opacity: 0.8,
				transform: undefined,
				rasterScale: 2,
				backdropKey: "bd1",
				bounds: TEST_BOUNDS,
				viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
				canvasWidth: 20,
				canvasHeight: 20,
			});

			expect(viewKey).not.toBe(stableKey);
			expect(viewKey.startsWith(`${stableKey}:`)).toBe(true);
		});
	});
});

// Helpers

function makeCapabilities(
	geometryNames: readonly string[],
): FilterCapabilityLookup {
	const set = new Set(geometryNames);
	return {
		getHandler(processor: string) {
			if (!set.has(processor)) return undefined;
			return {
				preProcess: (segs: CubicBezierSegment[]) => segs,
			};
		},
	};
}

function makePatternFillFilter(defId: string): Filter {
	return {
		uid: "fill-1",
		processor: "fill",
		enabled: true,
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: 1,
			params: {
				fill: {
					type: "pattern",
					defId,
					scaleX: 1,
					scaleY: 1,
					rotation: 0,
					offsetX: 0,
					offsetY: 0,
				},
			},
		},
	} as unknown as Filter;
}

function makeSolid3DParams(): Solid3DBaseParams {
	return {
		rotationDeg: [10, 20, 0],
		perspective: 30,
		material: {
			shading: "phong",
			lightDir: [0.3, 0.5, 0.8],
		},
	} as unknown as Solid3DBaseParams;
}
