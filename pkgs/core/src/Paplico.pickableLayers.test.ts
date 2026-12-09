import { describe, expect, it } from "vitest";
import { createDefaultLayer } from "./document/factory";
import { filterPickableLayersTopmostFirst } from "./Paplico";
import type { Layer } from "./schema";
import { flatLayerList } from "./testUtils/mockElements";

describe("filterPickableLayersTopmostFirst", () => {
	it("should return every visible, unlocked layer topmost first when no layer is singled out", () => {
		const layers = [
			createLayer("bottom"),
			createLayer("hidden", { visible: false }),
			createLayer("locked", { locked: true }),
			createLayer("top"),
		];

		const picked = filterPickableLayersTopmostFirst(
			flatLayerList(layers),
			null,
		);

		expect(picked.map((layer) => layer.id)).toEqual(["top", "bottom"]);
	});

	it("should return only the singled-out layer", () => {
		const layers = [
			createLayer("bottom"),
			createLayer("current"),
			createLayer("top"),
		];

		const picked = filterPickableLayersTopmostFirst(
			flatLayerList(layers),
			"current",
		);

		expect(picked.map((layer) => layer.id)).toEqual(["current"]);
	});

	it("should return nothing when the singled-out layer is locked", () => {
		const layers = [
			createLayer("bottom"),
			createLayer("current", { locked: true }),
		];

		const picked = filterPickableLayersTopmostFirst(
			flatLayerList(layers),
			"current",
		);

		expect(picked).toEqual([]);
	});
});

function createLayer(id: string, overrides: Partial<Layer> = {}): Layer {
	return { ...createDefaultLayer(id, id), ...overrides };
}
