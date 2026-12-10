/**
 * Hands a session's secret from the device hosting it to another device of the
 * same account, through a lobby that must not learn it.
 *
 * Each side makes a key pair for the one exchange and sends only its public
 * half. Both arrive at the same shared secret, which wraps the session secret
 * on its way across. Nothing here proves whose public key arrived: a lobby
 * that swapped the keys in transit could read the secret.
 */

import type { InviteTarget } from "@paplico/core/collaboration";
import {
	decryptMessage,
	encryptMessage,
} from "@/feats/canvasLink/room/roomCrypto";

/** What a device needs to enter a session: the room and the key to read it. */
export type SessionSecret = Required<InviteTarget>;

const KEY_AGREEMENT = { name: "ECDH", namedCurve: "P-256" } as const;
/** Ties the derived key to this use, so the same pair agrees on nothing else. */
const DERIVATION_INFO = new TextEncoder().encode("paplico-device-lobby-v1");

/** The asking side's first step. The private half stays where it was made. */
export async function createKeyRequest(): Promise<{
	publicKey: string;
	privateKey: CryptoKey;
}> {
	const pair = await generateKeyPair();
	return {
		publicKey: await exportPublicKey(pair.publicKey),
		privateKey: pair.privateKey,
	};
}

/** The hosting side's answer: the secret, readable only by whoever asked. */
export async function wrapSessionSecret(
	requesterPublicKey: string,
	secret: SessionSecret,
): Promise<{ publicKey: string; wrapped: string }> {
	const pair = await generateKeyPair();
	const wrappingKey = await deriveWrappingKey(
		pair.privateKey,
		requesterPublicKey,
	);
	const wrapped = await encryptMessage(
		wrappingKey,
		new TextEncoder().encode(JSON.stringify(secret)),
	);

	return {
		publicKey: await exportPublicKey(pair.publicKey),
		wrapped: toBase64(wrapped),
	};
}

/**
 * Returns null when the answer was not wrapped for this request, was tampered
 * with, or does not hold a secret. A lobby can deliver anything.
 */
export async function unwrapSessionSecret(
	privateKey: CryptoKey,
	hostPublicKey: string,
	wrapped: string,
): Promise<SessionSecret | null> {
	try {
		const wrappingKey = await deriveWrappingKey(privateKey, hostPublicKey);
		const plaintext = await decryptMessage(wrappingKey, fromBase64(wrapped));
		if (!plaintext) return null;

		const secret: unknown = JSON.parse(new TextDecoder().decode(plaintext));
		if (!isSessionSecret(secret)) return null;

		return { roomId: secret.roomId, encodedKey: secret.encodedKey };
	} catch {
		return null;
	}
}

async function exportPublicKey(key: CryptoKey): Promise<string> {
	return toBase64(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

function generateKeyPair(): Promise<CryptoKeyPair> {
	return crypto.subtle.generateKey(KEY_AGREEMENT, false, ["deriveBits"]);
}

async function deriveWrappingKey(
	privateKey: CryptoKey,
	peerPublicKey: string,
): Promise<CryptoKey> {
	const peerKey = await crypto.subtle.importKey(
		"raw",
		fromBase64(peerPublicKey),
		KEY_AGREEMENT,
		false,
		[],
	);
	const sharedBits = await crypto.subtle.deriveBits(
		{ name: "ECDH", public: peerKey },
		privateKey,
		256,
	);
	const sharedSecret = await crypto.subtle.importKey(
		"raw",
		sharedBits,
		"HKDF",
		false,
		["deriveKey"],
	);

	return crypto.subtle.deriveKey(
		{
			name: "HKDF",
			hash: "SHA-256",
			salt: new Uint8Array(),
			info: DERIVATION_INFO,
		},
		sharedSecret,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

function isSessionSecret(value: unknown): value is SessionSecret {
	if (typeof value !== "object" || value === null) return false;
	return (
		"roomId" in value &&
		typeof value.roomId === "string" &&
		"encodedKey" in value &&
		typeof value.encodedKey === "string"
	);
}

export function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary);
}

export function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
	return Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0));
}
