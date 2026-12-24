import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { ts } from "ts-morph";
import { describe, expect, it } from "vitest";

const CANVAS_ROOT = path.resolve(import.meta.dirname);
const RENDERER_ROOT = path.resolve(CANVAS_ROOT, "..");
const CORE_SRC_ROOT = path.resolve(RENDERER_ROOT, "..");
const REPO_ROOT = path.resolve(CORE_SRC_ROOT, "../../..");
const FILTERS_ROOT = path.resolve(RENDERER_ROOT, "filters");
const FILTERS_VIRTUAL_LAYER = 2;

/** Stands for an import whose path is computed, which no rule can check. */
const NON_LITERAL_IMPORT = "<non-literal-dynamic-import>";

const LAYER_DIRS = new Map<string, number>([
	["00_gpu", 0],
	["01_caches", 1],
	["02_primitives", 2],
	["03_elements", 3],
	["04_scene", 4],
	["05_canvas", 5],
]);

/** Files of `CanvasLayer`, which no layer may import. */
const CANVAS_LAYER_FILES = /^(pipeline|elements|caches)\/|^CanvasLayer/;

/**
 * Modules outside `renderer/canvas/` and `renderer/filters/` that
 * `canvas/` implementation files may import via relative paths. Any other
 * module (e.g. `RenderOrchestrator.ts`, `renderer/ui/`, `tools/`, `io/`,
 * `Paplico.ts`) is rejected.
 */
const ALLOWED_EXTERNAL_PREFIXES: readonly string[] = [
	"schema.ts",
	"assets/",
	"brush/",
	"color/",
	"document/",
	"typography/",
	"utils/",
	"renderer/types.ts",
	"renderer/ExternalSourceProvider.ts",
	"renderer/helpers.ts",
	"renderer/PipelineFactory.ts",
	"renderer/GPUTimingProfiler.ts",
	"renderer/webkitTextureRelease.ts",
	"renderer/generators/",
	"renderer/geometry/",
	"renderer/shaders/",
	"scene3d/types.ts",
];

const ALLOWED_TEST_EXTERNAL_PREFIXES: readonly string[] = [
	...ALLOWED_EXTERNAL_PREFIXES,
	"testUtils/",
	"io/papf/",
];

