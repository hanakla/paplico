"use client";

import type { Paplico } from "@paplico/core";
import {
	type BuiltinIccProfileId,
	inspectIccProfile,
} from "@paplico/core/color";
import {
	createEmbeddedFileFromBytes,
	DEFAULT_LENGTH_UNIT,
	formatLength,
} from "@paplico/core/document";
import {
	AvifHdrExporter,
	type IExporter,
	JPEGExporter,
	PNGExporter,
	PSDExporter,
	SVGExporter,
	TIFFExporter,
} from "@paplico/core/export";
import {
	type Artboard,
	type BinaryDocumentResource,
	expandArtboardToBleed,
	isBinaryResource,
} from "@paplico/core/schema";
import { Download, ImageIcon, Info, Upload, X } from "lucide-react";
import { memo, useEffect, useRef, useState } from "react";
import { Button } from "@/components/Button";
import { Checkbox } from "@/components/Checkbox";
import { Dialog } from "@/components/Dialog";
import { IconButton } from "@/components/IconButton";
import { Input } from "@/components/Input";
import { SimpleCombobox } from "@/components/SimpleCombobox";
import { SimpleSelect } from "@/components/SimpleSelect";
import { Slider } from "@/components/Slider";
import { toastManager } from "@/components/Toast";
import { Tooltip } from "@/components/Tooltip";
import { BASE_DPI, RASTERIZATION_DPI_PRESETS } from "@/configs";
import { countImagesOverSide } from "@/dialogs/exportImageLimit";
import { SpinnerDialog } from "@/dialogs/SpinnerDialog";
import { useSystemIccProfiles } from "@/hooks/useSystemIccProfiles";
import {
	BUILTIN_ICC_PROFILES,
	getBuiltinProfileBytes,
} from "@/infra/builtinIccProfiles";
import { FileSystem } from "@/infra/filesystem";
import { useTranslation } from "@/locales";
import { documentSessionState } from "@/stores/documentSessionStore";
import { useEventCallback } from "@/utils/hooks";
import { IS_TAURI_ENV } from "@/utils/platform";
import { twm } from "@/utils/tailwind";

const THUMBNAIL_MAX_SIZE = 80;
const DEFAULT_JPEG_QUALITY = 0.92;

type ExportFormat = "png" | "jpeg" | "psd" | "avif-hdr" | "tiff" | "svg";

/** Resolved RGB ICC profile choice for PNG / JPEG export. */
export type IccExportChoice =
	| { kind: "none" }
	| { kind: "builtin"; id: BuiltinIccProfileId }
	| { kind: "embedded"; uid: string };

const ICC_FILE_PICKER_TYPES: FilePickerAcceptType[] = [
	{
		description: "ICC Profile",
		accept: { "application/vnd.iccprofile": [".icc", ".icm"] },
	},
];

interface ExportDialogProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	artboards: readonly Artboard[];
	paplico: Paplico | null;
	isHdrEnabled: boolean;
}

