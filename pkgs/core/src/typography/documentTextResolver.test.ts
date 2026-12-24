import { describe, expect, it } from "vitest";
import type { TextElement } from "../schema";
import { flatLayerList } from "../testUtils/mockElements";
import { createTestTextElement } from "../testUtils/typographyFixtures";
import { buildDocumentTextResolver } from "./documentTextResolver";

describe("buildDocumentTextResolver", () => {
	describe("findFlowSource", () => {
		it("should return the text that flows into the given one", () => {
			const head = flowingInto("head", "tail");
			const tail = createTestTextElement("", { id: "tail" });
			const resolver = resolverOf([head, tail]);

			expect(resolver.findFlowSource("tail")).toBe(head);
			expect(resolver.findFlowSource("head")).toBeNull();
		});

		it("should pick the smallest id when several texts flow into one", () => {
			const later = flowingInto("b", "tail");
			const smallest = flowingInto("a", "tail");
			const tail = createTestTextElement("", { id: "tail" });

			expect(resolverOf([later, smallest, tail]).findFlowSource("tail")).toBe(
				smallest,
			);
		});
	});
});

function flowingInto(id: string, nextTextElementId: string): TextElement {
	return {
		...createTestTextElement("Hi", { id }),
		flow: { nextTextElementId },
	};
}

function resolverOf(texts: TextElement[]) {
	return buildDocumentTextResolver({
		id: "doc",
		objects: Object.fromEntries(texts.map((text) => [text.id, text])),
		...flatLayerList([]),
		viewport: { x: 0, y: 0, zoom: 1, rotation: 0 },
		resources: {},
		artboards: [],
		brushPresets: [],
		units: "px",
	});
}
