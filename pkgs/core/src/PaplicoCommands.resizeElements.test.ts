import { describe, expect, it } from "vitest";
import { extractDocumentFromYDoc } from "./collaboration/extractDocumentFromYDoc";
import {
	YjsProvider,
	type YjsProviderCallbacks,
} from "./collaboration/YjsProvider";
import { createIdentityTransform } from "./document/factory";
import { SpatialIndex } from "./document/SpatialIndex";
import { PaplicoCommands } from "./PaplicoCommands";
import { createFilterHandler } from "./renderer/filters/shared/defineFilter";
import {
	type TransformParams,
	transformFilter,
} from "./renderer/filters/TransformFilter/TransformFilter";
import { createRendererState } from "./renderer/rendererState";
import type {
	AnyArtObject,
	BoundingBox,
	FillAppearance,
	FillColor,
	Filter,
	ImageObject,
	Layer,
	Path,
	Point,
} from "./schema";
import { MIRRORED_PLACEMENTS } from "./testUtils/mirroredPlacements";
import { rectPath } from "./testUtils/svgFixtures";
import {
	applyTransformToPoint,
	composeTransforms,
	inverseTransformPoint,
} from "./utils/geometry/space/coordinates";
import {
	frameCorners,
	worldFrame,
} from "./utils/geometry/space/selectionFrame";

const COMBINED_PATH_IDS = ["a", "b"];

