import type { Paplico } from "@paplico/core";
import type { Document } from "@paplico/core/schema";
import { proxy } from "valtio";
import type { FileHandle } from "@/infra/filesystem";
import { readLinkedImage, statLinkedImages } from "@/infra/linkedFiles.tauri";
import {
	documentSessionState,
	setExternalDocumentSession,
	setSnapshotDocumentSession,
} from "./documentSessionStore";
import {
	checkLinkedFiles,
	collectAssetElementIds,
	collectAssetResourceUids,
	linkedFilesState,
} from "./linkedFilesStore";

vi.mock("@/infra/linkedFiles.tauri", async (importOriginal) => ({
	...(await importOriginal<typeof import("@/infra/linkedFiles.tauri")>()),
	readLinkedImage: vi.fn(),
	statLinkedImages: vi.fn(),
}));

describe("collectAssetResourceUids", () => {
	it("should collect the files of images and 3D models, and leave brush textures out", () => {
		const document = {
			objects: {
				image: { id: "image", type: "image", resourceUid: "file-image" },
				view: { id: "view", type: "scene3d", sceneId: "scene" },
				stroke: {
					id: "stroke",
					type: "path",
					brushSettings: {
						tipSource: { kind: "file", resourceUid: "file-brush" },
					},
				},
			},
			scenes3d: {
				scene: {
					id: "scene",
					nodes: [
						{ id: "box", kind: "primitive", shape: "box" },
						{ id: "figure", kind: "figure", resourceUid: "file-vrm" },
						{ id: "mesh", kind: "mesh", resourceUid: "file-glb" },
					],
				},
			},
		} as unknown as Document;

		expect([...collectAssetResourceUids(document)].sort()).toEqual([
			"file-glb",
			"file-image",
			"file-vrm",
		]);
	});

	it("should leave out the models of a 3D scene no element shows", () => {
		const document = {
			objects: {},
			scenes3d: {
				scene: {
					id: "scene",
					nodes: [{ id: "figure", kind: "figure", resourceUid: "file-vrm" }],
				},
			},
		} as unknown as Document;

		expect([...collectAssetResourceUids(document)]).toEqual([]);
	});
});

describe("collectAssetElementIds", () => {
	const document = {
		objects: {
			a: { id: "a", type: "image", resourceUid: "file-image" },
			b: { id: "b", type: "image", resourceUid: "file-other" },
			c: { id: "c", type: "image", resourceUid: "file-image" },
			view: { id: "view", type: "scene3d", sceneId: "scene" },
		},
		scenes3d: {
			scene: {
				id: "scene",
				nodes: [{ id: "figure", kind: "figure", resourceUid: "file-vrm" }],
			},
		},
	} as unknown as Document;

	it("should return every image that shows the file", () => {
		expect(collectAssetElementIds(document, "file-image")).toEqual(["a", "c"]);
	});

	it("should return the 3D elements whose scene holds the file", () => {
		expect(collectAssetElementIds(document, "file-vrm")).toEqual(["view"]);
	});
});

