"use client";

import { Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useViewId } from "@/contexts/ViewIdContext";
import { useTranslation } from "@/locales";
import { twm } from "@/utils/tailwind";

// How long the notice lingers after the last refused stroke before it fades out.
const HIDE_DELAY_MS = 1200;

/**
 * Notice shown at the canvas center when a drawing tool refuses a stroke on a
 * locked layer, so the user learns why nothing was drawn.
 */
export function LayerLockedToast() {
	const paplico = usePaplico();
	const viewId = useViewId();
	const t = useTranslation();
	const [visible, setVisible] = useState(false);

	useEffect(() => {
		let hideTimer: ReturnType<typeof setTimeout> | undefined;
		const handleAttempt = ({ targetId }: { targetId: string | null }) => {
			if (targetId != null && viewId != null && targetId !== viewId) return;
			setVisible(true);
			clearTimeout(hideTimer);
			hideTimer = setTimeout(() => setVisible(false), HIDE_DELAY_MS);
		};

		paplico.on("layerLockedDrawAttempt", handleAttempt);
		return () => {
			paplico.off("layerLockedDrawAttempt", handleAttempt);
			clearTimeout(hideTimer);
		};
	}, [paplico, viewId]);

	return (
		<div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
			<span role="status" className="sr-only">
				{visible ? t("layerLockedToast.message") : ""}
			</span>
			<div
				aria-hidden="true"
				className={twm(
					"flex items-center gap-2 rounded-md border border-border bg-background/95 px-3 py-1.5 shadow-md backdrop-blur transition-opacity duration-200",
					visible ? "opacity-100" : "opacity-0",
				)}
			>
				<Lock size={14} className="text-muted-foreground" />
				<span className="text-xs font-medium text-foreground">
					{t("layerLockedToast.message")}
				</span>
			</div>
		</div>
	);
}
