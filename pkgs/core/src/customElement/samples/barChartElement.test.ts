import { createCustomElement } from "../../document/factory";
import { createMockToolContext } from "../../testUtils/mockToolContext";
import {
	ev,
	testCanvasHeight,
	testCanvasWidth,
	testViewport,
} from "../../testUtils/pointerEvent";
import type { SelectionFrame } from "../../utils/geometry/space/selectionFrame";
import { BarChartTool, barChartElement } from "./barChartElement";

describe("BarChartTool", () => {
	it("should preview a dragged bar and write it once on release", () => {
		const { tool, chart, context, updateCustomElement } = selectChart();

		drag(tool, { from: [400, 300], to: [400, 275] });

		expect(context.previewCustomElement.mock.calls[0]).toEqual([
			chart.id,
			{ data: { values: [0.5, 0.75] } },
		]);
		expect(updateCustomElement).not.toHaveBeenCalled();

		release(tool);
		expect(context.previewCustomElement.mock.lastCall).toEqual([
			chart.id,
			null,
		]);
		expect(updateCustomElement.mock.calls).toEqual([
			[chart.id, { data: { values: [0.5, 0.75] } }],
		]);
	});

	it("should keep a value between 0 and 1", () => {
		const { tool, updateCustomElement } = selectChart();

		drag(tool, { from: [400, 300], to: [400, -500] });
		release(tool);

		expect(updateCustomElement.mock.calls[0][1].data.values).toEqual([0.5, 1]);
	});

	it("should follow the direction of the bars of a turned chart", () => {
		// A quarter turn makes the bars grow toward the left of the screen.
		const { tool, updateCustomElement } = selectChart({
			rotation: Math.PI / 2,
		});

		drag(tool, { from: [400, 300], to: [375, 300] });
		release(tool);

		const [, value] = updateCustomElement.mock.calls[0][1].data.values;
		expect(value).toBeCloseTo(0.75);
	});

	it("should write nothing when the drag is cancelled", () => {
		const { tool, chart, context, updateCustomElement } = selectChart();

		drag(tool, { from: [400, 300], to: [400, 275] });
		tool.onCancel();
		release(tool);

		expect(context.previewCustomElement.mock.lastCall).toEqual([
			chart.id,
			null,
		]);
		expect(updateCustomElement).not.toHaveBeenCalled();
	});

	it("should ignore a drag that does not start on a handle", () => {
		const { tool, context, updateCustomElement } = selectChart();
		context.uiHitTest.mockReturnValue(null);

		drag(tool, { from: [10, 10], to: [400, 275] });
		release(tool);

		expect(context.previewCustomElement).not.toHaveBeenCalled();
		expect(updateCustomElement).not.toHaveBeenCalled();
	});
});

describe("barChartElement", () => {
	it.each([
		null,
		{},
		{ values: [] },
		{ values: ["1"] },
		{ values: [Number.NaN] },
	])("should refuse data without numbers (%j)", (data) => {
		expect(barChartElement.parseData(data)).toBeNull();
	});

	it("should bring values from a file into the range of a bar", () => {
		expect(barChartElement.parseData({ values: [-1, 0.5, 3] })).toEqual({
			values: [0, 0.5, 1],
			color: "#3b82f6",
		});
	});
});

/** Select a 200×100 chart at the origin and hold the handle of its second bar. */
function selectChart({ rotation = 0 } = {}) {
	const chart = createCustomElement({
		customType: barChartElement.type,
		x: 0,
		y: 0,
		width: 200,
		height: 100,
		data: { values: [0.5, 0.5], color: "#000000" },
	});
	const frame = {
		elementId: chart.id,
		bounds: { minX: -100, minY: -50, maxX: 100, maxY: 50 },
		matrix: { x: 0, y: 0, rotation, scaleX: 1, scaleY: 1 },
	} as SelectionFrame;
	const updateCustomElement = vi.fn();
	const context = createMockToolContext({
		getSelectedElementIds: () => [chart.id],
		getElement: () => chart,
		getElementFrame: () => frame,
		uiHitTest: vi.fn(() => ({
			overlayKey: "ext:example/bar-chart" as const,
			hitId: "1",
		})),
		transact: vi.fn((run) => run({ updateCustomElement })),
	});
	return {
		tool: new BarChartTool(context),
		chart,
		context,
		updateCustomElement,
	};
}

type BarChartToolInstance = InstanceType<typeof BarChartTool>;

function drag(
	tool: BarChartToolInstance,
	{ from, to }: { from: [number, number]; to: [number, number] },
) {
	tool.onPointerDown(
		ev(...from),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
	tool.onPointerMove(
		ev(...to),
		testViewport,
		testCanvasWidth,
		testCanvasHeight,
	);
}

function release(tool: BarChartToolInstance) {
	tool.onPointerUp(ev(0, 0), testViewport, testCanvasWidth, testCanvasHeight);
}
