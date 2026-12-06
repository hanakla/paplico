import { createRendererState, type Paplico } from "@paplico/core";
import { SHAPE_PRESETS, type ToolType } from "@paplico/core/tools";
import { act, fireEvent, render } from "@testing-library/react";
import { proxy } from "valtio";
import { PaplicoProvider } from "@/contexts/PaplicoContext";
import { Toolbar } from "@/organisms/Toolbar";

describe("Toolbar", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	describe("transform group", () => {
		it("should peek the flyout when the keyboard steps to another member", async () => {
			const { paplico, isFlyoutOpen } = renderToolbar("free-transform");

			await setTool(paplico, "skew");
			expect(isFlyoutOpen()).toBe(true);

			await advance(PEEK_MS);
			expect(isFlyoutOpen()).toBe(false);
		});

		it("should extend the peek while the keyboard keeps stepping", async () => {
			const { paplico, isFlyoutOpen } = renderToolbar("free-transform");

			await setTool(paplico, "skew");
			await advance(PEEK_MS - 100);
			await setTool(paplico, "reflect");
			await advance(PEEK_MS - 100);
			expect(isFlyoutOpen()).toBe(true);

			await advance(100);
			expect(isFlyoutOpen()).toBe(false);
		});

		it("should not peek when another tool re-enters the same member", async () => {
			const { paplico, isFlyoutOpen } = renderToolbar("skew");

			await setTool(paplico, "pen");
			await setTool(paplico, "skew");

			expect(isFlyoutOpen()).toBe(false);
		});

		it("should keep a flyout the user opened open after the keyboard steps", async () => {
			const { paplico, result, isFlyoutOpen } = renderToolbar("free-transform");

			await pressButton(result, "Transform");
			expect(isFlyoutOpen()).toBe(true);

			await setTool(paplico, "skew");
			await advance(PEEK_MS);
			expect(isFlyoutOpen()).toBe(true);
		});

		it("should leave the flyout closed after a member is picked from it", async () => {
			const { paplico, result, isFlyoutOpen } = renderToolbar("free-transform");

			await pressButton(result, "Transform");
			await act(async () => {
				fireEvent.click(getFlyoutButton(result, "lucide-italic"));
			});

			expect(paplico.tools.state.currentTool).toBe("skew");
			expect(isFlyoutOpen()).toBe(false);
		});
	});

	describe("shape group", () => {
		it("should peek the flyout when the keyboard picks another shape", async () => {
			const { paplico, isFlyoutOpen } = renderToolbar("shape");

			await act(async () => {
				paplico.tools.state.shapeOption = SHAPE_PRESETS[1];
			});
			expect(isFlyoutOpen()).toBe(true);

			await advance(PEEK_MS);
			expect(isFlyoutOpen()).toBe(false);
		});
	});
});

const PEEK_MS = 800;

function renderToolbar(currentTool: ToolType) {
	const toolState = proxy({
		currentTool,
		shapeOption: SHAPE_PRESETS[0],
	});
	const paplico = {
		tools: {
			state: toolState,
			setCurrentTool: (tool: ToolType) => {
				toolState.currentTool = tool;
			},
		},
		commands: {},
		uiState: createRendererState(),
		isReadonly: false,
	} as unknown as Paplico;

	const result = render(
		<PaplicoProvider paplico={paplico}>
			<Toolbar />
		</PaplicoProvider>,
	);

	return {
		paplico,
		result,
		isFlyoutOpen: () =>
			result.baseElement.querySelector('[role="dialog"][data-open]') !== null,
	};
}

// Valtio notifies subscribers in a microtask, so every update awaits act.
async function setTool(paplico: Paplico, tool: ToolType) {
	await act(async () => {
		paplico.tools.setCurrentTool(tool);
	});
}

async function advance(ms: number) {
	await act(async () => {
		vi.advanceTimersByTime(ms);
	});
}

async function pressButton(result: ReturnType<typeof render>, name: string) {
	const button = result.getByRole("button", { name });
	await act(async () => {
		fireEvent.pointerDown(button);
		fireEvent.pointerUp(button);
	});
}

/** Flyout buttons carry their name only in a tooltip, so find one by its icon. */
function getFlyoutButton(result: ReturnType<typeof render>, iconClass: string) {
	const button = result.baseElement
		.querySelector(`[role="dialog"] .${iconClass}`)
		?.closest("button");
	if (!button) throw new Error(`No flyout button with ${iconClass}`);
	return button;
}
