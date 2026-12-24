const revisions = new WeakMap<object, number>();
let lastRevision = 0;

/** A number that stays with `object` for as long as it lives, and that no other
 *  object has. */
export function resolveObjectRevision(object: object): number {
	const known = revisions.get(object);
	if (known !== undefined) return known;
	lastRevision++;
	revisions.set(object, lastRevision);
	return lastRevision;
}
