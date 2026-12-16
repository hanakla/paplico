"use client";
// Usage:
//   import { toastManager } from "@/components/Toast";
//   toastManager.add({ title: "Saved", description: "Your changes were saved." });

import { Toast as BUIToast } from "@base-ui/react/toast";
import { X } from "lucide-react";
import { memo, useLayoutEffect, useRef } from "react";
import { twm } from "@/utils/tailwind";
import { Button } from "./Button";
import type { PropsWithNativeClassName } from "./types";

/** Singleton manager — use this to add toasts from anywhere, including outside React. */
export const toastManager = BUIToast.createToastManager();

/**
 * Waits until the toast with `toastId` is mounted, has finished its entry
 * transition, and has painted on screen, so subsequent main-thread work does
 * not freeze the UI before the toast is visible.
 */
export async function waitForToastDisplay(toastId: string): Promise<void> {
	if (
		mountedProviderCount === 0 ||
		typeof document === "undefined" ||
		document.visibilityState === "hidden"
	) {
		return;
	}

	const abort = new AbortController();
	const { signal } = abort;
	const onHide = () => abort.abort();
	const onVisibilityChange = () => {
		if (document.visibilityState === "hidden") abort.abort();
	};

	let listeners = hideListeners.get(toastId);
	if (!listeners) {
		listeners = new Set();
		hideListeners.set(toastId, listeners);
	}
	listeners.add(onHide);
	document.addEventListener("visibilitychange", onVisibilityChange);
	const timeoutId = setTimeout(() => abort.abort(), TOAST_DISPLAY_TIMEOUT_MS);

	try {
		const element = await waitForToastElement(toastId, signal);
		if (!element || signal.aborted) return;

		await waitForNextPaint(signal);
		if (signal.aborted || !element.isConnected) return;

		const animations = getFiniteAnimations(element);
		if (animations.length > 0) {
			await raceAbort(
				Promise.allSettled(animations.map((animation) => animation.finished)),
				signal,
			);
			if (signal.aborted || !element.isConnected) return;
			await waitForNextPaint(signal);
		}
	} finally {
		clearTimeout(timeoutId);
		document.removeEventListener("visibilitychange", onVisibilityChange);
		const activeListeners = hideListeners.get(toastId);
		activeListeners?.delete(onHide);
		if (activeListeners?.size === 0) hideListeners.delete(toastId);
	}
}

export const Toast = {
	Provider: memo(ToastProvider),
	Portal: BUIToast.Portal,
	Viewport: memo(ToastViewport),
	Root: memo(ToastRoot),
	Content: memo(ToastContent),
	Title: memo(ToastTitle),
	Description: memo(ToastDescription),
	Action: memo(ToastAction),
	Close: memo(ToastClose),
	useToastManager: BUIToast.useToastManager,
};

function ToastProvider({
	children,
	...props
}: Omit<BUIToast.Provider.Props, "toastManager">) {
	useLayoutEffect(() => {
		mountedProviderCount++;
		return () => {
			mountedProviderCount--;
		};
	}, []);

	return (
		<BUIToast.Provider toastManager={toastManager} {...props}>
			{children}
		</BUIToast.Provider>
	);
}

function ToastViewport({
	className,
	...props
}: PropsWithNativeClassName<BUIToast.Viewport.Props>) {
	return (
		<BUIToast.Viewport
			className={twm(
				"fixed top-[calc(2.5rem+var(--spacing-safe-top)+0.5rem)] left-1/2 z-50 flex w-[calc(100vw-2rem)] max-w-[360px] -translate-x-1/2 outline-none sm:w-[360px]",
				className,
			)}
			{...props}
		/>
	);
}