describe("PaplicoCommands.resizeElements", () => {
	describe("resizing a rotated path in a world-axis frame", () => {
		it("should keep the path's rotation and map its outline", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				transform: { ...createIdentityTransform(), rotation: 0.5 },
			});
			const original = f.worldBounds("p");
			const before = f.worldCorners("p");

			f.commands.resizeElements(
				["p"],
				worldFrame(original),
				scaleFromMinCorner(original, original, 1.5),
			);

			expect(f.element("p").transform.rotation).toBeCloseTo(0.5);
			f.worldCorners("p").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(
					original.minX + (before[i].x - original.minX) * 1.5,
					6,
				);
				expect(corner.y).toBeCloseTo(
					original.minY + (before[i].y - original.minY) * 1.5,
					6,
				);
			});
		});
	});

	describe("stretching a rotated path along one world axis", () => {
		it("should put the shear in its points and keep its transform a turn", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				transform: { ...createIdentityTransform(), rotation: 0.5 },
			});
			const original = f.worldBounds("p");
			const before = f.worldCorners("p");

			f.commands.resizeElements(["p"], worldFrame(original), {
				...original,
				maxX: original.minX + original.width * 2,
				width: original.width * 2,
			});

			const transform = f.element("p").transform;
			expect(Math.abs(transform.scaleX)).toBeCloseTo(1, 6);
			expect(Math.abs(transform.scaleY)).toBeCloseTo(1, 6);
			expect(transform.skewX ?? 0).toBeCloseTo(0, 6);
			expect(transform.skewY ?? 0).toBeCloseTo(0, 6);
			f.worldCorners("p").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(
					original.minX + (before[i].x - original.minX) * 2,
					6,
				);
				expect(corner.y).toBeCloseTo(before[i].y, 6);
			});
		});
	});

	describe("resizing a path cut out of a stroke", () => {
		it("should scale the lengths of the stroke left before and after it", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				distanceStart: 30,
				distanceEnd: 12,
			});
			const original = f.worldBounds("p");

			f.commands.resizeElements(
				["p"],
				worldFrame(original),
				scaleFromMinCorner(original, original, 2),
			);

			const path = f.element("p") as Path;
			expect(path.distanceStart).toBeCloseTo(60, 6);
			expect(path.distanceEnd).toBeCloseTo(24, 6);
		});
	});

	describe("resizing a rotated image in its own frame", () => {
		it("should change only the sides the frame's axes scale", () => {
			const f = createFixture();
			f.addElement(makeImage("i", 0.5));
			const frame = f.frame("i");

			f.commands.resizeElements(["i"], frame, {
				...frame.bounds,
				maxX: frame.bounds.minX + frame.bounds.width * 2,
				width: frame.bounds.width * 2,
			});

			const image = f.element("i") as ImageObject;
			expect(image.width).toBeCloseTo(160);
			expect(image.height).toBeCloseTo(40);
			expect(image.transform.rotation).toBeCloseTo(0.5);
			expect(image.transform.skewX ?? 0).toBeCloseTo(0);
		});

		it("should preserve cornerRadius and cornerSuperellipseN on image resize like Path", () => {
			const f = createFixture();
			f.addElement({
				...makeImage("i", 0),
				cornerRadius: [12, 0, 8, 4],
				cornerSuperellipseN: [5, 2, 1, 2],
			});
			const frame = f.frame("i");

			f.commands.resizeElements(["i"], frame, {
				...frame.bounds,
				maxX: frame.bounds.minX + frame.bounds.width * 2,
				width: frame.bounds.width * 2,
			});

			const image = f.element("i") as ImageObject;
			expect(image.width).toBeCloseTo(160);
			expect(image.cornerRadius).toEqual([12, 0, 8, 4]);
			expect(image.cornerSuperellipseN).toEqual([5, 2, 1, 2]);
		});
	});

	describe("resizing a group with rotated children", () => {
		it("should map every child's outline through the resize", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("a", { x: 0, y: 0 }, 20, 20, []),
				transform: { ...createIdentityTransform(), rotation: 0.4 },
			});
			f.addPath({
				...rectPath("b", { x: 60, y: 30 }, 80, 40, []),
				transform: { ...createIdentityTransform(), x: 10, rotation: -1.1 },
			});
			const groupId = f.group(["a", "b"]);
			const original = f.worldBounds(groupId);
			const before = ["a", "b"].map((id) => f.worldCorners(id));

			f.commands.resizeElements(
				[groupId],
				worldFrame(original),
				scaleFromMinCorner(original, original, 1.5),
			);

			["a", "b"].forEach((id, i) => {
				f.worldCorners(id).forEach((corner, j) => {
					expect(corner.x).toBeCloseTo(
						original.minX + (before[i][j].x - original.minX) * 1.5,
						6,
					);
					expect(corner.y).toBeCloseTo(
						original.minY + (before[i][j].y - original.minY) * 1.5,
						6,
					);
				});
			});
		});
	});

	describe.each(
		MIRRORED_PLACEMENTS.filter(({ ancestor }) => ancestor === null),
	)("resizing $placement in its selection frame", ({ own }) => {
		it("should land its box on the new frame", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("a", { x: 10, y: 5 }, 40, 20, []),
				transform: own,
			});
			const frame = f.selectionFrame(["a"]);
			// Upright frames hold the world box, tilted ones the path's own.
			const { minX, minY, maxX, maxY } = frame.bounds;
			const bounds = {
				minX,
				minY,
				maxX: maxX + 30,
				maxY: maxY + 10,
				width: maxX + 30 - minX,
				height: maxY + 10 - minY,
			};

			f.commands.resizeElements(["a"], frame, bounds);

			const rounded = (points: Point[]) =>
				points.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).sort();
			expect(rounded(f.worldBoxCorners("a"))).toEqual(
				rounded(frameCorners({ ...frame, bounds })),
			);
		});
	});

	describe("resizing with locked elements", () => {
		it("should map a locked child's outline through its group's resize", () => {
			const f = createFixture();
			f.addPath(rectPath("a", { x: 0, y: 0 }, 20, 20, []));
			f.addPath(rectPath("b", { x: 60, y: 30 }, 80, 40, []));
			const groupId = f.group(["a", "b"]);
			f.lock("a");
			const original = f.worldBounds(groupId);
			const before = f.worldBounds("a");

			f.commands.resizeElements(
				[groupId],
				worldFrame(original),
				scaleFromMinCorner(original, original, 1.5),
			);

			const after = f.worldBounds("a");
			const expected = scaleFromMinCorner(before, original, 1.5);
			for (const key of ["minX", "minY", "maxX", "maxY"] as const) {
				expect(after[key]).toBeCloseTo(expected[key], 6);
			}
		});

		it("should leave a locked element as it is when it is resized itself", () => {
			const f = createFixture();
			f.addPath(rectPath("p", { x: 40, y: 20 }, 60, 30, []));
			f.lock("p");
			const original = f.worldBounds("p");

			f.commands.resizeElements(
				["p"],
				worldFrame(original),
				scaleFromMinCorner(original, original, 1.5),
			);

			const after = f.worldBounds("p");
			for (const key of ["minX", "minY", "maxX", "maxY"] as const) {
				expect(after[key]).toBeCloseTo(original[key], 6);
			}
		});
	});

	describe("flipping a rotated path with a gradient in a world-axis frame", () => {
		it("should turn the gradient with the shape", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 0, y: 0 }, 100, 40, [
					makeFill({
						type: "linear",
						x1: 0,
						y1: 0.5,
						x2: 1,
						y2: 0.5,
						stops: [],
					}),
				]),
				transform: { ...createIdentityTransform(), rotation: Math.PI / 4 },
			});
			f.addPath(rectPath("q", { x: 200, y: 0 }, 20, 20, []));
			const p = f.worldBounds("p");
			const q = f.worldBounds("q");
			const minX = Math.min(p.minX, q.minX);
			const minY = Math.min(p.minY, q.minY);
			const maxX = Math.max(p.maxX, q.maxX);
			const maxY = Math.max(p.maxY, q.maxY);
			const frame = worldFrame({
				minX,
				minY,
				maxX,
				maxY,
				width: maxX - minX,
				height: maxY - minY,
			});
			const before = f.gradientEndpointsInWorld("p");

			f.commands.resizeElements(["p", "q"], frame, frame.bounds, {
				x: true,
				y: false,
			});

			// The world mirror across the frame's middle moves each endpoint of
			// the gradient the way it moves the shape.
			const mirrorX = (x: number) => frame.bounds.minX + frame.bounds.maxX - x;
			const after = f.gradientEndpointsInWorld("p");

			expect(after.start.x).toBeCloseTo(mirrorX(before.start.x), 4);
			expect(after.start.y).toBeCloseTo(before.start.y, 4);
			expect(after.end.x).toBeCloseTo(mirrorX(before.end.x), 4);
			expect(after.end.y).toBeCloseTo(before.end.y, 4);
		});
	});

	describe("flipping a rotated element", () => {
		it("should mirror it across the world's vertical axis through its middle", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				transform: { ...createIdentityTransform(), x: 5, rotation: 0.5 },
			});
			const bounds = f.worldBounds("p");
			const before = f.worldCorners("p");

			f.commands.flipElements(["p"], { x: true, y: false });

			const after = f.worldBounds("p");
			for (const key of ["minX", "minY", "maxX", "maxY"] as const) {
				expect(after[key]).toBeCloseTo(bounds[key], 6);
			}
			const mirrorX = (x: number) => bounds.minX + bounds.maxX - x;
			f.worldCorners("p").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(mirrorX(before[i].x), 6);
				expect(corner.y).toBeCloseTo(before[i].y, 6);
			});
		});
	});

	describe("reflecting a rotated element across a slanted line", () => {
		it("should mirror its outline across that line", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				transform: { ...createIdentityTransform(), x: 5, rotation: 0.5 },
			});
			const before = f.worldCorners("p");
			const origin = { x: 12, y: -8 };
			const angle = Math.PI / 4;

			f.commands.reflectElements(["p"], origin, angle);

			// Across the 45° line through `origin`, (x, y) lands on
			// (origin.x + (y - origin.y), origin.y + (x - origin.x)).
			f.worldCorners("p").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(origin.x + before[i].y - origin.y, 6);
				expect(corner.y).toBeCloseTo(origin.y + before[i].x - origin.x, 6);
			});
		});
	});

	describe("reflecting a rotated image across a slanted line", () => {
		it("should mirror its box across that line", () => {
			const f = createFixture();
			f.addElement(makeImage("i", 0.5));
			const before = f.worldBoxCorners("i");
			const origin = { x: 12, y: -8 };

			f.commands.reflectElements(["i"], origin, Math.PI / 4);

			f.worldBoxCorners("i").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(origin.x + before[i].y - origin.y, 6);
				expect(corner.y).toBeCloseTo(origin.y + before[i].x - origin.x, 6);
			});
		});
	});

	describe("reflecting a group with rotated children across a slanted line", () => {
		it("should mirror every child's outline across that line", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("a", { x: 0, y: 0 }, 20, 20, []),
				transform: { ...createIdentityTransform(), rotation: 0.4 },
			});
			f.addPath({
				...rectPath("b", { x: 60, y: 30 }, 80, 40, []),
				transform: { ...createIdentityTransform(), x: 10, rotation: -1.1 },
			});
			const groupId = f.group(["a", "b"]);
			const before = ["a", "b"].map((id) => f.worldCorners(id));
			const origin = { x: 12, y: -8 };

			f.commands.reflectElements([groupId], origin, Math.PI / 4);

			["a", "b"].forEach((id, i) => {
				f.worldCorners(id).forEach((corner, j) => {
					expect(corner.x).toBeCloseTo(origin.x + before[i][j].y - origin.y, 6);
					expect(corner.y).toBeCloseTo(origin.y + before[i][j].x - origin.x, 6);
				});
			});
		});
	});

	describe("reflecting a path with a one-sided stroke width", () => {
		it("should keep the thick side on the mirrored side", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				strokeWidths: [
					{ t: 0, side1: 6, side2: 1 },
					{ t: 1, side1: 4, side2: 2 },
				],
			});

			f.commands.reflectElements(["p"], { x: 0, y: 0 }, 1.2);

			// The mirror rides the transform, so the profile swaps its sides
			// once the path is laid out in the world: a mirror turns the left of
			// travel into the right of travel.
			expect(f.worldPath("p").strokeWidths).toEqual([
				{ t: 0, side1: 1, side2: 6 },
				{ t: 1, side1: 2, side2: 4 },
			]);
		});
	});

	describe("resizing a group that holds a rotated compound path", () => {
		it("should scale the compound path in place with its siblings", () => {
			const f = createFixture();
			const groupId = f.createGroupWithRotated(() =>
				f.commands.createCompoundPathFromSelection("union"),
			);

			expectScaledInPlace(f, groupId);
		});
	});

	describe("resizing a group that holds a rotated blend", () => {
		it("should scale the blend in place with its siblings", () => {
			const f = createFixture();
			const groupId = f.createGroupWithRotated(() => {
				const result = f.commands.createBlendFromSelection();
				return result.ok ? result.blendId : null;
			});

			expectScaledInPlace(f, groupId);
		});

		it("should scale a rotated compound path key in place", () => {
			const f = createFixture();
			const groupId = f.createGroupWithRotated(() => {
				const compoundId = f.commands.createCompoundPathFromSelection("union");
				if (!compoundId) return null;
				f.rotate(compoundId, 0.4);
				f.addPath(rectPath("d", { x: 150, y: -20 }, 30, 30, []));
				f.select([compoundId, "d"]);
				const result = f.commands.createBlendFromSelection();
				return result.ok ? result.blendId : null;
			});

			expectScaledInPlace(f, groupId);
		});
	});

	describe("flipping a rotated path with a transform filter", () => {
		it("should mirror the transformed copies with the path", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, [
					makeTransformFilter({
						scaleX: 1.3,
						moveX: 10,
						moveY: 4,
						angle: 30,
						copies: 1,
						origin: "left",
					}),
				]),
				transform: { ...createIdentityTransform(), x: 5, rotation: 0.5 },
			});
			const bounds = f.worldBounds("p");
			const before = f.filteredWorldAnchors("p");

			f.commands.flipElements(["p"], { x: true, y: false });

			const mirrorX = (x: number) => bounds.minX + bounds.maxX - x;
			f.filteredWorldAnchors("p").forEach((anchor, i) => {
				expect(anchor.x).toBeCloseTo(mirrorX(before[i].x), 6);
				expect(anchor.y).toBeCloseTo(before[i].y, 6);
			});
		});
	});

	describe("flipping a rotated path with a mask", () => {
		it("should mirror the mask with the path", () => {
			const f = createFixture();
			f.addPath({
				...rectPath("p", { x: 40, y: 20 }, 60, 30, []),
				transform: { ...createIdentityTransform(), x: 5, rotation: 0.5 },
			});
			f.addMask("p", {
				...rectPath("m", { x: 30, y: 15 }, 20, 10, []),
				transform: { ...createIdentityTransform(), x: 3, rotation: 0.3 },
			});
			const bounds = f.worldBounds("p");
			const before = f.maskWorldCorners("p", "m");

			f.commands.flipElements(["p"], { x: true, y: false });

			const mirrorX = (x: number) => bounds.minX + bounds.maxX - x;
			f.maskWorldCorners("p", "m").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(mirrorX(before[i].x), 6);
				expect(corner.y).toBeCloseTo(before[i].y, 6);
			});
		});
	});

	describe("resizing a rotated image with a mask in its own frame", () => {
		it("should stretch the mask with the image", () => {
			const f = createFixture();
			f.addElement(makeImage("i", 0.5));
			f.addMask("i", rectPath("m", { x: 10, y: 5 }, 20, 10, []));
			const frame = f.frame("i");
			const before = f.maskWorldCorners("i", "m");
			// In the image's own space the resize doubles the distance from the
			// frame's left side.
			const stretched = before.map((corner) => {
				const local = inverseTransformPoint(corner.x, corner.y, frame.matrix);
				return applyTransformToPoint(
					frame.bounds.minX + (local.x - frame.bounds.minX) * 2,
					local.y,
					frame.matrix,
				);
			});

			f.commands.resizeElements(["i"], frame, {
				...frame.bounds,
				maxX: frame.bounds.minX + frame.bounds.width * 2,
				width: frame.bounds.width * 2,
			});

			f.maskWorldCorners("i", "m").forEach((corner, i) => {
				expect(corner.x).toBeCloseTo(stretched[i].x, 6);
				expect(corner.y).toBeCloseTo(stretched[i].y, 6);
			});
		});
	});
});

