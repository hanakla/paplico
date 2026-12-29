import { Menu as BUIMenu } from "@base-ui/react/menu";
import { Tabs } from "@base-ui/react/tabs";
import { findUnusedContent } from "@paplico/core/io";
import {
	type Artboard,
	type BoundingBox,
	type Document,
	type DocumentResource,
	getArtboardBounds,
	isBinaryResource,
} from "@paplico/core/schema";
import {
	Ellipsis,
	ExternalLink,
	Link2,
	Package,
	Replace,
	SquareDashedMousePointer,
	Trash2,
	TriangleAlert,
} from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { snapshot, useSnapshot } from "valtio";
import { IconButton } from "@/components/IconButton";
import { Menu } from "@/components/Menu";
import { toastManager } from "@/components/Toast";
import { usePaplico } from "@/contexts/PaplicoContext";
import { useCurrentCanvasTargetResolver } from "@/hooks/useCurrentCanvasTarget";
import { confirmDialog } from "@/infra/confirmDialog";
import { useTranslation } from "@/locales";
import { ArtboardList } from "@/organisms/ArtboardList";
import {
	collectAssetElementIds,
	collectAssetResourceUids,
	linkedFilesState,
	replaceAssetFile,
} from "@/stores/linkedFilesStore";
import { useEventCallback } from "@/utils/hooks";

/**
 * Tabs for the files the elements of the document show, embedded or linked to
 * their source, and for the artboards.
 */