function ToastRoot({
	className,
	children,
	...props
}: PropsWithNativeClassName<BUIToast.Root.Props>) {
	const rootRef = useRef<HTMLDivElement | null>(null);
	const toastId = props.toast.id;
	const transitionStatus = props.toast.transitionStatus;

	useLayoutEffect(() => {
		const element = rootRef.current;
		if (!element || transitionStatus === "starting") return;
		if (transitionStatus === "ending") {
			notifyToastHidden(toastId);
			return;
		}
		notifyToastDisplayed(toastId, element);
	}, [toastId, transitionStatus]);

	useLayoutEffect(() => {
		return () => notifyToastHidden(toastId);
	}, [toastId]);

	return (
		<BUIToast.Root
			ref={rootRef}
			className={twm(
				"[--gap:0.75rem] [--peek:0.75rem] [--scale:calc(max(0,1-(var(--toast-index)*0.08)))] [--shrink:calc(1-var(--scale))] [--height:var(--toast-frontmost-height,var(--toast-height))] [--offset-y:calc(var(--toast-offset-y)+calc(var(--toast-index)*var(--gap))+var(--toast-swipe-movement-y))]",
				"absolute inset-x-0 top-0 z-[calc(1000-var(--toast-index))] w-full origin-top",
				"[transform:translateX(var(--toast-swipe-movement-x))_translateY(calc(var(--toast-swipe-movement-y)+(var(--toast-index)*var(--peek))+(var(--shrink)*var(--height))))_scale(var(--scale))]",
				"h-(--height) transition-[transform,opacity,height] duration-500 ease-[cubic-bezier(0.22,1,0.36,1)]",
				"rounded-[1.75rem] border border-border bg-background/60 bg-clip-padding px-6 py-3 pr-12 shadow-lg backdrop-liquid outline-none select-none",
				"after:absolute after:top-full after:left-0 after:h-[calc(var(--gap)+1px)] after:w-full after:content-['']",
				"data-expanded:h-(--toast-height) data-expanded:[transform:translateX(var(--toast-swipe-movement-x))_translateY(var(--offset-y))]",
				"data-limited:opacity-0 data-ending-style:opacity-0 data-starting-style:translate-y-[-150%]",
				"[&[data-ending-style]:not([data-limited]):not([data-swipe-direction])]:translate-y-[-150%]",
				"data-ending-style:data-[swipe-direction=down]:translate-y-[calc(var(--toast-swipe-movement-y)+150%)]",
				"data-expanded:data-ending-style:data-[swipe-direction=down]:translate-y-[calc(var(--toast-swipe-movement-y)+150%)]",
				"data-ending-style:data-[swipe-direction=left]:translate-x-[calc(var(--toast-swipe-movement-x)-150%)] data-ending-style:data-[swipe-direction=left]:translate-y-(--offset-y)",
				"data-expanded:data-ending-style:data-[swipe-direction=left]:translate-x-[calc(var(--toast-swipe-movement-x)-150%)] data-expanded:data-ending-style:data-[swipe-direction=left]:translate-y-(--offset-y)",
				"data-ending-style:data-[swipe-direction=right]:translate-x-[calc(var(--toast-swipe-movement-x)+150%)] data-ending-style:data-[swipe-direction=right]:translate-y-(--offset-y)",
				"data-expanded:data-ending-style:data-[swipe-direction=right]:translate-x-[calc(var(--toast-swipe-movement-x)+150%)] data-expanded:data-ending-style:data-[swipe-direction=right]:translate-y-(--offset-y)",
				"data-ending-style:data-[swipe-direction=up]:translate-y-[calc(var(--toast-swipe-movement-y)-150%)]",
				"data-expanded:data-ending-style:data-[swipe-direction=up]:translate-y-[calc(var(--toast-swipe-movement-y)-150%)]",
				"data-[type=warning]:border-warn data-[type=warning]:bg-warn/60 data-[type=warning]:[--backdrop-brightness:1]",
				"data-[type=info]:border-accent data-[type=info]:bg-accent/60",
				"data-[type=error]:border-danger data-[type=error]:bg-danger/60",
				className,
			)}
			{...props}
		>
			{children}
		</BUIToast.Root>
	);
}

function ToastContent({
	className,
	...props
}: PropsWithNativeClassName<BUIToast.Content.Props>) {
	return (
		<BUIToast.Content
			className={twm(
				// The padding keeps a focused action's ring and scale-up inside
				// the clip, and the negative margin takes the padding back out of
				// the layout
				"-m-1 overflow-hidden p-1 transition-opacity duration-250",
				"data-behind:pointer-events-none data-behind:opacity-0",
				"data-expanded:pointer-events-auto data-expanded:opacity-100",
				className,
			)}
			{...props}
		/>
	);
}

