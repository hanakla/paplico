import {
	CircleUserRound,
	Clock,
	FilePlus2,
	FolderOpen,
	Gamepad2,
	LogIn,
	ScanLine,
	X,
} from "lucide-react";
import { useState } from "react";
import { createCallable } from "react-call";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Input } from "@/components/Input";
import { SignInDialog } from "@/dialogs/SignInDialog";
import type { SessionSecret } from "@/feats/canvasLink/lobby/keyExchange";
import type { SessionKind } from "@/feats/canvasLink/lobby/lobbyProtocol";
import { useUserSession } from "@/hooks/useUserSession";
import { useTranslation } from "@/locales";
import { LobbySessionList } from "@/organisms/LobbySessionList";
import { UserMenu } from "@/organisms/UserMenu";
import { useEventCallback } from "@/utils/hooks";

/** What the dialog was closed for. Each is left to whoever opened it. */
export type HomeDialogResult =
	| { action: "newDocument" }
	| { action: "openRecents" }
	| { action: "openFile" }
	| { action: "scanCode" }
	/** A canvas another device of the account has open. */
	| { action: "connectRoom"; secret: SessionSecret }
	/** A companion session another device of the account hosts. */
	| { action: "connectCompanion"; secret: SessionSecret }
	| { action: "showCompanionCode" }
	/** A room id or invite link, as typed. */
	| { action: "joinRoom"; invite: string }
	| { action: "cancel" };

const LISTED_SESSION_KINDS = ["room", "companion"] as const;
const LISTED_SESSION_KINDS_IN_ROOM = ["companion"] as const;

const isCloudMode = process.env.NEXT_PUBLIC_COLLAB_MODE === "cloud";

/**
 * Where a launch with no document starts: making one, opening one, reaching
 * one's own other devices, or entering someone else's room.
 */
export const HomeDialog = createCallable<
	{
		/**
		 * False while the document on screen belongs to a room, which making or
		 * opening another one, or entering another room, would pull this device
		 * out of.
		 */
		canReplaceDocument: boolean;
		/** False when nothing is behind the dialog to go back to. */
		dismissible: boolean;
	},
	HomeDialogResult