export function AssetPanel() {
	const t = useTranslation();
	const paplico = usePaplico();
	const { document: doc, selectedElementIds } = useSnapshot(paplico.uiState);
	const { objects, customElementSharedData, resources } = doc;
	const selectedResourceUids = new Set(
		selectedElementIds.flatMap((id) => {
			const element = objects[id];
			if (element?.type === "custom") return element.resourceUids ?? [];
			return element?.type === "image" ? [element.resourceUid] : [];
		}),
	);
	const { status } = useSnapshot(linkedFilesState);
	const rootRef = useRef<HTMLDivElement>(null);
	const assetListRef = useRef<HTMLUListElement>(null);
	const [tab, setTab] = useState("assets");

	const { getCurrentCanvasTarget } = useCurrentCanvasTargetResolver();

	const fitViewportToBounds = useEventCallback((bounds: BoundingBox) => {
		const target = getCurrentCanvasTarget(paplico);
		if (!target || !rootRef.current) return;

		paplico.fitViewportToBounds(target.id, bounds, {
			insets: coveredInsets(
				rootRef.current.getBoundingClientRect(),
				target.canvas.getBoundingClientRect(),
			),
		});
	});

	const handleSelectElements = useEventCallback((uid: string) => {
		const elementIds = collectAssetElementIds(
			{ objects, customElementSharedData },
			uid,
		);
		// Selecting nothing leaves the former selection in place, and the view
		// would move to it
		if (elementIds.length === 0) return;

		paplico.selection.selectMultiple(elementIds);

		const bounds = paplico.uiState.selectionBounds;
		if (bounds) fitViewportToBounds(bounds);
	});

	const handleFitArtboard = useEventCallback((artboard: Artboard) => {
		fitViewportToBounds(getArtboardBounds(artboard));
	});

	const handleRemoveUnusedFiles = useEventCallback(async () => {
		if (!(await confirmDialog(t("assetPanel.removeUnusedConfirm")))) return;
		const count = paplico.commands.removeUnusedFiles();
		toastManager.add({
			title: t("assetPanel.unusedRemoved", { count }),
			type: "success",
		});
	});

	const handleReplaceFile = useEventCallback((uid: string) => {
		const resource = resources[uid];
		if (isBinaryResource(resource)) void replaceAssetFile(paplico, resource);
	});

	// The search walks the whole document, so it runs only to show the menu.
	const [hasUnusedFiles, setHasUnusedFiles] = useState(false);
	const handleMenuOpenChange = useEventCallback((open: boolean) => {
		if (!open) return;
		const { document } = snapshot(paplico.uiState);
		const { resourceUids, sharedDataIds } = findUnusedContent(
			document as Document,
		);
		setHasUnusedFiles(resourceUids.length + sharedDataIds.length > 0);
	});

	const assetResources = useMemo(() => {
		const assetUids = collectAssetResourceUids({
			objects,
			customElementSharedData,
		});
		return Object.values(resources).filter((resource) =>
			assetUids.has(resource.uid),
		);
	}, [objects, customElementSharedData, resources]);
	const firstSelectedResourceUid = assetResources.find((resource) =>
		selectedResourceUids.has(resource.uid),
	)?.uid;

	useEffect(() => {
		if (tab !== "assets" || !firstSelectedResourceUid) return;
		const list = assetListRef.current;
		const selected = list?.querySelector<HTMLElement>("[data-selected]");
		if (!list || !selected) return;

		const listBounds = list.getBoundingClientRect();
		const selectedBounds = selected.getBoundingClientRect();
		if (selectedBounds.top < listBounds.top) {
			list.scrollTop += selectedBounds.top - listBounds.top;
		} else if (selectedBounds.bottom > listBounds.bottom) {
			list.scrollTop += selectedBounds.bottom - listBounds.bottom;
		}
	}, [firstSelectedResourceUid, tab]);

	return (
		<Tabs.Root
			ref={rootRef}
			value={tab}
			onValueChange={setTab}
			className="w-52 bg-background/80 backdrop-liquid rounded-lg shadow-lg flex flex-col overflow-hidden"
		>
			<div className="pl-3 pr-1 py-1 border-b border-border flex items-center shrink-0">
				<span className="flex-1 type-panel-title leading-5 text-muted-foreground">
					{t("assetPanel.assets")}
				</span>
				{tab === "assets" && (
					<Menu.Root onOpenChange={handleMenuOpenChange}>
						<BUIMenu.Trigger
							render={
								<IconButton
									$size="xs"
									$variant="ghost"
									aria-label={t("assetPanel.moreActions")}
								>
									<Ellipsis size={14} />
								</IconButton>
							}
						/>
						<Menu.Portal>
							<Menu.Positioner side="bottom" align="end" sideOffset={4}>
								<Menu.Popup>
									<Menu.Item
										disabled={!hasUnusedFiles}
										onClick={() => void handleRemoveUnusedFiles()}
									>
										<Trash2 size={14} />
										{t("assetPanel.removeUnused")}
									</Menu.Item>
								</Menu.Popup>
							</Menu.Positioner>
						</Menu.Portal>
					</Menu.Root>
				)}
			</div>
			<Tabs.List className="px-2 py-1 border-b border-border flex gap-1 shrink-0">
				<Tabs.Tab
					value="assets"
					className="type-label rounded px-2 py-0.5 text-muted-foreground hover:text-foreground data-active:bg-foreground/10 data-active:text-foreground"
				>
					{t("assetPanel.assets")}
				</Tabs.Tab>
				<Tabs.Tab
					value="artboards"
					className="type-label rounded px-2 py-0.5 text-muted-foreground hover:text-foreground data-active:bg-foreground/10 data-active:text-foreground"
				>
					{t("assetPanel.artboards")}
				</Tabs.Tab>
			</Tabs.List>

			<Tabs.Panel value="assets" className="min-h-0 flex-1 flex flex-col">
				{assetResources.length === 0 ? (
					<p className="px-3 py-2 text-xs text-muted-foreground">
						{t("assetPanel.noAssets")}
					</p>
				) : (
					<ul
						ref={assetListRef}
						className="min-h-0 flex-1 divide-y divide-border overflow-y-auto"
					>
						{assetResources.map((resource) => (
							<AssetRow
								key={resource.uid}
								uid={resource.uid}
								name={resource.name}
								type={resource.type}
								sourcePath={
									resource.type === "linked" ? resource.sourcePath : undefined
								}
								isReplaceable={
									isBinaryResource(resource) &&
									resource.mimeType.startsWith("image/")
								}
								isSelected={selectedResourceUids.has(resource.uid)}
								isMissing={status[resource.uid] === "missing"}
								onSelectElements={handleSelectElements}
								onReplace={handleReplaceFile}
							/>
						))}
					</ul>
				)}
			</Tabs.Panel>

			<Tabs.Panel value="artboards" className="min-h-0 flex-1 flex flex-col">
				<ArtboardList onFit={handleFitArtboard} />
			</Tabs.Panel>
		</Tabs.Root>
	);
}

