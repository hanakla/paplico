/**
 * PartyServer document server for Paplico collaboration (cloud mode)
 *
 * Responsibilities:
 * - Yjs document synchronization via y-partyserver
 * - Supabase JWT verification against the project's JWKS at edge (onBeforeConnect)
 * - Room metadata and document snapshot storage in Durable Object storage
 * - Readonly enforcement, kick, and room closure
 */

import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { Connection, ConnectionContext, WSMessage } from "partyserver";
import { YServer } from "y-partyserver";
import * as Y from "yjs";
import { authenticateRequest } from "./auth";
import { verifyRoomToken } from "./roomToken";

const CollabMessage = {
	Custom: 3,
	Transient: 4,
	Kick: 1,
	Kicked: 2,
	CloseRoom: 3,
	RoomClosed: 4,
} as const;

const MAX_TRANSIENT_MESSAGE_BYTES = 256 * 1024;

/**
 * Asks every client to send its awareness again. The string travels as one of
 * y-partyserver's custom messages, and `PartyServerCollaboration` answers it.
 */
const ANNOUNCE_PRESENCE_MESSAGE = "announce-presence";

const AWARENESS_MESSAGE = 1;

const ROOM_READONLY_KEY = "roomReadonly";

const ROOM_TOKEN_VERIFIED_HEADER = "X-Room-Token-Verified";

const SNAPSHOT_CHUNK_COUNT_KEY = "snapshot:count";
const SNAPSHOT_CHUNK_KEY_PREFIX = "snapshot:";
/** Durable Object storage holds at most 2 MiB per value. */
const SNAPSHOT_CHUNK_BYTES = 1024 * 1024;

interface RoomMetadata {
	createdBy: string;
	createdAt: string;
}

/**
 * What the room knows of one connection. It lives on the connection, not in a
 * field of the server, because the server's memory is gone after each sleep.
 */
interface ConnectionState {
	readonly?: boolean;
	isOwner?: boolean;
	/**
	 * The awareness client this connection announced and the clock of its
	 * newest state. A kick names the client, and telling the others that the
	 * client left takes the clock.
	 */
	presence?: { clientId: number; clock: number };
}

export class DocumentServer extends YServer {
	// A room is billed for every second it stays awake, and its sockets stay
	// open for as long as its participants keep the document open.
	public static options = { hibernate: true };

	/**
	 * Runs in the Worker before the request reaches the Durable Object, so an
	 * unauthenticated connection never wakes the room. The verified user is
	 * handed to onConnect through request headers.
	 */
	public static async onBeforeConnect(
		request: Request,
		roomId: string,
		env: Env,
	): Promise<Request | Response> {
		const user = await authenticateRequest(request, env);
		if (user instanceof Response) return user;

		const roomSigningSecret = env.ROOM_SIGNING_SECRET;
		if (!roomSigningSecret) {
			console.error("ROOM_SIGNING_SECRET is not set");
			return new Response("Server misconfigured", { status: 500 });
		}

		// Only the creator holds a room token, which proves our API issued the
		// room id. Guests joining an existing room come without one, so whether
		// it is required is decided in onConnect, where room storage is readable.
		const roomToken = new URL(request.url).searchParams.get("roomToken");
		if (
			roomToken &&
			!(await verifyRoomToken(roomId, roomToken, roomSigningSecret))
		) {
			return new Response("Invalid room token", { status: 403 });
		}

		// The incoming request's headers are immutable in Workers.
		const forwarded = new Request(request);
		// Only the id is read back in onConnect. A header value carries only
		// ASCII on the wire — a display name like "はなくら😈" made workerd
		// reject the whole request.
		forwarded.headers.set("X-User-ID", user.userId);
		// Always overwritten, so a client cannot claim the check by sending it.
		forwarded.headers.set(ROOM_TOKEN_VERIFIED_HEADER, roomToken ? "1" : "0");

		return forwarded;
	}

	public async onStart() {
		await super.onStart();
		this.document.awareness.on(
			"update",
			(
				{ added, updated }: { added: number[]; updated: number[] },
				origin: Connection<ConnectionState> | null,
			) => {
				if (!origin) return;
				for (const clientId of [...added, ...updated]) {
					const clock = this.document.awareness.meta.get(clientId)?.clock;
					if (clock === undefined) continue;
					origin.setState((prev) => ({
						...prev,
						presence: { clientId, clock },
					}));
				}
			},
		);
		// The awareness of a room that slept is empty, while its sockets stayed
		// open. Without this a participant who joins now would learn of nobody.
		this.broadcastCustomMessage(ANNOUNCE_PRESENCE_MESSAGE);
	}