describe("PaplicoCommands.moveElementsWorldBoxTo", () => {
	it("should land the top-left corner of the box around several elements", () => {
		const f = createFixture();
		f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 20, []));
		f.addPath({
			...rectPath("b", { x: 100, y: 50 }, 60, 30, []),
			transform: { ...createIdentityTransform(), rotation: 0.5 },
		});
		const a = f.worldBounds("a");
		const b = f.worldBounds("b");

		f.commands.moveElementsWorldBoxTo(COMBINED_PATH_IDS, {
			minX: -30,
			maxY: 60,
		});

		const a2 = f.worldBounds("a");
		const b2 = f.worldBounds("b");
		expect(Math.min(a2.minX, b2.minX)).toBeCloseTo(-30, 6);
		expect(Math.max(a2.maxY, b2.maxY)).toBeCloseTo(60, 6);
		expect(a2.width).toBeCloseTo(a.width, 6);
		expect(b2.height).toBeCloseTo(b.height, 6);
	});

	it("should move a path without rewriting its points", () => {
		const f = createFixture();
		f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 20, []));
		const before = f.element("a");
		if (before.type !== "path") throw new Error("a is not a path");
		const boundsBefore = f.worldBounds("a");

		f.commands.moveElementsWorldBoxTo(["a"], {
			minX: boundsBefore.minX + 25,
		});

		const after = f.element("a");
		if (after.type !== "path") throw new Error("a is not a path");
		expect(after.segments).toEqual(before.segments);
		const boundsAfter = f.worldBounds("a");
		expect(boundsAfter.minX).toBeCloseTo(boundsBefore.minX + 25, 6);
		expect(boundsAfter.maxY).toBeCloseTo(boundsBefore.maxY, 6);
	});
});

