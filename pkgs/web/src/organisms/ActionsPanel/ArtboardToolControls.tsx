import {
	formatLength,
	type LengthUnit,
	unitToWorld,
} from "@paplico/core/document";
import {
	BLEED_SIDES,
	type BleedMargins,
	resolveArtboardBleed,
} from "@paplico/core/schema";
import { memo, useEffect, useId, useState } from "react";
import { useSnapshot } from "valtio";
import { Checkbox } from "@/components/Checkbox";
import { Input } from "@/components/Input";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { Section } from "./TransformControls";

type DimensionField = "width" | "height" | "x" | "y";
type BleedSide = keyof BleedMargins;

/** Bleed inputs in reading order of the two-column grid they fill. */
const BLEED_SIDE_ORDER = ["top", "bottom", "left", "right"] as const;

const BLEED_SIDE_LABEL_KEYS = {
	top: "common.bleedTop",
	right: "common.bleedRight",
	bottom: "common.bleedBottom",
	left: "common.bleedLeft",
} as const;

const MIN_ARTBOARD_SIZE = 10;

/**
 * Name and geometry editor for the artboard selected by the artboard tool.
 * X / Y are the artboard's centre, with Y growing downward.
 */
export const ArtboardToolControls = memo(function ArtboardToolControls() {
	const t = useTranslation();
	const { commands, uiState: store } = usePaplico();
	const snap = useSnapshot(store);
	const selectedArtboard = snap.document.artboards.find(
		(a) => a.id === snap.selectedArtboardId,
	);
	const units = snap.document.units;
	const bleed = selectedArtboard
		? resolveArtboardBleed(selectedArtboard, snap.document.bleed)
		: null;
	const hasOwnBleed = selectedArtboard?.bleed != null;

	const [localValues, setLocalValues] = useState({
		name: "",
		width: "",
		height: "",
		x: "",
		y: "",
		bleed: formatBleed(null, units),
	});

	useEffect(() => {
		if (!selectedArtboard) return;
		setLocalValues({
			name: selectedArtboard.name,
			width: formatLength(selectedArtboard.width, units),
			height: formatLength(selectedArtboard.height, units),
			x: formatLength(selectedArtboard.x, units),
			y: formatLength(displaySign("y") * selectedArtboard.y, units),
			bleed: formatBleed(bleed, units),
		});
	}, [selectedArtboard, units, bleed]);

	const handleNameChange = useEventCallback((value: string) => {
		setLocalValues((prev) => ({ ...prev, name: value }));
	});

	const handleNameBlur = useEventCallback(() => {
		if (!snap.selectedArtboardId || !localValues.name.trim()) return;
		commands.updateArtboard(snap.selectedArtboardId, {
			name: localValues.name,
		});
	});

	const handleDimensionChange = useEventCallback(
		(field: DimensionField, value: string) => {
			setLocalValues((prev) => ({ ...prev, [field]: value }));
		},
	);

	const handleDimensionBlur = useEventCallback((field: DimensionField) => {
		if (!snap.selectedArtboardId || !selectedArtboard) return;

		const parsed = Number.parseFloat(localValues[field]);
		if (Number.isNaN(parsed)) {
			setLocalValues((prev) => ({
				...prev,
				[field]: formatLength(
					displaySign(field) * selectedArtboard[field],
					units,
				),
			}));
			return;
		}

		const isSize = field === "width" || field === "height";
		const displayed = Math.max(
			unitToWorld(parsed, units),
			isSize ? MIN_ARTBOARD_SIZE : Number.NEGATIVE_INFINITY,
		);
		setLocalValues((prev) => ({
			...prev,
			[field]: formatLength(displayed, units),
		}));
		commands.updateArtboard(snap.selectedArtboardId, {
			[field]: displaySign(field) * displayed,
		});
	});

	const handleOwnBleedChange = useEventCallback((checked: boolean) => {
		if (!snap.selectedArtboardId || !bleed) return;
		commands.updateArtboard(snap.selectedArtboardId, {
			bleed: checked ? { ...bleed } : undefined,
		});
	});

	const handleBleedChange = useEventCallback(
		(side: BleedSide, value: string) => {
			setLocalValues((prev) => ({
				...prev,
				bleed: { ...prev.bleed, [side]: value },
			}));
		},
	);

	const handleBleedBlur = useEventCallback((side: BleedSide) => {
		if (!snap.selectedArtboardId || !bleed) return;

		const parsed = Number.parseFloat(localValues.bleed[side]);
		const next = Number.isNaN(parsed)
			? bleed[side]
			: Math.max(unitToWorld(parsed, units), 0);
		setLocalValues((prev) => ({
			...prev,
			bleed: { ...prev.bleed, [side]: formatLength(next, units) },
		}));
		if (next === bleed[side]) return;
		commands.updateArtboard(snap.selectedArtboardId, {
			bleed: { ...bleed, [side]: next },
		});
	});

	const handleKeyDown = useEventCallback(
		(e: React.KeyboardEvent<HTMLInputElement>) => {
			if (e.key === "Enter") e.currentTarget.blur();
		},
	);

	const inputId = useId();

	if (!selectedArtboard) {
		return (
			<p className="w-full type-label text-muted-foreground text-center leading-tight">
				{t("actionsPanel.artboardSelectOrCreate")}
			</p>
		);
	}

	return (
		<div className="flex flex-col gap-3 w-full">
			<Input
				$size="xs"
				value={localValues.name}
				onChange={(e) => handleNameChange(e.target.value)}
				onBlur={handleNameBlur}
				onKeyDown={handleKeyDown}
			/>

			{(
				[
					[t("actionsPanel.transformPosition"), ["x", "y"]],
					[t("actionsPanel.transformDimensions"), ["width", "height"]],
				] as const
			).map(([title, fields]) => (
				<Section key={title} title={title} unit={units}>
					{fields.map((field) => (
						<div key={field} className="flex items-center gap-1">
							<label
								htmlFor={`${inputId}-${field}`}
								className="type-label text-muted-foreground w-3 uppercase"
							>
								{field[0]}
							</label>
							<Input
								id={`${inputId}-${field}`}
								type="number"
								$size="xs"
								value={localValues[field]}
								onChange={(e) => handleDimensionChange(field, e.target.value)}
								onBlur={() => handleDimensionBlur(field)}
								onKeyDown={handleKeyDown}
								className="font-mono tabular-nums"
							/>
						</div>
					))}
				</Section>
			))}

			<Section title={t("actionsPanel.artboardBleed")} unit={units}>
				<span className="col-span-2 flex items-center gap-1.5 text-muted-foreground type-label">
					<Checkbox
						id={`${inputId}-own-bleed`}
						checked={hasOwnBleed}
						onCheckedChange={(v) => handleOwnBleedChange(!!v)}
					/>
					<label htmlFor={`${inputId}-own-bleed`} className="cursor-pointer">
						{t("actionsPanel.artboardOwnBleed")}
					</label>
				</span>
				{BLEED_SIDE_ORDER.map((side) => (
					<div key={side} className="flex items-center gap-1">
						<label
							htmlFor={`${inputId}-bleed-${side}`}
							className="type-label text-muted-foreground w-3"
						>
							{t(BLEED_SIDE_LABEL_KEYS[side])}
						</label>
						<Input
							id={`${inputId}-bleed-${side}`}
							type="number"
							$size="xs"
							min={0}
							value={localValues.bleed[side]}
							onChange={(e) => handleBleedChange(side, e.target.value)}
							onBlur={() => handleBleedBlur(side)}
							onKeyDown={handleKeyDown}
							disabled={!hasOwnBleed}
							className="font-mono tabular-nums"
						/>
					</div>
				))}
			</Section>
		</div>
	);
});

/** The sign a field's world value takes on display: world Y grows upward. */
function displaySign(field: DimensionField): 1 | -1 {
	return field === "y" ? -1 : 1;
}

/** Each side of a bleed as the text its input shows; empty while there is none to show. */
function formatBleed(
	bleed: BleedMargins | null,
	units: LengthUnit,
): Record<BleedSide, string> {
	return Object.fromEntries(
		BLEED_SIDES.map((side) => [
			side,
			bleed ? formatLength(bleed[side], units) : "",
		]),
	) as Record<BleedSide, string>;
}