describe("checkLinkedFiles", () => {
	const linkedFile = {
		uid: "file-linked",
		type: "linked" as const,
		name: "ref.png",
		mimeType: "image/png",
		hash: "hash-old",
		bin: new Uint8Array([1]),
		sourcePath: "/Users/me/ref.png",
	};

	function createPaplico(
		resources: Array<typeof linkedFile>,
		imageResourceUids: string[],
	): Paplico {
		return {
			uiState: proxy({
				document: {
					resources: Object.fromEntries(resources.map((r) => [r.uid, r])),
					objects: Object.fromEntries(
						imageResourceUids.map((resourceUid, index) => [
							`image-${index}`,
							{ id: `image-${index}`, type: "image", resourceUid },
						]),
					),
				},
			}),
		} as unknown as Paplico;
	}

	function sourceFile(): File {
		return new File([new Uint8Array([2])], "ref.png", { type: "image/png" });
	}

	beforeEach(() => {
		linkedFilesState.status = {};
		setSnapshotDocumentSession();
		vi.mocked(readLinkedImage).mockReset().mockResolvedValue(sourceFile());
		vi.mocked(statLinkedImages)
			.mockReset()
			.mockImplementation(async (paths) =>
				paths.map(() => ({ modifiedAt: 1, size: 1 })),
			);
	});

	it("should report a linked file whose source holds other bytes", async () => {
		const changed = await checkLinkedFiles(
			createPaplico([linkedFile], ["file-linked"]),
		);

		expect(changed.map(({ file }) => file.uid)).toEqual(["file-linked"]);
		expect(linkedFilesState.status).toEqual({ "file-linked": "changed" });
	});

	it("should mark a linked file whose source cannot be read as missing", async () => {
		vi.mocked(statLinkedImages).mockResolvedValue([null]);

		const changed = await checkLinkedFiles(
			createPaplico([linkedFile], ["file-linked"]),
		);

		expect(changed).toEqual([]);
		expect(linkedFilesState.status).toEqual({ "file-linked": "missing" });
		expect(readLinkedImage).not.toHaveBeenCalled();
	});

	it("should leave out a linked file no element uses", async () => {
		const changed = await checkLinkedFiles(createPaplico([linkedFile], []));

		expect(changed).toEqual([]);
		expect(linkedFilesState.status).toEqual({});
		expect(statLinkedImages).toHaveBeenCalledWith([]);
	});

	it("should not read a source whose date and size are as they were", async () => {
		const paplico = createPaplico([linkedFile], ["file-linked"]);
		await checkLinkedFiles(paplico);

		const changed = await checkLinkedFiles(paplico);

		expect(readLinkedImage).toHaveBeenCalledTimes(1);
		expect(changed.map(({ file }) => file.uid)).toEqual(["file-linked"]);
	});

	it("should read a source again once its date changed", async () => {
		const paplico = createPaplico([linkedFile], ["file-linked"]);
		await checkLinkedFiles(paplico);
		vi.mocked(statLinkedImages).mockResolvedValue([{ modifiedAt: 2, size: 1 }]);

		await checkLinkedFiles(paplico);

		expect(readLinkedImage).toHaveBeenCalledTimes(2);
	});

	it.each([
		"\\\\server\\share\\ref.png",
		"\\??\\UNC\\server\\share\\ref.png",
	])("should never read the stored path %s", async (sourcePath) => {
		const changed = await checkLinkedFiles(
			createPaplico([{ ...linkedFile, sourcePath }], ["file-linked"]),
		);

		expect(changed).toEqual([]);
		expect(linkedFilesState.status).toEqual({ "file-linked": "missing" });
		expect(statLinkedImages).toHaveBeenCalledWith([]);
		expect(readLinkedImage).not.toHaveBeenCalled();
	});

	it.each([
		[
			"/Users/me/art/doc.papf",
			"../../../../..///evil/s/ref.png",
			"/evil/s/ref.png",
		],
		[
			"C:\\Users\\me\\doc.papf",
			"..\\..\\..\\..\\\\evil\\s\\ref.png",
			"C:/evil/s/ref.png",
		],
		[
			"\\\\server\\share\\doc.papf",
			"../../../evil/s/ref.png",
			"//server/share/evil/s/ref.png",
		],
	])("should keep a relative path from %s off another machine", async (documentPath, sourcePath, readPath) => {
		setExternalDocumentSession({ handle: documentPath } as FileHandle);

		await checkLinkedFiles(
			createPaplico([{ ...linkedFile, sourcePath }], ["file-linked"]),
		);

		expect(statLinkedImages).toHaveBeenCalledWith([readPath]);
		expect(vi.mocked(readLinkedImage).mock.calls[0][0]).toBe(readPath);
	});

	it("should record and report nothing when another document opens during the check", async () => {
		vi.mocked(readLinkedImage).mockImplementation(async () => {
			setSnapshotDocumentSession();
			return null;
		});
		const identity = documentSessionState.identity;

		const changed = await checkLinkedFiles(
			createPaplico([linkedFile], ["file-linked"]),
		);

		expect(documentSessionState.identity).not.toBe(identity);
		expect(changed).toEqual([]);
		expect(linkedFilesState.status).toEqual({});
	});
});
