import { proxy, snapshot } from "valtio/vanilla";
import { describe, expect, it } from "vitest";
import { createCustomElement } from "../../document/factory";
import {
	type AnyArtObject,
	type DefEntry,
	type Document,
	type EmbeddedFile,
	type Group,
	IDENTITY_TRANSFORM,
	type ImageObject,
	type Layer,
	type Path,
	type Viewport,
} from "../../schema";
import { flatLayerList } from "../../testUtils/mockElements";
import type { TimelapseData } from "../../timelapse/types";
import { gcDocument } from "./gc";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const defaultViewport: Viewport = { x: 0, y: 0, zoom: 1, rotation: 0 };

function makeMinimalDoc(overrides: Partial<Document> = {}): Document {
	return {
		id: "test-doc-id",
		objects: {},
		...flatLayerList([]),
		viewport: defaultViewport,
		resources: {},
		artboards: [],
		brushPresets: [],
		units: "px",
		...overrides,
	};
}

function makeLayer(id: string, elementIds: string[]): Layer {
	return {
		type: "layer",
		id,
		name: id,
		elementIds,
		opacity: 1,
		blendMode: "normal",
		visible: true,
		locked: false,
	};
}

function makePath(id: string, overrides: Partial<Path> = {}): Path {
	return {
		id,
		type: "path",
		opacity: 1,
		blendMode: "normal",
		transform: IDENTITY_TRANSFORM,
		segments: [],
		...overrides,
	};
}

function makeGroup(
	id: string,
	childIds: string[],
	overrides: Partial<Group> = {},
): Group {
	return {
		id,
		type: "group",
		opacity: 1,
		blendMode: "normal",
		transform: IDENTITY_TRANSFORM,
		childIds,
		...overrides,
	};
}

function makeImage(
	id: string,
	resourceUid: string,
	overrides: Partial<ImageObject> = {},
): ImageObject {
	return {
		id,
		type: "image",
		opacity: 1,
		blendMode: "normal",
		transform: IDENTITY_TRANSFORM,
		resourceUid,
		x: 0,
		y: 0,
		width: 1,
		height: 1,
		...overrides,
	};
}

function makeFile(
	uid: string,
	data: Uint8Array,
	mime = "application/octet-stream",
): EmbeddedFile {
	return {
		uid,
		type: "file",
		name: `${uid}.bin`,
		mimeType: mime,
		hash: `sha256-${uid}`,
		bin: data,
	};
}

function makeTimelapse(count: number): TimelapseData {
	return {
		version: 2,
		entries: Array.from({ length: count }, (_, i) => ({
			t: i * 100,
			u: new Uint8Array([i & 0xff, (i >> 8) & 0xff]),
		})),
	};
}

