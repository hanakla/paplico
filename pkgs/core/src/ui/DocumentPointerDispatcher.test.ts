import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStrokeBrushSettings } from "../document/factory";
import type { Path, StrokeAppearance } from "../schema";
import { createMockToolContext } from "../testUtils/mockToolContext";
import { PenTool } from "../tools/PenTool";
import type { Tool } from "../tools/Tool";
import { calculatePathBounds } from "../utils/geometry/measure/pathBounds";
import {
	DocumentPointerDispatcher,
	type DocumentPointerSample,
} from "./DocumentPointerDispatcher";

describe("DocumentPointerDispatcher", () => {
	let drawing: boolean;
	let tool: Tool | null;
	let completedPaths: Path[];

	beforeEach(() => {
		drawing = false;
		completedPaths = [];
		tool = new PenTool(
			createMockToolContext({
				strokeComplete: (path) => {
					completedPaths.push(path);
				},
				getActiveStrokeAppearance: () => testStrokeAppearance,
			}),
			{ strokeWidth: 2 },
		);
	});

	it("should commit a pen stroke at the given world positions", () => {
		const dispatcher = createDispatcher();

		dispatcher.dispatch("down", input([sample(1000, 500, 0)]));
		dispatcher.dispatch(
			"move",
			input([
				sample(1025, 520, 8),
				sample(1050, 540, 16),
				sample(1075, 520, 24),
				sample(1100, 500, 32),
			]),
		);
		dispatcher.dispatch("up", input([sample(1100, 500, 32)]));

		expect(completedPaths).toHaveLength(1);
		// The ends reach out by half the stroke width of 2. Smoothing pulls the
		// bend at y=540 in, so only its side of the start is checked.
		const bounds = calculatePathBounds(completedPaths[0]);
		expect(bounds.minX).toBeCloseTo(999, 0);
		expect(bounds.maxX).toBeCloseTo(1101, 0);
		expect(bounds.minY).toBeCloseTo(499, 0);
		expect(bounds.maxY).toBeGreaterThan(505);
	});

	it("should keep drawing when the pen is held still at the press", () => {
		vi.useFakeTimers();
		try {
			const dispatcher = createDispatcher();

			dispatcher.dispatch("down", input([sample(0, 0, 0)]));
			vi.advanceTimersByTime(1_000);
			dispatcher.dispatch("move", input([sample(20, 0, 8), sample(40, 0, 16)]));
			dispatcher.dispatch("up", input([sample(40, 0, 16)]));

			expect(completedPaths).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it("should hand every sample of a move to the tool as one batch", () => {
		const fake = createFakeTool("pen");
		tool = fake;
		const dispatcher = createDispatcher();

		dispatcher.dispatch("down", input([sample(10, 10, 0)], 4));
		dispatcher.dispatch("move", input([sample(11, 10, 8), sample(12, 9, 16)]));

		const event = fake.onPointerMove.mock.calls[0][0];
		expect(event.coalesced?.map(({ x, y }) => ({ x, y }))).toEqual([
			{ x: 4, y: 0 },
			{ x: 8, y: 4 },
		]);
		expect({ x: event.x, y: event.y }).toEqual({ x: 8, y: 4 });
	});

	it("should pass pressure, tilt, twist and pointer type through", () => {
		const fake = createFakeTool("pen");
		tool = fake;
		const dispatcher = createDispatcher();

		dispatcher.dispatch("down", {
			pointerType: "pen",
			samples: [
				{
					x: 0,
					y: 0,
					pressure: 0.3,
					tiltX: 20,
					tiltY: -10,
					twist: 90,
					timeStamp: 5,
				},
			],
		});

		const event = fake.onPointerDown.mock.calls[0][0];
		expect(event).toMatchObject({
			pressure: 0.3,
			tiltX: 20,
			tiltY: -10,
			twist: 90,
			pointerType: "pen",
			timeStamp: 5,
		});
	});

	it("should refuse a press while another stroke is in progress", () => {
		drawing = true;
		const fake = createFakeTool("pen");
		tool = fake;

		const accepted = createDispatcher().dispatch(
			"down",
			input([sample(0, 0, 0)]),
		);

		expect(accepted).toBe(false);
		expect(fake.onPointerDown).not.toHaveBeenCalled();
	});

	it("should refuse a press when the current tool is not a stroke tool", () => {
		const fake = createFakeTool("select");
		tool = fake;

		const accepted = createDispatcher().dispatch(
			"down",
			input([sample(0, 0, 0)]),
		);

		expect(accepted).toBe(false);
		expect(fake.onPointerDown).not.toHaveBeenCalled();
	});

	it("should refuse a move that arrives without a press", () => {
		const fake = createFakeTool("pen");
		tool = fake;

		const accepted = createDispatcher().dispatch(
			"move",
			input([sample(0, 0, 0)]),
		);

		expect(accepted).toBe(false);
		expect(fake.onPointerMove).not.toHaveBeenCalled();
	});

	it("should mark drawing for the stroke and clear it on release", () => {
		const dispatcher = createDispatcher();

		dispatcher.dispatch("down", input([sample(0, 0, 0)]));
		expect(drawing).toBe(true);

		dispatcher.dispatch("up", input([sample(10, 0, 8)]));
		expect(drawing).toBe(false);
	});

	it("should cancel the stroke without committing it", () => {
		const dispatcher = createDispatcher();

		dispatcher.dispatch("down", input([sample(0, 0, 0)]));
		dispatcher.dispatch("move", input([sample(20, 0, 8)]));
		dispatcher.cancel();

		expect(completedPaths).toHaveLength(0);
		expect(drawing).toBe(false);
		expect(dispatcher.dispatch("up", input([sample(30, 0, 16)]))).toBe(false);
	});

	function createDispatcher() {
		return new DocumentPointerDispatcher({
			getTool: () => tool,
			isDrawing: () => drawing,
			setDrawing: (value) => {
				drawing = value;
			},
			requestRender: vi.fn(),
		});
	}
});

const testStrokeAppearance: StrokeAppearance = {
	uid: "test-stroke",
	processor: "stroke",
	opacity: 1,
	blendMode: "normal",
	paramData: {
		version: "1",
		params: {
			strokeColor: {
				type: "solid",
				color: { type: "rgb", r: 0, g: 0, b: 0, a: 1 },
			},
			brushSettings: createStrokeBrushSettings(2),
		},
	},
};

function sample(
	x: number,
	y: number,
	timeStamp: number,
): DocumentPointerSample {
	return { x, y, pressure: 0.5, tiltX: 0, tiltY: 0, twist: 0, timeStamp };
}

function input(samples: DocumentPointerSample[], zoom?: number) {
	return { pointerType: "pen" as const, samples, zoom };
}

function createFakeTool(name: string) {
	return {
		name,
		onPointerDown: vi.fn(),
		onPointerMove: vi.fn(),
		onPointerUp: vi.fn(),
		onCancel: vi.fn(),
		getCursor: vi.fn(() => "crosshair"),
	} satisfies Tool;
}
