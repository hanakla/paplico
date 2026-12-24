import type { Filter } from "../../../schema";
import type {
	Filter2DHandler,
	Filter2DPassBindings,
} from "../../canvas/02_primitives/FilterRenderer";
import { createFilterHandler } from "../shared/defineFilter";
import type { SvgCompositeParams } from "../svg/SvgCompositeFilter/SvgCompositeFilter";
import { type ClipToShapeFilter, clipToShapeFilter } from "./ClipToShapeFilter";

describe("clipToShapeFilter", () => {
	it("should ask the renderer to keep the chain input alive", () => {
		const handler = createFilterHandler(clipToShapeFilter);
		expect(
			handler.getRenderConfigure(clipToShape(false)).needsSourceGraphic,
		).toBe(true);
	});

	it("should clip the previous result to SourceAlpha", () => {
		const { bindings, composited } = recordComposite();

		createFilterHandler(clipToShapeFilter).postProcess?.(
			bindings,
			clipToShape(false),
		);

		const [passed, { paramData }] = composited.mock.calls[0];
		expect(passed.sourceTexture).toBe(bindings.sourceTexture);
		expect(passed.targetTexture).toBe(bindings.targetTexture);
		expect(paramData.params).toMatchObject({
			in: "previous",
			in2: "SourceAlpha",
			operator: "in",
		} satisfies Partial<SvgCompositeParams>);
	});

	it("should keep the outside of the shape when inverted", () => {
		const { bindings, composited } = recordComposite();

		createFilterHandler(clipToShapeFilter).postProcess?.(
			bindings,
			clipToShape(true),
		);

		expect(composited.mock.calls[0][1].paramData.params).toMatchObject({
			operator: "out",
		} satisfies Partial<SvgCompositeParams>);
	});
});

/** Bindings whose registry holds only a composite that records its calls. */
function recordComposite() {
	const composited =
		vi.fn<(bindings: Filter2DPassBindings, filter: Filter) => void>();
	const bindings = {
		sourceTexture: {},
		targetTexture: {},
		filterRegistry: {
			getHandler: (processor: string) =>
				processor === "svg:composite"
					? ({ postProcess: composited } as unknown as Filter2DHandler)
					: undefined,
		},
	} as unknown as Filter2DPassBindings;
	return { bindings, composited };
}

function clipToShape(invert: boolean): ClipToShapeFilter {
	return {
		uid: "clip",
		processor: "clip-to-shape",
		opacity: 1,
		blendMode: "normal",
		paramData: { version: "1", params: { invert } },
	};
}
