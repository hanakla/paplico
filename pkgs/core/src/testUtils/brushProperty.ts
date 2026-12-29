import {
	bakeBrushProperties,
	createBrushInputs,
	evalBrushProperty,
} from "../brush/evaluateProperties";
import type {
	BrushInputId,
	BrushPropertyConfig,
	BrushPropertyId,
} from "../schema";

/** The value a stroke gets from one property's config under the given inputs. */
export function evalPropertyConfig(
	id: BrushPropertyId,
	config: BrushPropertyConfig | undefined,
	inputs: Partial<Record<BrushInputId, number>>,
): number {
	const baked = bakeBrushProperties({
		version: 2,
		engine: "dab",
		strokeOpacity: 1,
		paintMode: "buildup",
		properties: config ? { [id]: config } : {},
		randomSeed: 0,
	});
	return evalBrushProperty(baked, id, { ...createBrushInputs(), ...inputs });
}
