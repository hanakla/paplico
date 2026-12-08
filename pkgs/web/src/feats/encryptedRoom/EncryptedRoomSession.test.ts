import type { Paplico } from "@paplico/core";
import { E2EECollaboration } from "./E2EECollaboration";
import {
	EncryptedRoomSession,
	type EncryptedRoomSessionOptions,
} from "./EncryptedRoomSession";
import { exportRoomKey, generateRoomKey } from "./roomCrypto";

vi.mock("./E2EECollaboration", () => ({
	E2EECollaboration: vi.fn(function (
		this: Record<string, unknown>,
		_ydoc: unknown,
		config: unknown,
	) {
		this.config = config;
		this.announceDocumentSwitch = vi.fn(async () => {
			steps.push("announce");
		});
		this.beginServing = vi.fn();
	}),
}));

const steps: string[] = [];

describe("EncryptedRoomSession", () => {
	beforeEach(() => {
		steps.length = 0;
		vi.mocked(E2EECollaboration).mockClear();
	});

	describe("hosting", () => {
		it("should hand the document out only once the engine reports ready", async () => {
			const { paplico, emitReady } = createPaplico();
			const session = await EncryptedRoomSession.create(paplico, options());

			session.host();
			const transport = paplico.getCollaboration() as E2EECollaboration;

			expect(configOf(transport)).toMatchObject({
				isOwner: true,
				deferServing: true,
			});
			expect(transport.beginServing).not.toHaveBeenCalled();
			emitReady();
			expect(transport.beginServing).toHaveBeenCalledTimes(1);
		});

		it("should announce, leave, replace the document and come back to the same room", async () => {
			const { paplico } = createPaplico();
			const session = await EncryptedRoomSession.create(paplico, options());
			session.host();
			const first = paplico.getCollaboration() as E2EECollaboration;

			await session.replaceDocument(new Blob());

			expect(steps).toEqual([
				"attach",
				"announce",
				"clear",
				"import",
				"attach",
			]);
			const second = paplico.getCollaboration() as E2EECollaboration;
			expect(second).not.toBe(first);
			expect(configOf(second).roomId).toBe(session.roomId);
			expect(configOf(second).roomKey).toBe(session.roomKey);
		});

		it("should come back to the room when the document fails to open", async () => {
			const { paplico } = createPaplico();
			vi.mocked(paplico.importDocument).mockRejectedValueOnce(
				new Error("unreadable"),
			);
			const session = await EncryptedRoomSession.create(paplico, options());
			session.host();

			await expect(session.replaceDocument(new Blob())).rejects.toThrow(
				"unreadable",
			);

			expect(paplico.getCollaboration()).not.toBeNull();
		});

		it("should not reopen a room that was closed", async () => {
			const { paplico } = createPaplico();
			const session = await EncryptedRoomSession.create(paplico, options());
			session.host();
			paplico.clearCollaboration();
			steps.length = 0;

			await session.replaceDocument(new Blob());

			expect(steps).toEqual(["import"]);
			expect(paplico.getCollaboration()).toBeNull();
		});
	});

	describe("joining", () => {
		it("should refuse an invite whose key cannot be read", async () => {
			const { paplico } = createPaplico();

			await expect(
				EncryptedRoomSession.fromInvite(
					paplico,
					{ roomId: "room", encodedKey: "not a key" },
					options(),
				),
			).rejects.toThrow();
		});

		it("should drop its document and wait for the host that switches documents", async () => {
			const { paplico } = createPaplico();
			const onAttach = vi.fn();
			const session = await EncryptedRoomSession.fromInvite(
				paplico,
				{
					roomId: "room",
					encodedKey: await exportRoomKey(await generateRoomKey()),
				},
				options({ onAttach }),
			);
			session.join({ keepDocument: true });
			const first = paplico.getCollaboration() as E2EECollaboration;
			expect(connectOptions(paplico, 0)).toEqual({ document: "keepForRemote" });

			configOf(first).onHostSwitching?.();

			const second = paplico.getCollaboration() as E2EECollaboration;
			expect(second).not.toBe(first);
			expect(configOf(second).awaitingHost).toBe(true);
			expect(connectOptions(paplico, 1)).toEqual({ document: "fromRemote" });
			expect(onAttach.mock.calls.map((call) => call[1])).toEqual([
				{ awaitingHost: false },
				{ awaitingHost: true },
			]);
		});

		it("should not replace the room's document from a guest", async () => {
			const { paplico } = createPaplico();
			const session = await EncryptedRoomSession.fromInvite(
				paplico,
				{
					roomId: "room",
					encodedKey: await exportRoomKey(await generateRoomKey()),
				},
				options(),
			);
			session.join({ keepDocument: false });
			steps.length = 0;

			await session.replaceDocument(new Blob());

			expect(steps).toEqual(["import"]);
		});
	});
});

function options(
	overrides: Partial<EncryptedRoomSessionOptions> = {},
): EncryptedRoomSessionOptions {
	return {
		relayHost: "relay.test",
		awarenessSendIntervalMs: 300,
		getUser: () => ({ name: "Tester" }),
		onAttach: () => {},
		onSaveRequested: () => {},
		...overrides,
	};
}

function configOf(
	transport: E2EECollaboration,
): ConstructorParameters<typeof E2EECollaboration>[1] {
	return (
		transport as unknown as {
			config: ConstructorParameters<typeof E2EECollaboration>[1];
		}
	).config;
}

function connectOptions(paplico: Paplico, call: number): unknown {
	return vi.mocked(paplico.connectCollaboration).mock.calls[call][1];
}

/** The part of the engine a session drives, recording the order of its calls. */
function createPaplico(): { paplico: Paplico; emitReady: () => void } {
	let attached: unknown = null;
	const readyListeners = new Set<() => void>();

	const paplico = {
		connectCollaboration: vi.fn((factory: (ydoc: unknown) => unknown) => {
			steps.push("attach");
			attached = factory({});
			return attached;
		}),
		clearCollaboration: vi.fn(() => {
			steps.push("clear");
			attached = null;
		}),
		getCollaboration: vi.fn(() => attached),
		importDocument: vi.fn(async () => {
			steps.push("import");
			return null;
		}),
		on: vi.fn((_event: string, listener: () => void) => {
			readyListeners.add(listener);
			return () => readyListeners.delete(listener);
		}),
	} as unknown as Paplico;

	return {
		paplico,
		emitReady: () => {
			for (const listener of [...readyListeners]) listener();
		},
	};
}