export const ExportDialog = memo(function ExportDialog({
	open,
	onOpenChange,
	artboards,
	paplico,
	isHdrEnabled,
}: ExportDialogProps) {
	const [selectedIds, setSelectedIds] = useState<Set<string>>(
		() => new Set(artboards.map((a) => a.id)),
	);
	const [format, setFormat] = useState<ExportFormat>("png");
	const [dpi, setDpi] = useState(BASE_DPI);
	const [isCustomDpi, setIsCustomDpi] = useState(false);
	const [customDpiText, setCustomDpiText] = useState(String(BASE_DPI));
	const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
	const [exportingMessage, setExportingMessage] = useState<string | null>(null);
	const [oversizedImageCount, setOversizedImageCount] = useState(0);
	const thumbnailUrlsRef = useRef<string[]>([]);
	const t = useTranslation();

	const document = paplico?.uiState.document;
	const hasBleed = artboards.some(
		(artboard) => expandArtboardToBleed(artboard, document?.bleed) !== artboard,
	);
	const workingSpace = document?.colorProfile?.workingSpace ?? "display-p3";
	const embeddedFiles = Object.values(document?.resources ?? {}).filter(
		isBinaryResource,
	) as readonly BinaryDocumentResource[];
	const rgbEmbeddedProfiles = embeddedFiles.filter(
		(f) => inspectIccProfile(f.bin)?.colorSpace === "rgb",
	);
	// TIFF accepts any RGB or CMYK profile (gray / Lab / XYZ are unconvertible).
	const tiffEmbeddedProfiles = embeddedFiles.filter((f) => {
		const cs = inspectIccProfile(f.bin)?.colorSpace;
		return cs === "rgb" || cs === "cmyk";
	});
	// The document's print-color-preview (proof) profile becomes the default TIFF
	// profile when it is selectable; otherwise none ("").
	const proofProfile = document?.colorProfile?.proofProfile;
	const defaultProfileValue =
		proofProfile?.kind === "builtin"
			? proofProfile.id
			: proofProfile?.kind === "embedded" &&
					tiffEmbeddedProfiles.some((p) => p.uid === proofProfile.resourceUid)
				? proofProfile.resourceUid
				: "";

	// RGB profile selection for PNG / JPEG. "" = no embedded profile.
	const [rgbProfileValue, setRgbProfileValue] = useState<string>(workingSpace);
	const [jpegQuality, setJpegQuality] = useState(DEFAULT_JPEG_QUALITY);
	const [embedPsdIcc, setEmbedPsdIcc] = useState(true);
	const [includeBleed, setIncludeBleed] = useState(false);
	const [disableIncompatibleSvgFilters, setDisableIncompatibleSvgFilters] =
		useState(false);
	const [outlineSvgStrokes, setOutlineSvgStrokes] = useState(false);
	const [profileValue, setProfileValue] = useState<string>("");
	const { profiles: systemProfiles, loading: systemProfilesLoading } =
		useSystemIccProfiles();

	// Generate thumbnails when dialog opens
	useEffect(() => {
		if (!open || !paplico) return;

		let cancelled = false;
		const urls: string[] = [];

		(async () => {
			const results: Record<string, string> = {};

			for (const artboard of artboards) {
				if (cancelled) break;

				const thumbnailScale =
					THUMBNAIL_MAX_SIZE / Math.max(artboard.width, artboard.height);

				const result = await paplico.exportArtboard(
					new PNGExporter({
						scale: Math.min(thumbnailScale, 1),
						backgroundColor: { r: 0.95, g: 0.95, b: 0.95, a: 1 },
					}),
					artboard.id,
				);

				if (cancelled || !result) continue;

				const url = URL.createObjectURL(result.blob);
				urls.push(url);
				results[artboard.id] = url;

				if (!cancelled) {
					setThumbnails((prev) => ({ ...prev, [artboard.id]: url }));
				}
			}
		})();

		thumbnailUrlsRef.current = urls;

		return () => {
			cancelled = true;
			for (const url of thumbnailUrlsRef.current) {
				URL.revokeObjectURL(url);
			}
			thumbnailUrlsRef.current = [];
			setThumbnails({});
		};
	}, [open, paplico, artboards]);

	const maxImageSide = paplico?.deviceLimits?.maxTextureDimension2D;
	useEffect(() => {
		if (!open || !paplico || maxImageSide == null) return;

		let cancelled = false;
		void countImagesOverSide(paplico.uiState.document, maxImageSide).then(
			(count) => {
				if (!cancelled) setOversizedImageCount(count);
			},
		);

		return () => {
			cancelled = true;
			setOversizedImageCount(0);
		};
	}, [open, paplico, maxImageSide]);

	useEffect(() => {
		if (!isHdrEnabled) {
			setFormat((prev) => (prev === "avif-hdr" ? "png" : prev));
		}
	}, [isHdrEnabled]);

	// Default the RGB profile select to the document working space when opened.
	useEffect(() => {
		if (open) setRgbProfileValue(workingSpace);
	}, [open, workingSpace]);

	// Bleed is opted into per export, so one export's choice never carries over.
	useEffect(() => {
		if (open) setIncludeBleed(false);
	}, [open]);

	// On open, default the TIFF profile to the print-color-preview profile.
	useEffect(() => {
		if (open) setProfileValue(defaultProfileValue);
	}, [open, defaultProfileValue]);

	// Reset if the chosen embedded profile is gone (builtin ids stay valid).
	useEffect(() => {
		setProfileValue((prev) =>
			prev === "" ||
			BUILTIN_ICC_PROFILES.some((p) => p.id === prev) ||
			tiffEmbeddedProfiles.some((p) => p.uid === prev)
				? prev
				: "",
		);
	}, [tiffEmbeddedProfiles]);

	const handleToggle = useEventCallback((id: string) => {
		setSelectedIds((prev) => {
			const next = new Set(prev);
			if (next.has(id)) {
				next.delete(id);
			} else {
				next.add(id);
			}
			return next;
		});
	});

	const handleSelectAll = useEventCallback(() => {
		setSelectedIds(new Set(artboards.map((a) => a.id)));
	});

	const handleDeselectAll = useEventCallback(() => {
		setSelectedIds(new Set());
	});

	const parsedCustomDpi = Number(customDpiText);
	const customDpiValid =
		Number.isFinite(parsedCustomDpi) && parsedCustomDpi > 0;
	const effectiveDpi = isCustomDpi ? parsedCustomDpi : dpi;
	const scale = effectiveDpi / BASE_DPI;

	/**
	 * Runs the format the user picked over every selected artboard, writing
	 * each one out under its own name. One artboard failing leaves the rest to
	 * finish.
	 */
	const handleExport = useEventCallback(async () => {
		if (isCustomDpi && !customDpiValid) return;
		if (!paplico) return;

		const output = await buildExporter(paplico);
		if (!output) return;

		const writeFile = await FileSystem.requestExportDestination(
			documentSessionState.fileHandle,
		);
		if (!writeFile) return;

		const ids = Array.from(selectedIds);
		onOpenChange(false);

		setExportingMessage(t("exportDialog.exporting"));
		try {
			for (const artboardId of ids) {
				try {
					const result = await paplico.exportArtboard(
						output.exporter,
						artboardId,
						{ includeBleed },
					);
					if (!result) continue;

					await writeFile({
						blob: result.blob,
						filename: exportFilename(artboards, artboardId, output.extension),
					});
				} catch (error) {
					console.error(`Failed to export artboard: ${artboardId}`, error);
				}
			}
		} finally {
			setExportingMessage(null);
		}
	});

	/**
	 * Resolves the color profiles the chosen format needs, then hands back the
	 * exporter configured with them.
	 */
	const buildExporter = useEventCallback(
		async (
			p: Paplico,
		): Promise<{
			extension: string;
			exporter: IExporter;
		} | null> => {
			const icc = resolveRgbIccChoice(rgbProfileValue);

			if (format === "png") {
				const iccProfile = await resolveIccProfile(p, icc);
				const sourceProfileBytes = await resolveSourceProfileBytes(
					p,
					icc,
					iccProfile,
				);

				return {
					extension: "png",
					exporter: new PNGExporter({
						scale,
						backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
						iccProfile,
						sourceProfileBytes,
					}),
				};
			}

			if (format === "jpeg") {
				const iccProfile = await resolveIccProfile(p, icc);
				const sourceProfileBytes = await resolveSourceProfileBytes(
					p,
					icc,
					iccProfile,
				);

				return {
					extension: "jpg",
					exporter: new JPEGExporter({
						scale,
						quality: jpegQuality,
						backgroundColor: { r: 1, g: 1, b: 1, a: 1 },
						iccProfile,
						sourceProfileBytes,
					}),
				};
			}

			if (format === "psd") {
				const iccProfile = embedPsdIcc
					? await resolveWorkingSpaceProfile(p)
					: undefined;

				return {
					extension: "psd",
					exporter: new PSDExporter({
						backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
						iccProfile: iccProfile && { data: iccProfile.data },
					}),
				};
			}

			if (format === "avif-hdr") {
				if (!isHdrEnabled) return null;

				return {
					extension: "avif",
					exporter: new AvifHdrExporter({
						scale,
						backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
						srcSpace:
							p.uiState.document.colorProfile?.workingSpace ?? "display-p3",
					}),
				};
			}

			if (format === "tiff") {
				// Empty value = RGB TIFF without ICC; the exporter picks RGB/CMYK
				// output from the resolved profile's color space.
				const profileBytes = await resolveTiffProfileBytes(p, profileValue);

				return {
					extension: "tif",
					exporter: new TIFFExporter({
						scale,
						backgroundColor: { r: 1, g: 1, b: 1, a: 1 },
						profile: profileBytes ? { data: profileBytes } : undefined,
						srcSpace: p.uiState.document.colorProfile?.workingSpace,
						dpi: scale * 72,
					}),
				};
			}

			return {
				extension: "svg",
				exporter: new SVGExporter({
					backgroundColor: { r: 0, g: 0, b: 0, a: 0 },
					disableIncompatibleFilters: disableIncompatibleSvgFilters,
					outlineStrokes: outlineSvgStrokes,
				}),
			};
		},
	);

	// Calculate output size for selected artboards
	const getOutputSize = (artboard: Artboard) => {
		const { width, height } = includeBleed
			? expandArtboardToBleed(artboard, document?.bleed)
			: artboard;
		// SVG output is vector: the viewBox always matches the exported area.
		if (format === "svg") {
			const units = document?.units ?? DEFAULT_LENGTH_UNIT;
			return `${formatLength(width, units, 0)} × ${formatLength(height, units, 0)}${units}`;
		}
		if (isCustomDpi && !customDpiValid) return "—";
		return `${Math.round(width * scale)} × ${Math.round(height * scale)}px`;
	};

	const handleSetFormatPng = useEventCallback(() => setFormat("png"));
	const handleSetFormatJpeg = useEventCallback(() => setFormat("jpeg"));
	const handleSetFormatPsd = useEventCallback(() => setFormat("psd"));
	const handleSetFormatAvifHdr = useEventCallback(() => setFormat("avif-hdr"));
	const handleSetFormatTiff = useEventCallback(() => setFormat("tiff"));
	const handleSetFormatSvg = useEventCallback(() => setFormat("svg"));
	const handleSelectDpiPreset = useEventCallback((preset: number) => {
		setIsCustomDpi(false);
		setDpi(preset);
	});
	const handleSelectCustomDpi = useEventCallback(() => {
		setIsCustomDpi(true);
		setCustomDpiText(String(dpi));
	});
	const handleCustomDpiChange = useEventCallback(
		(e: React.ChangeEvent<HTMLInputElement>) =>
			setCustomDpiText(e.target.value),
	);
	const handleToggleArtboard = useEventCallback((id: string) =>
		handleToggle(id),
	);
	const handleRgbProfileChange = useEventCallback((value: string) =>
		setRgbProfileValue(value),
	);
	const handleJpegQualityChange = useEventCallback((value: number) =>
		setJpegQuality(value),
	);
	const handleToggleIncludeBleed = useEventCallback((checked: boolean) =>
		setIncludeBleed(checked),
	);
	const handleTogglePsdIcc = useEventCallback((checked: boolean) =>
		setEmbedPsdIcc(checked),
	);
	const handleToggleDisableIncompatibleSvgFilters = useEventCallback(
		(checked: boolean) => setDisableIncompatibleSvgFilters(checked),
	);
	const handleToggleOutlineSvgStrokes = useEventCallback((checked: boolean) =>
		setOutlineSvgStrokes(checked),
	);
	const handleProfileSelect = useEventCallback(async (value: string) => {
		if (value.startsWith("system:")) {
			if (!paplico) return;
			const path = value.slice("system:".length);
			const entry = systemProfiles.find((p) => p.path === path);
			if (!entry) return;
			const embeddedFile = await createEmbeddedFileFromBytes(
				entry.bytes as Uint8Array<ArrayBuffer>,
				entry.description,
				"application/vnd.iccprofile",
			);
			const uid = paplico.commands.addEmbeddedFile(embeddedFile);
			setProfileValue(uid);
			return;
		}
		setProfileValue(value);
	});

	const handleLoadProfile = useEventCallback(async () => {
		if (!paplico) return;
		const handle = await FileSystem.openFileDialog({
			id: "tiff-color-profile",
			types: [...ICC_FILE_PICKER_TYPES],
		});
		if (!handle) return;

		const bin = new Uint8Array(await handle.file.arrayBuffer());
		if (!inspectIccProfile(bin)) {
			toastManager.add({
				title: t("exportDialog.invalidIccFile"),
				type: "warning",
			});
			return;
		}

		const embeddedFile = await createEmbeddedFileFromBytes(
			bin,
			handle.file.name,
			"application/vnd.iccprofile",
		);
		const uid = paplico.commands.addEmbeddedFile(embeddedFile);
		setProfileValue(uid);
	});

	const handleCancel = useEventCallback(() => onOpenChange(false));

	const titleKey =
		format === "png"
			? "exportDialog.pngExport"
			: format === "jpeg"
				? "exportDialog.jpegExport"
				: format === "psd"
					? "exportDialog.psdExport"
					: format === "avif-hdr"
						? "exportDialog.avifHdrExport"
						: format === "tiff"
							? "exportDialog.tiffExport"
							: "exportDialog.svgExport";

	const rgbProfileItems = [
		{ label: t("exportDialog.profileNone"), value: "" },
		...BUILTIN_ICC_PROFILES.map((p) => ({ label: p.label, value: p.id })),
		...rgbEmbeddedProfiles.map((f) => ({ label: f.name, value: f.uid })),
	];

	const tiffSystemProfiles = IS_TAURI_ENV
		? systemProfiles.filter(
				(p) => p.colorSpace === "rgb" || p.colorSpace === "cmyk",
			)
		: [];
	const hasExtraTiffProfiles =
		tiffEmbeddedProfiles.length > 0 || tiffSystemProfiles.length > 0;
	const tiffProfileItems = [
		{ label: t("exportDialog.profileNone"), value: "" },
		...BUILTIN_ICC_PROFILES.map((p) => ({ label: p.label, value: p.id })),
		...(hasExtraTiffProfiles
			? [{ separator: true as const, id: "sep-embedded" }]
			: []),
		...tiffEmbeddedProfiles.map((f) => ({ label: f.name, value: f.uid })),
		...tiffSystemProfiles.map((p) => ({
			label: p.description,
			value: `system:${p.path}`,
		})),
	];

	const showRgbProfile = format === "png" || format === "jpeg";
	const exportDisabled =
		selectedIds.size === 0 || (isCustomDpi && !customDpiValid);

	return (
		<>
			<SpinnerDialog
				open={exportingMessage != null}
				message={exportingMessage ?? undefined}
			/>
			<Dialog.Root open={open} onOpenChange={onOpenChange}>
				<Dialog.Content className="w-[560px] max-h-[80vh] p-0 flex flex-col">
					{/* Header */}
					<div className="flex items-center justify-between px-4 py-3 border-b border-border/30">
						<Dialog.Title className="text-sm font-medium mb-0">
							{t(titleKey)}
						</Dialog.Title>
						<Dialog.Close
							className={twm(
								"p-1 rounded hover:bg-foreground/10 transition-colors",
								"outline-none focus-visible:ring-2 focus-visible:ring-accent",
							)}
						>
							<X size={16} />
						</Dialog.Close>
					</div>

					{/* Content */}
					<div className="flex-1 overflow-auto p-4 space-y-4">
						{/* Format Selector */}
						<div>
							<span className="text-xs text-muted-foreground block mb-2">
								{t("exportDialog.format")}
							</span>
							<div className="grid grid-cols-3 gap-2">
								<FormatButton
									active={format === "png"}
									onClick={handleSetFormatPng}
									label="PNG"
								/>
								<FormatButton
									active={format === "jpeg"}
									onClick={handleSetFormatJpeg}
									label={t("exportDialog.jpeg")}
								/>
								<FormatButton
									active={format === "psd"}
									onClick={handleSetFormatPsd}
									label="PSD (Photoshop)"
								/>
								<FormatButton
									active={format === "avif-hdr"}
									onClick={handleSetFormatAvifHdr}
									disabled={!isHdrEnabled}
									title={
										!isHdrEnabled
											? t("exportDialog.hdrDisabledTooltip")
											: undefined
									}
									label="AVIF (HDR)"
								/>
								<FormatButton
									active={format === "tiff"}
									onClick={handleSetFormatTiff}
									label={t("exportDialog.tiff")}
								/>
								<FormatButton
									active={format === "svg"}
									onClick={handleSetFormatSvg}
									label="SVG"
								/>
							</div>
						</div>

						{/* Resolution Selection (SVG rasterizes at the document's filter DPI) */}
						{format !== "psd" && format !== "svg" && (
							<div>
								<span className="text-xs text-muted-foreground block mb-2">
									{t("exportDialog.resolution")}
								</span>
								<div className="flex gap-2">
									{RASTERIZATION_DPI_PRESETS.map((preset) => (
										<button
											key={preset}
											type="button"
											onClick={() => handleSelectDpiPreset(preset)}
											className={twm(
												"flex-1 py-2 px-3 rounded-lg text-xs font-medium transition-colors",
												"border",
												!isCustomDpi && dpi === preset
													? "border-accent bg-accent/10 text-accent"
													: "border-border/30 hover:bg-foreground/5",
											)}
										>
											{preset} dpi
										</button>
									))}
									<button
										type="button"
										onClick={handleSelectCustomDpi}
										className={twm(
											"flex-1 py-2 px-3 rounded-lg text-xs font-medium transition-colors",
											"border",
											isCustomDpi
												? "border-accent bg-accent/10 text-accent"
												: "border-border/30 hover:bg-foreground/5",
										)}
									>
										{t("exportDialog.customResolution")}
									</button>
								</div>
								{isCustomDpi && (
									<div className="mt-2 w-[160px]">
										<Input
											$size="sm"
											type="number"
											min={1}
											unit="dpi"
											value={customDpiText}
											onChange={handleCustomDpiChange}
											aria-label={t("exportDialog.resolution")}
										/>
									</div>
								)}
							</div>
						)}

						{hasBleed && (
							// biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component
							<label className="flex items-center gap-2 cursor-pointer">
								<Checkbox
									checked={includeBleed}
									onCheckedChange={handleToggleIncludeBleed}
								/>
								<span className="text-xs text-muted-foreground">
									{t("exportDialog.includeBleed")}
								</span>
							</label>
						)}

						{/* SVG embeds each image file as it is */}
						{format !== "svg" &&
							maxImageSide != null &&
							oversizedImageCount > 0 && (
								<div className="flex items-start gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-xs text-foreground">
									<Info size={14} className="mt-0.5 shrink-0 text-accent" />
									<p>
										{t("exportDialog.oversizedImagesNote", {
											count: oversizedImageCount,
											limit: maxImageSide,
										})}
									</p>
								</div>
							)}

						{/* Color Profile (PNG / JPEG) */}
						{showRgbProfile && (
							<div className="flex items-center justify-between gap-4">
								<span className="text-xs text-muted-foreground shrink-0">
									{t("exportDialog.colorProfile")}
								</span>
								<SimpleSelect
									items={rgbProfileItems}
									value={rgbProfileValue}
									onValueChange={handleRgbProfileChange}
									className="w-[200px]"
								/>
							</div>
						)}

						{/* JPEG Quality */}
						{format === "jpeg" && (
							<>
								<div className="flex items-center justify-between gap-4">
									<div className="shrink-0">
										<div className="text-xs text-muted-foreground">
											{t("exportDialog.jpegQuality")}
										</div>
										<div className="text-[10px] text-muted-foreground mt-0.5">
											{Math.round(jpegQuality * 100)}%
										</div>
									</div>
									<Slider
										min={0.1}
										max={1.0}
										step={0.01}
										value={jpegQuality}
										onValueChange={handleJpegQualityChange}
										className="flex-1"
									/>
								</div>
								<div className="text-[10px] text-muted-foreground">
									{t("exportDialog.alphaFlattenNote")}
								</div>
							</>
						)}

						{/* PSD ICC Embed */}
						{format === "psd" && (
							// biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component
							<label className="flex items-center gap-2 cursor-pointer">
								<Checkbox
									checked={embedPsdIcc}
									onCheckedChange={handleTogglePsdIcc}
								/>
								<span className="text-xs text-muted-foreground">
									{t("exportDialog.embedIccProfile")}
								</span>
							</label>
						)}

						{/* TIFF Color Profile (RGB profile -> RGB TIFF, CMYK profile -> CMYK TIFF) */}
						{format === "tiff" && (
							<div className="space-y-2">
								<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
									<span className="text-xs text-muted-foreground shrink-0">
										{t("exportDialog.colorProfile")}
									</span>
									<div className="flex items-center gap-1">
										<SimpleCombobox
											items={tiffProfileItems}
											value={profileValue}
											onValueChange={handleProfileSelect}
											className="w-[200px]"
											$size="sm"
										/>
										<Tooltip content={t("exportDialog.loadIccFile")}>
											<IconButton
												$variant="secondary"
												$size="sm"
												onClick={handleLoadProfile}
												disabled={!paplico}
												aria-label={t("exportDialog.loadIccFile")}
											>
												<Upload size={14} />
											</IconButton>
										</Tooltip>
									</div>
								</div>
								{IS_TAURI_ENV && systemProfilesLoading && (
									<div className="text-[10px] text-muted-foreground">
										{t("exportDialog.loadingProfiles")}
									</div>
								)}
								<div className="text-[10px] text-muted-foreground">
									{t("exportDialog.alphaFlattenNote")}
								</div>
							</div>
						)}

						{/* SVG: paint strokes as filled shapes, as the outline command does */}
						{format === "svg" && (
							<div className="flex items-center gap-1">
								{/* biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component */}
								<label className="flex items-center gap-2 cursor-pointer">
									<Checkbox
										checked={outlineSvgStrokes}
										onCheckedChange={handleToggleOutlineSvgStrokes}
									/>
									<span className="text-xs text-muted-foreground">
										{t("exportDialog.outlineSvgStrokes")}
									</span>
								</label>
								<Tooltip content={t("exportDialog.outlineSvgStrokesNote")}>
									<Info
										size={13}
										className="text-muted-foreground cursor-help"
									/>
								</Tooltip>
							</div>
						)}

						{/* SVG: drop filters SVG cannot express instead of rasterizing */}
						{format === "svg" && (
							<div className="flex items-center gap-1">
								{/* biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component */}
								<label className="flex items-center gap-2 cursor-pointer">
									<Checkbox
										checked={disableIncompatibleSvgFilters}
										onCheckedChange={handleToggleDisableIncompatibleSvgFilters}
									/>
									<span className="text-xs text-muted-foreground">
										{t("exportDialog.disableIncompatibleSvgFilters")}
									</span>
								</label>
								<Tooltip
									content={t("exportDialog.disableIncompatibleSvgFiltersNote")}
								>
									<Info
										size={13}
										className="text-muted-foreground cursor-help"
									/>
								</Tooltip>
							</div>
						)}

						{/* Artboard Selection */}
						<div>
							<div className="flex items-center justify-between mb-2">
								<span className="text-xs text-muted-foreground">
									{t("exportDialog.artboard")}
								</span>
								<div className="flex gap-2">
									<button
										type="button"
										onClick={handleSelectAll}
										className="text-xs text-accent hover:underline"
									>
										{t("exportDialog.selectAll")}
									</button>
									<button
										type="button"
										onClick={handleDeselectAll}
										className="text-xs text-muted-foreground hover:underline"
									>
										{t("exportDialog.deselectAll")}
									</button>
								</div>
							</div>

							<div className="grid grid-cols-4 gap-2">
								{artboards.map((artboard) => (
									// biome-ignore lint/a11y/noLabelWithoutControl: custom checkbox component
									<label
										key={artboard.id}
										className={twm(
											"flex flex-col gap-1.5 p-2 rounded-lg cursor-pointer",
											"border transition-colors",
											selectedIds.has(artboard.id)
												? "border-accent/50 bg-accent/5"
												: "border-border/30 hover:bg-foreground/5",
										)}
									>
										<div className="relative w-full aspect-square rounded bg-foreground/5 border border-border/20 flex items-center justify-center overflow-hidden">
											{thumbnails[artboard.id] ? (
												<img
													src={thumbnails[artboard.id]}
													alt={artboard.name}
													className="max-w-full max-h-full object-contain"
												/>
											) : (
												<ImageIcon
													size={16}
													className="text-muted-foreground/40 animate-pulse"
												/>
											)}
											<Checkbox
												checked={selectedIds.has(artboard.id)}
												onCheckedChange={() =>
													handleToggleArtboard(artboard.id)
												}
												className="absolute top-1 left-1"
											/>
										</div>
										<div className="min-w-0">
											<div className="text-xs font-medium truncate">
												{artboard.name}
											</div>
											<div className="text-[10px] text-muted-foreground truncate">
												{getOutputSize(artboard)}
											</div>
										</div>
									</label>
								))}
							</div>
						</div>
					</div>

					{/* Footer */}
					<div className="flex items-center justify-between px-4 py-3 border-t border-border/30">
						<span className="text-xs text-muted-foreground">
							{t("exportDialog.selectedCount", {
								selected: String(selectedIds.size),
								total: String(artboards.length),
							})}
						</span>
						<div className="flex gap-2">
							<Button $variant="ghost" $size="sm" onClick={handleCancel}>
								{t("exportDialog.cancel")}
							</Button>
							<Button
								$variant="default"
								$size="sm"
								onClick={handleExport}
								disabled={exportDisabled}
							>
								<Download size={14} />
								{t("exportDialog.export")}
							</Button>
						</div>
					</div>
				</Dialog.Content>
			</Dialog.Root>
		</>
	);
});