function objectsMap(...objs: AnyArtObject[]): Record<string, AnyArtObject> {
	return Object.fromEntries(objs.map((o) => [o.id, o]));
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("gcDocument", () => {
	it("removes ArtObjects unreachable from layer/def roots", () => {
		const reachable = makePath("reachable");
		const orphan = makePath("orphan");
		const doc = makeMinimalDoc({
			objects: objectsMap(reachable, orphan),
			...flatLayerList([makeLayer("layer-1", ["reachable"])]),
		});

		const result = gcDocument(doc);

		expect(result.document.objects).toEqual({ reachable });
		expect(result.deletedObjectIds).toEqual(["orphan"]);
	});

	it("removes resources not referenced by any surviving resourceUid", () => {
		const usedFile = makeFile("used", new Uint8Array([1]));
		const orphanFile = makeFile("orphan-file", new Uint8Array([2]));
		const image = makeImage("img-1", "used");
		const doc = makeMinimalDoc({
			objects: objectsMap(image),
			...flatLayerList([makeLayer("layer-1", ["img-1"])]),
			resources: { [usedFile.uid]: usedFile, [orphanFile.uid]: orphanFile },
		});

		const result = gcDocument(doc);

		expect(result.document.resources).toEqual({ [usedFile.uid]: usedFile });
		expect(result.deletedResourceUids).toEqual(["orphan-file"]);
	});

	it("keeps embedded files referenced only by an appearance preset", () => {
		const textureFile = makeFile("preset-texture", new Uint8Array([1]));
		const doc = makeMinimalDoc({
			resources: { [textureFile.uid]: textureFile },
			appearancePresets: [
				{
					uid: "ap-1",
					name: "Textured",
					filters: [
						{
							uid: "f-1",
							processor: "stroke",
							opacity: 1,
							blendMode: "normal",
							paramData: {
								version: "1",
								params: { brushSettings: { resourceUid: "preset-texture" } },
							},
						},
					],
				},
			],
		});

		const result = gcDocument(doc);

		expect(result.document.resources).toEqual({
			[textureFile.uid]: textureFile,
		});
	});

	it("keeps objects reachable only via mask.elementIds", () => {
		const maskContent = makePath("mask-content");
		const owner = makePath("owner", {
			mask: { elementIds: ["mask-content"] },
		});
		const doc = makeMinimalDoc({
			objects: objectsMap(owner, maskContent),
			...flatLayerList([makeLayer("layer-1", ["owner"])]),
		});

		const result = gcDocument(doc);

		expect(Object.keys(result.document.objects).sort()).toEqual([
			"mask-content",
			"owner",
		]);
		expect(result.deletedObjectIds).toEqual([]);
	});

	it("keeps objects reachable only via defs[].rootElementIds", () => {
		const defRoot = makePath("def-root");
		const defEntry: DefEntry = {
			id: "def-1",
			kind: "pattern",
			rootElementIds: ["def-root"],
		};
		const doc = makeMinimalDoc({
			objects: objectsMap(defRoot),
			defs: { "def-1": defEntry },
		});

		const result = gcDocument(doc);

		expect(result.document.objects).toEqual({ "def-root": defRoot });
		expect(result.deletedObjectIds).toEqual([]);
	});

	it("is a no-op when nothing is garbage", () => {
		const path1 = makePath("path-1");
		const group = makeGroup("group-1", ["path-1"]);
		const file = makeFile("file-1", new Uint8Array([1, 2, 3]));
		const image = makeImage("img-1", "file-1");
		const doc = makeMinimalDoc({
			objects: objectsMap(path1, group, image),
			...flatLayerList([makeLayer("layer-1", ["group-1", "img-1"])]),
			resources: { [file.uid]: file },
		});

		const result = gcDocument(doc);

		expect(result.deletedObjectIds).toEqual([]);
		expect(result.deletedResourceUids).toEqual([]);
		expect(result.document.objects).toEqual(doc.objects);
		expect(result.document.resources).toEqual(doc.resources);
	});

	it("passes timelapse data through untouched while sweeping garbage", () => {
		const orphan = makePath("orphan");
		const timelapse = makeTimelapse(3);
		const doc = makeMinimalDoc({
			objects: objectsMap(orphan),
			timelapse,
		});

		const result = gcDocument(doc);

		expect(result.deletedObjectIds).toEqual(["orphan"]);
		expect(result.document.timelapse).toBe(timelapse);
	});

	it("keeps the files in the resourceUids of a custom element and does not search its data", () => {
		const file = (uid: string): EmbeddedFile => ({
			uid,
			type: "file",
			name: uid,
			mimeType: "model/gltf-binary",
			hash: uid,
			bin: new Uint8Array(),
		});
		const element = createCustomElement({
			customType: "example/model",
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			data: { model: { resourceUid: "in-data" } },
			resourceUids: ["listed"],
		});
		const doc = makeMinimalDoc({
			objects: objectsMap(element),
			...flatLayerList([makeLayer("layer-1", [element.id])]),
			resources: { listed: file("listed"), "in-data": file("in-data") },
		});

		const result = gcDocument(doc);

		expect(Object.keys(result.document.resources)).toEqual(["listed"]);
		expect(result.document.objects[element.id]).toEqual(element);
	});

	it("handles a Valtio-proxied document via snapshot (matches exportDocument path)", () => {
		const reachable = makePath("reachable");
		const orphan = makePath("orphan");
		const store = proxy({
			document: makeMinimalDoc({
				objects: objectsMap(reachable, orphan),
				...flatLayerList([makeLayer("layer-1", ["reachable"])]),
			}),
		});

		const doc = snapshot(store).document as Document;
		const result = gcDocument(doc);

		expect(Object.keys(result.document.objects)).toEqual(["reachable"]);
		expect(result.deletedObjectIds).toEqual(["orphan"]);
	});
});