describe("PaplicoCommands.resizeElementsFrame", () => {
	it("should scale a tilted element along its own axes", () => {
		const f = createFixture();
		f.addPath({
			...rectPath("a", { x: 0, y: 0 }, 40, 20, []),
			transform: { ...createIdentityTransform(), rotation: 0.5 },
		});

		f.commands.resizeElementsFrame(["a"], { width: 100 });

		const [nw, ne, se, sw] = f.worldBoxCorners("a");
		const side = (p: Point, q: Point) => Math.hypot(q.x - p.x, q.y - p.y);
		expect(side(nw, ne)).toBeCloseTo(100, 6);
		expect(side(nw, sw)).toBeCloseTo(20, 6);
		// Still a rectangle: its sides meet at a right angle.
		expect(
			(ne.x - nw.x) * (sw.x - nw.x) + (ne.y - nw.y) * (sw.y - nw.y),
		).toBeCloseTo(0, 6);
		expect(side(ne, se)).toBeCloseTo(20, 6);
	});

	it("should keep the top-left corner of the world box of a tilted element", () => {
		const f = createFixture();
		f.addPath({
			...rectPath("a", { x: 0, y: 0 }, 40, 20, []),
			transform: { ...createIdentityTransform(), rotation: 0.5 },
		});
		const before = f.worldBounds("a");

		f.commands.resizeElementsFrame(["a"], { width: 100 });

		const after = f.worldBounds("a");
		expect(after.minX).toBeCloseTo(before.minX, 6);
		expect(after.maxY).toBeCloseTo(before.maxY, 6);
		expect(after.width).toBeGreaterThan(before.width);
	});

	it("should resize several elements along the world axes", () => {
		const f = createFixture();
		f.addPath(rectPath("a", { x: 0, y: 0 }, 40, 20, []));
		f.addPath(rectPath("b", { x: 100, y: 50 }, 60, 30, []));
		const a = f.worldBounds("a");
		const b = f.worldBounds("b");

		f.commands.resizeElementsFrame(COMBINED_PATH_IDS, { height: 120 });

		const a2 = f.worldBounds("a");
		const b2 = f.worldBounds("b");
		expect(Math.max(a2.maxY, b2.maxY) - Math.min(a2.minY, b2.minY)).toBeCloseTo(
			120,
			6,
		);
		expect(Math.max(a2.maxY, b2.maxY)).toBeCloseTo(Math.max(a.maxY, b.maxY), 6);
		expect(Math.max(a2.maxX, b2.maxX) - Math.min(a2.minX, b2.minX)).toBeCloseTo(
			Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX),
			6,
		);
	});
});

