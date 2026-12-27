import type { AnyArtObject } from "../schema";

/**
 * Whether two values of a document hold the same content. They are plain data,
 * as JSON holds it. A property that is `undefined` counts as absent.
 */
export function hasSameContent(a: unknown, b: unknown): boolean {
	if (a === b) return true;
	if (
		typeof a !== "object" ||
		typeof b !== "object" ||
		a === null ||
		b === null
	) {
		return false;
	}
	if (Array.isArray(a) || Array.isArray(b)) {
		return (
			Array.isArray(a) &&
			Array.isArray(b) &&
			a.length === b.length &&
			a.every((value, index) => hasSameContent(value, b[index]))
		);
	}
	const left = a as Record<string, unknown>;
	const right = b as Record<string, unknown>;
	return (
		Object.keys(left).every((key) => hasSameContent(left[key], right[key])) &&
		Object.keys(right).every(
			(key) => right[key] === undefined || left[key] !== undefined,
		)
	);
}

/**
 * A copy of `next` whose properties that equal those of `previous` are replaced
 * with the ones of `previous`. An element read from the shared document holds
 * new objects in every property, so this lets later steps tell by reference
 * which properties changed.
 */
export function replaceEqualPropertiesWithPrevious<T extends AnyArtObject>(
	previous: AnyArtObject,
	next: T,
): T {
	if (previous.type !== next.type) return next;
	const previousValues = previous as unknown as Record<string, unknown>;
	const result = { ...next };
	for (const [key, value] of Object.entries(next)) {
		if (hasSameContent(previousValues[key], value)) {
			Object.assign(result, { [key]: previousValues[key] });
		}
	}
	return result;
}
