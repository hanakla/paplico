import type { CustomElement } from "../schema";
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

describe("CustomElement.data", () => {
	it("should take only values that JSON can hold", () => {
		type Data = CustomElement["data"];
		expectTypeOf<{ values: number[]; label?: string }>().toExtend<Data>();
		expectTypeOf<{ bytes: Uint8Array }>().not.toExtend<Data>();
		expectTypeOf<{ buffer: ArrayBuffer }>().not.toExtend<Data>();
		expectTypeOf<{ createdAt: Date }>().not.toExtend<Data>();
		expectTypeOf<{ byId: Map<string, number> }>().not.toExtend<Data>();
	});
});
