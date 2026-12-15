/**
 * DeviceLobby - where the devices signed in to one account find each other
 *
 * Every device runs this same class. A device hosting a session announces the
 * kind of it, never the room or the key. Another device that wants in asks for
 * them, and gets them wrapped for itself alone (see `keyExchange.ts`). The
 * lobby keeps nothing, so a device is listed only while it stays connected.
 */

import type { RelaySocket } from "@paplico/core/collaboration";
import { Emitter } from "@paplico/core/utils";
import { PARTYSERVER_HOST } from "@/configs";
import {
	createKeyRequest,
	type SessionSecret,
	unwrapSessionSecret,
	wrapSessionSecret,
} from "./keyExchange";
import {
	decodeLobbyMessage,
	encodeLobbyMessage,
	type LobbyMessage,
	type SessionKind,
} from "./lobbyProtocol";
import { createLobbySocket } from "./lobbySocket";

/** Another device of the account that hosts at least one session. */
export type LobbyDevice = {
	/** Its connection to the lobby, which is what a request is addressed to. */
	id: string;
	name: string;
	documentName?: string;
	kinds: SessionKind[];
};

/** The sessions this device hosts, by kind. */
type HostedSessions = Partial<Record<SessionKind, SessionSecret>>;

type DeviceLobbyEventMap = {
	devices: LobbyDevice[];
	/** A connection setup step another device sent, opaque to the lobby. */
	rtcSignal: { from: string; payload: string };
};

/** How long a request waits for the hosting device to answer. */
const KEY_REQUEST_TIMEOUT_MS = 10_000;

export class DeviceLobby extends Emitter<DeviceLobbyEventMap> {
	private readonly socket: RelaySocket;
	private readonly deviceName: string;
	private readonly requestTimeoutMs: number;
	private hosted: HostedSessions = {};
	private documentName: string | undefined;
	private devices = new Map<string, LobbyDevice>();
	private pendingRequests = new Map<string, PendingRequest>();
	private destroyed = false;

	public constructor({
		userId,
		getToken,
		deviceName,
		createSocket = () => createLobbySocket(userId, PARTYSERVER_HOST, getToken),
		requestTimeoutMs = KEY_REQUEST_TIMEOUT_MS,
	}: {
		userId: string;
		getToken: () => Promise<string | null>;
		deviceName: string;
		/** Seam so tests can drive the protocol without a real lobby. */
		createSocket?: () => RelaySocket;
		requestTimeoutMs?: number;
	}) {
		super();

		this.deviceName = deviceName;
		this.requestTimeoutMs = requestTimeoutMs;
		this.socket = createSocket();
		this.socket.onMessage(this.handleMessage);
		this.socket.onPeerLeft(this.handlePeerLeft);
		this.socket.onStatusChange(this.handleStatusChange);
	}

	/** Replaces what this device hosts, and tells the others. */
	public setHostedSessions(
		hosted: HostedSessions,
		documentName?: string,
	): void {
		const wasHosting = hostedKinds(this.hosted).length > 0;
		this.hosted = hosted;
		this.documentName = documentName;
		if (!wasHosting && hostedKinds(this.hosted).length === 0) return;
		this.announce();
	}

	/**
	 * Asks a device for the secret of a session it hosts. Resolves to null when
	 * it does not answer in time or leaves the lobby first.
	 */
	public async requestSecret(
		deviceId: string,
		kind: SessionKind,
	): Promise<SessionSecret | null> {
		const { publicKey, privateKey } = await createKeyRequest();
		if (this.destroyed) return null;

		const requestKey = pendingRequestKey(deviceId, kind);
		// A second request for the same session replaces the first, whose answer
		// could no longer be told apart from the second's.
		this.pendingRequests.get(requestKey)?.settle(null);

		return new Promise((resolve) => {
			const settle = (secret: SessionSecret | null) => {
				clearTimeout(timer);
				if (this.pendingRequests.get(requestKey)?.settle === settle) {
					this.pendingRequests.delete(requestKey);
				}
				resolve(secret);
			};
			const timer = setTimeout(() => settle(null), this.requestTimeoutMs);

			this.pendingRequests.set(requestKey, { deviceId, privateKey, settle });
			this.send({
				type: "keyRequest",
				from: this.socket.id,
				to: deviceId,
				kind,
				publicKey,
			});
		});
	}

