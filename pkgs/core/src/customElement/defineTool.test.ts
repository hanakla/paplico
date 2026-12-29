import { createMockToolContext } from "../testUtils/mockToolContext";
import { ev, testViewport } from "../testUtils/pointerEvent";
import { defineTool } from "./defineTool";

describe("defineTool", () => {
	const createCountingTool = () =>
		defineTool({
			name: "example/counter",
			setup(context) {
				let presses = 0;
				return {
					onPointerDown: () => {
						presses++;
						context.selectionClear();
					},
					onPointerMove: () => {},
					onPointerUp: () => {},
					onCancel: () => {},
					getCursor: () => "default",
					getPressCount: () => presses,
				};
			},
		});

	it("should give each instance its own state", () => {
		const CountingTool = createCountingTool();
		const first = new CountingTool(createMockToolContext());
		const second = new CountingTool(createMockToolContext());

		first.onPointerDown(ev(0, 0), testViewport, 800, 600);

		expect(first.getPressCount()).toBe(1);
		expect(second.getPressCount()).toBe(0);
	});

	it("should be told from other tools with instanceof", () => {
		const CountingTool = createCountingTool();
		const tool = new CountingTool(createMockToolContext());

		expect(tool.name).toBe("example/counter");
		expect(tool).toBeInstanceOf(CountingTool);
		expect(tool).not.toBeInstanceOf(createCountingTool());
	});
});
