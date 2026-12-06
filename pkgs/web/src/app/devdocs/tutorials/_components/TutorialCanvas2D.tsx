"use client";

import { useEffect, useRef, useState } from "react";
import { useEventCallback } from "@/utils/hooks";

export type Vec2 = { x: number; y: number };

export type CubicBezier = {
	p0: Vec2;
	p1: Vec2;
	p2: Vec2;
	p3: Vec2;
};

export type AABB = {
	min: Vec2;
	max: Vec2;
};

type CanvasTheme = {
	isDark: boolean;
	foreground: string;
	muted: string;
	border: string;
	background: string;
};

type DrawOpts = {
	color?: string;
	width?: number;
};

export type CanvasHelpers = {
	ctx: CanvasRenderingContext2D;
	width: number;
	height: number;
	worldUnit: number;
	theme: CanvasTheme;
	worldToScreen: (p: Vec2) => Vec2;
	screenToWorld: (p: Vec2) => Vec2;
	clear: (background?: string) => void;
	drawAxes: (opts?: { color?: string; gridSize?: number }) => void;
	drawPoint: (
		p: Vec2,
		opts?: DrawOpts & { radius?: number; label?: string },
	) => void;
	drawHandle: (
		p: Vec2,
		opts?: {
			color?: string;
			radius?: number;
			label?: string;
			active?: boolean;
		},
	) => void;
	drawCircle: (
		center: Vec2,
		radius: number,
		opts?: DrawOpts & { fill?: string; dash?: number[] },
	) => void;
	drawArrow: (
		from: Vec2,
		to: Vec2,
		opts?: DrawOpts & { headSize?: number; label?: string },
	) => void;
	drawLine: (a: Vec2, b: Vec2, opts?: DrawOpts & { dash?: number[] }) => void;
	drawPath: (
		points: Vec2[],
		opts?: DrawOpts & { closed?: boolean; fill?: string },
	) => void;
	drawBezier: (
		c: CubicBezier,
		opts?: DrawOpts & { showHandles?: boolean },
	) => void;
	drawAABB: (box: AABB, opts?: DrawOpts & { fill?: string }) => void;
	drawText: (
		p: Vec2,
		text: string,
		opts?: {
			color?: string;
			size?: number;
			anchor?: CanvasTextAlign;
		},
	) => void;
};

export function TutorialCanvas2D({
	width = 600,
	height = 400,
	worldUnit = 1,
	draw,
	onPointerWorld,
	className = "",
}: {
	width?: number;
	height?: number;
	worldUnit?: number;
	draw: (h: CanvasHelpers) => void;
	onPointerWorld?: (
		world: Vec2,
		screen: Vec2,
		phase: "down" | "move" | "up",
		e: React.PointerEvent<HTMLCanvasElement>,
	) => void;
	className?: string;
}) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const [, setThemeTick] = useState(0);

	const toCoords = useEventCallback(
		(e: React.PointerEvent<HTMLCanvasElement>) => {
			const rect = e.currentTarget.getBoundingClientRect();
			const sx = ((e.clientX - rect.left) / rect.width) * width;
			const sy = ((e.clientY - rect.top) / rect.height) * height;
			const cx = width / 2;
			const cy = height / 2;
			return {
				screen: { x: sx, y: sy },
				world: {
					x: (sx - cx) / worldUnit,
					y: -(sy - cy) / worldUnit,
				},
			};
		},
	);

	const handlePointerDown = useEventCallback(
		(e: React.PointerEvent<HTMLCanvasElement>) => {
			if (!onPointerWorld) return;
			e.currentTarget.setPointerCapture(e.pointerId);
			const { world, screen } = toCoords(e);
			onPointerWorld(world, screen, "down", e);
		},
	);

	const handlePointerMove = useEventCallback(
		(e: React.PointerEvent<HTMLCanvasElement>) => {
			if (!onPointerWorld) return;
			const { world, screen } = toCoords(e);
			onPointerWorld(world, screen, "move", e);
		},
	);

	const handlePointerUp = useEventCallback(
		(e: React.PointerEvent<HTMLCanvasElement>) => {
			if (!onPointerWorld) return;
			if (e.currentTarget.hasPointerCapture(e.pointerId)) {
				e.currentTarget.releasePointerCapture(e.pointerId);
			}
			const { world, screen } = toCoords(e);
			onPointerWorld(world, screen, "up", e);
		},
	);

	useEffect(() => {
		const mql = window.matchMedia("(prefers-color-scheme: dark)");
		const onChange = () => setThemeTick((n) => n + 1);
		mql.addEventListener("change", onChange);
		return () => mql.removeEventListener("change", onChange);
	}, []);

	// Paint after every render so state updates inside any caller always redraw
	useEffect(() => {
		const canvas = canvasRef.current;
		if (!canvas) return;

		const dpr = window.devicePixelRatio || 1;
		const targetW = Math.round(width * dpr);
		const targetH = Math.round(height * dpr);
		if (canvas.width !== targetW || canvas.height !== targetH) {
			canvas.width = targetW;
			canvas.height = targetH;
		}
		canvas.style.width = "100%";
		canvas.style.maxWidth = `${width}px`;
		canvas.style.aspectRatio = `${width} / ${height}`;

		const ctx = canvas.getContext("2d");
		if (!ctx) return;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

		const theme = resolveCanvasTheme(canvas);
		const helpers = createCanvasHelpers(ctx, width, height, worldUnit, theme);
		helpers.clear();
		draw(helpers);
	});

	return (
		<canvas
			ref={canvasRef}
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			className={`block touch-none rounded-lg border border-border bg-background ${className}`}
		/>
	);
}

