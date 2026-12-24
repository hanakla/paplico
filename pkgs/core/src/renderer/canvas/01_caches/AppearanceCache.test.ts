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

	describe("pruneInstances", () => {
		it("should destroy the entries of instances beyond the live count", () => {
			// A blend that dropped from 3 interpolated instances to 1: nothing ever
			// asks for the high indices again, and element-liveness pruning cannot
			// see them because the blend itself is still there.
			const cache = new AppearanceCache();
			const kept = makeEntry("instance-0");
			const dropped1 = makeEntry("instance-1");
			const dropped2 = makeEntry("instance-2");
			cache.set("blend-1", instanceAppearanceUid("extrude", 0), kept);
			cache.set("blend-1", instanceAppearanceUid("extrude", 1), dropped1);
			cache.set("blend-1", instanceAppearanceUid("extrude", 2), dropped2);

			cache.pruneInstances("blend-1", "extrude", 1);

			expect(cache.get("blend-1", instanceAppearanceUid("extrude", 0))).toBe(
				kept,
			);
			expect(
				cache.get("blend-1", instanceAppearanceUid("extrude", 1)),
			).toBeUndefined();
			expect(
				cache.get("blend-1", instanceAppearanceUid("extrude", 2)),
			).toBeUndefined();

			cache.flushPendingDestroy();

			expect(dropped1.destroy).toHaveBeenCalledTimes(1);
			expect(dropped2.destroy).toHaveBeenCalledTimes(1);
			expect(kept.destroy).not.toHaveBeenCalled();
		});

		it("should walk only the vanished indices, and nothing while the count holds", () => {
			// Producers call this every frame, so a steady blend must cost a
			// lookup — not a scan of the whole cache and not a delete.
			const cache = new AppearanceCache();
			for (let i = 0; i < 3; i++) {
				cache.set("blend-1", instanceAppearanceUid("extrude", i), makeEntry());
			}
			cache.pruneInstances("blend-1", "extrude", 3);

			const deleteSpy = vi.spyOn(cache, "delete");
			cache.pruneInstances("blend-1", "extrude", 3);
			expect(deleteSpy).not.toHaveBeenCalled();

			cache.pruneInstances("blend-1", "extrude", 1);

			expect(deleteSpy.mock.calls.map(([key]) => key)).toEqual([
				`blend-1::${instanceAppearanceUid("extrude", 1)}`,
				`blend-1::${instanceAppearanceUid("extrude", 2)}`,
			]);
		});

		it("should leave the un-suffixed appearance and other elements alone", () => {
			const cache = new AppearanceCache();
			const plain = makeEntry("plain");
			const otherElement = makeEntry("other-element");
			const otherAppearance = makeEntry("other-appearance");
			cache.set("blend-1", "extrude", plain);
			cache.set("blend-2", instanceAppearanceUid("extrude", 4), otherElement);
			cache.set("blend-1", instanceAppearanceUid("shadow", 4), otherAppearance);

			cache.pruneInstances("blend-1", "extrude", 0);
			cache.flushPendingDestroy();

			expect(cache.get("blend-1", "extrude")).toBe(plain);
			expect(cache.get("blend-2", instanceAppearanceUid("extrude", 4))).toBe(
				otherElement,
			);
			expect(cache.get("blend-1", instanceAppearanceUid("shadow", 4))).toBe(
				otherAppearance,
			);
		});
	});
});

function makeEntry(hash = "hash"): MockEntry {
	return { hash, bytes: 100, destroy: vi.fn() };
}
