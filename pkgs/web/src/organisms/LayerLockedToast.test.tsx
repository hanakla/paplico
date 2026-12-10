import type { Paplico } from "@paplico/core";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PaplicoProvider } from "@/contexts/PaplicoContext";
import { ViewIdProvider } from "@/contexts/ViewIdContext";
import { LayerLockedToast } from "@/organisms/LayerLockedToast";

describe("LayerLockedToast", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it("shows the status message on attempt and hides it after the delay", () => {
		const { paplico, emit } = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ViewIdProvider viewId="target-1">
					<LayerLockedToast />
				</ViewIdProvider>
			</PaplicoProvider>,
		);

		const status = screen.getByRole("status");
		expect(status.textContent).toBe("");

		act(() => {
			emit({ targetId: "target-1" });
		});
		expect(status.textContent).not.toBe("");

		act(() => {
			vi.advanceTimersByTime(1199);
		});
		expect(status.textContent).not.toBe("");

		act(() => {
			vi.advanceTimersByTime(1);
		});
		expect(status.textContent).toBe("");
	});

	it("resets the hide timer when another attempt arrives while visible", () => {
		const { paplico, emit } = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ViewIdProvider viewId="target-1">
					<LayerLockedToast />
				</ViewIdProvider>
			</PaplicoProvider>,
		);

		const status = screen.getByRole("status");
		act(() => {
			emit({ targetId: "target-1" });
		});
		act(() => {
			vi.advanceTimersByTime(800);
			emit({ targetId: "target-1" });
		});
		act(() => {
			vi.advanceTimersByTime(800);
		});
		expect(status.textContent).not.toBe("");

		act(() => {
			vi.advanceTimersByTime(400);
		});
		expect(status.textContent).toBe("");
	});

	it("shows only in the pane matching the emitted targetId", () => {
		const { paplico, emit } = createMockPaplico();
		render(
			<PaplicoProvider paplico={paplico}>
				<ViewIdProvider viewId="target-a">
					<LayerLockedToast />
				</ViewIdProvider>
				<ViewIdProvider viewId="target-b">
					<LayerLockedToast />
				</ViewIdProvider>
			</PaplicoProvider>,
		);

		const [statusA, statusB] = screen.getAllByRole("status");
		act(() => {
			emit({ targetId: "target-b" });
		});

		expect(statusA.textContent).toBe("");
		expect(statusB.textContent).not.toBe("");
	});
});

function createMockPaplico() {
	const listeners = new Set<(payload: { targetId: string | null }) => void>();
	const paplico = {
		on: vi.fn(
			(
				event: string,
				handler: (payload: { targetId: string | null }) => void,
			) => {
				if (event === "layerLockedDrawAttempt") listeners.add(handler);
			},
		),
		off: vi.fn(
			(
				event: string,
				handler: (payload: { targetId: string | null }) => void,
			) => {
				if (event === "layerLockedDrawAttempt") listeners.delete(handler);
			},
		),
	} as unknown as Paplico;

	return {
		paplico,
		emit(payload: { targetId: string | null }) {
			for (const listener of listeners) listener(payload);
		},
	};
}