function resolveCanvasTheme(canvas: HTMLCanvasElement): CanvasTheme {
	const styles = getComputedStyle(canvas);
	const background = styles.backgroundColor || "#ffffff";
	const rgbMatch = background.match(/(\d+(?:\.\d+)?)/g);
	let isDark = false;
	if (rgbMatch && rgbMatch.length >= 3) {
		const r = Number(rgbMatch[0]);
		const g = Number(rgbMatch[1]);
		const b = Number(rgbMatch[2]);
		const luminance = 0.299 * r + 0.587 * g + 0.114 * b;
		isDark = luminance < 128;
	} else if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
		isDark = true;
	}

	return {
		isDark,
		foreground: isDark ? "#f1f5f9" : "#0f172a",
		muted: isDark ? "#cbd5e1" : "#475569",
		border: isDark ? "rgb(148 163 184 / 0.35)" : "rgb(15 23 42 / 0.22)",
		background,
	};
}

function createCanvasHelpers(
	ctx: CanvasRenderingContext2D,
	width: number,
	height: number,
	worldUnit: number,
	theme: CanvasTheme,
): CanvasHelpers {
	const cx = width / 2;
	const cy = height / 2;

	const helpers: CanvasHelpers = {
		ctx,
		width,
		height,
		worldUnit,
		theme,
		worldToScreen: (p) => ({
			x: cx + p.x * worldUnit,
			y: cy - p.y * worldUnit,
		}),
		screenToWorld: (p) => ({
			x: (p.x - cx) / worldUnit,
			y: -(p.y - cy) / worldUnit,
		}),
		clear: (background) => {
			if (background) {
				ctx.fillStyle = background;
				ctx.fillRect(0, 0, width, height);
			} else {
				ctx.clearRect(0, 0, width, height);
			}
		},
		drawAxes: ({ color, gridSize = 50 } = {}) => {
			ctx.save();
			ctx.strokeStyle = theme.isDark
				? "rgb(255 255 255 / 0.1)"
				: "rgb(15 23 42 / 0.08)";
			ctx.lineWidth = 1;
			const startX = cx - Math.floor(cx / gridSize) * gridSize;
			const startY = cy - Math.floor(cy / gridSize) * gridSize;
			for (let x = startX; x <= width; x += gridSize) {
				ctx.beginPath();
				ctx.moveTo(x, 0);
				ctx.lineTo(x, height);
				ctx.stroke();
			}
			for (let y = startY; y <= height; y += gridSize) {
				ctx.beginPath();
				ctx.moveTo(0, y);
				ctx.lineTo(width, y);
				ctx.stroke();
			}
			ctx.strokeStyle =
				color ??
				(theme.isDark ? "rgb(255 255 255 / 0.35)" : "rgb(15 23 42 / 0.3)");
			ctx.lineWidth = 1.5;
			ctx.beginPath();
			ctx.moveTo(0, cy);
			ctx.lineTo(width, cy);
			ctx.moveTo(cx, 0);
			ctx.lineTo(cx, height);
			ctx.stroke();
			ctx.restore();
		},
		drawPoint: (p, { color = "#db2777", radius = 5, label } = {}) => {
			const s = helpers.worldToScreen(p);
			const resolvedColor = adaptCanvasColor(color, theme.isDark);
			ctx.save();
			ctx.fillStyle = resolvedColor;
			ctx.beginPath();
			ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
			ctx.fill();
			if (label) {
				ctx.fillStyle = resolvedColor;
				ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
				ctx.textBaseline = "middle";
				ctx.fillText(label, s.x + radius + 6, s.y);
			}
			ctx.restore();
		},
		drawHandle: (
			p,
			{ color = "#2563eb", radius = 7, label, active = false } = {},
		) => {
			const s = helpers.worldToScreen(p);
			const resolvedColor = adaptCanvasColor(color, theme.isDark);
			ctx.save();
			ctx.beginPath();
			ctx.arc(s.x, s.y, radius + (active ? 6 : 4), 0, Math.PI * 2);
			ctx.fillStyle = active ? `${resolvedColor}40` : `${resolvedColor}26`;
			ctx.fill();
			ctx.beginPath();
			ctx.arc(s.x, s.y, radius, 0, Math.PI * 2);
			ctx.fillStyle = resolvedColor;
			ctx.fill();
			ctx.lineWidth = 2.5;
			ctx.strokeStyle = "#ffffff";
			ctx.stroke();
			ctx.lineWidth = 1;
			ctx.strokeStyle = "rgb(15 23 42 / 0.45)";
			ctx.stroke();
			if (label) {
				ctx.fillStyle = theme.foreground;
				ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
				ctx.textBaseline = "middle";
				ctx.fillText(label, s.x + radius + 8, s.y);
			}
			ctx.restore();
		},
		drawCircle: (
			center,
			radius,
			{ color = "#2563eb", width: lw = 1.5, fill, dash } = {},
		) => {
			const s = helpers.worldToScreen(center);
			ctx.save();
			if (dash) ctx.setLineDash(dash);
			ctx.beginPath();
			ctx.arc(s.x, s.y, Math.max(0, radius * worldUnit), 0, Math.PI * 2);
			if (fill) {
				ctx.fillStyle = fill;
				ctx.fill();
			}
			ctx.strokeStyle = adaptCanvasColor(color, theme.isDark);
			ctx.lineWidth = lw;
			ctx.stroke();
			ctx.restore();
		},
		drawArrow: (
			from,
			to,
			{ color = "#2563eb", width: lw = 2, headSize = 8, label } = {},
		) => {
			const sf = helpers.worldToScreen(from);
			const st = helpers.worldToScreen(to);
			const dx = st.x - sf.x;
			const dy = st.y - sf.y;
			const len = Math.hypot(dx, dy);
			const resolvedColor = adaptCanvasColor(color, theme.isDark);
			ctx.save();
			ctx.strokeStyle = resolvedColor;
			ctx.fillStyle = resolvedColor;
			ctx.lineWidth = lw;
			ctx.beginPath();
			ctx.moveTo(sf.x, sf.y);
			ctx.lineTo(st.x, st.y);
			ctx.stroke();
			if (len > 1e-3) {
				const angle = Math.atan2(dy, dx);
				ctx.beginPath();
				ctx.moveTo(st.x, st.y);
				ctx.lineTo(
					st.x - headSize * Math.cos(angle - Math.PI / 6),
					st.y - headSize * Math.sin(angle - Math.PI / 6),
				);
				ctx.lineTo(
					st.x - headSize * Math.cos(angle + Math.PI / 6),
					st.y - headSize * Math.sin(angle + Math.PI / 6),
				);
				ctx.closePath();
				ctx.fill();
			}
			if (label) {
				ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
				ctx.fillText(label, (sf.x + st.x) / 2 + 6, (sf.y + st.y) / 2 - 6);
			}
			ctx.restore();
		},
		drawLine: (a, b, { color, width: lw = 1.5, dash } = {}) => {
			const sa = helpers.worldToScreen(a);
			const sb = helpers.worldToScreen(b);
			ctx.save();
			ctx.strokeStyle = color
				? adaptCanvasColor(color, theme.isDark)
				: theme.muted;
			ctx.lineWidth = lw;
			if (dash) ctx.setLineDash(dash);
			ctx.beginPath();
			ctx.moveTo(sa.x, sa.y);
			ctx.lineTo(sb.x, sb.y);
			ctx.stroke();
			ctx.restore();
		},
		drawPath: (
			points,
			{ color = "#0d9488", width: lw = 2, closed = false, fill } = {},
		) => {
			if (points.length < 2) return;
			ctx.save();
			ctx.strokeStyle = adaptCanvasColor(color, theme.isDark);
			ctx.lineWidth = lw;
			ctx.lineJoin = "round";
			ctx.lineCap = "round";
			ctx.beginPath();
			const first = helpers.worldToScreen(points[0]);
			ctx.moveTo(first.x, first.y);
			for (let i = 1; i < points.length; i++) {
				const s = helpers.worldToScreen(points[i]);
				ctx.lineTo(s.x, s.y);
			}
			if (closed) ctx.closePath();
			if (fill) {
				ctx.fillStyle = fill;
				ctx.fill();
			}
			ctx.stroke();
			ctx.restore();
		},
		drawBezier: (
			c,
			{ color = "#2563eb", width: lw = 2.5, showHandles = false } = {},
		) => {
			const p0 = helpers.worldToScreen(c.p0);
			const p1 = helpers.worldToScreen(c.p1);
			const p2 = helpers.worldToScreen(c.p2);
			const p3 = helpers.worldToScreen(c.p3);
			const resolvedColor = adaptCanvasColor(color, theme.isDark);
			ctx.save();
			ctx.strokeStyle = resolvedColor;
			ctx.lineWidth = lw;
			ctx.beginPath();
			ctx.moveTo(p0.x, p0.y);
			ctx.bezierCurveTo(p1.x, p1.y, p2.x, p2.y, p3.x, p3.y);
			ctx.stroke();
			if (showHandles) {
				ctx.strokeStyle = theme.muted;
				ctx.lineWidth = 1;
				ctx.setLineDash([4, 3]);
				ctx.beginPath();
				ctx.moveTo(p0.x, p0.y);
				ctx.lineTo(p1.x, p1.y);
				ctx.moveTo(p3.x, p3.y);
				ctx.lineTo(p2.x, p2.y);
				ctx.stroke();
				ctx.setLineDash([]);
				ctx.fillStyle = theme.muted;
				for (const h of [p1, p2]) {
					ctx.beginPath();
					ctx.arc(h.x, h.y, 3.5, 0, Math.PI * 2);
					ctx.fill();
				}
				ctx.fillStyle = resolvedColor;
				for (const a of [p0, p3]) {
					ctx.beginPath();
					ctx.arc(a.x, a.y, 4.5, 0, Math.PI * 2);
					ctx.fill();
				}
			}
			ctx.restore();
		},
		drawAABB: (box, { color = "#d97706", width: lw = 1.5, fill } = {}) => {
			const tl = helpers.worldToScreen({ x: box.min.x, y: box.max.y });
			const br = helpers.worldToScreen({ x: box.max.x, y: box.min.y });
			const w = br.x - tl.x;
			const h = br.y - tl.y;
			ctx.save();
			if (fill) {
				ctx.fillStyle = fill;
				ctx.fillRect(tl.x, tl.y, w, h);
			}
			ctx.strokeStyle = adaptCanvasColor(color, theme.isDark);
			ctx.lineWidth = lw;
			ctx.setLineDash([5, 4]);
			ctx.strokeRect(tl.x, tl.y, w, h);
			ctx.restore();
		},
		drawText: (p, text, { color, size = 12, anchor = "start" } = {}) => {
			const s = helpers.worldToScreen(p);
			ctx.save();
			ctx.fillStyle = color
				? adaptCanvasColor(color, theme.isDark)
				: theme.foreground;
			ctx.font = `500 ${size}px ui-sans-serif, system-ui, sans-serif`;
			ctx.textAlign = anchor;
			ctx.textBaseline = "middle";
			ctx.fillText(text, s.x, s.y);
			ctx.restore();
		},
	};

	return helpers;
}

