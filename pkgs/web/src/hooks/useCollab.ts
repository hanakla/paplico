import type { Paplico } from "@paplico/core";
import {
	buildInviteUrl,
	Collaboration,
	type CollaborationConfig,
	E2EECollaboration,
	exportRoomKey,
	generateRoomId,
	generateRoomKey,
	type ICollaboration,
	importRoomKey,
	PartyKitCollaboration,
} from "@paplico/core/collaboration";
import { LATEST_SCHEMA_VERSION } from "@paplico/core/io";
import { delay } from "es-toolkit";
import { proxy, useSnapshot } from "valtio";
import type * as Y from "yjs";
import { ConfirmDialog } from "@/components/AlertDialog";
import { toastManager } from "@/components/Toast";
import { PARTYKIT_HOST, webOrigin } from "@/configs";
import { confirmCloseDocument } from "@/dialogs/CloseDocumentDialog";
import { DisconnectedDialog } from "@/dialogs/DisconnectedDialog";
import { appConfig, setCollaborationUserName } from "@/hooks/useAppConfig";
import { useUserSession } from "@/hooks/useUserSession";
import { useTranslation } from "@/locales/index";
import { setRoomDocumentSession } from "@/stores/documentSessionStore";
import { documentManagerState, saveDocument } from "@/stores/documentStore";
import { getReconnectInfo, setReconnectInfo } from "@/stores/sessionStore";
import { captureError, reportError } from "@/utils/errorReporting";
import { useEventCallback } from "@/utils/hooks";

interface CollabState {
	connectedRoomId: string | null;
	isRoomOwner: boolean;
	publishedRoomId: string | null;
	publishedReadonly: boolean;
	signInDialogOpen: boolean;
	pendingRoomId: string | null;
	/**
	 * Full invite URL. For an encrypted room it carries the key in its fragment,
	 * which makes it the only thing worth sharing — a room id on its own is
	 * useless without the key.
	 */
	inviteUrl: string | null;
	/**
	 * Whether the current room is end-to-end encrypted. Encrypted rooms live
	 * only on the relay for the length of the session: nothing is registered
	 * server-side, so there is no room API to call and nothing left behind.
	 */
	isEncryptedRoom: boolean;
	/**
	 * Joined, but the document has not arrived yet. Only encrypted sessions
	 * spend time here: a peer has to hand the document over, where a server
	 * that holds it answers immediately.
	 */
	isSyncing: boolean;
}

/**
 * What the current encrypted session was opened with. A device already in one
 * can reach the companion channel with these, without anyone scanning a code
 * again — and since it already holds the document, reusing the key gives it
 * nothing it did not have.
 *
 * Kept outside `collabState` because a CryptoKey has no business in a Valtio
 * snapshot: it is not data to render, and copying it around only widens where
 * a secret lives.
 */
let encryptedRoomCredentials: {
	roomId: string;
	roomKey: CryptoKey;
} | null = null;

export function getEncryptedRoomCredentials(): {
	roomId: string;
	roomKey: CryptoKey;
} | null {
	return encryptedRoomCredentials;
}

/**
 * How long the loading dialog may wait for a joined document to be drawn. A
 * window that draws no frames, as a hidden one does, would otherwise keep it
 * up for good.
 */
const RENDER_WAIT_LIMIT_MS = 15_000;

const collabState = proxy<CollabState>({
	connectedRoomId: null,
	isRoomOwner: false,
	publishedRoomId: null,
	publishedReadonly: false,
	signInDialogOpen: false,
	pendingRoomId: null,
	inviteUrl: null,
	isEncryptedRoom: false,
	isSyncing: false,
});

