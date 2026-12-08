import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";
import { PartyServerCollaboration } from "./PartyServerCollaboration";

const providerHandlers = vi.hoisted(
	() => new Map<string, (payload: string) => void>(),
);

vi.mock("y-partyserver/provider", () => ({
	// The real provider opens a socket. It sends one message per awareness
	// update, so the updates are what the tests count.
	default: class {
		public awareness: Awareness;
		public ws = undefined;

		public constructor(_host: string, _room: string, ydoc: Y.Doc) {
			this.awareness = new Awareness(ydoc);
		}

		public on(event: string, handler: (payload: string) => void) {
			providerHandlers.set(event, handler);
		}
		public disconnect() {}
		public destroy() {
			this.awareness.destroy();
		}
	},
}));

describe("PartyServerCollaboration", () => {
	let collab: PartyServerCollaboration;
	let onAwarenessUpdate: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		vi.useFakeTimers();
		collab = new PartyServerCollaboration(new Y.Doc(), {
			roomId: "room",
			relayHost: "localhost:1999",
			cursorSendIntervalMs: 300,
		});
		onAwarenessUpdate = vi.fn();
		collab.awareness.on("update", onAwarenessUpdate);
	});

	afterEach(() => {
		collab.destroy();
		vi.useRealTimers();
	});

	describe("presence", () => {
		it("should send its state again when the server asks who is there", () => {
			providerHandlers.get("custom-message")?.("announce-presence");

			expect(onAwarenessUpdate).toHaveBeenCalledTimes(1);
			expect(onAwarenessUpdate.mock.calls[0][0].updated).toEqual([
				collab.localClientId,
			]);
		});

		it("should stay silent on a custom message it does not know", () => {
			providerHandlers.get("custom-message")?.("something-else");

			expect(onAwarenessUpdate).not.toHaveBeenCalled();
		});
	});

	describe("cursor", () => {
		it("should send the first position at once", () => {
			collab.updateCursor(1, 2);

			expect(onAwarenessUpdate).toHaveBeenCalledTimes(1);
			expect(collab.awareness.getLocalState()?.cursor).toEqual({ x: 1, y: 2 });
		});

		it("should send at most one position per interval, ending on the newest", () => {
			for (let x = 1; x <= 20; x++) collab.updateCursor(x, 0);
			expect(onAwarenessUpdate).toHaveBeenCalledTimes(1);

			vi.advanceTimersByTime(300);

			expect(onAwarenessUpdate).toHaveBeenCalledTimes(2);
			expect(collab.awareness.getLocalState()?.cursor).toEqual({ x: 20, y: 0 });
		});

		it("should send every position of separate tasks when no interval is given", () => {
			collab.destroy();
			collab = new PartyServerCollaboration(new Y.Doc(), {
				roomId: "room",
				relayHost: "localhost:1999",
			});
			onAwarenessUpdate = vi.fn();
			collab.awareness.on("update", onAwarenessUpdate);

			collab.updateCursor(1, 0);
			vi.advanceTimersByTime(0);
			collab.updateCursor(2, 0);

			expect(onAwarenessUpdate).toHaveBeenCalledTimes(2);
			expect(collab.awareness.getLocalState()?.cursor).toEqual({ x: 2, y: 0 });
		});

		it("should send nothing more once the pointer rests", () => {
			collab.updateCursor(1, 2);

			vi.advanceTimersByTime(3000);

			expect(onAwarenessUpdate).toHaveBeenCalledTimes(1);
		});

		it("should drop a waiting position when the cursor is cleared", () => {
			collab.updateCursor(1, 2);
			collab.updateCursor(3, 4);
			collab.clearCursor();

			vi.advanceTimersByTime(300);

			expect(collab.awareness.getLocalState()?.cursor).toBeNull();
		});
	});
});