function FormatButton({
	active,
	disabled,
	title,
	label,
	onClick,
}: {
	active: boolean;
	disabled?: boolean;
	title?: string;
	label: string;
	onClick: () => void;
}) {
	return (
		<button
			type="button"
			onClick={onClick}
			disabled={disabled}
			title={title}
			className={twm(
				"py-2 px-3 rounded-lg text-xs font-medium transition-colors",
				"border",
				active
					? "border-accent bg-accent/10 text-accent"
					: "border-border/30 hover:bg-foreground/5",
				disabled && "opacity-40 cursor-not-allowed",
			)}
		>
			{label}
		</button>
	);
}

/** Maps a RGB profile select value to a typed ICC export choice. */
function resolveRgbIccChoice(value: string): IccExportChoice {
	if (value === "") return { kind: "none" };
	if (BUILTIN_ICC_PROFILES.some((p) => p.id === value)) {
		return { kind: "builtin", id: value as BuiltinIccProfileId };
	}
	return { kind: "embedded", uid: value };
}

/** Names an exported image after its artboard, keeping the name file safe. */
function exportFilename(
	artboards: readonly Artboard[],
	artboardId: string,
	extension: string,
): string {
	const artboard = artboards.find((a) => a.id === artboardId);
	if (!artboard) return `export.${extension}`;

	return `${artboard.name.replace(/[^a-zA-Z0-9-_]/g, "_")}.${extension}`;
}