export function useCollab(paplicoRef: React.RefObject<Paplico | null>) {
	const snap = useSnapshot(collabState);
	const session = useUserSession();
	const t = useTranslation();

	// Device-to-device sessions say "your devices", rooms say "room". Same
	// events underneath, but a user reaching their own iPad was never in a room.
	const setupCollaborationListeners = useEventCallback(
		(collab: ICollaboration, encrypted: boolean) => {
			let hasSynced = false;

			// The room's document is only shown once it is at this build's schema,
			// and the wait lasts until it is drawn: a large one takes a while to
			// reach the screen, and an empty canvas meanwhile reads as nothing sent.
			const offReady = paplicoRef.current?.on("collaborationReady", () => {
				offReady?.();
				const paplico = paplicoRef.current;
				if (!paplico) {
					collabState.isSyncing = false;
					return;
				}

				void Promise.race([
					paplico.whenDocumentDrawn(),
					delay(RENDER_WAIT_LIMIT_MS),
				])
					.catch((error) => {
						console.error(
							"Failed to wait for the joined document to be drawn:",
							error,
						);
					})
					.then(() => {
						// A join made while this one waited owns the dialog now.
						if (paplico.getCollaboration() !== collab) return;
						collabState.isSyncing = false;
					});
			});

			collab.on("synced", (isSynced) => {
				if (!isSynced) return;
				hasSynced = true;
				toastManager.add({
					title: encrypted
						? t("connectRoomDialog.deviceConnected")
						: t("connectRoomDialog.roomJoined"),
				});
			});

			collab.on("status", (status) => {
				if (!hasSynced) return;

				if (status === "disconnected") {
					toastManager.add({
						title: encrypted
							? t("connectRoomDialog.deviceDisconnected")
							: t("connectRoomDialog.roomDisconnected"),
						type: "warning",
						actionProps: {
							children: t("connectRoomDialog.reconnectAction"),
							onClick: () => collab.reconnect(),
						},
					});
				} else if (status === "connected") {
					toastManager.add({
						title: encrypted
							? t("connectRoomDialog.deviceReconnected")
							: t("connectRoomDialog.roomReconnected"),
						type: "info",
					});
				}
			});

			collab.on("kicked", () => {
				handleDisconnectRoom();
				DisconnectedDialog.call({
					title: t("connectRoomDialog.kicked"),
					description: t("connectRoomDialog.kickedDescription"),
				});
			});

			// Only the encrypted transport can raise this: the host is the sole
			// source of the document, so nothing arrives if it is not there.
			collab.on("syncTimeout", () => {
				handleDisconnectRoom();
				DisconnectedDialog.call({
					title: t("connectRoomDialog.syncTimeoutTitle"),
					description: t("connectRoomDialog.syncTimeout"),
				});
			});

			// A peer sent something we could not apply. The session carries on and
			// the user has nothing to act on, so it is only captured.
			collab.on("messageRejected", ({ cause }) => {
				captureError("COLLAB_MESSAGE_REJECTED", cause);
			});

			collab.on("roomClosed", () => {
				handleDisconnectRoom();
				DisconnectedDialog.call({
					title: encrypted
						? t("connectRoomDialog.hostDisconnectedTitle")
						: t("connectRoomDialog.roomClosed"),
					description: encrypted
						? t("connectRoomDialog.deviceSharingEnded")
						: t("connectRoomDialog.roomClosedDescription"),
				});
			});
		},
	);

	const handleConnectRoom = useEventCallback(
		async (
			roomId: string,
			userName: string,
			encodedRoomKey?: string,
		): Promise<{ error?: string } | undefined> => {
			// A key in the invite is what makes this an encrypted room; nothing
			// else distinguishes it, and the relay it talks to needs no account.
			const isEncryptedRoom = encodedRoomKey != null;
			let authToken: string | undefined;

			if (userName) {
				setCollaborationUserName(userName);
			}

			if (!isEncryptedRoom && process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud") {
				if (!session.isSignedIn) {
					collabState.pendingRoomId = roomId;
					collabState.signInDialogOpen = true;
					return;
				}

				authToken = (await session.getToken()) ?? undefined;
			}

			const pap = paplicoRef.current;
			if (!pap) return;

			const reconnect = getReconnectInfo();
			const currentDocId = documentManagerState.currentDocumentId;

			let roomKey: CryptoKey | undefined;
			let isReconnect = false;

			if (encodedRoomKey) {
				try {
					roomKey = await importRoomKey(encodedRoomKey);
				} catch {
					return { error: t("connectRoomDialog.invalidRoomKey") };
				}

				// The relay keeps no room metadata to check against, so our own
				// reconnect record is the only evidence available here.
				isReconnect =
					reconnect?.roomId === roomId &&
					reconnect?.documentId === currentDocId;
			} else {
				// Verify room exists and determine reconnect eligibility
				const metaUrl =
					process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud"
						? `https://${PARTYKIT_HOST}/parties/main/${roomId}`
						: `${webOrigin()}/api/collaboration/${roomId}/meta`;

				try {
					const metaRes = await fetch(metaUrl);
					if (!metaRes.ok) {
						return { error: t("connectRoomDialog.roomNotFound") };
					}

					const meta = (await metaRes.json()) as {
						documentId?: string;
						schemaVersion?: number;
					};
					if (
						typeof meta.schemaVersion === "number" &&
						meta.schemaVersion > LATEST_SCHEMA_VERSION
					) {
						return { error: t("connectRoomDialog.roomNeedsNewerApp") };
					}
					isReconnect =
						reconnect?.roomId === roomId &&
						reconnect?.documentId === currentDocId &&
						meta.documentId === currentDocId;
				} catch {
					return { error: t("connectRoomDialog.roomNotFound") };
				}
			}

			if (!isReconnect) {
				if (!(await confirmCloseDocument(pap))) return;

				// Save current document before discarding
				if (currentDocId && pap) {
					const doc = await pap.exportDocument();
					await saveDocument(currentDocId, doc);
				}
			}

			const collab = pap.connectCollaboration(
				createCollaboration({
					roomId,
					wsUrl: isEncryptedRoom ? undefined : collaborationWsUrl(),
					user: { name: userName || undefined },
					authToken,
					roomKey,
				}),
				{ document: isReconnect ? "keepForRemote" : "fromRemote" },
			);

			setupCollaborationListeners(collab, isEncryptedRoom);
			if (!isReconnect) setRoomDocumentSession();

			encryptedRoomCredentials = roomKey ? { roomId, roomKey } : null;
			if (collabState.publishedRoomId !== roomId) {
				// The session this device hosted ended with the connection
				// replaced above, so nothing may go on announcing it.
				collabState.isRoomOwner = false;
				collabState.publishedRoomId = null;
				collabState.inviteUrl = null;
			}
			collabState.connectedRoomId = roomId;
			collabState.isEncryptedRoom = isEncryptedRoom;
			// The document still has to travel from a peer, and until it lands
			// the canvas on screen is the empty one this session started from.
			collabState.isSyncing = isEncryptedRoom;
			setReconnectInfo({
				roomId,
				documentId: documentManagerState.currentDocumentId ?? roomId,
			});
		},
	);

	const handleDisconnectRoom = useEventCallback(() => {
		paplicoRef.current?.clearCollaboration();
		encryptedRoomCredentials = null;
		collabState.connectedRoomId = null;
		collabState.isRoomOwner = false;
		collabState.publishedRoomId = null;
		collabState.inviteUrl = null;
		collabState.isEncryptedRoom = false;
		collabState.isSyncing = false;
		setReconnectInfo(null);
	});

	const markRoomPublished = useEventCallback(
		(roomId: string, encrypted: boolean) => {
			collabState.connectedRoomId = roomId;
			collabState.isRoomOwner = true;
			collabState.publishedRoomId = roomId;
			collabState.isEncryptedRoom = encrypted;
			setReconnectInfo({
				roomId,
				documentId: documentManagerState.currentDocumentId ?? roomId,
			});
		},
	);

	const handlePublishRoom = useEventCallback(
		async (
			encrypted: boolean,
		): Promise<{
			roomId: string;
			inviteUrl: string;
		} | null> => {
			const pap = paplicoRef.current;
			if (!pap) return null;

			if (encrypted) {
				const provider = pap.getYjsProvider();
				const currentDocId = documentManagerState.currentDocumentId;
				if (currentDocId) {
					provider.setDocumentId(currentDocId);
				}

				const roomId = generateRoomId();
				const roomKey = await generateRoomKey();

				// No readonly flag here: this exists to reach your own other device,
				// where locking yourself out of editing would be pointless.
				const collab = pap.connectCollaboration(
					createCollaboration({
						roomId,
						user: { name: appConfig.collaborationUserName || undefined },
						roomKey,
						isOwner: true,
					}),
					{ document: "keepForRemote" },
				);

				setupCollaborationListeners(collab, true);
				encryptedRoomCredentials = { roomId, roomKey };

				// The key rides in the fragment so it is never sent to any server.
				const encodedKey = await exportRoomKey(roomKey);
				const inviteUrl = buildInviteUrl(webOrigin(), {
					roomId,
					encodedKey,
				});
				collabState.inviteUrl = inviteUrl;
				markRoomPublished(roomId, true);

				return { roomId, inviteUrl };
			}

			let authToken: string | undefined;
			if (process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud") {
				if (!session.isSignedIn) {
					collabState.signInDialogOpen = true;
					return null;
				}
				authToken = (await session.getToken()) ?? undefined;
			}

			const headers: Record<string, string> = {};
			if (authToken) {
				headers.Authorization = `Bearer ${authToken}`;
			}

			const res = await fetch(`${webOrigin()}/api/rooms`, {
				method: "POST",
				headers,
			});
			if (!res.ok) {
				reportError({ code: "ROOM_CREATE_FAILED", capture: false });
				return null;
			}

			const { roomId, roomToken } = (await res.json()) as {
				roomId: string;
				roomToken?: string;
			};
			const userName = appConfig.collaborationUserName || undefined;

			const provider = pap.getYjsProvider();
			const currentDocId = documentManagerState.currentDocumentId;
			if (currentDocId) {
				provider.setDocumentId(currentDocId);
			}

			const collab = pap.connectCollaboration(
				createCollaboration({
					roomId,
					wsUrl: collaborationWsUrl(),
					user: { name: userName },
					authToken,
					roomToken,
					isOwner: true,
					roomReadonly: collabState.publishedReadonly,
				}),
				{ document: "keepForRemote" },
			);

			setupCollaborationListeners(collab, false);
			const inviteUrl = buildInviteUrl(webOrigin(), { roomId });
			collabState.inviteUrl = inviteUrl;
			markRoomPublished(roomId, false);

			return { roomId, inviteUrl };
		},
	);

	/**
	 * Ends a device-to-device session. Distinct from closing a room: the device
	 * that handed out the code tells the others the session is over, while a
	 * device that merely joined just leaves.
	 */
	const handleStopDeviceSharing = useEventCallback(async () => {
		const confirmed = await ConfirmDialog.call({
			description: t("connectRoomDialog.stopConnectingConfirm"),
		});
		if (!confirmed) return;

		if (collabState.isRoomOwner) {
			paplicoRef.current?.getCollaboration()?.closeRoom();
		}

		handleDisconnectRoom();
	});

	const handleCloseRoom = useEventCallback(async () => {
		const confirmed = await ConfirmDialog.call({
			description: t("connectRoomDialog.closeRoomConfirm"),
		});
		if (!confirmed) return;

		const roomId = collabState.connectedRoomId;
		const wasEncrypted = collabState.isEncryptedRoom;

		const pap = paplicoRef.current;
		const collab = pap?.getCollaboration();
		collab?.closeRoom();

		pap?.clearCollaboration();
		collabState.connectedRoomId = null;
		collabState.isRoomOwner = false;
		collabState.publishedRoomId = null;
		collabState.inviteUrl = null;
		collabState.isEncryptedRoom = false;
		setReconnectInfo(null);

		// Encrypted rooms were never registered anywhere, so there is no history
		// to close out — the session is gone the moment the peers disconnect.
		if (wasEncrypted) return;

		// Record room closure in history (fire-and-forget)
		if (roomId) {
			const token = await session.getToken();
			if (token) {
				fetch(`${webOrigin()}/api/rooms/${roomId}`, {
					method: "PATCH",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${token}`,
					},
					body: JSON.stringify({ closed_at: new Date().toISOString() }),
				}).catch(() => {});
			}
		}
	});

	const handleSignInComplete = useEventCallback(() => {
		collabState.signInDialogOpen = false;

		const pendingRoomId = collabState.pendingRoomId;
		if (pendingRoomId) {
			collabState.pendingRoomId = null;
			setTimeout(
				() => handleConnectRoom(pendingRoomId, appConfig.collaborationUserName),
				500,
			);
		}
	});

	return {
		connectedRoomId: snap.connectedRoomId,
		isRoomOwner: snap.isRoomOwner,
		publishedRoomId: snap.publishedRoomId,
		publishedReadonly: snap.publishedReadonly,
		inviteUrl: snap.inviteUrl,
		isEncryptedRoom: snap.isEncryptedRoom,
		isSyncing: snap.isSyncing,
		signInDialogOpen: snap.signInDialogOpen,
		pendingRoomId: snap.pendingRoomId,
		setSignInDialogOpen: (open: boolean) => {
			collabState.signInDialogOpen = open;
		},
		setPublishedReadonly: (v: boolean) => {
			collabState.publishedReadonly = v;
		},
		setPendingRoomId: (id: string | null) => {
			collabState.pendingRoomId = id;
		},
		handleConnectRoom,
		handleDisconnectRoom,
		handlePublishRoom,
		handleStopDeviceSharing,
		handleCloseRoom,
		handleSignInComplete,
	};
}

/**
 * Picks the transport for a room.
 *
 * A room key takes precedence over the mode: it means the session is end-to-end
 * encrypted, which only the relay-based provider can serve. Otherwise
 * NEXT_PUBLIC_COLLAB_MODE decides between the PartyKit cloud and the local
 * y-websocket server.
 */
function createCollaboration(
	config: CollaborationConfig,
): (ydoc: Y.Doc) => ICollaboration {
	const relayConfig = { ...config, relayHost: PARTYKIT_HOST };
	return (ydoc) =>
		config.roomKey
			? new E2EECollaboration(ydoc, relayConfig)
			: process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud"
				? new PartyKitCollaboration(ydoc, relayConfig)
				: new Collaboration(ydoc, config);
}

/** The local-mode y-websocket endpoint, served by the web app's own server. */
function collaborationWsUrl(): string {
	return `wss://${new URL(webOrigin()).host}/api/collaboration`;
}
