import { defineCustomElement } from "./defineCustomElement";

describe("defineCustomElement", () => {
	it("should refuse a type that could be the name of an engine tool", () => {
		expect(() =>
			defineCustomElement({
				// A host in plain JavaScript can pass any string.
				type: "chart" as "example/chart",
				parseData: () => null,
				setup: () => ({ resolve: () => null }),
			}),
		).toThrow(TypeError);
	});
});