/** Resolves an RGB ICC export choice into embeddable profile bytes. */
async function resolveIccProfile(
	paplico: Paplico,
	choice: IccExportChoice,
): Promise<{ data: Uint8Array; name: string } | undefined> {
	if (choice.kind === "none") return undefined;

	if (choice.kind === "builtin") {
		const info = BUILTIN_ICC_PROFILES.find((p) => p.id === choice.id);
		const data = await getBuiltinProfileBytes(choice.id);
		return { data, name: info?.label ?? choice.id };
	}

	const resource = paplico.uiState.document.resources[choice.uid];
	if (!resource || !isBinaryResource(resource)) return undefined;
	return { data: resource.bin, name: resource.name };
}

/**
 * Resolves the working-space ICC bytes used as the conversion source for image
 * export. Returns undefined when no real conversion is needed: either nothing is
 * embedded (`iccProfile` undefined), or the chosen profile already is the
 * working space's builtin profile.
 */
async function resolveSourceProfileBytes(
	paplico: Paplico,
	choice: IccExportChoice,
	iccProfile: { data: Uint8Array; name: string } | undefined,
): Promise<Uint8Array | undefined> {
	if (!iccProfile) return undefined;

	const workingSpace =
		paplico.uiState.document.colorProfile?.workingSpace ?? "display-p3";
	if (choice.kind === "builtin" && choice.id === workingSpace) return undefined;

	return getBuiltinProfileBytes(workingSpace);
}

/** Resolves the builtin RGB profile matching the document's working space. */
async function resolveWorkingSpaceProfile(
	paplico: Paplico,
): Promise<{ data: Uint8Array; name: string } | undefined> {
	const workingSpace =
		paplico.uiState.document.colorProfile?.workingSpace ?? "display-p3";
	return resolveIccProfile(paplico, { kind: "builtin", id: workingSpace });
}

/** Resolves a TIFF profile selection (builtin id / embedded uid / "") to bytes. */
async function resolveTiffProfileBytes(
	paplico: Paplico,
	value: string,
): Promise<Uint8Array | undefined> {
	if (!value) return undefined;
	const builtin = BUILTIN_ICC_PROFILES.find((p) => p.id === value);
	if (builtin) return getBuiltinProfileBytes(builtin.id);
	const resource = paplico.uiState.document.resources[value];
	return resource && isBinaryResource(resource) ? resource.bin : undefined;
}
