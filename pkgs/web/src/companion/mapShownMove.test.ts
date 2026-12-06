import { describe, expect, it } from "vitest";
import { mapShownMove } from "./mapShownMove";

describe("mapShownMove", () => {
	const all = ["a", "hidden", "b", "c"];
	const shown = ["a", "b", "c"];

	it("should move an item below a hidden one to where the remote put it", () => {
		const move = mapShownMove(all, shown, (item) => item === "a", 1);

		expect(shownOrderAfter(move, all, shown)).toEqual(["b", "a", "c"]);
	});

	it("should move an item above a hidden one to where the remote put it", () => {
		const move = mapShownMove(all, shown, (item) => item === "b", 0);

		expect(shownOrderAfter(move, all, shown)).toEqual(["b", "a", "c"]);
	});

	it("should map straight through when nothing is hidden", () => {
		const move = mapShownMove(shown, shown, (item) => item === "c", 0);

		expect(move).toEqual({ fromIndex: 2, toIndex: 0 });
	});

	it("should land on the last shown item when the destination is past the end", () => {
		const move = mapShownMove(all, shown, (item) => item === "a", 10);

		expect(shownOrderAfter(move, all, shown)).toEqual(["b", "c", "a"]);
	});

	it("should return null when the moved item is gone", () => {
		expect(mapShownMove(all, shown, (item) => item === "x", 0)).toBeNull();
	});

	it("should return null when the item stays where it is", () => {
		expect(mapShownMove(all, shown, (item) => item === "b", 1)).toBeNull();
	});
});

/** The shown items' order after reordering `all` the way the host's commands do. */
function shownOrderAfter(
	move: ReturnType<typeof mapShownMove>,
	all: string[],
	shown: string[],
): string[] {
	if (!move) throw new Error("expected a move");

	const next = [...all];
	const [moved] = next.splice(move.fromIndex, 1);
	next.splice(move.toIndex, 0, moved);
	return next.filter((item) => shown.includes(item));
}
