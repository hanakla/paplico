import type { AnyFilterDefinition } from "@paplico/core/filters";
import type { Color } from "@paplico/core/schema";
import { memo } from "react";
import { Checkbox } from "@/components/Checkbox";
import { FakeInput } from "@/components/FakeInput";
import { Slider } from "@/components/Slider";
import { useEventCallback } from "@/utils/hooks";
import { FilterColorSwatch } from "./FilterColorSwatch";
import { SelectRow } from "./SelectRow";

type ParamField = AnyFilterDefinition["params"][string];
type UpdateParams = (params: Record<string, unknown>) => void;

/** For a number that is not whole. */
const SLIDER_STEPS = 200;

/**
 * Controls made from the parameter schema, for a filter without controls of its
 * own. Structured fields have no control, because only the filter knows them.
 */
export const SchemaFilterControls = memo(function SchemaFilterControls({
	definition,
	params,
	onUpdate,
}: {
	definition: AnyFilterDefinition;
	params: Record<string, unknown>;
	onUpdate: UpdateParams;
}) {
	return (
		<div className="space-y-2">
			{Object.entries(definition.params).map(([name, field]) => (
				<ParamControl
					key={name}
					name={name}
					field={field.kind === "optional" ? field.field : field}
					value={params[name]}
					onUpdate={onUpdate}
				/>
			))}
		</div>
	);
});

const ParamControl = memo(function ParamControl({
	name,
	field,
	value,
	onUpdate,
}: {
	name: string;
	field: Exclude<ParamField, { kind: "optional" }>;
	value: unknown;
	onUpdate: UpdateParams;
}) {
	const label = toLabel(name);
	const handleChange = useEventCallback((next: unknown) => {
		onUpdate({ [name]: next });
	});

	switch (field.kind) {
		case "number":
			return (
				<NumberControl
					label={label}
					field={field}
					value={
						Number.isFinite(value)
							? (value as number)
							: (field.missing ?? field.default)
					}
					onChange={handleChange}
				/>
			);
		case "color":
			return (
				<FilterColorSwatch
					label={label}
					color={(value as Color | undefined) ?? field.default}
					onColorChange={handleChange}
				/>
			);
		case "boolean":
			return (
				// biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component
				<label className="flex items-center gap-2 text-muted-foreground type-label cursor-pointer">
					<Checkbox
						checked={(value as boolean | undefined) ?? field.default}
						onCheckedChange={handleChange}
					/>
					{label}
				</label>
			);
		case "choice":
			return (
				<SelectRow
					label={label}
					items={field.options.map((option) => ({
						label: toLabel(option),
						value: option,
					}))}
					value={
						(value as string | undefined) ?? field.missing ?? field.default
					}
					onValueChange={handleChange}
				/>
			);
		case "custom":
			return null;
	}
});

function NumberControl({
	label,
	field,
	value,
	onChange,
}: {
	label: string;
	field: Extract<ParamField, { kind: "number" }>;
	value: number;
	onChange: (value: number) => void;
}) {
	const handleInputChange = useEventCallback((text: string | undefined) => {
		const parsed = Number.parseFloat(text ?? "");
		if (!Number.isNaN(parsed)) onChange(parsed);
	});
	const [min, max] = field.slider ?? [];

	return (
		<div className="text-muted-foreground type-label">
			<div className="flex items-center justify-between">
				<span>{label}</span>
				<FakeInput
					type="number"
					min={field.min}
					max={field.max}
					step={field.integer ? 1 : 0.1}
					$behaviour="click"
					$side="end"
					$size="xs"
					value={String(Number(value.toFixed(3)))}
					onChange={handleInputChange}
				/>
			</div>
			{min !== undefined && max !== undefined && (
				<Slider
					min={min}
					max={max}
					step={field.integer ? 1 : (max - min) / SLIDER_STEPS}
					value={value}
					onValueChange={onChange}
				/>
			)}
		</div>
	);
}

/** "cellSize" and "cell-size" read "Cell size". */
function toLabel(name: string): string {
	const words = name
		.replaceAll(/([a-z\d])([A-Z])/g, "$1 $2")
		.replaceAll(/[-_]/g, " ")
		.toLowerCase();
	return words.charAt(0).toUpperCase() + words.slice(1);
}
