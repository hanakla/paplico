/**
 * EncryptedRoomSession - one device's stay in an end-to-end encrypted room
 *
 * A stay outlasts a single transport. The engine refuses to replace a document
 * while a transport is attached, so a host that opens another document leaves
 * the room and comes back to it, and the devices in the room drop what they
 * hold and join again to receive the new one.
 */

import type { Paplico } from "@paplico/core";
import {
	buildInviteUrl,
	type CollaborationConfig,
} from "@paplico/core/collaboration";
import { E2EECollaboration } from "./E2EECollaboration";
import {
	exportRoomKey,
	generateRoomId,
	generateRoomKey,
	importRoomKey,
} from "./roomCrypto";

export type EncryptedRoomSessionOptions = {
	relayHost: string;
	awarenessSendIntervalMs: number;
	/** Read at every attach, so a name changed during the stay is picked up. */
	getUser: () => CollaborationConfig["user"];
	/**
	 * Called with every transport the session attaches. `awaitingHost` is true
	 * when it was attached to wait for a host that is switching documents.
	 */
	onAttach: (
		transport: E2EECollaboration,
		state: { awaitingHost: boolean },
	) => void;
	/** A guest asked this host to save the document to its file. */
	onSaveRequested: () => void;
	getIceServers?: () => Promise<RTCIceServer[]>;
};

export class EncryptedRoomSession {
	public readonly roomId: string;
	public readonly roomKey: CryptoKey;

	private readonly isHost: boolean;
	private readonly paplico: Paplico;
	private readonly options: EncryptedRoomSessionOptions;
	private transport: E2EECollaboration | null = null;

	/** A room of this device's own, with a fresh id and key. Not yet attached. */
	public static async create(
		paplico: Paplico,
		options: EncryptedRoomSessionOptions,
	): Promise<EncryptedRoomSession> {
		return new EncryptedRoomSession(
			paplico,
			generateRoomId(),
			await generateRoomKey(),
			true,
			options,
		);
	}

	/**
	 * The room an invite points at. Not yet attached.
	 * @throws when the key in the invite cannot be read.
	 */
	public static async fromInvite(
		paplico: Paplico,
		invite: { roomId: string; encodedKey: string },
		options: EncryptedRoomSessionOptions,
	): Promise<EncryptedRoomSession> {
		return new EncryptedRoomSession(
			paplico,
			invite.roomId,
			await importRoomKey(invite.encodedKey),
			false,
			options,
		);
	}

	private constructor(
		paplico: Paplico,
		roomId: string,
		roomKey: CryptoKey,
		isHost: boolean,
		options: EncryptedRoomSessionOptions,
	) {
		this.paplico = paplico;
		this.roomId = roomId;
		this.roomKey = roomKey;
		this.isHost = isHost;
		this.options = options;
	}

	/** Starts hosting the room with the document that is open. */
	public host(): void {
		const transport = this.attach({ isOwner: true, deferServing: true }, true);

		// Attaching drops the document's schema stamp until the engine has
		// settled it, and a peer handed the document before that would migrate
		// what is already current.
		const offReady = this.paplico.on("collaborationReady", () => {
			offReady();
			if (this.paplico.getCollaboration() === transport) {
				transport.beginServing();
			}
		});
	}

	/**
	 * Joins the room. `keepDocument` is for a device coming back to the room
	 * its open document came from.
	 */
	public join({ keepDocument }: { keepDocument: boolean }): void {
		this.attach({}, keepDocument);
	}

	/** The link another device joins this room with. */
	public async inviteUrl(origin: string): Promise<string> {
		// The key rides in the fragment so it is never sent to any server.
		return buildInviteUrl(origin, {
			roomId: this.roomId,
			encodedKey: await exportRoomKey(this.roomKey),
		});
	}

	/** Asks the host of this room to save the document to its file. */
	public async requestHostSave(): Promise<void> {
		await this.transport?.requestHostSave();
	}

	/**
	 * `paplico.importDocument` for a device that may be hosting this room. The
	 * room stays open and the devices in it receive the new document.
	 */
	public async replaceDocument(
		source: Parameters<Paplico["importDocument"]>[0],
	): ReturnType<Paplico["importDocument"]> {
		const transport = this.transport;
		// A session whose room was left or closed has nothing to keep open.
		if (
			!this.isHost ||
			!transport ||
			this.paplico.getCollaboration() !== transport
		) {
			return this.paplico.importDocument(source);
		}

		// Sent before leaving, so the peers wait instead of seeing the room close.
		await transport.announceDocumentSwitch();
		this.paplico.clearCollaboration();
		try {
			return await this.paplico.importDocument(source);
		} finally {
			this.host();
		}
	}

	private attach(
		config: Pick<
			ConstructorParameters<typeof E2EECollaboration>[1],
			"isOwner" | "deferServing" | "awaitingHost"
		>,
		keepDocument: boolean,
	): E2EECollaboration {
		const transport = this.paplico.connectCollaboration(
			(ydoc) =>
				new E2EECollaboration(ydoc, {
					...config,
					roomId: this.roomId,
					roomKey: this.roomKey,
					relayHost: this.options.relayHost,
					awarenessSendIntervalMs: this.options.awarenessSendIntervalMs,
					user: this.options.getUser(),
					onHostSwitching: this.isHost ? undefined : this.rejoinSwitchedRoom,
					onSaveRequested: this.options.onSaveRequested,
					getIceServers: this.options.getIceServers,
				}),
			{ document: keepDocument ? "keepForRemote" : "fromRemote" },
		);
		this.transport = transport;
		this.options.onAttach(transport, {
			awaitingHost: config.awaitingHost ?? false,
		});
		return transport;
	}

	/**
	 * The host left to come back with another document. What is held here is
	 * the old one, so it is dropped and the room is joined again to wait for
	 * the new one.
	 */
	private rejoinSwitchedRoom = (): void => {
		this.attach({ awaitingHost: true }, false);
	};
}
