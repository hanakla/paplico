import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { expect, fireEvent, spyOn, within } from "storybook/test";
import { Input } from "../Input";

const sizes = ["xs", "sm", "md", "lg"] as const;

const meta = {
	title: "Components/Input",
	component: Input,
	args: {
		placeholder: "Type here...",
		$size: "md",
		disabled: false,
	},
	argTypes: {
		$size: {
			control: "inline-radio",
			options: ["xs", "sm", "md", "lg"],
		},
		unit: {
			control: "text",
		},
	},
} satisfies Meta<typeof Input>;

export default meta;

type Story = StoryObj<typeof meta>;

export const Playground: Story = {
	args: {
		unit: "",
	},

	render: () => (
		<div className="grid gap-3 md:grid-cols-2">
			{sizes.map((size) => (
				<div
					key={size}
					className="space-y-2 rounded-md border border-border p-3"
				>
					<p className="text-xs text-muted-foreground">{size}</p>
					<Input $size={size} placeholder={`${size} size`} />
					<Input $size={size} placeholder="0" unit="px" />
					<Input $size={size} placeholder="disabled" disabled />
				</div>
			))}
		</div>
	),
};

export const NumberSelectsAllOnFocus: Story = {
	parameters: { noThemeDecorator: true },
	render: () => (
		<div className="grid gap-3">
			<Input $size="xs" type="number" defaultValue="1200" aria-label="width" />
			<Input $size="xs" defaultValue="Main" aria-label="name" />
		</div>
	),
	// React listens for focusin, and focus() fires nothing while the page is in the background.
	play: async ({ canvasElement, step }) => {
		const canvas = within(canvasElement);

		await step("A number selects its whole value on focus", async () => {
			const width = canvas.getByLabelText<HTMLInputElement>("width");
			// Stub native select() so it does not focus the unfocused input and fire a second focusin.
			const select = spyOn(width, "select").mockImplementation(() => {});
			await fireEvent.focusIn(width);
			await expect(select).toHaveBeenCalledTimes(1);
		});

		await step("A text field keeps its caret on focus", async () => {
			const name = canvas.getByLabelText<HTMLInputElement>("name");
			const select = spyOn(name, "select");
			await fireEvent.focusIn(name);
			await expect(select).not.toHaveBeenCalled();
		});
	},
};