function ToastTitle({
	className,
	...props
}: PropsWithNativeClassName<BUIToast.Title.Props>) {
	return (
		<BUIToast.Title
			className={twm(
				"text-sm leading-5 font-medium text-foreground",
				"data-[type=warning]:text-warn-foreground",
				"data-[type=info]:text-accent-foreground",
				"data-[type=error]:text-danger-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function ToastDescription({
	className,
	...props
}: PropsWithNativeClassName<BUIToast.Description.Props>) {
	return (
		<BUIToast.Description
			className={twm(
				"text-xs leading-5 text-muted-foreground",
				"data-[type=warning]:text-warn-foreground",
				"data-[type=info]:text-accent-foreground",
				"data-[type=error]:text-danger-foreground",
				className,
			)}
			{...props}
		/>
	);
}

function ToastAction({
	className,
	...props
}: PropsWithNativeClassName<BUIToast.Action.Props>) {
	return (
		<BUIToast.Action
			render={<Button $size="sm" />}
			className={twm("shrink-0", className)}
			{...props}
		/>
	);
}

function ToastClose({
	className,
	children,
	...props
}: PropsWithNativeClassName<BUIToast.Close.Props>) {
	return (
		<BUIToast.Close
			aria-label={props["aria-label"] ?? "Close notification"}
			className={twm(
				"absolute top-1/2 right-3 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full opacity-70 transition-colors transition-opacity hover:bg-foreground/8 hover:opacity-100",
				"data-[type=warning]:text-warn-foreground",
				"data-[type=info]:text-accent-foreground",
				"data-[type=error]:text-danger-foreground",
				className,
			)}
			{...props}
		>
			{children ?? <X size={14} />}
		</BUIToast.Close>
	);
}

const TOAST_DISPLAY_TIMEOUT_MS = 1_000;

let mountedProviderCount = 0;
const displayedToasts = new Map<string, HTMLDivElement>();
const displayWaiters = new Map<
	string,
	Set<(element: HTMLDivElement | null) => void>
>();
const hideListeners = new Map<string, Set<() => void>>();

function notifyToastDisplayed(toastId: string, element: HTMLDivElement): void {
	displayedToasts.set(toastId, element);
	const waiters = displayWaiters.get(toastId);
	if (!waiters) return;
	displayWaiters.delete(toastId);
	for (const resolve of waiters) resolve(element);
}

function notifyToastHidden(toastId: string): void {
	displayedToasts.delete(toastId);
	const waiters = displayWaiters.get(toastId);
	if (waiters) {
		displayWaiters.delete(toastId);
		for (const resolve of waiters) resolve(null);
	}
	const listeners = hideListeners.get(toastId);
	if (listeners) {
		hideListeners.delete(toastId);
		for (const listener of listeners) listener();
	}
}

function waitForToastElement(
	toastId: string,
	signal: AbortSignal,
): Promise<HTMLDivElement | null> {
	const existing = displayedToasts.get(toastId);
	if (existing) return Promise.resolve(existing);
	if (signal.aborted) return Promise.resolve(null);

	return new Promise((resolve) => {
		const finish = (element: HTMLDivElement | null) => {
			signal.removeEventListener("abort", onAbort);
			const waiters = displayWaiters.get(toastId);
			waiters?.delete(finish);
			if (waiters?.size === 0) displayWaiters.delete(toastId);
			resolve(element);
		};
		const onAbort = () => finish(null);

		let waiters = displayWaiters.get(toastId);
		if (!waiters) {
			waiters = new Set();
			displayWaiters.set(toastId, waiters);
		}
		waiters.add(finish);
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

function waitForNextPaint(signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();

	return new Promise((resolve) => {
		let rafId: number | null = null;
		let timerId: ReturnType<typeof setTimeout> | null = null;

		const done = () => {
			if (rafId !== null) cancelAnimationFrame(rafId);
			if (timerId !== null) clearTimeout(timerId);
			signal.removeEventListener("abort", done);
			resolve();
		};

		signal.addEventListener("abort", done, { once: true });
		rafId = requestAnimationFrame(() => {
			rafId = null;
			timerId = setTimeout(done, 0);
		});
	});
}

function getFiniteAnimations(element: HTMLDivElement): Animation[] {
	return (
		element.getAnimations?.().filter((animation) => {
			const timing = animation.effect?.getTiming();
			return (
				timing?.duration !== Number.POSITIVE_INFINITY &&
				timing?.iterations !== Number.POSITIVE_INFINITY
			);
		}) ?? []
	);
}

function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<void> {
	if (signal.aborted) return Promise.resolve();

	return new Promise((resolve) => {
		const done = () => {
			signal.removeEventListener("abort", done);
			resolve();
		};
		signal.addEventListener("abort", done, { once: true });
		promise.then(done, done);
	});
}
