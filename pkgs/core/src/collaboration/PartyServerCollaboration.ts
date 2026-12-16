/**
 * PartyServerCollaboration - Cloud mode WebSocket connection via y-partyserver
 *
 * Same public interface as Collaboration.ts (y-websocket based),
 * but uses y-partyserver/provider + the PartyServer collab server.
 *
 * Requires:
 * - CollaborationConfig.relayHost set to the collab server host
 * - Supabase session JWT passed via CollaborationConfig.authToken
 */

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import YProvider from "y-partyserver/provider";
import type * as Y from "yjs";
import {
	CollabMessage,
	CollaborationBase,
	type CollaborationConfig,
	registerWsTransientMessageHandler,
	sendWsTransientFrame,
	USER_COLORS,
	type WsMessageHandlerList,
} from "./ICollaboration";
import { relayProtocolForPage } from "./relaySocket";

const ANNOUNCE_PRESENCE_MESSAGE = "announce-presence";

export class PartyServerCollaboration extends CollaborationBase {
	private provider: YProvider;
	public readonly awareness: YProvider["awareness"];
	public readonly isOwner: boolean;
	public readonly isReadonly: boolean;

	private userId: string;
	private readonly cursorSendIntervalMs: number;
	private pendingCursor: { x: number; y: number } | null = null;
	private cursorTimer: ReturnType<typeof setTimeout> | null = null;

	public constructor(
		ydoc: Y.Doc,
		config: CollaborationConfig & {
			/**
			 * The shortest time between two sends of this peer's cursor. A pointer
			 * reports far more positions than a peer can make use of, and the
			 * provider sends every write to awareness as its own message. Without
			 * it, a position waits only for the running task to end.
			 */
			cursorSendIntervalMs?: number;
		},
	) {
		super();
		this.cursorSendIntervalMs = config.cursorSendIntervalMs ?? 0;

		if (!config.relayHost) {
			throw new Error("PartyServerCollaboration requires a relay host");
		}

		const color =
			config.user?.color ??
			USER_COLORS[Math.floor(Math.random() * USER_COLORS.length)];
		this.userId = `user-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
		const name = config.user?.name || `User ${this.userId.slice(-5)}`;

		this.isOwner = config.isOwner ?? false;
		// Owner is never readonly; non-owner inherits room-level readonly from server
		this.isReadonly = !this.isOwner && (config.roomReadonly ?? false);

		// Build params: auth token + room token + readonly flag (owner is determined server-side by JWT userId)
		const params: Record<string, string> = {};
		if (config.authToken) params.token = config.authToken;
		if (config.roomToken) params.roomToken = config.roomToken;
		if (config.roomReadonly) params.roomReadonly = "1";

		this.provider = new YProvider(config.relayHost, config.roomId, ydoc, {
			connect: true,
			protocol: relayProtocolForPage(),
			params: Object.keys(params).length > 0 ? params : undefined,
		});
		registerWsTransientMessageHandler(
			(
				this.provider as unknown as {
					messageHandlers?: WsMessageHandlerList;
				}
			).messageHandlers,
			() => this.localClientId,
			(event) => this.emit("transientMessage", event),
		);

		this.awareness = this.provider.awareness;

		this.awareness.setLocalStateField("user", {
			name,
			color,
			id: this.userId,
		});
		this.awareness.setLocalStateField("readonly", this.isReadonly);

		// Status listeners
		this.provider.on("status", (event: { status: string }) => {
			console.log(`PartyServer WebSocket status: ${event.status}`);
			this.emit(
				"status",
				event.status === "connected" ? "connected" : "disconnected",
			);
		});

		this.provider.on("sync", (isSynced: boolean) => {
			console.log(
				`PartyServer sync status: ${isSynced ? "synced" : "syncing"}`,
			);
			this.emit("synced", isSynced);
		});

		this.provider.on("connection-error", (error: Event) => {
			console.error("PartyServer connection error:", error);
		});

		// A server room that slept has forgotten every participant, and asks
		// each of them to say again who it is.
		this.provider.on("custom-message", (message: string) => {
			if (message !== ANNOUNCE_PRESENCE_MESSAGE) return;
			this.awareness.setLocalState(this.awareness.getLocalState());
		});

		// Listen for custom binary messages from server
		this.provider.ws?.addEventListener("message", (event) => {
			this.handleCustomMessage(event.data);
		});

		this.provider.on("status", (event: { status: string }) => {
			if (event.status === "connected") {
				this.provider.ws?.addEventListener("message", (ev) => {
					this.handleCustomMessage(ev.data);
				});
			}
		});

		console.log(
			`PartyServer provider initialized for room: ${config.roomId} on ${config.relayHost}`,
		);
	}

	/**
	 * Sends the newest cursor position, then holds the ones that follow until
	 * the interval has passed.
	 */
	private sendPendingCursor(): void {
		if (!this.pendingCursor) return;
		this.awareness.setLocalStateField("cursor", this.pendingCursor);
		this.pendingCursor = null;
		this.cursorTimer = setTimeout(() => {
			this.cursorTimer = null;
			this.sendPendingCursor();
		}, this.cursorSendIntervalMs);
	}

	private handleCustomMessage(data: unknown): void {
		if (!(data instanceof ArrayBuffer)) return;
		const arr = new Uint8Array(data);
		if (arr.length < 2) return;

		const decoder = decoding.createDecoder(arr);
		const msgType = decoding.readVarUint(decoder);
		if (msgType !== CollabMessage.Custom) return;

		const subType = decoding.readVarUint(decoder);

		if (subType === CollabMessage.Kicked) {
			this.emit("kicked");
		} else if (subType === CollabMessage.RoomClosed) {
			this.emit("roomClosed");
		}
	}

	// --- Awareness / Cursor ---

	public get localClientId(): number {
		return this.awareness.clientID;
	}

	public updateCursor(x: number, y: number): void {
		this.pendingCursor = { x, y };
		if (this.cursorTimer === null) this.sendPendingCursor();
	}

	public clearCursor(): void {
		this.pendingCursor = null;
		this.awareness.setLocalStateField("cursor", null);
	}

	public override sendTransientMessage(payload: Uint8Array): void {
		sendWsTransientFrame(
			this.provider.ws,
			this.isReadonly,
			this.localClientId,
			payload,
		);
	}

	public getAwarenessStates(): Map<number, unknown> {
		return this.awareness.getStates();
	}

	// --- Owner actions ---

	public kickUser(clientId: number): void {
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, CollabMessage.Custom);
		encoding.writeVarUint(encoder, CollabMessage.Kick);
		encoding.writeVarUint(encoder, clientId);
		this.provider.ws?.send(encoding.toUint8Array(encoder));
	}

	public closeRoom(): void {
		const encoder = encoding.createEncoder();
		encoding.writeVarUint(encoder, CollabMessage.Custom);
		encoding.writeVarUint(encoder, CollabMessage.CloseRoom);
		this.provider.ws?.send(encoding.toUint8Array(encoder));
	}

	// --- Lifecycle ---

	public disconnect(): void {
		this.provider.disconnect();
	}

	public reconnect(): void {
		this.provider.connect();
	}

	public simulateDisconnect(): void {
		this.provider.ws?.close();
		this.emit("status", "disconnected");
	}

	public destroy(): void {
		this.offAll();
		if (this.cursorTimer !== null) clearTimeout(this.cursorTimer);
		this.provider.disconnect();
		this.provider.destroy();
	}
}
