import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Awareness } from "y-protocols/awareness";
import { Emitter } from "../utils/emitter";

/**
 * Custom binary message types for collaboration protocol.
 * Yjs uses messageSync=0, messageAwareness=1 (and y-websocket/y-partyserver
 * reserve 2=auth and 3=queryAwareness).
 * Custom control messages use type=3 from server to client; peer transient
 * messages use type=4.
 */
export const CollabMessage = {
	Custom: 3,
	Transient: 4,
	Kick: 1,
	Kicked: 2,
	CloseRoom: 3,
	RoomClosed: 4,
} as const;

export const MAX_TRANSIENT_MESSAGE_BYTES = 256 * 1024;

export type CollaborationEventMap = {
	synced: boolean;
	status: "connected" | "disconnected";
	kicked: undefined;
	roomClosed: undefined;
	/**
	 * Nobody answered the request for the document. Only a transport whose
	 * server holds no state can end up here — the others are answered by the
	 * server itself.
	 */
	syncTimeout: undefined;
	/**
	 * How much of a large message has arrived while the document is awaited.
	 * Only a transport that receives it from a peer reports this. Null once that
	 * wait is over, whether the document arrived or the peer was lost.
	 */
	receiveProgress: { receivedBytes: number; totalBytes: number } | null;
	/** A message from a peer could not be applied and was skipped. */
	messageRejected: { cause: unknown };
	/** Unpersisted transient payload (e.g. in-progress live stroke) from a peer. */
	transientMessage: { clientId: number; payload: Uint8Array };
};

export interface ICollaboration extends Emitter<CollaborationEventMap> {
	readonly awareness: Awareness;
	readonly localClientId: number;
	updateCursor(x: number, y: number): void;
	clearCursor(): void;
	sendTransientMessage(payload: Uint8Array): void;
	getAwarenessStates(): Map<number, unknown>;
	disconnect(): void;
	reconnect(): void;
	/** Simulate server-side disconnection for development/testing */
	simulateDisconnect(): void;
	destroy(): void;
	readonly isOwner: boolean;
	readonly isReadonly: boolean;
	kickUser(clientId: number): void;
	closeRoom(): void | Promise<void>;
}

/**
 * Base class for collaboration transports, including ones a host app
 * implements itself. Supplies the typed event emitter so a subclass only
 * implements the transport.
 */
export abstract class CollaborationBase
	extends Emitter<CollaborationEventMap>
	implements ICollaboration
{
	public abstract readonly awareness: Awareness;
	public abstract readonly localClientId: number;
	public abstract readonly isOwner: boolean;
	public abstract readonly isReadonly: boolean;
	public abstract updateCursor(x: number, y: number): void;
	public abstract clearCursor(): void;
	public sendTransientMessage(_payload: Uint8Array): void {}
	public abstract getAwarenessStates(): Map<number, unknown>;
	public abstract disconnect(): void;
	public abstract reconnect(): void;
	public abstract simulateDisconnect(): void;
	public abstract destroy(): void;
	public abstract kickUser(clientId: number): void;
	public abstract closeRoom(): void | Promise<void>;
}

export interface CollaborationConfig {
	roomId: string;
	/** WebSocket endpoint for local mode. */
	wsUrl?: string;
	/** Collab server host (`host:port`) for transports that reach a PartyServer server. */
	relayHost?: string;
	user?: {
		name?: string;
		color?: string;
	};
	/** Supabase session JWT for cloud mode authentication */
	authToken?: string;
	/**
	 * HMAC-signed room token issued with a new cloud-mode room. The relay
	 * requires it from the connection that creates the room.
	 */
	roomToken?: string;
	/** Room-level readonly: non-owner clients cannot write. Owner is never readonly. */
	roomReadonly?: boolean;
	isOwner?: boolean;
}

export const USER_COLORS = [
	"#FF6B6B",
	"#4ECDC4",
	"#45B7D1",
	"#FFA07A",
	"#98D8C8",
	"#F7DC6F",
	"#BB8FCE",
	"#85C1E2",
	"#F8B195",
	"#C06C84",
];

export type WsMessageHandlerList = Array<
	(encoder: encoding.Encoder, decoder: decoding.Decoder, ...rest: any[]) => void
>;

export function registerWsTransientMessageHandler(
	handlers: WsMessageHandlerList | undefined,
	getLocalClientId: () => number,
	onTransientMessage: (event: {
		clientId: number;
		payload: Uint8Array;
	}) => void,
): void {
	if (!handlers) return;
	handlers[CollabMessage.Transient] = (_encoder, decoder) => {
		try {
			const clientId = decoding.readVarUint(decoder);
			const payload = decoding.readVarUint8Array(decoder);
			if (
				clientId === getLocalClientId() ||
				payload.byteLength > MAX_TRANSIENT_MESSAGE_BYTES
			) {
				return;
			}
			onTransientMessage({ clientId, payload });
		} catch {
			// Ignore malformed or truncated transient frames from peers.
		}
	};
}

export function sendWsTransientFrame(
	ws: WebSocket | null | undefined,
	isReadonly: boolean,
	localClientId: number,
	payload: Uint8Array,
): void {
	if (
		isReadonly ||
		!ws ||
		ws.readyState !== WebSocket.OPEN ||
		payload.byteLength > MAX_TRANSIENT_MESSAGE_BYTES
	) {
		return;
	}
	const encoder = encoding.createEncoder();
	encoding.writeVarUint(encoder, CollabMessage.Transient);
	encoding.writeVarUint(encoder, localClientId);
	encoding.writeVarUint8Array(encoder, payload);
	const frame = encoding.toUint8Array(encoder);
	if (frame.byteLength > MAX_TRANSIENT_MESSAGE_BYTES) return;
	ws.send(frame);
}
