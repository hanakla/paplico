import type { Paplico } from "@paplico/core";
import { createEmbeddedImageFile } from "@paplico/core/document";
import type {
	AnyArtObject,
	BinaryDocumentResource,
	Document,
	LinkedFile,
} from "@paplico/core/schema";
import { proxy, type Snapshot, snapshot } from "valtio";
import { FileSystem, nativePathOf } from "@/infra/filesystem";
import {
	fileName,
	isLocalPath,
	LINKED_IMAGE_TYPES,
	type LinkedImageStat,
	linkedImageType,
	readLinkedImage,
	resolveLinkedSourcePath,
	statLinkedImages,
	toLinkedSourcePath,
} from "@/infra/linkedFiles.tauri";
import { documentPath, documentSessionState } from "./documentSessionStore";

/** How a linked file differs from the bytes the document holds. */
type LinkedFileStatus = "missing" | "changed";

/** The part of a document that says which files its elements show. */
type AssetSource = Snapshot<
	Pick<Document, "objects" | "customElementSharedData">
>;

const NO_UIDS: readonly string[] = [];

/** Linked files that differ from their source, by EmbeddedFile.uid. */
export const linkedFilesState = proxy<{
	status: Record<string, LinkedFileStatus>;
}>({ status: {} });

/**
 * What the last check read from the source of each linked file, by
 * EmbeddedFile.uid. A source whose path, date and size still match is not
 * read again.
 */
const seenSources = new Map<
	string,
	LinkedImageStat & { path: string; hash: string }
>();

/** The document session `seenSources` belongs to. */
let seenIdentity: string | null = null;

/**
 * Places images dropped from the OS at a viewport position in CSS pixels,
 * each linked to the file it came from.
 */
export async function placeDroppedImages(
	paplico: Paplico,
	paths: string[],
	position: { x: number; y: number },
): Promise<void> {
	for (const path of paths) {
		const type = linkedImageType(path);
		if (!type) continue;

		const file = await readLinkedImage(path, { name: fileName(path), type });
		if (!file) continue;

		await paplico.dropImageFile(
			file,
			position.x,
			position.y,
			toLinkedSourcePath(path, documentPath()),
		);
	}
}

/**
 * Compares the linked files the elements show with their sources and records
 * the outcome in `linkedFilesState`. Returns the files whose source now holds
 * other bytes, each with the hash of those bytes. A check that another
 * document opened during records and returns nothing.
 */
export async function checkLinkedFiles(
	paplico: Paplico,
): Promise<Array<{ file: LinkedFile; sourceHash: string }>> {
	const { identity } = documentSessionState;
	if (seenIdentity !== identity) {
		seenSources.clear();
		seenIdentity = identity;
	}

	const { document } = snapshot(paplico.uiState);
	const used = collectAssetResourceUids(document);
	const fromPath = documentPath();
	const linked = Object.values(document.resources)
		.filter(
			(resource): resource is Snapshot<LinkedFile> =>
				resource.type === "linked" && used.has(resource.uid),
		)
		.map((file) => ({ file, path: readablePath(file, fromPath) }));
	const stats = await statLinkedImages(
		linked.flatMap(({ path }) => (path === null ? [] : [path])),
	);

	const status: Record<string, LinkedFileStatus> = {};
	const changed: Array<{ file: LinkedFile; sourceHash: string }> = [];
	let statIndex = 0;

	for (const { file, path } of linked) {
		const stat = path === null ? null : stats[statIndex++];
		const hash = path && stat && (await sourceHash(file, path, stat));
		if (!hash) {
			status[file.uid] = "missing";
			continue;
		}
		if (hash === file.hash) continue;

		status[file.uid] = "changed";
		changed.push({ file: file as LinkedFile, sourceHash: hash });
	}

	if (documentSessionState.identity !== identity) return [];

	linkedFilesState.status = status;
	return changed;
}

/** Shows the current bytes of the source in every image that uses the file. */
export async function updateLinkedFile(
	paplico: Paplico,
	file: LinkedFile,
): Promise<void> {
	const path = readablePath(file, documentPath());
	const source =
		path &&
		(await readLinkedImage(path, { name: file.name, type: file.mimeType }));
	if (!source) return;

	replaceFile(paplico, file.uid, {
		...(await createEmbeddedImageFile(source)),
		type: "linked",
		sourcePath: file.sourcePath,
	});
}

