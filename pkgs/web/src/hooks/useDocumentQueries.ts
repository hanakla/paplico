import { useState } from "react";
import { useSnapshot } from "valtio";
import type {
	DocumentMeta,
	DocumentSnapshotMeta,
} from "@/infra/documentDB.types";
import { useTranslation } from "@/locales";
import {
	documentNameFromFile,
	documentSessionState,
} from "@/stores/documentSessionStore";
import {
	countDocumentRevisions,
	documentManagerState,
	documentStorageState,
	getCurrentSnapshotMeta,
	listDocumentMetas,
	listDocumentRevisions,
	loadDocumentMeta,
} from "@/stores/documentStore";
import { useAsyncEffect } from "@/utils/hooks";

/** All data needed for the document list dialog. */
export function useDocumentListData(): {
	documents: DocumentMeta[] | undefined;
	revisionCounts: Record<string, number> | undefined;
} {
	const { changeCount } = useSnapshot(documentStorageState);
	const [data, setData] = useState<{
		documents: DocumentMeta[];
		revisionCounts: Record<string, number>;
	}>();

	useAsyncEffect(
		async (signal) => {
			const [documents, revisionCounts] = await Promise.all([
				listDocumentMetas(),
				countDocumentRevisions(),
			]);
			if (signal.aborted) return;
			setData({ documents, revisionCounts });
		},
		[changeCount],
	);

	return {
		documents: data?.documents,
		revisionCounts: data?.revisionCounts,
	};
}

/** What the list shows of the snapshots of each document whose history has been opened. */
export function useDocumentHistories(docIds: string[]): {
	revisions: Record<string, DocumentSnapshotMeta[]> | undefined;
	currentSnapshots: Record<string, DocumentSnapshotMeta> | undefined;
} {
	const { changeCount } = useSnapshot(documentStorageState);
	const [histories, setHistories] = useState<{
		revisions: Record<string, DocumentSnapshotMeta[]>;
		currentSnapshots: Record<string, DocumentSnapshotMeta>;
	}>();

	useAsyncEffect(
		async (signal) => {
			const revisions: Record<string, DocumentSnapshotMeta[]> = {};
			const currentSnapshots: Record<string, DocumentSnapshotMeta> = {};
			for (const docId of docIds) {
				revisions[docId] = await listDocumentRevisions(docId);
				const currentSnapshot = await getCurrentSnapshotMeta(docId);
				if (currentSnapshot) currentSnapshots[docId] = currentSnapshot;
			}
			if (signal.aborted) return;
			// A closing row is still on screen, so its history must not go away.
			setHistories((loaded) => ({
				revisions: { ...loaded?.revisions, ...revisions },
				currentSnapshots: { ...loaded?.currentSnapshots, ...currentSnapshots },
			}));
		},
		[docIds, changeCount],
	);

	return {
		revisions: histories?.revisions,
		currentSnapshots: histories?.currentSnapshots,
	};
}

/**
 * Name the open document goes by: the file manual saves write to, then the
 * stored document's name, then a placeholder.
 */
export function useCurrentDocumentName(): string {
	const t = useTranslation();
	const { fileHandle } = useSnapshot(documentSessionState);
	const { currentDocumentId } = useSnapshot(documentManagerState);
	const { changeCount } = useSnapshot(documentStorageState);
	const [storedName, setStoredName] = useState<string>();

	useAsyncEffect(
		async (signal) => {
			const meta = currentDocumentId
				? await loadDocumentMeta(currentDocumentId)
				: null;
			if (signal.aborted) return;
			setStoredName(meta?.name);
		},
		[currentDocumentId, changeCount],
	);

	if (fileHandle) return documentNameFromFile(fileHandle.file);
	return storedName ?? t("menubar.untitledDocument");
}