	/**
	 * Sends a connection setup step to one device, or to every device when
	 * `to` is left out.
	 */
	public sendRtcSignal(payload: string, to?: string): void {
		this.send({ type: "rtcSignal", from: this.socket.id, to, payload });
	}

	public destroy(): void {
		if (this.destroyed) return;

		this.destroyed = true;
		for (const request of [...this.pendingRequests.values()]) {
			request.settle(null);
		}
		this.offAll();
		this.socket.close();
	}

	private handleStatusChange = (status: "connected" | "disconnected"): void => {
		if (this.destroyed) return;

		if (status === "connected") {
			this.send({ type: "hello", from: this.socket.id });
			this.announce();
			return;
		}

		// Nobody tells a disconnected device who left in the meantime.
		this.devices.clear();
		this.emitDevices();
	};

	private handlePeerLeft = (connectionId: string): void => {
		if (this.destroyed) return;

		for (const request of [...this.pendingRequests.values()]) {
			if (request.deviceId === connectionId) request.settle(null);
		}
		if (this.devices.delete(connectionId)) this.emitDevices();
	};

	private handleMessage = (data: Uint8Array): void => {
		if (this.destroyed) return;

		const message = decodeLobbyMessage(data);
		if (!message) return;

		if (message.type === "hello") {
			this.announce();
			return;
		}
		if (message.type === "sessions") {
			this.receiveSessions(message);
			return;
		}
		if (message.type === "rtcSignal") {
			if (message.to !== undefined && message.to !== this.socket.id) return;
			this.emit("rtcSignal", { from: message.from, payload: message.payload });
			return;
		}

		// The lobby hands every message to every device of the account.
		if (message.to !== this.socket.id) return;

		if (message.type === "keyRequest") {
			void this.answerKeyRequest(message);
		} else {
			void this.receiveKeyResponse(message);
		}
	};

	private receiveSessions(
		message: Extract<LobbyMessage, { type: "sessions" }>,
	): void {
		if (message.kinds.length === 0) {
			if (this.devices.delete(message.from)) this.emitDevices();
			return;
		}

		this.devices.set(message.from, {
			id: message.from,
			name: message.deviceName,
			...(message.documentName ? { documentName: message.documentName } : {}),
			kinds: [...new Set(message.kinds)],
		});
		this.emitDevices();
	}

	private async answerKeyRequest(
		message: Extract<LobbyMessage, { type: "keyRequest" }>,
	): Promise<void> {
		const secret = this.hosted[message.kind];
		if (!secret) return;

		try {
			const { publicKey, wrapped } = await wrapSessionSecret(
				message.publicKey,
				secret,
			);
			if (this.destroyed) return;

			this.send({
				type: "keyResponse",
				from: this.socket.id,
				to: message.from,
				kind: message.kind,
				publicKey,
				wrapped,
			});
		} catch {
			// A public key that cannot be imported gets no answer, and the
			// device that sent it gives up on its own.
		}
	}

	private async receiveKeyResponse(
		message: Extract<LobbyMessage, { type: "keyResponse" }>,
	): Promise<void> {
		const request = this.pendingRequests.get(
			pendingRequestKey(message.from, message.kind),
		);
		if (!request) return;

		const secret = await unwrapSessionSecret(
			request.privateKey,
			message.publicKey,
			message.wrapped,
		);
		// An answer to a request this one replaced was wrapped for another key.
		// The answer to this one may still be on its way.
		if (secret) request.settle(secret);
	}

	private announce(): void {
		const kinds = hostedKinds(this.hosted);
		this.send({
			type: "sessions",
			from: this.socket.id,
			deviceName: this.deviceName,
			...(kinds.length > 0 && this.documentName
				? { documentName: this.documentName }
				: {}),
			kinds,
		});
	}

	private send(message: LobbyMessage): void {
		if (this.destroyed) return;
		this.socket.send(encodeLobbyMessage(message));
	}

	private emitDevices(): void {
		this.emit("devices", [...this.devices.values()]);
	}
}

type PendingRequest = {
	deviceId: string;
	privateKey: CryptoKey;
	settle: (secret: SessionSecret | null) => void;
};

function pendingRequestKey(deviceId: string, kind: SessionKind): string {
	return `${deviceId}:${kind}`;
}

function hostedKinds(hosted: HostedSessions): SessionKind[] {
	return (Object.keys(hosted) as SessionKind[]).filter((kind) => hosted[kind]);
}