describe("renderer/canvas unidirectional layering & Biome boundary rules", () => {
	it("should keep canvas root free of loose files other than layering.test.ts and valid 00..05 directories", () => {
		const entries = readdirSync(CANVAS_ROOT, { withFileTypes: true });
		const violations: string[] = [];

		for (const entry of entries) {
			if (entry.name.startsWith(".")) continue;
			const entryPath = entry.isDirectory() ? `${entry.name}/` : entry.name;
			if (CANVAS_LAYER_FILES.test(entryPath)) continue;
			if (entry.isFile()) {
				if (entry.name !== "layering.test.ts") {
					violations.push(
						`Loose root file "${entry.name}" is forbidden; place every module in 00_gpu..05_canvas.`,
					);
				}
				continue;
			}
			if (entry.isDirectory() && !LAYER_DIRS.has(entry.name)) {
				violations.push(
					`Unexpected directory "${entry.name}"; only ${[...LAYER_DIRS.keys()].join(", ")} are allowed.`,
				);
			}
		}

		expect(violations).toEqual([]);
	});

	it("should let every canvas file import only from its own layer, lower ones, and the external allowlist", () => {
		const files = collectTypeScriptFiles(CANVAS_ROOT).filter(
			(filePath) => path.relative(CANVAS_ROOT, filePath) !== "layering.test.ts",
		);
		const violations: string[] = [];

		for (const filePath of files) {
			const relFromCanvas = toPosix(path.relative(CANVAS_ROOT, filePath));
			if (CANVAS_LAYER_FILES.test(relFromCanvas)) continue;
			const topSegment = relFromCanvas.split("/")[0] ?? "";
			const importerLayer = LAYER_DIRS.get(topSegment);
			if (importerLayer === undefined) {
				violations.push(`File "${relFromCanvas}" is outside 00_gpu..05_canvas`);
				continue;
			}

			const isTestFile =
				relFromCanvas.endsWith(".test.ts") ||
				relFromCanvas.endsWith(".visual.test.ts");
			const allowedPrefixes = isTestFile
				? ALLOWED_TEST_EXTERNAL_PREFIXES
				: ALLOWED_EXTERNAL_PREFIXES;

			const source = readFileSync(filePath, "utf8");
			for (const specifier of extractRelativeImports(filePath, source)) {
				const resolved = resolveModulePath(path.dirname(filePath), specifier);
				if (!resolved) {
					violations.push(
						`${relFromCanvas} has unresolvable relative import "${specifier}"`,
					);
					continue;
				}

				if (isInside(resolved, CANVAS_ROOT)) {
					const targetRel = toPosix(path.relative(CANVAS_ROOT, resolved));
					const targetTop = targetRel.split("/")[0] ?? "";
					const targetLayer = LAYER_DIRS.get(targetTop);
					if (targetLayer === undefined) {
						violations.push(
							`${relFromCanvas} imports non-layer file "${targetRel}"`,
						);
						continue;
					}
					if (targetLayer > importerLayer) {
						violations.push(
							`${relFromCanvas} (layer ${importerLayer}) imports upward from ${targetRel} (layer ${targetLayer})`,
						);
					}
					continue;
				}

				if (isInside(resolved, FILTERS_ROOT)) {
					if (FILTERS_VIRTUAL_LAYER > importerLayer) {
						violations.push(
							`${relFromCanvas} (layer ${importerLayer}) imports from ../filters/ (virtual layer ${FILTERS_VIRTUAL_LAYER})`,
						);
					}
					continue;
				}

				if (isInside(resolved, CORE_SRC_ROOT)) {
					const coreRel = toPosix(path.relative(CORE_SRC_ROOT, resolved));
					const allowed = allowedPrefixes.some(
						(prefix) =>
							coreRel === prefix ||
							(prefix.endsWith("/") && coreRel.startsWith(prefix)),
					);
					if (!allowed) {
						violations.push(
							`${relFromCanvas} imports disallowed external module "${coreRel}"`,
						);
					}
					continue;
				}

				violations.push(
					`${relFromCanvas} imports path outside pkgs/core/src: "${specifier}"`,
				);
			}
		}

		expect(violations).toEqual([]);
	});

	it("should prevent renderer/filters/ from importing canvas layers above 02_primitives", () => {
		const filterFiles = collectTypeScriptFiles(FILTERS_ROOT).filter(
			(filePath) =>
				!filePath.endsWith(".test.ts") && !filePath.endsWith(".visual.test.ts"),
		);
		const violations: string[] = [];

		for (const filePath of filterFiles) {
			const relFilter = toPosix(path.relative(FILTERS_ROOT, filePath));
			const source = readFileSync(filePath, "utf8");
			for (const specifier of extractRelativeImports(filePath, source)) {
				const resolved = resolveModulePath(path.dirname(filePath), specifier);
				if (!resolved) continue;

				if (isInside(resolved, CANVAS_ROOT)) {
					const targetRel = toPosix(path.relative(CANVAS_ROOT, resolved));
					if (CANVAS_LAYER_FILES.test(targetRel)) continue;
					const targetTop = targetRel.split("/")[0] ?? "";
					const targetLayer = LAYER_DIRS.get(targetTop);
					if (
						targetLayer === undefined ||
						targetLayer > FILTERS_VIRTUAL_LAYER
					) {
						violations.push(
							`filters/${relFilter} imports canvas/${targetRel} (layer ${targetLayer ?? "unknown"} > ${FILTERS_VIRTUAL_LAYER})`,
						);
					}
				}
			}
		}

		expect(violations).toEqual([]);
	});

	it("should keep 03_elements completely free of class declarations and class expressions (including tests)", () => {
		const elementsDir = path.join(CANVAS_ROOT, "03_elements");
		if (!existsSync(elementsDir)) {
			expect(existsSync(elementsDir)).toBe(false);
			return;
		}

		const files = collectTypeScriptFiles(elementsDir);
		const classDecls: string[] = [];
		for (const filePath of files) {
			const rel = toPosix(path.relative(CANVAS_ROOT, filePath));
			const sf = ts.createSourceFile(
				filePath,
				readFileSync(filePath, "utf8"),
				ts.ScriptTarget.Latest,
				true,
			);
			if (containsClassNode(sf)) {
				classDecls.push(rel);
			}
		}

		expect(classDecls).toEqual([]);
	});

	it("should fire Biome noRestrictedImports and GritQL no-class diagnostics on upward imports and class variants without touching the workspace tree", () => {
		const tempRoot = mkdtempSync(path.join(os.tmpdir(), "pap-biome-probe-"));
		try {
			cpSync(
				path.join(REPO_ROOT, "biome.json"),
				path.join(tempRoot, "biome.json"),
			);
			cpSync(
				path.join(REPO_ROOT, "biome-plugins"),
				path.join(tempRoot, "biome-plugins"),
				{ recursive: true },
			);
			const relProbePath =
				"pkgs/core/src/renderer/canvas/03_elements/__biome_rule_probe__.ts";
			const probeFile = path.join(tempRoot, relProbePath);
			mkdirSync(path.dirname(probeFile), { recursive: true });
			writeFileSync(
				probeFile,
				[
					'import "../04_scene/planScene";',
					"export async function loadUpward() {",
					'\treturn import("../05_canvas/CanvasTargetPresenter");',
					"}",
					"class Base {}",
					"export class Child extends Base {}",
					"export abstract class AbstractItem {}",
					"export const Expr = class {};",
					"",
				].join("\n"),
				"utf8",
			);

			const biomeBin = path.join(
				REPO_ROOT,
				"node_modules/@biomejs/biome/bin/biome",
			);
			let stdout = "";
			let failed = false;
			try {
				execFileSync(
					process.execPath,
					[biomeBin, "lint", "--vcs-enabled=false", relProbePath],
					{
						cwd: tempRoot,
						encoding: "utf8",
						stdio: ["ignore", "pipe", "pipe"],
					},
				);
			} catch (err) {
				failed = true;
				const e = err as { stdout?: string; stderr?: string };
				stdout = `${e.stdout ?? ""}\n${e.stderr ?? ""}`;
			}

			expect(failed).toBe(true);
			expect(stdout).toContain("noRestrictedImports");
			// 4 class forms: plain class, extends, abstract class, class expression
			const pluginMatches = stdout.match(
				/Classes are forbidden in 03_elements/g,
			);
			expect(pluginMatches?.length).toBe(4);
		} finally {
			rmSync(tempRoot, { recursive: true, force: true });
		}
	});
});

