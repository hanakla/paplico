/**
 * Turns a move the remote made in the list it was shown into indices of the
 * host's full array. The remote sees only `shown`, a subset of `all` in the
 * same order, so its destination counts only shown items; a hidden item between
 * the two ends must not shift where the moved one lands.
 *
 * The destination is clamped because the remote drew it against an older list
 * that may have lost items since: the end of the list is where a drop past the
 * end was aiming. Returns null when the item is gone or the move changes
 * nothing.
 */
export function mapShownMove<T>(
	all: readonly T[],
	shown: readonly T[],
	isMoved: (item: T) => boolean,
	toShownIndex: number,
): { fromIndex: number; toIndex: number } | null {
	const fromShownIndex = shown.findIndex(isMoved);
	if (fromShownIndex < 0) return null;

	const clampedToShownIndex = Math.min(
		Math.max(toShownIndex, 0),
		shown.length - 1,
	);
	if (fromShownIndex === clampedToShownIndex) return null;

	return {
		fromIndex: all.indexOf(shown[fromShownIndex]),
		toIndex: all.indexOf(shown[clampedToShownIndex]),
	};
}