/**
 * Lets the user pick the image that takes the place of `file`. A linked file
 * stays linked, to the picked image, where the platform names its path.
 */
export async function replaceAssetFile(
	paplico: Paplico,
	file: Snapshot<BinaryDocumentResource>,
): Promise<void> {
	const picked = await FileSystem.openFileDialog({
		id: "asset-replace",
		types: [
			{
				description: "Image Files",
				accept: {
					"image/*": Object.keys(LINKED_IMAGE_TYPES).map(
						(extension): `.${string}` => `.${extension}`,
					),
				},
			},
		],
	});
	if (!picked) return;

	const path = nativePathOf(picked);
	const image = new File([picked.file], picked.file.name, {
		type:
			picked.file.type || linkedImageType(picked.file.name) || file.mimeType,
	});
	const embedded = await createEmbeddedImageFile(image);
	replaceFile(
		paplico,
		file.uid,
		file.type === "linked" && path
			? {
					...embedded,
					type: "linked",
					sourcePath: toLinkedSourcePath(path, documentPath()),
				}
			: embedded,
	);
}

/**
 * Uids of the resources the elements of a document show: images and the files
 * of custom elements and of the data they share. Brush textures are left out.
 */
export function collectAssetResourceUids(document: AssetSource): Set<string> {
	const uids = new Set<string>();
	for (const element of Object.values(document.objects)) {
		for (const uid of assetResourceUidsOf(element, document)) uids.add(uid);
	}
	return uids;
}

/**
 * Ids of the elements that show the resource `uid`: its images and the custom
 * elements that use it, also through the data they share.
 */
export function collectAssetElementIds(
	document: AssetSource,
	uid: string,
): string[] {
	return Object.values(document.objects)
		.filter((element) => assetResourceUidsOf(element, document).includes(uid))
		.map((element) => element.id);
}

/** Uids of the resources one element shows. */
function assetResourceUidsOf(
	element: Snapshot<AnyArtObject>,
	document: AssetSource,
): readonly string[] {
	if (element.type === "image") return [element.resourceUid];
	if (element.type !== "custom") return NO_UIDS;

	const shared =
		element.sharedDataId === undefined
			? undefined
			: document.customElementSharedData?.[element.sharedDataId];
	return [
		...(element.resourceUids ?? NO_UIDS),
		...(shared?.resourceUids ?? NO_UIDS),
	];
}

/**
 * The native path the source of a linked file is read from. `null` when the
 * path cannot be resolved, and for a stored path that may start at another
 * machine: a document could name any server there, and reading connects to
 * it. A relative path from a document on a shared folder is still read.
 */
function readablePath(
	file: Pick<LinkedFile, "sourcePath">,
	fromPath: string | null,
): string | null {
	if (!file.sourcePath || !isLocalPath(file.sourcePath)) return null;
	return resolveLinkedSourcePath(file.sourcePath, fromPath);
}

/**
 * The hash of the bytes at the source of a linked file, read only when the
 * source changed since the last check. `null` when it cannot be read.
 */
async function sourceHash(
	file: Pick<LinkedFile, "uid" | "name" | "mimeType">,
	path: string,
	stat: LinkedImageStat,
): Promise<string | null> {
	const seen = seenSources.get(file.uid);
	if (
		seen?.path === path &&
		seen.modifiedAt === stat.modifiedAt &&
		seen.size === stat.size
	) {
		return seen.hash;
	}

	const source = await readLinkedImage(path, {
		name: file.name,
		type: file.mimeType,
	});
	if (!source) return null;

	const { hash } = await createEmbeddedImageFile(source);
	seenSources.set(file.uid, { ...stat, path, hash });
	return hash;
}

/**
 * Shows `replacement` in every image that uses the file `uid`. Nothing
 * happens when the document holding the file was closed while the
 * replacement was being read or picked.
 */
function replaceFile(
	paplico: Paplico,
	uid: string,
	replacement: BinaryDocumentResource,
): void {
	if (!(uid in paplico.uiState.document.resources)) {
		return;
	}

	paplico.commands.replaceEmbeddedFile(uid, replacement);

	delete linkedFilesState.status[uid];
}
