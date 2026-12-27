import { describe, expect, it, type Mock, vi } from "vitest";
import {
	AppearanceCache,
	type AppearanceCacheEntry,
	instanceAppearanceUid,
} from "./AppearanceCache";

type MockEntry = AppearanceCacheEntry & { destroy: Mock };

describe("AppearanceCache", () => {
	it("should return the stored entry for the same elementId and appearanceUid", () => {
		const cache = new AppearanceCache();
		const entry = makeEntry();

		cache.set("el-1", "extrude", entry);

		expect(cache.get("el-1", "extrude")).toBe(entry);
		expect(cache.get("el-1", "other-uid")).toBeUndefined();
		expect(cache.get("el-2", "extrude")).toBeUndefined();
	});

	it("should defer destroying the replaced entry until flushPendingDestroy when overwriting the same key", () => {
		const cache = new AppearanceCache();
		const oldEntry = makeEntry("old");
		const newEntry = makeEntry("new");

		cache.set("el-1", "extrude", oldEntry);
		cache.set("el-1", "extrude", newEntry);

		expect(oldEntry.destroy).not.toHaveBeenCalled();
		expect(cache.get("el-1", "extrude")).toBe(newEntry);

		cache.flushPendingDestroy();

		expect(oldEntry.destroy).toHaveBeenCalledTimes(1);
		expect(newEntry.destroy).not.toHaveBeenCalled();
	});

	it("should destroy a deleted entry only after flushPendingDestroy", () => {
		const cache = new AppearanceCache();
		const entry = makeEntry();
		cache.set("el-1", "extrude", entry);

		cache.delete("el-1::extrude");

		expect(cache.get("el-1", "extrude")).toBeUndefined();
		expect(entry.destroy).not.toHaveBeenCalled();

		cache.flushPendingDestroy();

		expect(entry.destroy).toHaveBeenCalledTimes(1);
	});

	it("should destroy entries removed via deleteMany after flushPendingDestroy", () => {
		const cache = new AppearanceCache();
		const entryA = makeEntry("a");
		const entryB = makeEntry("b");
		cache.set("el-1", "extrude", entryA);
		cache.set("el-2", "extrude", entryB);

		cache.deleteMany(["el-1::extrude", "el-2::extrude"]);

		expect(cache.get("el-1", "extrude")).toBeUndefined();
		expect(cache.get("el-2", "extrude")).toBeUndefined();
		expect(entryA.destroy).not.toHaveBeenCalled();
		expect(entryB.destroy).not.toHaveBeenCalled();

		cache.flushPendingDestroy();

		expect(entryA.destroy).toHaveBeenCalledTimes(1);
		expect(entryB.destroy).toHaveBeenCalledTimes(1);
	});

	it("should destroy all entries, including pending ones, on clear", () => {
		const cache = new AppearanceCache();
		const replacedEntry = makeEntry("replaced");
		const currentEntry = makeEntry("current");
		const otherEntry = makeEntry("other");
		cache.set("el-1", "extrude", replacedEntry);
		cache.set("el-1", "extrude", currentEntry);
		cache.set("el-2", "extrude", otherEntry);

		cache.clear();

		expect(replacedEntry.destroy).toHaveBeenCalledTimes(1);
		expect(currentEntry.destroy).toHaveBeenCalledTimes(1);
		expect(otherEntry.destroy).toHaveBeenCalledTimes(1);
		expect([...cache.keys()]).toEqual([]);
	});

	it("should expose keys in `elementId::appearanceUid` format", () => {
		const cache = new AppearanceCache();
		cache.set("el-1", "fx-a", makeEntry());
		cache.set("el-2", "fx-b", makeEntry());

		expect([...cache.keys()]).toEqual(["el-1::fx-a", "el-2::fx-b"]);
	});

	describe("keepOnly", () => {
		const uid = (index: number) => instanceAppearanceUid("extrude", index);
		const createBlendCache = () => {
			const cache = new AppearanceCache();
			const entries = [0, 1, 2].map((index) => makeEntry(`instance-${index}`));
			entries.forEach((entry, index) => {
				cache.set("blend-1", uid(index), entry);
			});
			cache.keepOnly("blend-1", "steps", new Set([uid(0), uid(1), uid(2)]));
			return { cache, entries };
		};

		it("should drop the entries that the element no longer has", () => {
			const { cache, entries } = createBlendCache();

			cache.keepOnly("blend-1", "steps", new Set([uid(0)]));
			cache.flushPendingDestroy();

			expect(cache.get("blend-1", uid(0))).toBe(entries[0]);
			expect(cache.get("blend-1", uid(1))).toBeUndefined();
			expect(entries.map(({ destroy }) => destroy.mock.calls.length)).toEqual([
				0, 1, 1,
			]);
		});

		it("should drop nothing while the entries stay the same", () => {
			const { cache } = createBlendCache();
			const deleteSpy = vi.spyOn(cache, "delete");

			cache.keepOnly("blend-1", "steps", new Set([uid(2), uid(1), uid(0)]));

			expect(deleteSpy).not.toHaveBeenCalled();
		});

		it("should leave other groups and other elements alone", () => {
			const { cache } = createBlendCache();
			const shadow = makeEntry("shadow");
			const other = makeEntry("other");
			cache.set("blend-1", "shadow", shadow);
			cache.keepOnly("blend-1", "shadows", new Set(["shadow"]));
			cache.set("blend-2", uid(1), other);
			cache.keepOnly("blend-2", "steps", new Set([uid(1)]));

			cache.keepOnly("blend-1", "steps", new Set());

			expect(cache.get("blend-1", "shadow")).toBe(shadow);
			expect(cache.get("blend-2", uid(1))).toBe(other);
			expect(cache.listKeptGroups()).toMatchObject([
				{ elementId: "blend-1", group: "shadows" },
				{ elementId: "blend-2", group: "steps" },
			]);
		});
	});

	describe("a recording", () => {
		it("should lose what it made when it is not submitted", () => {
			const cache = new AppearanceCache();
			const kept = makeEntry("kept");
			const lost = makeEntry("lost");
			cache.set("el-1", "kept", kept);
			cache.markRecorded("el-1", "kept");
			cache.commitRecorded();
			cache.set("el-1", "lost", lost);
			cache.markRecorded("el-1", "lost");

			cache.abortRecorded();
			cache.flushPendingDestroy();

			expect(cache.get("el-1", "kept")).toBe(kept);
			expect(cache.get("el-1", "lost")).toBeUndefined();
			expect(lost.destroy).toHaveBeenCalledTimes(1);
		});
	});
});

function makeEntry(hash = "hash"): MockEntry {
	return { hash, bytes: 100, destroy: vi.fn() };
}
