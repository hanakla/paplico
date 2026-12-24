import { describe, expectTypeOf, it } from "vitest";
import type {
	Filter2DHandler,
	Filter2DPassBindings,
	FilterUnderlayPassBindings,
} from "../02_primitives/FilterRenderer";
import type {
	FilterHandler,
	FilterProcessorContext,
	UnderlayProcessorContext,
} from "./FilterRenderer";

/** True only for types whose fields match in type, optionality, and
 *  `readonly`. Plain assignability hides a missing optional field. */
type Exact<A, B> =
	(<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2
		? true
		: false;

describe("2D filter handler contract", () => {
	it("should bind every field that the registered handlers read", () => {
		expectTypeOf<
			Exact<Omit<FilterProcessorContext, "geometry">, Filter2DPassBindings>
		>().toEqualTypeOf<true>();
	});

	it("should bind an underlay the same way", () => {
		expectTypeOf<FilterUnderlayPassBindings>().toExtend<UnderlayProcessorContext>();
		expectTypeOf<UnderlayProcessorContext>().toExtend<FilterUnderlayPassBindings>();
		expectTypeOf<keyof FilterUnderlayPassBindings>().toEqualTypeOf<
			keyof UnderlayProcessorContext
		>();
	});

	it("should accept the registered handlers as they are", () => {
		expectTypeOf<FilterHandler>().toExtend<Filter2DHandler>();
	});
});
