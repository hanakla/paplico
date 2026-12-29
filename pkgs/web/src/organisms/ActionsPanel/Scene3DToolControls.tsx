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
	Check,
	ChevronDown,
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
import { Menu } from "@/components/Menu";
import { ToggleGroup } from "@/components/ToggleGroup";
import { Tooltip } from "@/components/Tooltip";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useScene3DTool } from "@/hooks/useScene3DTool";
import { FileSystem } from "@/infra/filesystem";
import { type LocalizeKeys, useTranslation } from "@/locales";
import { useEventCallback } from "@/utils/hooks";
import { NumInput, Section } from "./TransformControls";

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

/** Views that the camera can turn to with one press. */
const CAMERA_VIEWS = [
	{
		id: "front",
		labelKey: "actionsPanel.scene3dViewFront",
		yawDeg: 0,
		pitchDeg: 0,
	},
	{
		id: "side",
		labelKey: "actionsPanel.scene3dViewSide",
		yawDeg: 90,
		pitchDeg: 0,
	},
	{
		id: "top",
		labelKey: "actionsPanel.scene3dViewTop",
		yawDeg: 0,
		pitchDeg: 87,
	},
	{
		id: "high",
		labelKey: "actionsPanel.scene3dViewHigh",
		yawDeg: 35,
		pitchDeg: 35,
	},
	{
		id: "eyeLevel",
		labelKey: "actionsPanel.scene3dViewEyeLevel",
		yawDeg: 35,
		pitchDeg: 0,
	},
	{
		id: "low",
		labelKey: "actionsPanel.scene3dViewLow",
		yawDeg: 35,
		pitchDeg: -20,
	},
] as const satisfies ReadonlyArray<{
	id: string;
	labelKey: LocalizeKeys;
	yawDeg: number;
	pitchDeg: number;
}>;

/** Default light direction, mirrored from the service's shadow rig. */
const DEFAULT_LIGHT_DIR: Vec3 = [6, 10, 4];

export const Scene3DToolControls = memo(function Scene3DToolControls() {
	const t = useTranslation();
	const paplico = usePaplico();
	const { isolatedEdit, selectedElementIds, document } = useSnapshot(
		paplico.uiState,
	);
	const tool = useScene3DTool();
	const [selectedId, ...otherIds] = selectedElementIds;
	const elementId =
		isolatedEdit?.elementId ?? (otherIds.length === 0 ? selectedId : undefined);
	const element = elementId ? document.objects[elementId] : null;

	if (!tool || !isScene3DElement(element)) {
		return (
			<p className="type-label leading-tight text-muted-foreground">
				{t("toolbar.scene3dHint")}
			</p>
		);
	}
	return <Scene3DEditControls tool={tool} scene={element} />;
});