>(({ call, canReplaceDocument, dismissible }) => {
	const t = useTranslation();
	const { isSignedIn } = useUserSession();
	const [signInOpen, setSignInOpen] = useState(false);
	const [invite, setInvite] = useState("");

	const handleNewDocument = useEventCallback(() => {
		call.end({ action: "newDocument" });
	});

	const handleOpenRecents = useEventCallback(() => {
		call.end({ action: "openRecents" });
	});

	const handleOpenFile = useEventCallback(() => {
		call.end({ action: "openFile" });
	});

	const handleScanCode = useEventCallback(() => {
		call.end({ action: "scanCode" });
	});

	const handleShowCompanionCode = useEventCallback(() => {
		call.end({ action: "showCompanionCode" });
	});

	const handleConnectSession = useEventCallback(
		(secret: SessionSecret, kind: SessionKind) => {
			call.end({
				action: kind === "companion" ? "connectCompanion" : "connectRoom",
				secret,
			});
		},
	);

	const handleOpenSignIn = useEventCallback(() => {
		setSignInOpen(true);
	});

	const handleSignInComplete = useEventCallback(() => {
		setSignInOpen(false);
	});

	const handleInviteChange = useEventCallback(
		(e: React.ChangeEvent<HTMLInputElement>) => {
			setInvite(e.currentTarget.value);
		},
	);

	const handleJoinSubmit = useEventCallback((e: React.FormEvent) => {
		e.preventDefault();
		if (!invite.trim()) return;

		call.end({ action: "joinRoom", invite });
	});

	const handleOpenChange = useEventCallback((open: boolean) => {
		if (!open && dismissible) call.end({ action: "cancel" });
	});

	return (
		<Dialog.Root open onOpenChange={handleOpenChange}>
			<Dialog.Content
				fullScreenOnMobile
				className="w-176 p-0 flex flex-col overflow-hidden"
			>
				<div className="flex items-center justify-between px-4 py-3 border-b border-border/30">
					<Dialog.Title className="text-sm font-medium mb-0">
						Paplico
					</Dialog.Title>
					<div className="flex items-center gap-2">
						<UserMenu />
						{dismissible && (
							<Dialog.Close className="p-1 rounded hover:bg-foreground/10 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-accent">
								<X size={16} />
							</Dialog.Close>
						)}
					</div>
				</div>

				{!canReplaceDocument && (
					<p className="px-4 py-2 text-xs text-muted-foreground border-b border-border/30">
						{t("homeDialog.inRoomNotice")}
					</p>
				)}

				<div className="min-h-0 flex-1 overflow-y-auto overscroll-contain grid max-sm:content-start sm:grid-cols-2 max-sm:divide-y sm:divide-x divide-border/30">
					{/* Documents on the left, other devices and people on the right */}
					<div className="p-4 space-y-5">
						<section className="space-y-2">
							<h3 className="text-sm font-medium">{t("homeDialog.create")}</h3>
							<Button
								$size="sm"
								className="w-full justify-center"
								onClick={handleNewDocument}
								disabled={!canReplaceDocument}
							>
								<FilePlus2 size={14} />
								{t("documentList.newDocument")}
							</Button>
						</section>

						<section className="space-y-2">
							<h3 className="text-sm font-medium">{t("homeDialog.open")}</h3>
							<Button
								$variant="secondary"
								$size="sm"
								className="w-full justify-center"
								onClick={handleOpenRecents}
								disabled={!canReplaceDocument}
							>
								<Clock size={14} />
								{t("documentList.title")}
							</Button>
							<Button
								$variant="secondary"
								$size="sm"
								className="w-full justify-center"
								onClick={handleOpenFile}
								disabled={!canReplaceDocument}
							>
								<FolderOpen size={14} />
								{t("newDocumentDialog.openFile")}
							</Button>
						</section>
					</div>

					<div className="p-4 space-y-5">
						<section className="space-y-2">
							<h3 className="text-sm font-medium">{t("homeDialog.connect")}</h3>
							<p className="text-xs text-muted-foreground">
								{t("homeDialog.connectDescription")}
							</p>
							<LobbySessionList
								kinds={
									canReplaceDocument
										? LISTED_SESSION_KINDS
										: LISTED_SESSION_KINDS_IN_ROOM
								}
								onConnect={handleConnectSession}
							/>
							<Button
								$variant="secondary"
								$size="sm"
								className="w-full justify-center"
								onClick={handleScanCode}
								disabled={!canReplaceDocument}
							>
								<ScanLine size={14} />
								{t("connectRoomDialog.scanCode")}
							</Button>
							<Button
								$variant="secondary"
								$size="sm"
								className="w-full justify-center"
								onClick={handleShowCompanionCode}
							>
								<Gamepad2 size={14} />
								{t("homeDialog.showCompanionCode")}
							</Button>
							{isCloudMode && !isSignedIn && (
								<div className="space-y-2 pt-1">
									<p className="text-xs text-muted-foreground">
										{t("homeDialog.signInDescription")}
									</p>
									<Button
										$variant="secondary"
										$size="sm"
										className="w-full justify-center"
										onClick={handleOpenSignIn}
									>
										<CircleUserRound size={14} />
										{t("homeDialog.signIn")}
									</Button>
									<SignInDialog
										open={signInOpen}
										onOpenChange={setSignInOpen}
										onSignInComplete={handleSignInComplete}
										title={t("homeDialog.signIn")}
									/>
								</div>
							)}
						</section>

						<section className="space-y-2">
							<h3 className="text-sm font-medium">{t("homeDialog.join")}</h3>
							<p className="text-xs text-muted-foreground">
								{t("homeDialog.joinDescription")}
							</p>
							<form className="flex gap-2" onSubmit={handleJoinSubmit}>
								<div className="flex-1 min-w-0">
									<Input
										$size="sm"
										value={invite}
										onChange={handleInviteChange}
										placeholder={t("homeDialog.joinPlaceholder")}
									/>
								</div>
								<Button
									type="submit"
									$variant="secondary"
									$size="sm"
									disabled={!canReplaceDocument}
								>
									<LogIn size={14} />
									{t("homeDialog.joinAction")}
								</Button>
							</form>
						</section>
					</div>
				</div>
			</Dialog.Content>
		</Dialog.Root>
	);
});
