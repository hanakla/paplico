import { defineFilter, p } from "@paplico/core/filters";
import { fireEvent, render } from "@testing-library/react";
import { SchemaFilterControls } from "./SchemaFilterControls";

describe("SchemaFilterControls", () => {
	const definition = defineFilter({
		abi: 1,
		id: "test:schema",
		params: {
			cellSize: p.number({ default: 12, slider: [2, 128] }),
			invert: p.boolean({ default: false }),
			lineShape: p.choice({ options: ["round-dot", "line"], default: "line" }),
			tint: p.color({ default: { type: "rgb", r: 0, g: 0, b: 0, a: 1 } }),
			stops: p.custom<number[]>({ createDefault: () => [] }),
		},
	});

	it("should show a control for every field except structured ones", () => {
		const view = render(
			<SchemaFilterControls
				definition={definition}
				params={{}}
				onUpdate={vi.fn()}
			/>,
		);

		for (const label of ["Cell size", "Invert", "Line shape", "Tint"]) {
			expect(view.getByText(label)).toBeTruthy();
		}
		expect(view.queryByText("Stops")).toBeNull();
		expect(view.getAllByRole("slider")).toHaveLength(1);
	});

	it("should show what a choice that the document lacks is drawn as", () => {
		const view = render(
			<SchemaFilterControls
				definition={defineFilter({
					abi: 1,
					id: "test:missing",
					params: {
						shape: p.choice({
							options: ["dot", "line"],
							default: "line",
							missing: "dot",
						}),
					},
				})}
				params={{}}
				onUpdate={vi.fn()}
			/>,
		);

		expect(view.getByText("Dot")).toBeTruthy();
	});

	it("should report the changed field alone", () => {
		const handleUpdate = vi.fn();
		const view = render(
			<SchemaFilterControls
				definition={definition}
				params={{ invert: false }}
				onUpdate={handleUpdate}
			/>,
		);

		fireEvent.click(view.getByRole("checkbox"));

		expect(handleUpdate.mock.lastCall).toEqual([{ invert: true }]);
	});
});
