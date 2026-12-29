import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * Guard: three.js must stay out of the static imports of the package entry.
 *
 * It is loaded by the single dynamic import in loadScene3DService.ts, with the
 * first 3D scene. A static `import ... from "three"` in any module that the
 * entry reaches would fold it into the bundle of the app. Type-only imports are
 * erased at build time and dynamic ones are intentionally not followed.
 */

const SOURCE_ROOT = path.dirname(fileURLToPath(import.meta.url));

describe("three.js import boundary", () => {
	it("should keep three out of the static import graph of the package entry", () => {
		const { visited, bareImports } = walkStaticImportGraph([
			path.join(SOURCE_ROOT, "index.ts"),
		]);

		// Sanity: the walk must actually traverse the package. A regression in
		// the resolver would otherwise pass vacuously with zero offenders.
		expect(visited.size).toBeGreaterThan(5);

		const offenders = [...bareImports.entries()]
			.filter(([spec]) => spec === "three" || spec.startsWith("three/"))
			.map(([spec, importers]) => ({ spec, importers }));

		expect(offenders).toEqual([]);
	});

	it("should detect a static three import when one exists (detector self-check)", () => {
		const { bareImports } = walkStaticImportGraph([
			path.join(SOURCE_ROOT, "Scene3DService.ts"),
		]);

		expect(bareImports.has("three")).toBe(true);
	});
});

// ---------------------------------------------------------------------------
// Static import graph walker
// ---------------------------------------------------------------------------

/**
 * Matches static import/export statements and captures:
 *  - group 1: the `type` keyword when the statement is type-only
 *  - group 2: the module specifier
 * The clause character class cannot cross statement boundaries (no quotes /
 * parens / semicolons), so dynamic `import("...")` is never matched.
 */
const STATIC_IMPORT_RE =
	/(?:^|[\s;])(?:import|export)\s+(type\s+)?(?:[\w*{}\s,$]*?from\s+)?["']([^"']+)["']/g;

function walkStaticImportGraph(entryPoints: string[]): {
	visited: Set<string>;
	/** Bare (package) specifier → importing files. */
	bareImports: Map<string, string[]>;
} {
	const visited = new Set<string>();
	const bareImports = new Map<string, string[]>();
	const queue = [...entryPoints];

	while (queue.length > 0) {
		const file = queue.pop()!;
		if (visited.has(file)) continue;
		visited.add(file);

		for (const spec of collectStaticImportSpecifiers(file)) {
			if (!spec.startsWith(".")) {
				const importers = bareImports.get(spec) ?? [];
				importers.push(path.relative(SOURCE_ROOT, file));
				bareImports.set(spec, importers);
				continue;
			}
			const resolved = resolveModule(file, spec);
			if (resolved) queue.push(resolved);
		}
	}

	return { visited, bareImports };
}

function collectStaticImportSpecifiers(file: string): string[] {
	const source = readFileSync(file, "utf8")
		// Strip block and line comments so commented-out imports don't count.
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/^[ \t]*\/\/.*$/gm, "");

	const specifiers: string[] = [];
	for (const match of source.matchAll(STATIC_IMPORT_RE)) {
		const isTypeOnly = match[1] !== undefined;
		if (!isTypeOnly) specifiers.push(match[2]);
	}
	return specifiers;
}

/** Resolve a relative specifier to a TS file, or null for assets. */
function resolveModule(fromFile: string, spec: string): string | null {
	const base = path.resolve(path.dirname(fromFile), spec);

	for (const candidate of [
		`${base}.ts`,
		`${base}.tsx`,
		path.join(base, "index.ts"),
	]) {
		if (existsSync(candidate)) return candidate;
	}
	return null;
}