function collectTypeScriptFiles(dir: string): string[] {
	const results: string[] = [];
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name.startsWith(".")) continue;
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) {
			results.push(...collectTypeScriptFiles(full));
		} else if (entry.isFile() && entry.name.endsWith(".ts")) {
			results.push(full);
		}
	}
	return results;
}

/** The relative module specifiers that a file imports, re-exports or requires. */
function extractRelativeImports(filePath: string, source: string): string[] {
	const sf = ts.createSourceFile(
		filePath,
		source,
		ts.ScriptTarget.Latest,
		true,
	);
	const specifiers: string[] = [];

	const visit = (node: ts.Node): void => {
		if (
			(ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
			node.moduleSpecifier &&
			ts.isStringLiteral(node.moduleSpecifier)
		) {
			specifiers.push(node.moduleSpecifier.text);
		} else if (
			ts.isCallExpression(node) &&
			(node.expression.kind === ts.SyntaxKind.ImportKeyword ||
				(ts.isIdentifier(node.expression) &&
					node.expression.text === "require"))
		) {
			const arg = node.arguments[0];
			if (arg) {
				specifiers.push(
					ts.isStringLiteral(arg) ? arg.text : NON_LITERAL_IMPORT,
				);
			}
		}
		ts.forEachChild(node, visit);
	};

	visit(sf);
	return specifiers.filter(
		(specifier) =>
			specifier.startsWith(".") || specifier === NON_LITERAL_IMPORT,
	);
}

function containsClassNode(root: ts.SourceFile): boolean {
	let found = false;
	const visit = (node: ts.Node): void => {
		if (found) return;
		if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
			found = true;
			return;
		}
		ts.forEachChild(node, visit);
	};
	visit(root);
	return found;
}

function resolveModulePath(fromDir: string, specifier: string): string | null {
	if (specifier === NON_LITERAL_IMPORT) return null;
	const base = path.resolve(fromDir, specifier);
	const candidates = [
		base,
		`${base}.ts`,
		`${base}.tsx`,
		path.join(base, "index.ts"),
	];
	for (const candidate of candidates) {
		if (existsSync(candidate) && statSync(candidate).isFile()) {
			return candidate;
		}
	}
	return null;
}

function isInside(targetPath: string, rootDir: string): boolean {
	const rel = path.relative(rootDir, targetPath);
	return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function toPosix(filePath: string): string {
	return filePath.split(path.sep).join("/");
}