function createFixture() {
	const store = createRendererState();
	const callbacks: YjsProviderCallbacks = {
		onDocumentUpdate: (doc) => {
			store.document = doc;
		},
		onObjectsChange: () => sync(),
		onLayersUpdate: () => {},
		getCurrentLayerId: () => store.currentLayerId,
		setCurrentLayerId: (id) => {
			store.currentLayerId = id;
		},
	};
	const provider = new YjsProvider({ callbacks });
	const spatial = new SpatialIndex(store);
	const sync = (): void => {
		store.document = extractDocumentFromYDoc(provider.ydoc);
		spatial.rebuildAllIndices();
		spatial.rebuildParentGroupMap();
	};
	const commands = new PaplicoCommands({
		store,
		yjsProvider: provider,
		spatial,
		isReadonly: () => false,
	});
	const layer: Layer = {
		type: "layer",
		id: "layer",
		name: "layer",
		visible: true,
		locked: false,
		opacity: 1,
		elementIds: [],
	};
	provider.addLayer(layer);
	store.currentLayerId = "layer";
	sync();

	return {
		commands,
		addPath(path: Path): void {
			provider.addElement("layer", path);
			sync();
		},
		addElement(element: AnyArtObject): void {
			provider.addElement("layer", element);
			sync();
		},
		element(id: string): AnyArtObject {
			const element = store.document.objects[id];
			if (!element) throw new Error(`no element ${id}`);
			return element;
		},
		group(ids: string[]): string {
			const groupId = provider.groupElements("layer", ids);
			if (!groupId) throw new Error("group should be created");
			sync();
			return groupId;
		},
		selectionFrame(ids: string[]) {
			const frame = spatial.getSelectionFrame(ids);
			if (!frame) throw new Error("no selection frame");
			return frame;
		},
		frame(id: string) {
			const frame = spatial.getElementFrame(id);
			if (!frame) throw new Error(`no frame for ${id}`);
			return frame;
		},
		/** Where a path's linear gradient starts and ends in the world. */
		gradientEndpointsInWorld(id: string): { start: Point; end: Point } {
			const path = this.element(id);
			const fill = (path.filters?.[0] as FillAppearance | undefined)?.paramData
				.params.fill;
			if (fill?.type !== "linear") throw new Error(`${id} has no linear fill`);
			const bounds = spatial.getLocalBounds(id);
			const matrix = spatial.getElementWorldMatrix(id);
			if (!bounds || !matrix) throw new Error(`no placement for ${id}`);
			const place = (u: number, v: number) =>
				applyTransformToPoint(
					bounds.minX + u * bounds.width,
					bounds.minY + v * bounds.height,
					matrix,
				);
			return { start: place(fill.x1, fill.y1), end: place(fill.x2, fill.y2) };
		},
		/** The corners of an element's own box placed in the world. */
		worldBoxCorners(id: string): Point[] {
			const bounds = spatial.getLocalBounds(id);
			const matrix = spatial.getElementWorldMatrix(id);
			if (!bounds || !matrix) throw new Error(`no placement for ${id}`);
			return [
				[bounds.minX, bounds.minY],
				[bounds.maxX, bounds.minY],
				[bounds.maxX, bounds.maxY],
				[bounds.minX, bounds.maxY],
			].map(([x, y]) => applyTransformToPoint(x, y, matrix));
		},
		/** A path's anchors placed in the world, in segment order. */
		worldCorners(id: string): Array<{ x: number; y: number }> {
			const path = this.element(id);
			if (path.type !== "path") throw new Error(`${id} is not a path`);
			const matrix = spatial.getElementWorldMatrix(id);
			if (!matrix) throw new Error(`no matrix for ${id}`);
			return path.segments.map((segment) =>
				applyTransformToPoint(segment.end.x, segment.end.y, matrix),
			);
		},
		/** A path laid out in the world, its transform baked into its points. */
		worldPath(id: string): Path {
			const path = spatial.getElementWorldPath(id);
			if (!path) throw new Error(`${id} is not a path`);
			return path;
		},
		/** A path's anchors after its transform filters, placed in the world. */
		filteredWorldAnchors(id: string): Point[] {
			const path = this.element(id);
			if (path.type !== "path") throw new Error(`${id} is not a path`);
			const matrix = spatial.getElementWorldMatrix(id);
			if (!matrix) throw new Error(`no matrix for ${id}`);
			const handler = createFilterHandler(transformFilter);
			const segments = (path.filters ?? []).reduce(
				(segments, filter) =>
					handler.preProcessAppearance!(
						{ path: { segments } },
						filter as Filter,
					).flatMap((geometry) => geometry.path.segments),
				path.segments,
			);
			return segments.map((segment) =>
				applyTransformToPoint(segment.end.x, segment.end.y, matrix),
			);
		},
		/** Put `mask` into the mask of `ownerId`, outside every layer. */
		addMask(ownerId: string, mask: Path): void {
			provider.addObjectOnly(mask);
			provider.updateElement("layer", ownerId, {
				mask: { elementIds: [mask.id] },
			});
			sync();
		},
		/** A mask path's anchors placed in the world through its owner. */
		maskWorldCorners(ownerId: string, maskId: string): Point[] {
			const mask = this.element(maskId);
			if (mask.type !== "path") throw new Error(`${maskId} is not a path`);
			const owner = spatial.getElementWorldMatrix(ownerId);
			if (!owner) throw new Error(`no matrix for ${ownerId}`);
			const matrix = composeTransforms(owner, mask.transform);
			return mask.segments.map((segment) =>
				applyTransformToPoint(segment.end.x, segment.end.y, matrix),
			);
		},
		select(ids: string[]): void {
			store.selectedElementIds = ids;
		},
		lock(id: string): void {
			provider.updateElement("layer", id, { locked: true });
			sync();
		},
		rotate(id: string, rotation: number): void {
			provider.updateElement("layer", id, {
				transform: { ...createIdentityTransform(), rotation },
			});
			sync();
		},
		worldBounds(id: string): BoundingBox {
			const bounds = spatial.getWorldGeometryBounds(id);
			if (!bounds) throw new Error(`no bounds for ${id}`);
			return bounds;
		},
		/**
		 * A translated group holding a rotated combination of two paths that
		 * differ in size, so the combination's own centre moves as they scale.
		 */
		createGroupWithRotated(combine: () => string | null): string {
			provider.addElement("layer", rectPath("a", { x: 0, y: 0 }, 20, 20, []));
			provider.addElement("layer", rectPath("b", { x: 60, y: 30 }, 80, 40, []));
			sync();
			store.selectedElementIds = [...COMBINED_PATH_IDS];
			const targetId = combine();
			if (!targetId) throw new Error("combination should be created");
			provider.updateElement("layer", targetId, {
				transform: {
					...createIdentityTransform(),
					x: 100,
					y: -50,
					rotation: -0.3,
				},
			});
			provider.addElement("layer", rectPath("c", { x: -40, y: 0 }, 10, 10, []));
			const groupId = provider.groupElements("layer", [targetId, "c"]);
			if (!groupId) throw new Error("group should be created");
			provider.updateElement("layer", groupId, {
				transform: { ...createIdentityTransform(), x: 40, y: 70 },
			});
			sync();
			return groupId;
		},
	};
}

