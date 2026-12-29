import { documentMigrator } from "@paplico/migrations";
import { describe, expect, it } from "vitest";
import { createIdentityTransform } from "../document/factory";
import {
	type AnyArtObject,
	type Group,
	getTransform,
	type Path,
} from "../schema";
import {
	decodeElementsPayload,
	encodeElementsPayload,
	LEGACY_PAPLICO_ELEMENTS_MIME,
	PAPLICO_ELEMENTS_MIME,
	readClipboardElements,
} from "./clipboardPayload";
import { LATEST_SCHEMA_VERSION } from "./documentMigration";

const ROTATED = { ...createIdentityTransform(), rotation: 0.5, scaleX: 1.5 };

describe("clipboard elements payload", () => {
	it("should hand back what was encoded", () => {
		const path = makePath("p");

		const decoded = decodeElementsPayload(
			PAPLICO_ELEMENTS_MIME,
			encodeElementsPayload([path]),
			documentMigrator,
		);

		expect(decoded?.objects).toEqual([path]);
	});

	it("should hand back the artboard corner it was encoded with", () => {
		const decoded = decodeElementsPayload(
			PAPLICO_ELEMENTS_MIME,
			encodeElementsPayload([makePath("p")], { x: -50, y: 50 }),
			documentMigrator,
		);

		expect(decoded?.artboardOrigin).toEqual({ x: -50, y: 50 });
	});

	it("should preserve external resource descriptors for cross-document paste", () => {
		const ext = {
			uid: "ext-1",
			type: "external" as const,
			name: "clip.mp4",
			providerId: "polka:video",
			data: { clipId: "c1" },
		};
		const decoded = decodeElementsPayload(
			PAPLICO_ELEMENTS_MIME,
			encodeElementsPayload([makePath("p")], undefined, [ext]),
			documentMigrator,
		);

		expect(decoded?.externalResources).toEqual([ext]);
	});

	it("should drop external resource descriptors with an empty uid or missing providerId", () => {
		const json = JSON.stringify({
			version: LATEST_SCHEMA_VERSION,
			objects: [makePath("p")],
			externalResources: [
				{
					uid: "",
					type: "external",
					name: "empty.mp4",
					providerId: "polka:video",
					data: null,
				},
				{
					uid: "ext-bad",
					type: "external",
					name: "bad.mp4",
				},
			],
		});

		const decoded = decodeElementsPayload(
			PAPLICO_ELEMENTS_MIME,
			json,
			documentMigrator,
		);
		expect(decoded?.externalResources).toBeUndefined();
	});

	it("should carry shared data and drop entries that are not", () => {
		const shared = {
			id: "scene",
			customType: "example/chart",
			name: "Room",
			data: { nodes: [1] },
			resourceUids: ["model"],
		};
		const json = JSON.parse(
			encodeElementsPayload([makePath("p")], undefined, undefined, {
				documentId: "doc",
				customElementSharedData: [shared],
			}),
		);
		json.customElementSharedData.push(null, {
			id: "broken",
			customType: "x",
			data: [],
		});

		const decoded = decodeElementsPayload(
			PAPLICO_ELEMENTS_MIME,
			JSON.stringify(json),
			documentMigrator,
		);

		expect(decoded?.customElementSharedData).toEqual([shared]);
		expect(decoded?.documentId).toBe("doc");
	});

	it("should bring a legacy entry up to the latest schema", () => {
		const group = makeGroup("g", ["p"], ROTATED);
		const path = makePath("p");

		const decoded = decodeElementsPayload(
			LEGACY_PAPLICO_ELEMENTS_MIME,
			JSON.stringify([group, path]),
			documentMigrator,
		);

		// The transform origin migration keeps the turned group; its child,
		// whose geometry sits on the origin, stays where it is.
		expect(decoded?.objects.map((obj) => obj.id)).toEqual(["g", "p"]);
		expect(getTransform(decoded!.objects[0])).toEqual(ROTATED);
		expect(getTransform(decoded!.objects[1])).toEqual(
			createIdentityTransform(),
		);
	});

	it("should refuse an entry written by a newer client", () => {
		const json = JSON.stringify({
			version: LATEST_SCHEMA_VERSION + 1,
			objects: [makePath("p")],
		});

		expect(
			decodeElementsPayload(PAPLICO_ELEMENTS_MIME, json, documentMigrator),
		).toBeNull();
	});

	it("should not read elements of an older schema without a migrator", () => {
		expect(
			decodeElementsPayload(
				LEGACY_PAPLICO_ELEMENTS_MIME,
				JSON.stringify([makePath("p")]),
				undefined,
			),
		).toBeNull();
	});

	describe("readClipboardElements", () => {
		it("should prefer the versioned entry of an item", async () => {
			const item = clipboardItem({
				[LEGACY_PAPLICO_ELEMENTS_MIME]: JSON.stringify([makePath("legacy")]),
				[PAPLICO_ELEMENTS_MIME]: encodeElementsPayload([makePath("current")]),
			});

			const elements = await readClipboardElements([item], documentMigrator);

			expect(elements?.objects.map((obj) => obj.id)).toEqual(["current"]);
		});

		it("should return null when no item carries elements", async () => {
			const item = clipboardItem({ "text/plain": "hello" });

			expect(await readClipboardElements([item], documentMigrator)).toBeNull();
		});
	});
});

function clipboardItem(entries: Record<string, string>): ClipboardItem {
	return {
		types: Object.keys(entries),
		getType: async (type: string) => new Blob([entries[type]], { type }),
	} as unknown as ClipboardItem;
}

function makePath(id: string): Path {
	return {
		type: "path",
		id,
		segments: [],
		opacity: 1,
		blendMode: "normal",
		transform: createIdentityTransform(),
	};
}

function makeGroup(
	id: string,
	childIds: string[],
	transform: AnyArtObject["transform"],
): Group {
	return {
		type: "group",
		id,
		childIds,
		opacity: 1,
		blendMode: "normal",
		transform,
	};
}
