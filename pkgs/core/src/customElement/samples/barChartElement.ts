import type { CustomElementContext } from "../../renderer/CustomElementInstance";
import type { ResolvedExternalSource } from "../../renderer/ExternalSourceProvider";
import {
	applyTransformToPoint,
	screenToWorld,
} from "../../utils/geometry/space/coordinates";
import { defineCustomElement } from "../defineCustomElement";
import { defineTool } from "../defineTool";

export interface BarChartData {
	/** Height of each bar, from 0 to 1. */
	values: number[];
	/** Color of the bars in CSS syntax. */
	color: string;
}

const BAR_CHART_TYPE = "example/bar-chart";
const OVERLAY_KEY = `ext:${BAR_CHART_TYPE}` as const;
const MAX_PICTURE_SIZE_PX = 2048;

/** Changes the value of a bar by a drag of the handle at its top. */
export const BarChartTool = defineTool({
	name: BAR_CHART_TYPE,
	setup(context) {
		let drag: {
			elementId: string;
			barIndex: number;
			values: number[];
		} | null = null;

		const getSelectedChart = () => {
			const [elementId] = context.getSelectedElementIds();
			const element = elementId && context.getElement(elementId);
			if (!element || element.type !== "custom") return null;
			if (element.customType !== BAR_CHART_TYPE) return null;

			const data = parseBarChartData(element.data);
			const frame = context.getElementFrame(elementId);
			if (!data || !frame) return null;

			const values = drag?.elementId === elementId ? drag.values : data.values;
			const { minX, minY, maxX, maxY } = frame.bounds;
			const step = (maxX - minX) / values.length;
			return {
				elementId,
				values,
				/** Where each bar stands at 0 and where it ends at 1. */
				bars: values.map((_, index) => {
					const x = minX + step * (index + 0.5);
					return {
						bottom: applyTransformToPoint(x, minY, frame.matrix),
						top: applyTransformToPoint(x, maxY, frame.matrix),
					};
				}),
			};
		};

		const refreshUI = () => {
			const chart = getSelectedChart();
			if (!chart) {
				context.uiSetOverlay(OVERLAY_KEY, null);
				return;
			}
			context.uiSetOverlay(OVERLAY_KEY, {
				primitives: chart.bars.map(({ bottom, top }, index) => ({
					kind: "circle",
					cx: bottom.x + (top.x - bottom.x) * chart.values[index],
					cy: bottom.y + (top.y - bottom.y) * chart.values[index],
					radius: { screen: 5 },
					fill: { color: [1, 1, 1, 1] },
					stroke: { color: [0.23, 0.51, 0.96, 1], width: 1.5 },
					hitId: String(index),
				})),
			});
		};

		const cancelDrag = () => {
			if (drag) context.previewCustomElement(drag.elementId, null);
			drag = null;
			refreshUI();
		};

		return {
			onSelectionHandedOver: refreshUI,
			refreshUI,
			onPointerDown(event) {
				const chart = getSelectedChart();
				const hit = context.uiHitTest(event);
				if (!chart || hit?.overlayKey !== OVERLAY_KEY) return;
				drag = {
					elementId: chart.elementId,
					barIndex: Number(hit.hitId),
					values: chart.values,
				};
			},
			onPointerMove(event, viewport, canvasWidth, canvasHeight) {
				const bar = drag && getSelectedChart()?.bars[drag.barIndex];
				if (!drag || !bar) return;

				const pointer = screenToWorld(
					event.x,
					event.y,
					viewport,
					canvasWidth,
					canvasHeight,
				);
				const axisX = bar.top.x - bar.bottom.x;
				const axisY = bar.top.y - bar.bottom.y;
				const lengthSquared = axisX ** 2 + axisY ** 2;
				if (lengthSquared === 0) return;
				const value =
					((pointer.x - bar.bottom.x) * axisX +
						(pointer.y - bar.bottom.y) * axisY) /
					lengthSquared;
				drag.values = drag.values.with(drag.barIndex, clampToUnit(value));
				context.previewCustomElement(drag.elementId, {
					data: { values: drag.values },
				});
				refreshUI();
			},
			onPointerUp() {
				const finished = drag;
				cancelDrag();
				if (!finished) return;
				context.transact((commands) => {
					commands.updateCustomElement(finished.elementId, {
						data: { values: finished.values },
					});
				});
				refreshUI();
			},
			onCancel: cancelDrag,
			getCursor: () => (drag ? "ns-resize" : "default"),
			dispose() {
				cancelDrag();
				context.uiSetOverlay(OVERLAY_KEY, null);
			},
		};
	},
});

/**
 * A bar chart to try custom elements with. Register it with
 * `Paplico.registerCustomElement`, add one with `addCustomElement`, and double
 * click it to change its bars on the canvas.
 */
export const barChartElement = defineCustomElement<BarChartData>({
	type: BAR_CHART_TYPE,
	parseData: parseBarChartData,
	tool: BarChartTool,
	setup() {
		const drawn = new Map<string, ResolvedExternalSource>();

		return {
			resolve(request) {
				const { width, height } = getPictureSize(request);
				const revision = JSON.stringify([request.data, width, height]);
				const previous = drawn.get(request.element.id);
				if (previous?.revision === revision) return previous;

				const source = new OffscreenCanvas(width, height);
				drawBars(source, request.data);
				const next = {
					key: request.element.id,
					revision,
					width,
					height,
					source,
				};
				drawn.set(request.element.id, next);
				return next;
			},
			releaseElement(elementId) {
				drawn.delete(elementId);
			},
			destroy() {
				drawn.clear();
			},
		};
	},
});

function parseBarChartData(data: unknown): BarChartData | null {
	const { values, color } = (data ?? {}) as Partial<BarChartData>;
	if (!Array.isArray(values) || values.length === 0) return null;
	if (!values.every((value) => Number.isFinite(value))) return null;
	return {
		values: values.map(clampToUnit),
		color: typeof color === "string" ? color : "#3b82f6",
	};
}

function clampToUnit(value: number): number {
	return Math.min(1, Math.max(0, value));
}

function getPictureSize({
	element,
	rasterScale,
}: CustomElementContext<BarChartData>) {
	const scale = Math.min(
		rasterScale,
		MAX_PICTURE_SIZE_PX / Math.max(element.width, element.height),
	);
	return {
		width: Math.max(1, Math.round(element.width * scale)),
		height: Math.max(1, Math.round(element.height * scale)),
	};
}

function drawBars(canvas: OffscreenCanvas, { values, color }: BarChartData) {
	const context = canvas.getContext("2d");
	if (!context) return;
	const step = canvas.width / values.length;
	context.fillStyle = color;
	for (const [index, value] of values.entries()) {
		const barHeight = canvas.height * value;
		context.fillRect(
			step * (index + 0.1),
			canvas.height - barHeight,
			step * 0.8,
			barHeight,
		);
	}
}
