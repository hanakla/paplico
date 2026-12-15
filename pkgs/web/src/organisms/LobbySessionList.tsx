"use client";

import { Gamepad2, MonitorSmartphone } from "lucide-react";
import { memo, useState } from "react";
import { Button } from "@/components/Button";
import type { SessionSecret } from "@/feats/canvasLink/lobby/keyExchange";
import type { SessionKind } from "@/feats/canvasLink/lobby/lobbyProtocol";
import {
	type LobbySession,
	requestLobbySessionSecret,
	useLobbySessions,
} from "@/hooks/useDeviceLobby";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";

/**
 * The sessions other devices of the signed-in account host, each with a way
 * in that needs no code. Renders nothing while there are none, which is also
 * what a signed-out device sees.
 */
export const LobbySessionList = memo(function LobbySessionList({
	kinds,
	onConnect,
}: {
	kinds: readonly SessionKind[];
	/** Called with the way in, once the hosting device has handed it over. */
	onConnect: (secret: SessionSecret, kind: SessionKind) => void;
}) {
	const t = useTranslation();
	const sessions = useLobbySessions(kinds);
	const [connecting, setConnecting] = useState<string | null>(null);
	const [failed, setFailed] = useState(false);

	const handleConnect = useEventCallback(async (session: LobbySession) => {
		setFailed(false);
		setConnecting(sessionKey(session));
		// Asking can throw where the browser offers no key generation, which
		// must not leave every row disabled.
		const secret = await requestLobbySessionSecret(session).catch(() => null);
		setConnecting(null);

		if (!secret) {
			setFailed(true);
			return;
		}

		onConnect(secret, session.kind);
	});

	if (sessions.length === 0) return null;

	return (
		<div className="space-y-2">
			<span className="text-xs text-muted-foreground block">
				{t("lobbySessions.heading")}
			</span>
			<ul className="space-y-1.5">
				{sessions.map((session) => (
					<LobbySessionRow
						key={sessionKey(session)}
						session={session}
						connecting={connecting === sessionKey(session)}
						disabled={connecting !== null}
						onConnect={handleConnect}
					/>
				))}
			</ul>
			{failed && (
				<p className="text-xs text-danger">{t("lobbySessions.failed")}</p>
			)}
		</div>
	);
});

const LobbySessionRow = memo(function LobbySessionRow({
	session,
	connecting,
	disabled,
	onConnect,
}: {
	session: LobbySession;
	connecting: boolean;
	disabled: boolean;
	onConnect: (session: LobbySession) => void;
}) {
	const t = useTranslation();

	const handleClick = useEventCallback(() => {
		onConnect(session);
	});

	return (
		<li className="flex items-center gap-3 px-3 py-2 rounded-lg bg-muted/50">
			{session.kind === "room" ? (
				<MonitorSmartphone size={16} className="shrink-0" />
			) : (
				<Gamepad2 size={16} className="shrink-0" />
			)}
			<div className="flex-1 min-w-0">
				<span className="text-sm block truncate">
					{session.deviceName || t("lobbySessions.unnamedDevice")}
				</span>
				{session.documentName && (
					<span className="text-xs text-muted-foreground block truncate">
						{session.documentName}
					</span>
				)}
				<span className="text-xs text-muted-foreground block truncate">
					{session.kind === "room"
						? t("lobbySessions.hostingRoom")
						: t("lobbySessions.hostingCompanion")}
				</span>
			</div>
			<Button
				$variant="secondary"
				$size="sm"
				className="shrink-0"
				disabled={disabled}
				onClick={handleClick}
			>
				{connecting
					? t("connectRoomDialog.connectingToDevice")
					: t("lobbySessions.connect")}
			</Button>
		</li>
	);
});

function sessionKey(session: LobbySession): string {
	return `${session.deviceId}:${session.kind}`;
}
