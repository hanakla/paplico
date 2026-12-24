import { describe, expect, it } from "vitest";
import type { AnyArtObject } from "../schema";
import { expandRenderFilter } from "./helpers";

describe("expandRenderFilter", () => {
	// Synthetic fixtures: expandRenderFilter only reads type, childIds / sources
	// / objectIds+spineSourceId (via getContainerChildIds), mask.elementIds,
	// clipPathId and axisBinding — so a minimal cast object is enough.
	const el = (o: { id: string; type: string } & Record<string, unknown>) =>
		o as unknown as AnyArtObject;
	const mapOf = (...els: AnyArtObject[]) =>
		new Map(els.map((e) => [e.id, e] as const));

	it("includes group children recursively and the group's clip path, excluding siblings", () => {
		const map = mapOf(
			el({
				id: "G",
				type: "group",
				childIds: ["C1", "G2"],
				clipPathId: "CLIP",
			}),
			el({ id: "C1", type: "path" }),
			el({ id: "G2", type: "group", childIds: ["C2"] }),
			el({ id: "C2", type: "path" }),
			el({ id: "CLIP", type: "path" }),
			el({ id: "S", type: "group", childIds: ["S1"] }),
			el({ id: "S1", type: "path" }),
		);
		expect([...expandRenderFilter(new Set(["G"]), map)].sort()).toEqual([
			"C1",
			"C2",
			"CLIP",
			"G",
			"G2",
		]);
	});

	it("includes object-mask sources recursively", () => {
		const map = mapOf(
			el({ id: "M", type: "path", mask: { elementIds: ["MSRC"] } }),
			el({
				id: "MSRC",
				type: "group",
				childIds: ["MSRC_C"],
				mask: { elementIds: ["MSRC2"] },
			}),
			el({ id: "MSRC_C", type: "path" }),
			el({ id: "MSRC2", type: "path" }),
		);
		expect([...expandRenderFilter(new Set(["M"]), map)].sort()).toEqual([
			"M",
			"MSRC",
			"MSRC2",
			"MSRC_C",
		]);
	});

	it("includes a text's axis-bound path and clip path", () => {
		const map = mapOf(
			el({
				id: "T",
				type: "text",
				axisBinding: { pathObjectId: "AXIS" },
				clipPathId: "TCLIP",
			}),
			el({ id: "AXIS", type: "path" }),
			el({ id: "TCLIP", type: "path" }),
		);
		expect([...expandRenderFilter(new Set(["T"]), map)].sort()).toEqual([
			"AXIS",
			"T",
			"TCLIP",
		]);
	});

	it("includes compound-path sources and blend objectIds + spine", () => {
		const map = mapOf(
			el({
				id: "CP",
				type: "compound-path",
				sources: [{ id: "P1" }, { id: "P2" }],
			}),
			el({ id: "P1", type: "path" }),
			el({ id: "P2", type: "path" }),
			el({
				id: "B",
				type: "blend",
				objectIds: ["B1", "B2"],
				spineSourceId: "SP",
			}),
			el({ id: "B1", type: "path" }),
			el({ id: "B2", type: "path" }),
			el({ id: "SP", type: "path" }),
		);
		expect([...expandRenderFilter(new Set(["CP"]), map)].sort()).toEqual([
			"CP",
			"P1",
			"P2",
		]);
		expect([...expandRenderFilter(new Set(["B"]), map)].sort()).toEqual([
			"B",
			"B1",
			"B2",
			"SP",
		]);
	});

	it("skips dangling references without throwing", () => {
		const map = mapOf(
			el({ id: "G", type: "group", childIds: ["MISSING"], clipPathId: "GONE" }),
		);
		expect([...expandRenderFilter(new Set(["G"]), map)]).toEqual(["G"]);
	});
});
