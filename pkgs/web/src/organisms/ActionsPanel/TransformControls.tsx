import {
	type LengthUnit,
	unitToWorld,
	worldToUnit,
} from "@paplico/core/document";
import type { ElementTransform, ImageObject } from "@paplico/core/schema";
import {
	FlipHorizontal2,
	FlipVertical2,
	Italic,
	type LucideIcon,
	RotateCw,
	SquareRoundCorner,
} from "lucide-react";
import { memo } from "react";
import { useSnapshot } from "valtio";
import { FakeInput } from "@/components/FakeInput";
import { IconButton } from "@/components/IconButton";
import { Tooltip } from "@/components/Tooltip";
import {
	usePaplicoCommands,
	usePaplicoSelection,
	usePaplicoStore,
} from "@/contexts/PaplicoContext";
import { useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { MIXED, resolveValue } from "./utils";

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
/** Shear input clamp: tan() blows up approaching ±90°. */
const MAX_SKEW_DEG = 89;
/** How far one scrub step moves a length, in the document's unit. */
const LENGTH_SCRUB_STEP: Record<LengthUnit, number> = {
	px: 1,
	pt: 1,
	mm: 1,
	cm: 0.1,
	in: 0.1,
};

/**
 * Numeric transform editing in the ActionsPanel: position / size of the box
 * around the whole selection, rotation / skew of the selected element(s), plus
 * horizontal / vertical flips of the whole selection around its bounds center.
 * Position is the box's top-left corner with Y growing downward, and lengths
 * are in the document's unit. Size is the sides of the frame the selection is
 * handled through, so one tilted element is sized along its own axes. Paired
 * values share one row. Rotation and skew show the first selected element's
 * transform; edits patch the field on every selected element, each turning
 * around the centre of its own bounds. Scrub the numbers to adjust; hold Ctrl
 * for fine steps.
 */
export const TransformControls = memo(function TransformControls() {
	const t = useTranslation();
	const commands = usePaplicoCommands();
	const selection = usePaplicoSelection();
	const store = usePaplicoStore();
	const snap = useSnapshot(store);

	const selected = snap.selectedElementIds
		.map((id) => snap.document.objects[id])
		.filter((el) => el !== undefined);
	const first = selected[0];

	const updateTransform = (field: keyof ElementTransform, value: number) => {
		commands.updateElementTransforms(
			store.selectedElementIds.flatMap((elementId) => {
				const element = store.document.objects[elementId];
				if (!element) return [];
				return [
					{ elementId, transform: { ...element.transform, [field]: value } },
				];
			}),
		);
	};

	// A scrub or a held arrow key writes many times into the open undo step.
	// Closing it when an edit starts and ends keeps that step apart from the
	// edits before and after.
	const closeUndoStep = useEventCallback(() => {
		commands.stopUndoCapture();
	});
	const handleKeyDownCapture = useEventCallback((e: React.KeyboardEvent) => {
		if (!e.repeat) closeUndoStep();
	});

	const flipSelection = (flip: { x: boolean; y: boolean }) => {
		commands.flipElements(store.selectedElementIds, flip);
	};

	const handleXChange = useEventCallback((value: number) => {
		commands.moveElementsWorldBoxTo(store.selectedElementIds, {
			minX: unitToWorld(value, store.document.units),
		});
	});
	const handleYChange = useEventCallback((value: number) => {
		commands.moveElementsWorldBoxTo(store.selectedElementIds, {
			maxY: -unitToWorld(value, store.document.units),
		});
	});
	const handleWidthChange = useEventCallback((value: number) => {
		if (value <= 0) return;
		commands.resizeElementsFrame(store.selectedElementIds, {
			width: unitToWorld(value, store.document.units),
		});
	});
	const handleHeightChange = useEventCallback((value: number) => {
		if (value <= 0) return;
		commands.resizeElementsFrame(store.selectedElementIds, {
			height: unitToWorld(value, store.document.units),
		});
	});
	const handleRotationChange = useEventCallback((degrees: number) => {
		updateTransform("rotation", degrees * DEG_TO_RAD);
	});
	const handleSkewXChange = useEventCallback((degrees: number) => {
		updateTransform("skewX", degrees * DEG_TO_RAD);
	});
	const handleSkewYChange = useEventCallback((degrees: number) => {
		updateTransform("skewY", degrees * DEG_TO_RAD);
	});
	const handleFlipHorizontal = useEventCallback(() => {
		flipSelection({ x: true, y: false });
	});
	const handleFlipVertical = useEventCallback(() => {
		flipSelection({ x: false, y: true });
	});
	const handleCornerRadiusChange = useEventCallback((value: number) => {
		const layerId = store.currentLayerId;
		if (!layerId) return;
		const radius = Math.max(0, value);
		const cornerRadius: ImageObject["cornerRadius"] =
			radius > 0 ? [radius, radius, radius, radius] : undefined;
		for (const elementId of store.selectedElementIds) {
			const element = store.document.objects[elementId];
			if (element?.type !== "image") continue;
			commands.updateElement(layerId, elementId, {
				cornerRadius,
				cornerSuperellipseN: undefined,
			});
		}
	});

	if (!first) return null;
	const transform = first.transform;
	const units = snap.document.units;
	const bounds = snap.selectionBounds;
	// Read on each render: the snapshot re-renders this on every change to
	// the selection and to its elements.
	const size = selection.getFrameSize();
	const selectedImages = selected.every(
		(el): el is ImageObject => el.type === "image",
	)
		? selected
		: null;
	const resolvedCornerRadius = selectedImages
		? resolveValue(selectedImages, (el) => {
				const radii = el.cornerRadius;
				if (!radii) return 0;
				const [tl, tr, br, bl] = radii;
				const uniform =
					Math.abs(tl - tr) < 1e-4 &&
					Math.abs(tl - br) < 1e-4 &&
					Math.abs(tl - bl) < 1e-4;
				return uniform ? tl : MIXED;
			})
		: null;
	const isMixedCornerRadius = resolvedCornerRadius === MIXED;
	const maxCornerRadius = selectedImages
		? Math.max(
				1,
				Math.floor(
					Math.min(
						...selectedImages.map((el) => Math.min(el.width, el.height) / 2),
					),
				),
			)
		: 0;

	return (
		<div
			className="flex flex-col gap-3 w-full"
			onPointerDownCapture={closeUndoStep}
			onKeyDownCapture={handleKeyDownCapture}
		>
			{bounds && size && (
				<>
					<Section title={t("actionsPanel.transformPosition")} unit={units}>
						<NumInput
							header={<AxisLabel label="X" />}
							step={LENGTH_SCRUB_STEP[units]}
							value={round2(worldToUnit(bounds.minX, units))}
							onChange={handleXChange}
							onValueCommitted={closeUndoStep}
						/>
						<NumInput
							header={<AxisLabel label="Y" />}
							step={LENGTH_SCRUB_STEP[units]}
							value={round2(worldToUnit(-bounds.maxY, units))}
							onChange={handleYChange}
							onValueCommitted={closeUndoStep}
						/>
					</Section>
					<Section title={t("actionsPanel.transformDimensions")} unit={units}>
						<NumInput
							header={<AxisLabel label="W" />}
							step={LENGTH_SCRUB_STEP[units]}
							value={round2(worldToUnit(size.width, units))}
							onChange={handleWidthChange}
							onValueCommitted={closeUndoStep}
						/>
						<NumInput
							header={<AxisLabel label="H" />}
							step={LENGTH_SCRUB_STEP[units]}
							value={round2(worldToUnit(size.height, units))}
							onChange={handleHeightChange}
							onValueCommitted={closeUndoStep}
						/>
					</Section>
				</>
			)}
			<Section title={t("actionsPanel.transform")}>
				<NumInput
					header={
						<RowLabel
							icon={RotateCw}
							label={t("actionsPanel.transformRotation")}
						/>
					}
					headerTooltip={t("actionsPanel.transformRotation")}
					step={1}
					unit="°"
					value={round2(transform.rotation * RAD_TO_DEG)}
					onChange={handleRotationChange}
					onValueCommitted={closeUndoStep}
				/>
				<div className="flex items-center gap-1">
					<Tooltip
						content={t("actionsPanel.transformFlipHorizontal")}
						side="bottom"
					>
						<IconButton
							$size="xs"
							$variant="ghost"
							onClick={handleFlipHorizontal}
						>
							<FlipHorizontal2 size={14} />
						</IconButton>
					</Tooltip>
					<Tooltip
						content={t("actionsPanel.transformFlipVertical")}
						side="bottom"
					>
						<IconButton
							$size="xs"
							$variant="ghost"
							onClick={handleFlipVertical}
						>
							<FlipVertical2 size={14} />
						</IconButton>
					</Tooltip>
				</div>
				<NumInput
					header={
						<RowLabel
							icon={Italic}
							label={`${t("actionsPanel.transformSkew")} X`}
						/>
					}
					headerTooltip={`${t("actionsPanel.transformSkew")} X`}
					step={1}
					min={-MAX_SKEW_DEG}
					max={MAX_SKEW_DEG}
					unit="°"
					value={round2((transform.skewX ?? 0) * RAD_TO_DEG)}
					onChange={handleSkewXChange}
					onValueCommitted={closeUndoStep}
				/>
				<NumInput
					header={
						<RowLabel
							icon={Italic}
							label={`${t("actionsPanel.transformSkew")} Y`}
						/>
					}
					headerTooltip={`${t("actionsPanel.transformSkew")} Y`}
					step={1}
					min={-MAX_SKEW_DEG}
					max={MAX_SKEW_DEG}
					unit="°"
					value={round2((transform.skewY ?? 0) * RAD_TO_DEG)}
					onChange={handleSkewYChange}
					onValueCommitted={closeUndoStep}
				/>
				{selectedImages && (
					<NumInput
						header={
							<RowLabel
								icon={SquareRoundCorner}
								label={t("actionsPanel.cornerRadius")}
							/>
						}
						headerTooltip={t("actionsPanel.cornerRadius")}
						step={1}
						min={0}
						max={maxCornerRadius}
						value={
							isMixedCornerRadius || resolvedCornerRadius == null
								? undefined
								: Math.round(Math.min(maxCornerRadius, resolvedCornerRadius))
						}
						placeholder={
							isMixedCornerRadius ? t("actionsPanel.mixedBracket") : undefined
						}
						onChange={handleCornerRadiusChange}
						onValueCommitted={closeUndoStep}
					/>
				)}
			</Section>
		</div>
	);
});

// --- Helpers ---

/** A number of the panel, edited in place by typing or by dragging across it. */
export function NumInput({
	value,
	onChange,
	step,
	min,
	max,
	unit,
	header,
	headerTooltip,
	placeholder,
	onValueCommitted,
}: {
	value: number | undefined;
	onChange: (value: number) => void;
	step: number;
	min?: number;
	max?: number;
	unit?: string;
	header?: FakeInput.Props["header"];
	headerTooltip?: FakeInput.Props["headerTooltip"];
	placeholder?: FakeInput.Props["placeholder"];
	onValueCommitted?: FakeInput.Props["onValueCommitted"];
}) {
	const handleChange = useEventCallback((input: string | undefined) => {
		const parsed = Number(input);
		if (Number.isFinite(parsed)) onChange(parsed);
	});

	return (
		<FakeInput
			type="number"
			$size="xs"
			step={step}
			min={min}
			max={max}
			unit={unit}
			header={header}
			headerTooltip={headerTooltip}
			placeholder={placeholder}
			value={value === undefined ? undefined : String(value)}
			onChange={handleChange}
			onValueCommitted={onValueCommitted}
			className="tabular-nums"
		/>
	);
}

/** The letter that names a length of the panel, such as X or W. */
function AxisLabel({ label }: { label: string }) {
	return (
		<span className="type-label text-muted-foreground inline-block w-3.5">
			{label}
		</span>
	);
}

/** A titled group of the panel on a two-column grid, with the unit its lengths are in when it has one. */
export function Section({
	title,
	unit,
	children,
}: {
	title: string;
	unit?: string;
	children: React.ReactNode;
}) {
	return (
		<div className="flex flex-col gap-1.5">
			<div className="flex items-baseline gap-1.5">
				<span className="type-section text-muted-foreground">{title}</span>
				{unit && (
					<span className="type-section font-normal text-muted-foreground">
						{unit}
					</span>
				)}
			</div>
			<div className="grid grid-cols-2 items-center gap-x-2 gap-y-1.5">
				{children}
			</div>
		</div>
	);
}

function RowLabel({ icon: Icon, label }: { icon: LucideIcon; label: string }) {
	return (
		<span
			className="text-muted-foreground shrink-0"
			role="img"
			aria-label={label}
		>
			<Icon size={14} />
		</span>
	);
}

function round2(value: number): number {
	return Math.round(value * 100) / 100;
}
