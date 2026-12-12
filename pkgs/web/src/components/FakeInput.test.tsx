import { fireEvent, type RenderResult, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeInput } from "./FakeInput";

describe("FakeInput", () => {
	describe("when the field is numeric", () => {
		it("should adjust by ten steps with Shift in and out of the editor", () => {
			const onChange = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					value="10"
					step={0.5}
					min={0}
					max={12}
					onChange={onChange}
				/>,
			);
			const field = view.getByRole("spinbutton");
			fireEvent.keyDown(field, { key: "ArrowUp", shiftKey: true });
			expect(onChange).toHaveBeenCalledWith("12");
			fireEvent.doubleClick(field);
			const input = view.getByRole("textbox") as HTMLInputElement;
			fireEvent.keyDown(input, { key: "ArrowDown", shiftKey: true });
			expect(input.value).toBe("5");
			fireEvent.keyDown(input, { key: "Enter" });
			expect(onChange).toHaveBeenLastCalledWith("5");
		});

		it("should adjust the edited value by step and clamp it to the bounds", () => {
			const onChange = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					value="0.2"
					step={0.1}
					min={0}
					max={0.3}
					onChange={onChange}
				/>,
			);
			fireEvent.doubleClick(view.getByRole("spinbutton"));
			const input = view.getByRole("textbox") as HTMLInputElement;

			fireEvent.keyDown(input, { key: "ArrowUp" });
			fireEvent.keyDown(input, { key: "ArrowUp" });
			expect(input.value).toBe("0.3");
			fireEvent.keyDown(input, { key: "ArrowDown" });
			fireEvent.keyDown(input, { key: "ArrowDown" });
			fireEvent.keyDown(input, { key: "Enter" });
			expect(onChange).toHaveBeenCalledWith("0.1");
		});

		it("should adjust the focused field without opening the editor", () => {
			const onChange = vi.fn();
			const view = render(
				<FakeInput type="number" value="10" onChange={onChange} />,
			);
			fireEvent.keyDown(view.getByRole("spinbutton"), { key: "ArrowDown" });
			expect(onChange).toHaveBeenCalledWith("9");
			expect(view.queryByRole("textbox")).toBeNull();
		});
		it("should commit the result of a typed expression", () => {
			const onChange = vi.fn();
			const view = renderNumberField({ value: "10", onChange });

			typeAndCommit(view, "12*3");

			expect(onChange.mock.calls[0][0]).toBe("36");
		});

		it("should read full-width input as half-width", () => {
			const onChange = vi.fn();
			const view = renderNumberField({ value: "10", onChange });

			typeAndCommit(view, "１２＊３");

			expect(onChange.mock.calls[0][0]).toBe("36");
		});

		it("should restore the current value when the input is not a number", () => {
			const onChange = vi.fn();
			const view = renderNumberField({ value: "10", onChange });

			typeAndCommit(view, "12px");

			expect(onChange).not.toHaveBeenCalled();
			expect(view.getByText("10")).toBeTruthy();
		});

		it("should clear the value when the input is emptied", () => {
			const onChange = vi.fn();
			const view = renderNumberField({ value: "10", onChange });

			typeAndCommit(view, "");

			expect(onChange.mock.calls[0][0]).toBeUndefined();
		});
	});

	describe("when a numeric field has no value", () => {
		it("should scrub from the minimum", () => {
			const onChange = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					step={1}
					min={70}
					max={150}
					value=""
					placeholder="Mixed"
					onChange={onChange}
				/>,
			);
			const field = view.getByText("Mixed");

			fireEvent.pointerDown(field, { clientX: 0, pointerId: 1 });
			fireEvent.pointerMove(field, { clientX: 30, pointerId: 1 });
			fireEvent.pointerUp(field, { clientX: 30, pointerId: 1 });

			expect(onChange.mock.calls.at(-1)?.[0]).toBe("80");
		});
	});

	describe("when a numeric field has a header", () => {
		it("should scrub the value on a drag across the header", () => {
			const onChange = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					step={1}
					value="10"
					header="X"
					onChange={onChange}
				/>,
			);
			const header = view.getByText("X");

			fireEvent.pointerDown(header, { clientX: 0, pointerId: 1 });
			fireEvent.pointerMove(header, { clientX: 30, pointerId: 1 });
			fireEvent.pointerUp(header, { clientX: 30, pointerId: 1 });

			expect(onChange.mock.calls.at(-1)?.[0]).toBe("20");
		});

		it("should not open the editor from the header", () => {
			const view = render(
				<FakeInput type="number" value="10" header="X" onChange={vi.fn()} />,
			);

			fireEvent.doubleClick(view.getByText("X"));
			expect(view.queryByRole("textbox")).toBeNull();
			fireEvent.doubleClick(view.getByText("10"));
			expect(view.getByRole("textbox")).toBeTruthy();
		});
	});

	describe("when a numeric field opens on click", () => {
		it("should scrub the value on a horizontal drag without opening the editor", () => {
			const onChange = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					step={1}
					value="10"
					onChange={onChange}
					$behaviour="click"
				/>,
			);
			const field = view.getByText("10");

			fireEvent.pointerDown(field, { clientX: 0, pointerId: 1 });
			fireEvent.pointerMove(field, { clientX: 30, pointerId: 1 });
			fireEvent.pointerUp(field, { clientX: 30, pointerId: 1 });
			fireEvent.click(field);

			expect(onChange.mock.calls.at(-1)?.[0]).toBe("20");
			expect(view.queryByRole("textbox")).toBeNull();
		});

		it("should open the editor on a plain click", () => {
			const view = render(
				<FakeInput
					type="number"
					value="10"
					onChange={vi.fn()}
					$behaviour="click"
				/>,
			);
			const field = view.getByText("10");

			fireEvent.pointerDown(field, { clientX: 0, pointerId: 1 });
			fireEvent.pointerUp(field, { clientX: 0, pointerId: 1 });
			fireEvent.click(field);

			expect(view.getByRole("textbox")).toBeTruthy();
		});
	});

	describe("when a mouse scrubs a numeric field", () => {
		const STAND_IN_CURSOR = ".lucide-move-horizontal";

		afterEach(() => {
			vi.restoreAllMocks();
			Reflect.deleteProperty(Element.prototype, "requestPointerLock");
			Reflect.deleteProperty(document, "pointerLockElement");
			Reflect.deleteProperty(document, "exitPointerLock");
		});

		it("should show the stand-in cursor only once the lock is granted", () => {
			const lock = mockPointerLock();
			const view = render(
				<FakeInput type="number" step={1} value="10" onChange={vi.fn()} />,
			);
			const field = view.getByText("10");

			fireEvent.pointerDown(field, MOUSE_AT_0);
			fireEvent.pointerMove(field, MOUSE_AT_30);
			expect(document.querySelector(STAND_IN_CURSOR)).toBeNull();

			lock.grant();
			expect(document.querySelector(STAND_IN_CURSOR)).not.toBeNull();
		});

		it("should release a lock granted after the scrub ended", () => {
			const lock = mockPointerLock();
			const view = render(
				<FakeInput type="number" step={1} value="10" onChange={vi.fn()} />,
			);
			const field = view.getByText("10");

			fireEvent.pointerDown(field, MOUSE_AT_0);
			fireEvent.pointerMove(field, MOUSE_AT_30);
			fireEvent.pointerUp(field, MOUSE_AT_30);
			lock.grant();

			expect(lock.exit).toHaveBeenCalledTimes(1);
			expect(document.querySelector(STAND_IN_CURSOR)).toBeNull();
		});
	});

	describe("when a numeric edit ends", () => {
		it("should report the last scrubbed value once on release", () => {
			const onValueCommitted = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					step={1}
					value="10"
					onChange={vi.fn()}
					onValueCommitted={onValueCommitted}
				/>,
			);
			const field = view.getByText("10");

			fireEvent.pointerDown(field, { clientX: 0, pointerId: 1 });
			fireEvent.pointerMove(field, { clientX: 15, pointerId: 1 });
			fireEvent.pointerMove(field, { clientX: 30, pointerId: 1 });
			expect(onValueCommitted).not.toHaveBeenCalled();
			fireEvent.pointerUp(field, { clientX: 30, pointerId: 1 });

			expect(onValueCommitted.mock.calls).toEqual([["20"]]);
		});

		it("should report a held arrow key's value once on key release", () => {
			const onValueCommitted = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					value="10"
					onChange={vi.fn()}
					onValueCommitted={onValueCommitted}
				/>,
			);
			const field = view.getByRole("spinbutton");

			fireEvent.keyDown(field, { key: "ArrowUp" });
			fireEvent.keyDown(field, { key: "ArrowUp", repeat: true });
			expect(onValueCommitted).not.toHaveBeenCalled();
			fireEvent.keyUp(field, { key: "ArrowUp" });

			expect(onValueCommitted.mock.calls).toHaveLength(1);
		});

		it("should report a value typed into the editor on commit", () => {
			const onValueCommitted = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					value="10"
					onChange={vi.fn()}
					onValueCommitted={onValueCommitted}
				/>,
			);
			fireEvent.doubleClick(view.getByText("10"));

			typeAndCommit(view, "12");

			expect(onValueCommitted.mock.calls).toEqual([["12"]]);
		});

		it("should not report a press that changed nothing", () => {
			const onValueCommitted = vi.fn();
			const view = render(
				<FakeInput
					type="number"
					value="10"
					onChange={vi.fn()}
					onValueCommitted={onValueCommitted}
				/>,
			);
			const field = view.getByText("10");

			fireEvent.pointerDown(field, { clientX: 0, pointerId: 1 });
			fireEvent.pointerUp(field, { clientX: 0, pointerId: 1 });

			expect(onValueCommitted).not.toHaveBeenCalled();
		});
	});

	describe("when the field is textual", () => {
		it("should commit the typed text as it is", () => {
			const onChange = vi.fn();
			const view = render(<FakeInput value="Layer 1" onChange={onChange} />);
			fireEvent.doubleClick(view.getByText("Layer 1"));

			typeAndCommit(view, "12*3");

			expect(onChange.mock.calls[0][0]).toBe("12*3");
		});
	});

	describe("when the popup editor would overflow the viewport", () => {
		afterEach(() => {
			vi.restoreAllMocks();
		});

		it("should shift a right-anchored editor inward when it overflows the left edge", () => {
			mockViewport(1000, 800);
			mockPopupSize(185, 32);
			const view = render(
				<FakeInput type="number" $side="end" value="100" onChange={vi.fn()} />,
			);
			const field = view.getByRole("spinbutton");
			vi.spyOn(field, "getBoundingClientRect").mockReturnValue(
				domRect(68, 300, 32, 18),
			);

			fireEvent.doubleClick(field);

			const input = view.getByRole("textbox") as HTMLInputElement;
			// Unshifted left = 68 + 32 - 185 = -85 -> shifts right by +93px (`right: -93px`) to land at 8px
			expect(input.style.right).toBe("-93px");
		});

		it("should shift a left-anchored editor inward when it overflows the right edge", () => {
			mockViewport(1000, 800);
			mockPopupSize(185, 32);
			const view = render(
				<FakeInput
					type="number"
					$side="start"
					value="100"
					onChange={vi.fn()}
				/>,
			);
			const field = view.getByRole("spinbutton");
			vi.spyOn(field, "getBoundingClientRect").mockReturnValue(
				domRect(870, 300, 40, 18),
			);

			fireEvent.doubleClick(field);

			const input = view.getByRole("textbox") as HTMLInputElement;
			// Unshifted right = 870 + 185 = 1055 > 992 -> shifts left by -63px (`left: -63px`)
			expect(input.style.left).toBe("-63px");
		});

		it("should shift vertically when the popup overflows the top or bottom edge", () => {
			mockViewport(1000, 400);
			mockPopupSize(185, 32);
			const view = render(
				<FakeInput type="number" value="100" onChange={vi.fn()} />,
			);
			const field = view.getByRole("spinbutton");
			vi.spyOn(field, "getBoundingClientRect").mockReturnValue(
				domRect(200, 380, 40, 18),
			);

			fireEvent.doubleClick(field);

			const input = view.getByRole("textbox") as HTMLInputElement;
			// baseTop = 380 - 8 = 372, baseBottom = 404 > 392 -> shiftY = -12px
			expect(input.style.top).toBe("-12px");
		});

		it("should keep default side anchoring untouched when the popup fits inside the viewport", () => {
			mockViewport(1000, 800);
			mockPopupSize(185, 32);
			const view = render(
				<FakeInput type="number" $side="end" value="100" onChange={vi.fn()} />,
			);
			const field = view.getByRole("spinbutton");
			vi.spyOn(field, "getBoundingClientRect").mockReturnValue(
				domRect(400, 300, 40, 18),
			);

			fireEvent.doubleClick(field);

			const input = view.getByRole("textbox") as HTMLInputElement;
			expect(input.style.right).toBe("");
			expect(input.style.left).toBe("");
			expect(input.style.top).toBe("");
		});
	});
});

