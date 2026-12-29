"use client";

import { memo } from "react";
import { twMerge as twm } from "tailwind-merge";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { Spinner } from "@/components/Spinner";
import { useTranslation } from "@/locales";

export const SpinnerDialog = memo(function SpinnerDialog({
	open,
	message,
	progressPercent = null,
	detail,
	onCancel,
}: {
	open: boolean;
	message?: string;
	/** Replaces the spinner with a ring filled to this much. */
	progressPercent?: number | null;
	detail?: string | null;
	/** Adds a cancel button. */
	onCancel?: () => void;
}) {
	const t = useTranslation();

	return (
		<Dialog.Root open={open}>
			<Dialog.Content
				className={twm(
					"w-40 flex flex-col items-center gap-3 p-6 border-none",
					onCancel ? "h-50 pb-3" : "aspect-square",
				)}
			>
				<div className="flex flex-1 flex-col items-center justify-center gap-3">
					{progressPercent === null ? (
						<Spinner $size="lg" />
					) : (
						<div
							className="relative size-14"
							role="progressbar"
							aria-label={message}
							aria-valuemin={0}
							aria-valuemax={100}
							aria-valuenow={progressPercent}
						>
							<svg
								className="size-full -rotate-90 fill-none stroke-4"
								viewBox="0 0 56 56"
								aria-hidden="true"
							>
								<circle className="stroke-muted" cx="28" cy="28" r="25" />
								<circle
									className="stroke-foreground"
									cx="28"
									cy="28"
									r="25"
									pathLength={100}
									strokeDasharray={`${progressPercent} 100`}
								/>
							</svg>
							<span className="absolute inset-0 grid place-items-center text-xs tabular-nums text-foreground">
								{progressPercent}%
							</span>
						</div>
					)}
					{message && (
						<div className="text-center">
							<p className="text-sm text-foreground">{message}</p>
							{detail && (
								<p className="mt-1 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground">
									{detail}
								</p>
							)}
						</div>
					)}
				</div>
				{onCancel && (
					<Button $variant="ghost" $size="sm" onClick={onCancel}>
						{t("connectRoomDialog.cancel")}
					</Button>
				)}
			</Dialog.Content>
		</Dialog.Root>
	);
});