// Automatically remap low-contrast dark-only colors when rendering on a light canvas
function adaptCanvasColor(color: string, isDark: boolean): string {
	if (isDark) return color;
	const normalized = color.trim().toLowerCase();
	switch (normalized) {
		case "#ffffff":
		case "#fff":
		case "#f8fafc":
		case "#f1f5f9":
		case "#e2e8f0":
			return "#0f172a";
		case "#cbd5e1":
		case "#94a3b8":
		case "rgb(148 163 184 / 0.85)":
		case "rgb(148 163 184 / 0.9)":
			return "#334155";
		case "rgb(148 163 184 / 0.55)":
		case "rgb(148 163 184 / 0.45)":
		case "rgb(255 255 255 / 0.35)":
		case "rgb(255 255 255 / 0.34)":
			return "rgb(51 65 85 / 0.55)";
		case "#ffbe0b":
		case "#fef08a":
		case "#fde047":
		case "#facc15":
		case "#fbbf24":
		case "#fcd34d":
			return "#b45309";
		case "#f4a261":
			return "#c2410c";
		case "#6ee7b7":
		case "#34d399":
		case "#10b981":
		case "#2a9d8f":
			return "#0f766e";
		case "#93c5fd":
		case "#60a5fa":
		case "#38bdf8":
			return "#1d4ed8";
		case "#f9a8d4":
		case "#f472b6":
			return "#be185d";
		case "#d8b4fe":
		case "#c084fc":
			return "#7e22ce";
		default:
			return color;
	}
}
