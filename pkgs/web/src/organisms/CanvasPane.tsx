"use client";

import type { Paplico } from "@paplico/core";
import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { ViewIdProvider } from "@/contexts/ViewIdContext";
import { resolveCurrentCanvasTarget } from "@/hooks/useCurrentCanvasTarget";
import { uiState } from "@/stores/uiStore";
import { reportError } from "@/utils/errorReporting";
import { BucketFillComputingOverlay } from "./BucketFillComputingOverlay";
import { CanvasZoomToast } from "./CanvasZoomToast";
import { ContextActionsOverlay } from "./ContextAction";
import { DeviceRecoveryOverlay } from "./DeviceRecoveryOverlay";
import { LayerLockedToast } from "./LayerLockedToast";
import { MaskEditBar } from "./MaskEditBar";
import { MeshDeformHintOverlay } from "./MeshDeformHintOverlay";
import { PatternEditBar } from "./PatternEditBar";
import { RemoteCursors } from "./RemoteCursors";
import { TextEditOverlay } from "./TextEditOverlay";

interface CanvasPaneProps {
	paplico: Paplico | null;
	targetId?: string;
	isPrimary?: boolean;
	showShiftButton?: boolean;
	onCanvasReady?: (canvas: HTMLCanvasElement) => void;
}

export function CanvasPane({
	paplico,
	targetId,
	isPrimary = false,
	onCanvasReady,
}: CanvasPaneProps) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const firedCanvasReadyRef = useRef(false);
	const attachedRef = useRef(false);
	// Stays null until this pane's canvas target exists: overlays resolve the
	// target on mount, and `targetId` still names the target being replaced.
	const [activeTargetId, setActiveTargetId] = useState<string | null>(null);
	const activeTargetIdRef = useRef<string | null>(null);
	const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });
	const [isDeviceRecovering, setIsDeviceRecovering] = useState(false);
	const { currentTargetId } = useSnapshot(uiState);
	// Editing UI belongs to the view being worked in; the other split pane would show a duplicate.
	const isCurrentView =
		paplico != null &&
		resolveCurrentCanvasTarget(paplico, currentTargetId)?.id === activeTargetId;

	useEffect(() => {
		activeTargetIdRef.current = activeTargetId;
	}, [activeTargetId]);

	// Fire onCanvasReady once on mount (before paplico is ready)
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || firedCanvasReadyRef.current) return;
		firedCanvasReadyRef.current = true;
		onCanvasReady?.(canvas);
	}, [onCanvasReady]);

	// Attach to paplico once ready
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas || !paplico || attachedRef.current) return;
		attachedRef.current = true;

		// Always create a new canvas target for this DOM element.
		// When targetId is provided (e.g. primary in split view), the old
		// target's viewport is migrated and the old target is removed so that
		// the new canvas DOM element receives WebGPU rendering.
		if (targetId) {
			const oldTarget = paplico.getCanvasTarget(targetId);
			const oldViewport = oldTarget?.getViewport();
			paplico.removeCanvasTarget(targetId);
			paplico
				.addCanvasTarget(canvas, {
					id: targetId,
					viewport: oldViewport,
				})
				.then((target) => {
					setActiveTargetId(target.id);
					if (isPrimary) {
						paplico.activateCanvasTarget(target.id);
					}
				});
		} else {
			paplico.addCanvasTarget(canvas).then((target) => {
				setActiveTargetId(target.id);
				if (isPrimary) {
					paplico.activateCanvasTarget(target.id);
				}
			});
		}

		const rect = canvas.getBoundingClientRect();
		setCanvasSize({ width: rect.width, height: rect.height });

		const resizeObserver = new ResizeObserver((entries) => {
			const cr = entries[0]?.contentRect;
			if (cr) setCanvasSize({ width: cr.width, height: cr.height });
		});
		resizeObserver.observe(canvas);

		const handleDeviceLost = () => setIsDeviceRecovering(true);
		const handleDeviceRestored = () => setIsDeviceRecovering(false);
		const handleDeviceRecoveryFailed = () => {
			// Hand over to the fatal overlay and unmount DeviceRecoveryOverlay.
			reportError({ code: "WEBGPU_DEVICE_LOST", channel: "fatal" });
			setIsDeviceRecovering(false);
		};
		const handleClipboardWriteFailed = ({ error }: { error: unknown }) =>
			reportError({ code: "CLIPBOARD_WRITE_FAILED", cause: error });

		paplico.on("deviceLost", handleDeviceLost);
		paplico.on("deviceRestored", handleDeviceRestored);
		paplico.on("deviceRecoveryFailed", handleDeviceRecoveryFailed);
		paplico.on("clipboardWriteFailed", handleClipboardWriteFailed);

		return () => {
			resizeObserver.disconnect();
			const targetId = activeTargetIdRef.current;
			if (!isPrimary && targetId) {
				paplico.removeCanvasTarget(targetId);
			}
			paplico.off("deviceLost", handleDeviceLost);
			paplico.off("deviceRestored", handleDeviceRestored);
			paplico.off("deviceRecoveryFailed", handleDeviceRecoveryFailed);
			paplico.off("clipboardWriteFailed", handleClipboardWriteFailed);
		};
	}, [paplico, targetId, isPrimary]);

	return (
		<ViewIdProvider viewId={activeTargetId}>
			<div className="relative w-full h-full overflow-hidden">
				<canvas
					ref={canvasRef}
					className="w-full h-full block"
					style={{ touchAction: "none", overscrollBehavior: "none" }}
				/>
				{activeTargetId && (
					<>
						{isCurrentView && (
							<>
								<TextEditOverlay
									canvasWidth={canvasSize.width}
									canvasHeight={canvasSize.height}
								/>
								<ContextActionsOverlay
									canvasWidth={canvasSize.width}
									canvasHeight={canvasSize.height}
								/>
								<MeshDeformHintOverlay
									canvasWidth={canvasSize.width}
									canvasHeight={canvasSize.height}
								/>
							</>
						)}
						{/* Belongs beside the canvas, not over the window: screen
						    positions are measured from the canvas, and in split view
						    each pane answers for its own viewport. */}
						<RemoteCursors />
						{isCurrentView && (
							<>
								<PatternEditBar />
								<MaskEditBar />
							</>
						)}
						<LayerLockedToast />
						<CanvasZoomToast />
						<BucketFillComputingOverlay />
						{isDeviceRecovering && <DeviceRecoveryOverlay />}
					</>
				)}
			</div>
		</ViewIdProvider>
	);
}
