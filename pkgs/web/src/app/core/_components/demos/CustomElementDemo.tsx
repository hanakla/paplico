"use client";

import type { Paplico } from "@paplico/core";
import { barChartElement } from "@paplico/core/custom-element/samples";
import { LiveCanvas } from "../LiveCanvas";

/** The sample bar chart, opened in its tool so that its handles show. */
// lint-unused-ignore
export function CustomElementDemo() {
	return (
		<div className="aero-window my-6">
			<LiveCanvas
				className="h-[300px]"
				hint="Drag the handle at the top of a bar"
				onReady={showBarChart}
			/>
		</div>
	);
}

function showBarChart(paplico: Paplico) {
	paplico.registerCustomElement(barChartElement);
	const chart = paplico.commands.addCustomElement({
		customType: barChartElement.type,
		x: 0,
		y: 0,
		width: 360,
		height: 220,
		data: { values: [0.35, 0.8, 0.55, 0.95, 0.2], color: "#0284c7" },
	});
	if (!chart) return;

	// Keep a visitor's undo from erasing the chart itself.
	paplico.getYjsProvider().clearUndoHistory();
	paplico.commands.updateUndoRedoState();
	paplico.getPrimaryTarget()?.setViewport({ x: 0, y: 0, zoom: 1 });
	paplico.selection.selectElement(chart.id);
	paplico.tools.setCurrentTool(barChartElement.type);
}
