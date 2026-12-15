/**
 * What the devices of one account say to each other in the lobby.
 *
 * Every message names its sender by connection id, because the lobby forwards
 * bytes without saying whose they are. A request and its answer also name the
 * device they are for, since the lobby hands every message to everyone.
 */

import { z } from "zod";

/** The two sessions a device can host: a shared canvas, or its own controls. */
export type SessionKind = z.infer<typeof sessionKindSchema>;

export type LobbyMessage = z.infer<typeof lobbyMessageSchema>;

const sessionKindSchema = z.enum(["room", "companion"]);

const lobbyMessageSchema = z.discriminatedUnion("type", [
	/** A device that just arrived asks the others what they host. */
	z.object({ type: z.literal("hello"), from: z.string() }),
	/** What the sender hosts right now. An empty list takes it off the lists. */
	z.object({
		type: z.literal("sessions"),
		from: z.string(),
		deviceName: z.string(),
		documentName: z.string().optional(),
		kinds: z.array(sessionKindSchema),
	}),
	z.object({
		type: z.literal("keyRequest"),
		from: z.string(),
		to: z.string(),
		kind: sessionKindSchema,
		publicKey: z.string(),
	}),
	z.object({
		type: z.literal("keyResponse"),
		from: z.string(),
		to: z.string(),
		kind: sessionKindSchema,
		publicKey: z.string(),
		wrapped: z.string(),
	}),
	/**
	 * A step of setting up a direct connection between two devices. A device
	 * that does not know who it is for leaves `to` out, and only the one that
	 * can read `payload` acts on it.
	 */
	z.object({
		type: z.literal("rtcSignal"),
		from: z.string(),
		to: z.string().optional(),
		payload: z.string(),
	}),
]);

export function encodeLobbyMessage(
	message: LobbyMessage,
): Uint8Array<ArrayBuffer> {
	return new TextEncoder().encode(JSON.stringify(message));
}

/**
 * Returns null for anything that is not a message we recognise. Another device
 * may run a different version of the app, so that is an expected outcome.
 */
export function decodeLobbyMessage(payload: Uint8Array): LobbyMessage | null {
	try {
		const parsed: unknown = JSON.parse(new TextDecoder().decode(payload));
		return lobbyMessageSchema.safeParse(parsed).data ?? null;
	} catch {
		return null;
	}
}
