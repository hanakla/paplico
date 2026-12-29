import { createEvent, fireEvent, render } from "@testing-library/react";
import { Dialog } from "./Dialog";

describe("Dialog", () => {
	it("should stay open when the click on the backdrop brings the window to the front", () => {
		const { onOpenChange, backdrop } = renderOpenDialog();

		focusWindow({ at: 1000 });
		clickBackdrop(backdrop, { at: 1005 });

		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("should stay open when the window focus arrives after the press", () => {
		const { onOpenChange, backdrop } = renderOpenDialog();

		pressBackdrop(backdrop, { at: 1000 });
		focusWindow({ at: 1005 });
		fireEvent.click(backdrop);

		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("should close on the next click after the one that activated the window", () => {
		const { onOpenChange, backdrop } = renderOpenDialog();

		focusWindow({ at: 1000 });
		clickBackdrop(backdrop, { at: 1005 });
		clickBackdrop(backdrop, { at: 1500 });

		expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([false]);
	});

	it("should close on a backdrop click while the window has focus", () => {
		const { onOpenChange, backdrop } = renderOpenDialog();

		clickBackdrop(backdrop, { at: 1000 });

		expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([false]);
	});

	it("should close on Escape right after the window is activated", () => {
		const { onOpenChange, backdrop } = renderOpenDialog();

		focusWindow({ at: 1000 });
		clickBackdrop(backdrop, { at: 1005 });
		fireEvent.keyDown(document.body, { key: "Escape" });

		expect(onOpenChange.mock.calls.map(([open]) => open)).toEqual([false]);
	});
});

function renderOpenDialog() {
	const onOpenChange = vi.fn();
	const { baseElement } = render(
		<Dialog.Root open onOpenChange={onOpenChange}>
			<Dialog.Content>
				<Dialog.Title>Settings</Dialog.Title>
			</Dialog.Content>
		</Dialog.Root>,
	);
	const backdrop = baseElement.querySelector<HTMLElement>(".backdrop-blur-sm");
	if (!backdrop) throw new Error("The backdrop is not rendered");

	return { onOpenChange, backdrop };
}

function focusWindow({ at }: { at: number }) {
	const event = new FocusEvent("focus");
	Object.defineProperty(event, "timeStamp", { value: at });
	fireEvent(window, event);
}

function pressBackdrop(backdrop: HTMLElement, { at }: { at: number }) {
	const event = createEvent.pointerDown(backdrop);
	Object.defineProperty(event, "timeStamp", { value: at });
	fireEvent(backdrop, event);
	fireEvent.mouseDown(backdrop);
}

function clickBackdrop(backdrop: HTMLElement, { at }: { at: number }) {
	pressBackdrop(backdrop, { at });
	fireEvent.click(backdrop);
}