	public async onLoad() {
		const count = await this.ctx.storage.get<number>(SNAPSHOT_CHUNK_COUNT_KEY);
		if (!count) return;

		const chunks = await this.ctx.storage.get<Uint8Array>(
			snapshotChunkKeys(count),
		);
		Y.applyUpdate(
			this.document,
			concatBytes(snapshotChunkKeys(count).map((key) => chunks.get(key))),
		);
	}

	public async onSave() {
		const update = Y.encodeStateAsUpdate(this.document);
		const count = Math.ceil(update.byteLength / SNAPSHOT_CHUNK_BYTES);
		const previousCount =
			(await this.ctx.storage.get<number>(SNAPSHOT_CHUNK_COUNT_KEY)) ?? 0;

		// The chunks and their count are written together, so a load never
		// mixes chunks from two saves.
		await this.ctx.storage.put({
			[SNAPSHOT_CHUNK_COUNT_KEY]: count,
			...Object.fromEntries(
				// slice, not subarray: storage clones a view's whole buffer.
				snapshotChunkKeys(count).map((key, i) => [
					key,
					update.slice(
						i * SNAPSHOT_CHUNK_BYTES,
						(i + 1) * SNAPSHOT_CHUNK_BYTES,
					),
				]),
			),
		});
		if (previousCount > count) {
			await this.ctx.storage.delete(
				snapshotChunkKeys(previousCount).slice(count),
			);
		}
	}

	public isReadOnly(connection: Connection) {
		return connectionState(connection).readonly === true;
	}

	public async onConnect(conn: Connection, ctx: ConnectionContext) {
		const userId = ctx.request.headers.get("X-User-ID") ?? "";
		const url = new URL(ctx.request.url);

		// Determine owner by matching JWT userId against room creator,
		// not by trusting client-supplied query params.
		const existing = await this.ctx.storage.get<RoomMetadata>("metadata");
		// Creating a room makes the connector its owner, so only an id our API
		// issued may be created.
		if (
			!existing &&
			ctx.request.headers.get(ROOM_TOKEN_VERIFIED_HEADER) !== "1"
		) {
			conn.close(4003, "Room token required");
			return;
		}

		const isOwner = !existing || existing.createdBy === userId;

		if (!existing) {
			await this.ctx.storage.put<RoomMetadata>("metadata", {
				createdBy: userId,
				createdAt: new Date().toISOString(),
			});
		}

		if (isOwner && url.searchParams.get("roomReadonly") === "1") {
			await this.ctx.storage.put(ROOM_READONLY_KEY, true);
		}

		// Owner is never readonly; non-owner clients inherit room-level readonly
		conn.setState({
			isOwner,
			readonly:
				!isOwner &&
				((await this.ctx.storage.get<boolean>(ROOM_READONLY_KEY)) ?? false),
		} satisfies ConnectionState);

		super.onConnect(conn, ctx);
	}

	public onMessage(sender: Connection, message: WSMessage) {
		const header = readBinaryMessageType(message);
		if (header?.type === CollabMessage.Transient) {
			if (this.isReadOnly(sender)) return;
			if (header.bytes.byteLength > MAX_TRANSIENT_MESSAGE_BYTES) return;
			try {
				const claimedClientId = decoding.readVarUint(header.decoder);
				const payload = decoding.readVarUint8Array(header.decoder);
				if (payload.byteLength > MAX_TRANSIENT_MESSAGE_BYTES) return;
				const knownClientId = connectionState(sender).presence?.clientId;
				if (knownClientId === undefined || claimedClientId !== knownClientId) {
					return;
				}
				this.broadcast(header.bytes, [sender.id]);
			} catch {
				// Drop truncated or malformed transient frames.
			}
			return;
		}

		if (header?.type !== CollabMessage.Custom) {
			// y-partyserver takes every client an awareness message names as the
			// sender's own and removes them all when the sender leaves. A client
			// speaks for itself only, so a message naming several is dropped.
			if (awarenessClientCount(message) > 1) return;
			super.onMessage(sender, message);
			return;
		}

		// Only owner can send custom control messages
		if (!connectionState(sender).isOwner) return;

		const subType = decoding.readVarUint(header.decoder);

		if (subType === CollabMessage.Kick) {
			const targetClientId = decoding.readVarUint(header.decoder);
			// Find connection by clientId and kick
			for (const conn of this.getConnections()) {
				if (connectionState(conn).presence?.clientId === targetClientId) {
					const enc = encoding.createEncoder();
					encoding.writeVarUint(enc, CollabMessage.Custom);
					encoding.writeVarUint(enc, CollabMessage.Kicked);
					conn.send(encoding.toUint8Array(enc));
					setTimeout(() => conn.close(), 100);
					break;
				}
			}
		} else if (subType === CollabMessage.CloseRoom) {
			for (const conn of this.getConnections()) {
				if (conn.id === sender.id) continue;
				const enc = encoding.createEncoder();
				encoding.writeVarUint(enc, CollabMessage.Custom);
				encoding.writeVarUint(enc, CollabMessage.RoomClosed);
				conn.send(encoding.toUint8Array(enc));
				setTimeout(() => conn.close(), 100);
			}
		}
	}