function renderNumberField(props: Pick<FakeInput.Props, "value" | "onChange">) {
	const view = render(<FakeInput type="number" {...props} />);
	fireEvent.doubleClick(view.getByText(props.value as string));
	return view;
}

function typeAndCommit(view: RenderResult, text: string) {
	const input = view.getByRole("textbox");
	fireEvent.change(input, { target: { value: text } });
	fireEvent.keyDown(input, { key: "Enter" });
}

const MOUSE_AT_0 = { clientX: 0, pointerId: 1, pointerType: "mouse" };
const MOUSE_AT_30 = { clientX: 30, pointerId: 1, pointerType: "mouse" };

/** A pointer lock that the test grants by hand, as the browser does later. */
function mockPointerLock() {
	let requester: Element | null = null;
	let held: Element | null = null;
	const exit = vi.fn(() => {
		held = null;
	});
	Object.defineProperty(Element.prototype, "requestPointerLock", {
		configurable: true,
		value(this: Element) {
			requester = this;
		},
	});
	Object.defineProperty(document, "pointerLockElement", {
		configurable: true,
		get: () => held,
	});
	Object.defineProperty(document, "exitPointerLock", {
		configurable: true,
		value: exit,
	});
	return {
		exit,
		grant() {
			held = requester;
			fireEvent(document, new Event("pointerlockchange"));
		},
	};
}

function mockViewport(width: number, height: number) {
	vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
	vi.spyOn(window, "innerHeight", "get").mockReturnValue(height);
}

function mockPopupSize(width: number, height: number) {
	vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(width);
	vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(
		height,
	);
}

function domRect(
	left: number,
	top: number,
	width: number,
	height: number,
): DOMRect {
	return {
		x: left,
		y: top,
		left,
		top,
		width,
		height,
		right: left + width,
		bottom: top + height,
		toJSON: () => ({}),
	};
}
