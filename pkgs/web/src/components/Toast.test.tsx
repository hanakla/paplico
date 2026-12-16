import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToastContainer } from "@/app/ToastContainer";
import { toastManager, waitForToastDisplay } from "@/components/Toast";

describe("waitForToastDisplay", () => {
	afterEach(() => {
		vi.restoreAllMocks();
		act(() => {
			toastManager.close();
		});
		cleanup();
	});

	it("should resolve immediately when no Toast.Provider is mounted", async () => {
		const toastId = toastManager.add({ title: "Saving…", type: "loading" });
		let resolved = false;
		void waitForToastDisplay(toastId).then(() => {
			resolved = true;
		});

		await Promise.resolve();
		expect(resolved).toBe(true);
	});

	it("should resolve only after the toast mounts and its finite entry animation finishes", async () => {
		const entryFinished = Promise.withResolvers<Animation>();
		const infiniteFinished = Promise.withResolvers<Animation>();
		vi.spyOn(HTMLElement.prototype, "getAnimations").mockImplementation(() => [
			createStubAnimation(entryFinished.promise, 1),
			createStubAnimation(infiniteFinished.promise, Number.POSITIVE_INFINITY),
		]);

		render(
			<ToastContainer>
				<div />
			</ToastContainer>,
		);

		let resolved = false;
		let toastId = "";
		act(() => {
			toastId = toastManager.add({ title: "Saving…", type: "loading" });
		});
		const displayPromise = waitForToastDisplay(toastId).then(() => {
			resolved = true;
		});

		expect(screen.getByText("Saving…")).toBeTruthy();
		await flushNextFrame();
		expect(resolved).toBe(false);

		entryFinished.resolve({} as Animation);
		await displayPromise;
		expect(resolved).toBe(true);
	});

	it("should resolve immediately when the document is hidden", async () => {
		vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
		render(
			<ToastContainer>
				<div />
			</ToastContainer>,
		);

		let toastId = "";
		act(() => {
			toastId = toastManager.add({ title: "Saving…", type: "loading" });
		});

		let resolved = false;
		await waitForToastDisplay(toastId).then(() => {
			resolved = true;
		});
		expect(resolved).toBe(true);
	});

	it("should unblock promptly when the toast is closed while its entry animation is running", async () => {
		const entryFinished = Promise.withResolvers<Animation>();
		vi.spyOn(HTMLElement.prototype, "getAnimations").mockImplementation(() => [
			createStubAnimation(entryFinished.promise, 1),
		]);

		render(
			<ToastContainer>
				<div />
			</ToastContainer>,
		);

		let toastId = "";
		act(() => {
			toastId = toastManager.add({ title: "Saving…", type: "loading" });
		});

		let resolved = false;
		const displayPromise = waitForToastDisplay(toastId).then(() => {
			resolved = true;
		});
		await flushNextFrame();
		expect(resolved).toBe(false);

		act(() => {
			toastManager.close(toastId);
		});
		await displayPromise;
		expect(resolved).toBe(true);
	});
});

function createStubAnimation(
	finished: Promise<Animation>,
	iterations: number,
): Animation {
	return {
		finished,
		effect: {
			getTiming: () => ({ duration: 500, iterations }),
			getComputedTiming: () => ({ duration: 500, iterations }),
		} as unknown as AnimationEffect,
	} as Animation;
}

async function flushNextFrame(): Promise<void> {
	await new Promise<void>((resolve) =>
		requestAnimationFrame(() => setTimeout(resolve, 0)),
	);
}
