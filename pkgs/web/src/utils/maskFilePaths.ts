const MASK = "<path>";

/**
 * An absolute local path: a root that only a filesystem has, every
 * directory up to the last separator on the line, then the file name. Paths
 * contain spaces, so the directories cannot end at whitespace; the file name
 * ends at its extension, or at whitespace when it has none.
 */
const FILE_PATH_PATTERN =
	/(?<![\w.:/-])(?:file:\/\/)?(?:\/(?:Users|home|Volumes|private|var|tmp|mnt|media|storage|data)\/|[A-Za-z]:[\\/]|\\\\[^\\/\s]+\\)(?:[^\n]*[\\/])?(?:[^\n\\/]*?\.[A-Za-z0-9]{1,8}(?=$|[\s"'`)\],:;])|[^\s"'`)\],:;]*)/gmu;

/** Replaces every absolute local file path in the text with a placeholder. */
export function maskFilePaths(text: string): string {
	return text.replace(FILE_PATH_PATTERN, MASK);
}

/** Returns a copy of the value with the file paths masked in every string it holds. */
export function maskFilePathsDeep<T>(value: T): T {
	if (typeof value === "string") return maskFilePaths(value) as T;
	if (Array.isArray(value)) return value.map(maskFilePathsDeep) as T;
	if (value === null || typeof value !== "object") return value;

	return Object.fromEntries(
		Object.entries(value).map(([key, child]) => [
			key,
			maskFilePathsDeep(child),
		]),
	) as T;
}
