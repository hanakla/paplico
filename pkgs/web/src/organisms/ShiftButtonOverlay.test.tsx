import type { Paplico } from "@paplico/core";
import { fireEvent, render, screen } from "@testing-library/react";
import { PaplicoProvider } from "@/contexts/PaplicoContext";
import { ShiftButtonOverlay } from "@/organisms/ShiftButtonOverlay";

describe("ShiftButtonOverlay", () => {
	it("should toggle virtual Shift on when pressed and stay on after pointer release", () => {
		const paplico = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ShiftButtonOverlay />
			</PaplicoProvider>,
		);

		const button = screen.getByRole("button", { name: "SHIFT" });
		expect(button.getAttribute("aria-pressed")).toBe("false");

		fireEvent.pointerDown(button, { button: 0 });
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(paplico.virtualShiftKey).toBe(true);

		fireEvent.pointerUp(button);
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(paplico.virtualShiftKey).toBe(true);
	});

	it("should toggle virtual Shift off when pressed a second time", () => {
		const paplico = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ShiftButtonOverlay />
			</PaplicoProvider>,
		);

		const button = screen.getByRole("button", { name: "SHIFT" });
		fireEvent.pointerDown(button, { button: 0 });
		fireEvent.pointerDown(button, { button: 0 });

		expect(button.getAttribute("aria-pressed")).toBe("false");
		expect(paplico.virtualShiftKey).toBe(false);
	});

	it("should release toggled virtual Shift when the physical Shift key is released", () => {
		const paplico = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ShiftButtonOverlay />
			</PaplicoProvider>,
		);

		const button = screen.getByRole("button", { name: "SHIFT" });
		fireEvent.pointerDown(button, { button: 0 });
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(paplico.virtualShiftKey).toBe(true);

		fireEvent.keyDown(window, { key: "Shift" });
		fireEvent.keyUp(window, { key: "Shift" });

		expect(button.getAttribute("aria-pressed")).toBe("false");
		expect(paplico.virtualShiftKey).toBe(false);
	});

	it("should reflect physical Shift key press and release while untoggled", () => {
		const paplico = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ShiftButtonOverlay />
			</PaplicoProvider>,
		);

		const button = screen.getByRole("button", { name: "SHIFT" });

		fireEvent.keyDown(window, { key: "Shift" });
		expect(button.getAttribute("aria-pressed")).toBe("true");
		expect(paplico.virtualShiftKey).toBe(false);

		fireEvent.keyUp(window, { key: "Shift" });
		expect(button.getAttribute("aria-pressed")).toBe("false");
		expect(paplico.virtualShiftKey).toBe(false);
	});

	it("should preserve active state when mounted while virtual Shift is already on", () => {
		const paplico = createMockPaplico(true);
		render(
			<PaplicoProvider paplico={paplico}>
				<ShiftButtonOverlay />
			</PaplicoProvider>,
		);

		const button = screen.getByRole("button", { name: "SHIFT" });
		expect(button.getAttribute("aria-pressed")).toBe("true");
	});
});

function createMockPaplico(initialVirtualShift = false): Paplico {
	let virtualShift = initialVirtualShift;
	return {
		get virtualShiftKey() {
			return virtualShift;
		},
		setVirtualShiftKey: vi.fn((pressed: boolean) => {
			virtualShift = pressed;
		}),
	} as unknown as Paplico;
}