/** Controls of the scene that is selected or edited with `tool`. */
function Scene3DEditControls({
	tool,
	scene,
}: {
	tool: Scene3DTool;
	scene: Scene3DElement;
}) {
	const t = useTranslation();
	const paplico = usePaplico();
	const { editorCamera } = useSnapshot(tool.state);

	const lightDir = scene.data.lightDir ?? DEFAULT_LIGHT_DIR;
	const lightAzimuth = Math.round(azimuthDegOf(lightDir));
	const lightElevation = Math.round(elevationDegOf(lightDir));

	// The scene editor moves a camera of its own and leaves the element's alone.
	const camera = (editorCamera ?? scene.data.camera) as Scene3DCamera;
	const { yawDeg, pitchDeg } = getCameraOrbitAngles(camera);
	const currentView = CAMERA_VIEWS.find(
		(view) =>
			Math.round(yawDeg) === view.yawDeg &&
			Math.round(pitchDeg) === view.pitchDeg,
	);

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

	const handleViewChange = useEventCallback(([id]: string[]) => {
		const view = CAMERA_VIEWS.find((view) => view.id === id);
		if (view) tool.setCameraOrbit(view.yawDeg, view.pitchDeg);
	});

	const handleYawChange = useEventCallback((deg: number) => {
		tool.setCameraOrbit(deg, pitchDeg);
	});

	const handlePitchChange = useEventCallback((deg: number) => {
		tool.setCameraOrbit(yawDeg, deg);
	});

	const handleFovChange = useEventCallback((fovDeg: number) => {
		tool.setCameraFov(fovDeg);
	});

	const handleDistanceChange = useEventCallback((distance: number) => {
		tool.setCameraZoom(distance);
	});

	const handlePositionChange = useEventCallback(
		(axis: 0 | 1 | 2, value: number) => {
			const position: Vec3 = [...camera.position];
			position[axis] = value;
			tool.setCameraPosition(position);
		},
	);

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

			{editorCamera && (
				<div className="flex flex-col gap-1.5">
					<span className="type-section text-muted-foreground">
						{t("actionsPanel.scene3dAdd")}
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
					<Button $size="sm" $variant="secondary" onClick={handleAddModel}>
						{t("actionsPanel.scene3dOpenModel")}
					</Button>
				</div>
			)}

			<Section title={t("actionsPanel.scene3dCamera")}>
				<ToggleGroup.Root
					className="col-span-2 grid w-full grid-cols-3"
					value={currentView ? [currentView.id] : []}
					onValueChange={handleViewChange}
				>
					{CAMERA_VIEWS.map(({ id, labelKey }) => (
						<ToggleGroup.Item
							key={id}
							value={id}
							className="h-6 w-auto type-label data-pressed:bg-accent-strong data-pressed:text-accent-foreground"
						>
							{t(labelKey)}
						</ToggleGroup.Item>
					))}
				</ToggleGroup.Root>
				<NumInput
					header={<FieldLabel label={t("actionsPanel.scene3dYaw")} />}
					value={Math.round(yawDeg)}
					step={1}
					unit="°"
					onChange={handleYawChange}
				/>
				<NumInput
					header={<FieldLabel label={t("actionsPanel.scene3dPitch")} />}
					value={Math.round(pitchDeg)}
					step={1}
					min={-90}
					max={90}
					unit="°"
					onChange={handlePitchChange}
				/>
				<NumInput
					header={<FieldLabel label={t("actionsPanel.scene3dCameraFov")} />}
					headerTooltip={t("actionsPanel.scene3dCameraFovHint")}
					value={Math.round(camera.fovDeg)}
					step={1}
					min={10}
					max={100}
					unit="°"
					onChange={handleFovChange}
				/>
				<NumInput
					header={
						<FieldLabel label={t("actionsPanel.scene3dCameraDistance")} />
					}
					value={Number(getCameraDistance(camera).toFixed(1))}
					step={0.1}
					min={0.1}
					unit="m"
					onChange={handleDistanceChange}
				/>
			</Section>

			<Section title={t("actionsPanel.scene3dCameraPosition")} unit="m">
				<div className="col-span-2 grid grid-cols-3 gap-x-1">
					{([0, 1, 2] as const).map((axis) => (
						<NumInput
							key={axis}
							header={
								<span className="type-label text-muted-foreground">
									{"XYZ"[axis]}
								</span>
							}
							value={Number(camera.position[axis].toFixed(2))}
							step={0.05}
							onChange={(value) => handlePositionChange(axis, value)}
						/>
					))}
				</div>
			</Section>

			<Section title={t("actionsPanel.scene3dLight")}>
				<NumInput
					header={<FieldLabel label={t("actionsPanel.scene3dYaw")} />}
					value={lightAzimuth}
					step={1}
					unit="°"
					onChange={handleAzimuthChange}
				/>
				<NumInput
					header={<FieldLabel label={t("actionsPanel.scene3dPitch")} />}
					value={lightElevation}
					step={1}
					min={-90}
					max={90}
					unit="°"
					onChange={handleElevationChange}
				/>
			</Section>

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
			<div className="flex items-center rounded border border-border">
				<FakeInput
					$size="sm"
					$side="start"
					value={currentSceneName}
					placeholder={defaultSceneLabel}
					onChange={handleSceneNameChange}
					className="min-w-0 flex-1 px-2"
				/>
				<Menu.Root>
					<Menu.Trigger
						aria-label={t("actionsPanel.scene3dSwitchScene")}
						className="shrink-0 p-1.5"
					>
						<ChevronDown size={14} />
					</Menu.Trigger>
					<Menu.Portal>
						<Menu.Positioner align="end">
							<Menu.Popup>
								<Menu.RadioGroup
									value={element.sharedDataId}
									onValueChange={handleSceneChange}
								>
									{sceneItems.map(({ label, value }) => (
										<Menu.RadioItem key={value} value={value} closeOnClick>
											<span className="w-3.5 shrink-0">
												<Menu.RadioItemIndicator>
													<Check size={14} />
												</Menu.RadioItemIndicator>
											</span>
											{label}
										</Menu.RadioItem>
									))}
								</Menu.RadioGroup>
							</Menu.Popup>
						</Menu.Positioner>
					</Menu.Portal>
				</Menu.Root>
			</div>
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

/** The name of a number, as wide as the names beside it. */
function FieldLabel({ label }: { label: string }) {
	return (
		<span className="type-label text-muted-foreground inline-block w-9">
			{label}
		</span>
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
