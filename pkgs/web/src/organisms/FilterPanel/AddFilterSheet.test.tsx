import { fireEvent, render } from "@testing-library/react";
import { AddFilterSheet } from "./AddFilterSheet";

describe("AddFilterSheet", () => {
	it("should add a top-level filter when no Paplico instance is provided", () => {
		const onAdd = vi.fn();
		const { getByRole, getAllByRole } = render(
			<AddFilterSheet isSubFilter={false} onAdd={onAdd} />,
		);

		fireEvent.change(getByRole("textbox"), { target: { value: "blur" } });
		const blurRow = getAllByRole("button").find(
			(button) => button.textContent?.startsWith("Blur") ?? false,
		);
		expect(blurRow).toBeDefined();

		fireEvent.click(blurRow!);
		expect(onAdd.mock.calls[0]).toEqual(["blur", false]);
	});
});
