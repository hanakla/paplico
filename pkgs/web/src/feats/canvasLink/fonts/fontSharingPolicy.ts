/**
 * Which fonts a hosting device hands to the other devices in its room: only
 * those its document is set in, and only those whose license lets them travel
 * with a document.
 */

import type { Document } from "@paplico/core/schema";
import type { LoadedFont } from "@paplico/core/typography";

/** Whether a text in `document` names the local font `fontId`. */
export function isLocalFontUsedInDocument(
	document: Pick<Document, "objects">,
	fontId: string,
): boolean {
	return Object.values(document.objects).some(
		(object) =>
			object?.type === "text" &&
			[
				object.defaultStyle.fontSource,
				...object.content.paragraphs.flatMap((paragraph) =>
					paragraph.runs.map((run) => run.style.fontSource),
				),
			].some(
				(source) => source.loaderId === "local" && source.fontId === fontId,
			),
	);
}

/**
 * Reads the OS/2 `fsType` flags. A font marked restricted, with no looser flag
 * beside it, and a font that allows only its bitmaps to be embedded, may not
 * leave the device it is installed on.
 */
export function allowsEmbedding(font: LoadedFont): boolean {
	// fontkit decodes fsType, but its typings leave the field out.
	const fsType = (
		font.fontkit["OS/2"] as { fsType?: EmbeddingFlags } | undefined
	)?.fsType;
	if (!fsType) return true;
	if (fsType.bitmapOnly) return false;

	return !fsType.noEmbedding || fsType.viewOnly || fsType.editable;
}

/** The fsType bits fontkit names, as it decodes them. */
type EmbeddingFlags = {
	noEmbedding: boolean;
	viewOnly: boolean;
	editable: boolean;
	bitmapOnly: boolean;
};