/**
 * Resize the group by 1.5 and expect the combined paths to follow it exactly.
 * They are measured one by one because a rotated combination's own bounds
 * are a loose box that tightens once its rotation is baked away.
 */
function expectScaledInPlace(
	f: ReturnType<typeof createFixture>,
	groupId: string,
): void {
	const original = f.worldBounds(groupId);
	const before = COMBINED_PATH_IDS.map((id) => f.worldBounds(id));
	const scale = 1.5;

	f.commands.resizeElements(
		[groupId],
		worldFrame(original),
		scaleFromMinCorner(original, original, scale),
	);

	COMBINED_PATH_IDS.forEach((id, i) => {
		const after = f.worldBounds(id);
		const expected = scaleFromMinCorner(before[i], original, scale);
		for (const key of ["minX", "minY", "maxX", "maxY"] as const) {
			expect(after[key]).toBeCloseTo(expected[key], 6);
		}
	});
}

/** Map `box` by the resize that scales `frame` about its min corner. */
function scaleFromMinCorner(
	box: BoundingBox,
	frame: BoundingBox,
	scale: number,
): BoundingBox {
	const minX = frame.minX + (box.minX - frame.minX) * scale;
	const minY = frame.minY + (box.minY - frame.minY) * scale;
	const width = box.width * scale;
	const height = box.height * scale;
	return { minX, minY, maxX: minX + width, maxY: minY + height, width, height };
}

/** An 80×40 image centred on the origin, turned by `rotation`. */
function makeImage(id: string, rotation: number): ImageObject {
	return {
		type: "image",
		id,
		resourceUid: "file",
		x: 0,
		y: 0,
		width: 80,
		height: 40,
		opacity: 1,
		blendMode: "normal",
		transform: { ...createIdentityTransform(), rotation },
	};
}

function makeTransformFilter(params: Partial<TransformParams>): Filter {
	return {
		uid: "app-transform",
		processor: "transform",
		opacity: 1,
		blendMode: "normal",
		paramData: {
			version: "1",
			params: {
				scaleX: 1,
				scaleY: 1,
				moveX: 0,
				moveY: 0,
				angle: 0,
				reflectX: false,
				reflectY: false,
				copies: 0,
				origin: "center",
				random: false,
				seed: 1,
				transformPatterns: false,
				scaleStrokes: false,
				...params,
			} satisfies TransformParams,
		},
	};
}

function makeFill(fill: FillColor): FillAppearance {
	return {
		uid: "app-fill",
		processor: "fill",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: { fill } },
	};
}
