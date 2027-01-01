import { describe, expect, it, vi } from "vitest";
import { Paplico } from "./Paplico";
import { PaplicoShortcuts } from "./PaplicoShortcuts";
import { createMockToolContext } from "./testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "./testUtils/pointerEvent";
import { rectPath } from "./testUtils/svgFixtures";
import { SkewTool } from "./tools/SkewTool";
import type { Tool } from "./tools/Tool";
import { brandWorldBBox } from "./utils/geometry/primitives/box";

type PaplicoOptions = Parameters<typeof Paplico.create>[1];

const BOUNDS = brandWorldBBox({
	minX: -50,
	minY: -50,
	maxX: 50,
	maxY: 50,
	width: 100,
	height: 100,
});

describe("Paplico transformAgain", () => {
	it("should commit a pending skew before repeating and start the tool over", () => {
		const { paplico, internals, commands } = setup();
		const context = createMockToolContext({
			getSelectedElementIds: vi.fn(() => ["a"]),
			getElement: vi.fn(() => rectPath("a", { x: 0, y: 0 }, 100, 100, [])),
			getBounds: vi.fn(() => BOUNDS),
			getWorldGeometryBounds: vi.fn(() => BOUNDS),
			getCurrentLayerId: vi.fn(() => "layer-1"),
		});
		const tool = new SkewTool(context, { pivot: "each" });
		internals.tool = tool;
		tool.onPointerDown(
			ev(400, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerMove(
			ev(430, 300),
			testViewport,
			testCanvasWidth,
			testCanvasHeight,
		);
		tool.onPointerUp();

		paplico.shortcuts.executeCommand("paplico.transformAgain");

		const [committed] = context.applyDeformation.mock.invocationCallOrder;
		const [repeated] = commands.repeatLastTransform.mock.invocationCallOrder;
		const [restarted] = internals.createTool.mock.invocationCallOrder;
		expect(committed).toBeLessThan(repeated);
		expect(repeated).toBeLessThan(restarted);
	});

	it("should hand every copy over to the tool after repeating a copy", () => {
		const { paplico, internals, commands } = setup();
		const onSelectionHandedOver = vi.fn();
		internals.tool = { onSelectionHandedOver };
		internals.rendererStore.selectedElementIds = ["a", "b"];
		commands.repeatLastTransform.mockImplementation(() => {
			internals.rendererStore.selectedElementIds = ["a-copy", "b-copy"];
			return true;
		});

		paplico.shortcuts.executeCommand("paplico.transformAgain");

		expect(onSelectionHandedOver).toHaveBeenCalledTimes(1);
		expect(internals.selection.selectMultiple.mock.calls.at(-1)?.[0]).toEqual([
			"a-copy",
			"b-copy",
		]);
	});

	it("should consume the shortcut when there is nothing to repeat", () => {
		const { paplico, commands } = setup();
		commands.repeatLastTransform.mockReturnValue(false);

		expect(paplico.shortcuts.executeCommand("paplico.transformAgain")).toBe(
			true,
		);
	});
});

function setup() {
	const PaplicoCtor = Paplico as unknown as new (
		options: PaplicoOptions,
	) => Paplico;
	const paplico = new PaplicoCtor({
		fontLoaders: [],
		fallbackFontUrl: "",
		getBuiltinProfileBytes: async () => new Uint8Array(),
	});
	const commands = { repeatLastTransform: vi.fn(() => true) };
	const internals = Object.assign(
		paplico as unknown as {
			tool: Partial<Tool> | null;
			rendererStore: { selectedElementIds: string[] };
			registerDefaultShortcuts: () => void;
		},
		{
			commands,
			selection: { selectMultiple: vi.fn() },
			shortcuts: new PaplicoShortcuts(),
			createTool: vi.fn(),
			refreshSelectionUIForCurrentTool: vi.fn(),
		},
	);
	internals.registerDefaultShortcuts();
	return { paplico, internals, commands };
}
