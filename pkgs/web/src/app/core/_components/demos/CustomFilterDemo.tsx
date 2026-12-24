"use client";

import type { Paplico } from "@paplico/core";
import { createDefaultParams } from "@paplico/core/filters";
import { type Filter, isLayer } from "@paplico/core/schema";
import { useEffect, useState } from "react";
import { LiveCanvas } from "../LiveCanvas";
import { seedSvg } from "./demoSetup";
import { FILTER_SCENE } from "./scenes";
import { stripesFilter } from "./stripesFilter";

const CONTROLS = [
	{ name: "width", label: "Width", field: stripesFilter.params.width },
	{ name: "angle", label: "Angle", field: stripesFilter.params.angle },
] as const;

/** Every element of a seeded scene carries the filter that the guide writes. */
// lint-unused-ignore
export function CustomFilterDemo() {
	const [paplico, setPaplico] = useState<Paplico | null>(null);
	const [params, setParams] = useState(() =>
		createDefaultParams(stripesFilter.params),
	);

	useEffect(() => {
		if (paplico) applyStripes(paplico, params);
	}, [paplico, params]);

	const handleReady = async (p: Paplico) => {
		await p.registerFilter(stripesFilter);
		await seedSvg(p, FILTER_SCENE);
		setPaplico(p);
	};

	return (
		<div className="aero-window my-6">
			<div className="flex flex-wrap gap-x-6 gap-y-2 border-b border-white/70 bg-white/40 px-3 py-2">
				{CONTROLS.map(({ name, label, field }) => (
					<label
						key={name}
						className="flex items-center gap-2 text-xs font-semibold text-sky-950/70"
					>
						{label}
						<input
							type="range"
							min={field.slider[0]}
							max={field.slider[1]}
							value={params[name]}
							onChange={(event) =>
								setParams({ ...params, [name]: event.target.valueAsNumber })
							}
						/>
					</label>
				))}
			</div>
			<LiveCanvas className="h-[300px]" onReady={handleReady} />
		</div>
	);
}

/** Put the filter with `params` on every element of the current layer. */
function applyStripes(
	paplico: Paplico,
	params: ReturnType<typeof createDefaultParams<typeof stripesFilter.params>>,
) {
	const { document, currentLayerId } = paplico.uiState;
	const layer = currentLayerId
		? document.layerNodes[currentLayerId]
		: undefined;
	if (!layer || !isLayer(layer)) return;

	paplico.commands.transact((commands) => {
		for (const id of layer.elementIds) {
			const stripes: Filter = {
				uid: `stripes:${id}`,
				processor: stripesFilter.id,
				opacity: 1,
				blendMode: "normal",
				paramData: { version: "1", params },
			};
			const others = (document.objects[id]?.filters ?? []).filter(
				({ uid }) => uid !== stripes.uid,
			);
			commands.updateElement(layer.id, id, { filters: [...others, stripes] });
		}
	});
	paplico.getYjsProvider().clearUndoHistory();
}