	public onClose(
		conn: Connection,
		code: number,
		reason: string,
		wasClean: boolean,
	) {
		const { presence } = connectionState(conn);
		// y-partyserver announces a departure only for a client its awareness
		// holds, and a room that just woke holds none.
		if (
			presence &&
			!this.document.awareness.getStates().has(presence.clientId)
		) {
			this.broadcast(encodeAwarenessRemoval(presence), [conn.id]);
		}
		super.onClose(conn, code, reason, wasClean);
	}

	/** HTTP endpoint: GET /parties/main/{roomId} returns Y.Doc meta as JSON. */
	public async onRequest(request: Request): Promise<Response> {
		const corsHeaders = {
			"Access-Control-Allow-Origin": request.headers.get("Origin") ?? "*",
			"Access-Control-Allow-Methods": "GET, OPTIONS",
		};

		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: corsHeaders });
		}

		if (request.method !== "GET") {
			return new Response("Method not allowed", {
				status: 405,
				headers: corsHeaders,
			});
		}

		// Room only exists if metadata was stored during onConnect
		const existing = await this.ctx.storage.get<RoomMetadata>("metadata");
		if (!existing) {
			return new Response(JSON.stringify({ error: "room not found" }), {
				status: 404,
				headers: { ...corsHeaders, "Content-Type": "application/json" },
			});
		}

		const yMeta = this.document.getMap("meta");
		const meta: Record<string, unknown> = {};
		yMeta.forEach((value, key) => {
			meta[key] = value;
		});

		return new Response(JSON.stringify(meta), {
			headers: { ...corsHeaders, "Content-Type": "application/json" },
		});
	}
}

// --- Message and snapshot helpers ---

function readBinaryMessageType(message: WSMessage): {
	bytes: Uint8Array;
	decoder: decoding.Decoder;
	type: number;
} | null {
	if (typeof message === "string") return null;
	const bytes = toUint8Array(message);
	if (bytes.byteLength < 2) return null;
	try {
		const decoder = decoding.createDecoder(bytes);
		return { bytes, decoder, type: decoding.readVarUint(decoder) };
	} catch {
		return null;
	}
}

function toUint8Array(message: ArrayBuffer | ArrayBufferView): Uint8Array {
	return message instanceof ArrayBuffer
		? new Uint8Array(message)
		: new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
}

function connectionState(conn: Connection): ConnectionState {
	return (conn.state as ConnectionState | null) ?? {};
}

/** How many clients an awareness message carries, or 0 for any other message. */
function awarenessClientCount(message: WSMessage): number {
	if (typeof message === "string") return 0;
	const decoder = decoding.createDecoder(toUint8Array(message));
	if (decoding.readVarUint(decoder) !== AWARENESS_MESSAGE) return 0;
	return decoding.readVarUint(
		decoding.createDecoder(decoding.readVarUint8Array(decoder)),
	);
}

/**
 * An awareness message that removes one client. A removal carries the clock
 * of the state it removes.
 */
function encodeAwarenessRemoval(presence: { clientId: number; clock: number }) {
	const update = encoding.createEncoder();
	encoding.writeVarUint(update, 1);
	encoding.writeVarUint(update, presence.clientId);
	encoding.writeVarUint(update, presence.clock);
	encoding.writeVarString(update, JSON.stringify(null));

	const message = encoding.createEncoder();
	encoding.writeVarUint(message, AWARENESS_MESSAGE);
	encoding.writeVarUint8Array(message, encoding.toUint8Array(update));
	return encoding.toUint8Array(message);
}

function snapshotChunkKeys(count: number) {
	return Array.from(
		{ length: count },
		(_, i) => `${SNAPSHOT_CHUNK_KEY_PREFIX}${i}`,
	);
}

function concatBytes(chunks: (Uint8Array | undefined)[]) {
	const bytes = new Uint8Array(
		chunks.reduce((sum, chunk) => sum + (chunk?.byteLength ?? 0), 0),
	);
	let offset = 0;
	for (const chunk of chunks) {
		if (!chunk) continue;
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}