/**
 * One file of the list. The panel renders on every change to the document, and
 * a row renders only when what it shows changed.
 */
const AssetRow = memo(function AssetRow({
	uid,
	name,
	type,
	sourcePath,
	isReplaceable,
	isSelected,
	isMissing,
	onSelectElements,
	onReplace,
}: {
	uid: string;
	name: string;
	type: DocumentResource["type"];
	sourcePath: string | undefined;
	isReplaceable: boolean;
	isSelected: boolean;
	isMissing: boolean;
	onSelectElements: (uid: string) => void;
	onReplace: (uid: string) => void;
}) {
	const t = useTranslation();
	return (
		<li
			data-selected={isSelected || undefined}
			className="flex items-center gap-1.5 py-0.5 pl-3 pr-1 data-selected:bg-accent/30"
		>
			{type === "linked" ? (
				<Link2
					className="shrink-0 text-muted-foreground"
					size={14}
					aria-label={t("assetPanel.linked")}
				>
					<title>{sourcePath}</title>
				</Link2>
			) : type === "external" ? (
				<ExternalLink
					className="shrink-0 text-muted-foreground"
					size={14}
					aria-label={t("assetPanel.external")}
				>
					<title>{t("assetPanel.external")}</title>
				</ExternalLink>
			) : (
				<Package
					className="shrink-0 text-muted-foreground"
					size={14}
					aria-label={t("assetPanel.embedded")}
				>
					<title>{t("assetPanel.embedded")}</title>
				</Package>
			)}
			<span className="min-w-0 flex-1 truncate text-xs">{name}</span>
			{isMissing && (
				<TriangleAlert
					className="shrink-0 text-yellow-500"
					size={14}
					aria-label={t("assetPanel.sourceMissing")}
				>
					<title>{t("assetPanel.sourceMissing")}</title>
				</TriangleAlert>
			)}
			<Menu.Root>
				<BUIMenu.Trigger
					render={
						<IconButton
							$size="xs"
							$variant="ghost"
							aria-label={t("assetPanel.moreActions")}
						>
							<Ellipsis size={14} />
						</IconButton>
					}
				/>
				<Menu.Portal>
					<Menu.Positioner side="bottom" align="end" sideOffset={4}>
						<Menu.Popup>
							<Menu.Item onClick={() => onSelectElements(uid)}>
								<SquareDashedMousePointer size={14} />
								{t("assetPanel.selectElements")}
							</Menu.Item>
							<Menu.Item
								disabled={!isReplaceable}
								onClick={() => onReplace(uid)}
							>
								<Replace size={14} />
								{t("assetPanel.replace")}
							</Menu.Item>
						</Menu.Popup>
					</Menu.Positioner>
				</Menu.Portal>
			</Menu.Root>
		</li>
	);
});

/**
 * The part of the canvas the panel's surface covers, as insets along the
 * canvas edges. A panel as wide as half the canvas or more is a sheet rising
 * from the bottom; a narrower one stands in a column on the side it is nearer.
 */
function coveredInsets(
	panel: DOMRect,
	canvas: DOMRect,
): Partial<Record<"right" | "bottom" | "left", number>> {
	if (panel.width >= canvas.width / 2) {
		return { bottom: canvas.bottom - panel.top };
	}

	return panel.left + panel.width / 2 < canvas.left + canvas.width / 2
		? { left: panel.right - canvas.left }
		: { right: canvas.right - panel.left };
}
