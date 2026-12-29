import type { Vec3 } from "@paplico/core/schema";
import {
	getCameraDistance,
	getCameraOrbitAngles,
	isScene3DElement,
	SCENE3D_TYPE,
	type Scene3DCamera,
	type Scene3DElement,
	type Scene3DPrimitiveShape,
	type Scene3DTool,
} from "@paplico/ext-scene3d";
import {
	Box,
	Circle,
	Cone,
	Cylinder,
	type LucideIcon,
	Square,
} from "lucide-react";
import { memo, useMemo } from "react";
import { useSnapshot } from "valtio";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { FakeInput } from "@/components/FakeInput";
import { IconButton } from "@/components/IconButton";
import { SimpleSelect } from "@/components/SimpleSelect";
import { InfiniteSlider, Slider } from "@/components/Slider";
import { Tooltip } from "@/components/Tooltip";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useScene3DTool } from "@/hooks/useScene3DTool";
import { FileSystem } from "@/infra/filesystem";
import { type LocalizeKeys, useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { NumInput } from "./TransformControls";

const PRIMITIVES: Array<{
	shape: Scene3DPrimitiveShape;
	icon: LucideIcon;
	labelKey: LocalizeKeys;
}> = [
	{ shape: "box", icon: Box, labelKey: "actionsPanel.scene3dBox" },
	{ shape: "sphere", icon: Circle, labelKey: "actionsPanel.scene3dSphere" },
	{
		shape: "cylinder",
		icon: Cylinder,
		labelKey: "actionsPanel.scene3dCylinder",
	},
	{ shape: "cone", icon: Cone, labelKey: "actionsPanel.scene3dCone" },
	{ shape: "plane", icon: Square, labelKey: "actionsPanel.scene3dPlane" },
];

/** Default light direction, mirrored from the service's shadow rig. */
const DEFAULT_LIGHT_DIR: Vec3 = [6, 10, 4];

export const Scene3DToolControls = memo(function Scene3DToolControls() {
	const t = useTranslation();
	const paplico = usePaplico();
	const { isolatedEdit, document } = useSnapshot(paplico.uiState);
	const tool = useScene3DTool();
	const element = isolatedEdit
		? document.objects[isolatedEdit.elementId]
		: null;

	if (!tool || !isScene3DElement(element)) {
		return (
			<p className="type-label leading-tight text-muted-foreground">
				{t("toolbar.scene3dHint")}
			</p>
		);
	}
	return <Scene3DEditControls tool={tool} scene={element} />;
});

/** Controls of the scene that `tool` edits. */
function Scene3DEditControls({
	tool,
	scene,
}: {
	tool: Scene3DTool;
	scene: Scene3DElement;
}) {
	const t = useTranslation();
	const paplico = usePaplico();
	const { editorCamera, selectedNodeId } = useSnapshot(tool.state);

	const lightDir = scene.data.lightDir ?? DEFAULT_LIGHT_DIR;
	const lightAzimuth = Math.round(azimuthDegOf(lightDir));
	const lightElevation = Math.round(elevationDegOf(lightDir));

	// The scene editor moves a camera of its own and leaves the element's alone.
	const camera = (editorCamera ?? scene.data.camera) as Scene3DCamera;
	const cameraDistance = getCameraDistance(camera);
	const cameraOrbit = getCameraOrbitAngles(camera);

	const handleAddPrimitive = useEventCallback(
		(shape: Scene3DPrimitiveShape) => {
			tool.addPrimitive(shape);
		},
	);

	const handleAddModel = useEventCallback(async () => {
		// App-layer file access (core only ever receives the bytes).
		const handle = await FileSystem.openFileDialog({
			id: "scene3d-model",
			types: [
				{
					description: "3D Model (VRM / GLB)",
					accept: { "model/gltf-binary": [".vrm", ".glb"] },
				},
			],
		}).catch(() => null);
		if (!handle) return;

		const bytes = new Uint8Array(await handle.file.arrayBuffer());
		await tool.addModel(bytes, handle.file.name);
	});

	const handleZoomChange = useEventCallback((distance: number) => {
		tool.setCameraZoom(distance);
	});

	const handleYawChange = useEventCallback((yawDeg: number) => {
		tool.setCameraOrbit(yawDeg, cameraOrbit.pitchDeg);
	});

	const handlePitchChange = useEventCallback((pitchDeg: number) => {
		tool.setCameraOrbit(cameraOrbit.yawDeg, pitchDeg);
	});

	const handleMoveXChange = useEventCallback((delta: number) => {
		tool.moveCameraAlongAxis("x", delta);
	});

	const handleMoveYChange = useEventCallback((delta: number) => {
		tool.moveCameraAlongAxis("y", delta);
	});

	const handleMoveZChange = useEventCallback((delta: number) => {
		tool.moveCameraAlongAxis("z", delta);
	});

	const handleMoveDragEnd = useEventCallback(() => {
		tool.endCameraAxisMove();
	});

	const handleFrameSelection = useEventCallback(() => {
		tool.frameSelectedNode();
	});

	const handleFrameScene = useEventCallback(() => {
		tool.frameScene();
	});

	const setLightDir = (lightDir: Vec3) =>
		paplico.commands.updateCustomElement(scene.id, { data: { lightDir } });

	const handleAzimuthChange = useEventCallback((deg: number) => {
		setLightDir(lightDirFromAngles(deg, lightElevation));
	});

	const handleElevationChange = useEventCallback((deg: number) => {
		setLightDir(lightDirFromAngles(lightAzimuth, deg));
	});

	const handleIncludeInExportChange = useEventCallback((checked: boolean) => {
		paplico.commands.updateCustomElement(scene.id, {
			excludeFromExport: !checked,
		});
	});

	return (
		<div className="flex flex-col gap-3 w-full">
			<Scene3DField element={scene} />

			<div className="flex flex-col gap-1.5">
				<span className="type-section text-muted-foreground">
					{t("actionsPanel.scene3dAddPrimitive")}
				</span>
				<div className="flex gap-1">
					{PRIMITIVES.map(({ shape, icon, labelKey }) => (
						<PrimitiveButton
							key={shape}
							shape={shape}
							icon={icon}
							label={t(labelKey)}
							onAdd={handleAddPrimitive}
						/>
					))}
				</div>
			</div>

			<Button $size="sm" $variant="default" onClick={handleAddModel}>
				{t("toolbar.scene3dAddModel")}
			</Button>

			<div className="flex flex-col gap-1.5">
				<span className="type-section text-muted-foreground">
					{t("actionsPanel.scene3dCamera")}
				</span>
				<LabeledInfiniteSlider
					label={t("actionsPanel.scene3dCameraZoom")}
					value={cameraDistance}
					unit="m"
					range={2}
					step={0.1}
					onValueChange={handleZoomChange}
				/>
				<LabeledSlider
					label={t("actionsPanel.scene3dCameraYaw")}
					value={Math.round(cameraOrbit.yawDeg)}
					min={-180}
					max={180}
					unit="°"
					onValueChange={handleYawChange}
				/>
				<LabeledSlider
					label={t("actionsPanel.scene3dCameraPitch")}
					value={Math.round(cameraOrbit.pitchDeg)}
					min={-90}
					max={90}
					unit="°"
					onValueChange={handlePitchChange}
				/>
				<div className="flex flex-col gap-1">
					<span className="type-label text-muted-foreground">
						{t("actionsPanel.scene3dCameraMove")}
					</span>
					<MoveAxisSlider
						axisLabel="X"
						onValueChange={handleMoveXChange}
						onDragEnd={handleMoveDragEnd}
					/>
					<MoveAxisSlider
						axisLabel="Y"
						onValueChange={handleMoveYChange}
						onDragEnd={handleMoveDragEnd}
					/>
					<MoveAxisSlider
						axisLabel="Z"
						onValueChange={handleMoveZChange}
						onDragEnd={handleMoveDragEnd}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<Button
						$size="sm"
						$variant="secondary"
						disabled={selectedNodeId == null}
						onClick={handleFrameSelection}
					>
						{t("actionsPanel.scene3dCameraFrameSelection")}
					</Button>
					<Button $size="sm" $variant="secondary" onClick={handleFrameScene}>
						{t("actionsPanel.scene3dCameraFrameScene")}
					</Button>
				</div>
			</div>

			<div className="flex flex-col gap-1.5">
				<span className="type-section text-muted-foreground">
					{t("actionsPanel.scene3dLight")}
				</span>
				<LabeledSlider
					label={t("actionsPanel.scene3dLightAzimuth")}
					value={lightAzimuth}
					min={-180}
					max={180}
					unit="°"
					onValueChange={handleAzimuthChange}
				/>
				<LabeledSlider
					label={t("actionsPanel.scene3dLightElevation")}
					value={lightElevation}
					min={-90}
					max={90}
					unit="°"
					onValueChange={handleElevationChange}
				/>
			</div>

			{/* biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component */}
			<label className="flex items-center gap-2 text-muted-foreground type-label cursor-pointer">
				<Checkbox
					checked={scene.excludeFromExport !== true}
					onCheckedChange={handleIncludeInExportChange}
				/>
				{t("actionsPanel.scene3dIncludeInExport")}
			</label>
		</div>
	);
}

/**
 * Scene picker for a scene3d element. Shared scenes are reusable across
 * elements (one scene, many cameras) — the select re-points the element at
 * any existing scene. Used both while editing (Scene3DToolControls) and
 * for a plain selection (ActionsPanel element controls).
 */
export const Scene3DField = memo(function Scene3DField({
	element,
}: {
	/** Snapshot-safe subset: the field only reads the id and scene ref. */
	element: Pick<Scene3DElement, "id" | "sharedDataId">;
}) {
	const t = useTranslation();
	const paplico = usePaplico();
	const snap = useSnapshot(paplico.uiState);

	const { customElementSharedData } = snap.document;
	const sceneItems = useMemo(
		() =>
			Object.values(customElementSharedData ?? {})
				.filter((shared) => shared.customType === SCENE3D_TYPE)
				.map((scene, index) => ({
					label: scene.name ?? `${t("actionsPanel.scene3dLabel")} ${index + 1}`,
					value: scene.id,
				})),
		[customElementSharedData, t],
	);

	const handleSceneChange = useEventCallback((sceneId: string) => {
		paplico.commands.updateCustomElement(element.id, { sharedDataId: sceneId });
		// The gizmo stands on a node of the scene shown before.
		paplico.tools.getCurrentTool()?.refreshUI?.();
	});

	const handleSceneNameChange = useEventCallback((name: string | undefined) => {
		// Writing to a scene that is gone would create one without nodes.
		if (name == null || !customElementSharedData?.[element.sharedDataId])
			return;
		paplico.commands.setCustomElementSharedData(element.sharedDataId, {
			customType: SCENE3D_TYPE,
			name: name.trim(),
		});
	});

	const currentSceneName =
		customElementSharedData?.[element.sharedDataId]?.name ?? "";
	const defaultSceneLabel =
		sceneItems.find((item) => item.value === element.sharedDataId)?.label ??
		t("actionsPanel.scene3dLabel");

	return (
		<div className="flex flex-col gap-1.5">
			<span className="type-section text-muted-foreground">
				{t("actionsPanel.scene3dLabel")}
			</span>
			<SimpleSelect
				$size="xs"
				items={sceneItems}
				value={element.sharedDataId}
				onValueChange={handleSceneChange}
			/>
			<FakeInput
				$size="sm"
				$side="start"
				value={currentSceneName}
				placeholder={defaultSceneLabel}
				onChange={handleSceneNameChange}
			/>
		</div>
	);
});

function PrimitiveButton({
	shape,
	icon: Icon,
	label,
	onAdd,
}: {
	shape: Scene3DPrimitiveShape;
	icon: LucideIcon;
	label: string;
	onAdd: (shape: Scene3DPrimitiveShape) => void;
}) {
	const handleClick = useEventCallback(() => onAdd(shape));
	return (
		<Tooltip content={label} side="bottom">
			<IconButton $size="sm" $variant="ghost" onClick={handleClick}>
				<Icon size={16} />
			</IconButton>
		</Tooltip>
	);
}

function LabeledSlider({
	label,
	value,
	min,
	max,
	unit,
	onValueChange,
}: {
	label: string;
	value: number;
	min: number;
	max: number;
	unit: string;
	onValueChange: (value: number) => void;
}) {
	return (
		<div className="flex flex-col">
			<div className="flex items-center justify-between">
				<span className="type-label text-muted-foreground">{label}</span>
				<NumInput
					value={value}
					step={1}
					min={min}
					max={max}
					unit={unit}
					onChange={onValueChange}
				/>
			</div>
			<Slider
				min={min}
				max={max}
				step={1}
				value={value}
				onValueChange={onValueChange}
			/>
		</div>
	);
}

/** Camera distance has no natural min/max, so it uses an unbounded InfiniteSlider. */
function LabeledInfiniteSlider({
	label,
	value,
	unit,
	range,
	step,
	onValueChange,
}: {
	label: string;
	value: number;
	unit: string;
	range: number;
	step: number;
	onValueChange: (value: number) => void;
}) {
	return (
		<div className="flex flex-col">
			<div className="flex items-center justify-between">
				<span className="type-label text-muted-foreground">{label}</span>
				<NumInput
					value={Number(value.toFixed(1))}
					step={step}
					unit={unit}
					onChange={onValueChange}
				/>
			</div>
			<InfiniteSlider
				min={-Infinity}
				max={Infinity}
				range={range}
				step={step}
				value={value}
				onValueChange={onValueChange}
			/>
		</div>
	);
}

/**
 * One axis of the camera-move control. Unlike LabeledInfiniteSlider, there's
 * no absolute position to display — `value` is pinned at 0 so each drag
 * reports its own delta from a fresh rest position (see moveCameraAlongAxis).
 */
function MoveAxisSlider({
	axisLabel,
	onValueChange,
	onDragEnd,
}: {
	axisLabel: string;
	onValueChange: (delta: number) => void;
	onDragEnd: () => void;
}) {
	return (
		<div className="flex items-center gap-2">
			<span className="type-label text-muted-foreground w-3">{axisLabel}</span>
			<InfiniteSlider
				min={-Infinity}
				max={Infinity}
				range={0.5}
				step={0.01}
				value={0}
				onValueChange={onValueChange}
				onDragEnd={onDragEnd}
				className="flex-1"
			/>
		</div>
	);
}

const DEG_PER_RAD = 180 / Math.PI;

function azimuthDegOf(dir: readonly number[]): number {
	return Math.atan2(dir[0], dir[2]) * DEG_PER_RAD;
}

function elevationDegOf(dir: readonly number[]): number {
	const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
	return Math.asin(Math.min(1, Math.max(-1, dir[1] / len))) * DEG_PER_RAD;
}

function lightDirFromAngles(azimuthDeg: number, elevationDeg: number): Vec3 {
	const azimuth = azimuthDeg / DEG_PER_RAD;
	const elevation = elevationDeg / DEG_PER_RAD;
	// Keep a fixed magnitude so slider round-trips are stable.
	const r = 12;
	return [
		r * Math.cos(elevation) * Math.sin(azimuth),
		r * Math.sin(elevation),
		r * Math.cos(elevation) * Math.cos(azimuth),
	];
}
