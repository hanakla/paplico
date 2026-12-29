import { execSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
	type ClassDeclaration,
	Node,
	Project,
	type ReferencedSymbol,
	type ReferencedSymbolEntry,
	Scope,
	type SourceFile,
	SyntaxKind,
	ts,
} from "ts-morph";

const __dir = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dir, "..");
const WEB = resolve(REPO_ROOT, "pkgs/web");
const CORE = resolve(REPO_ROOT, "pkgs/core");
const MIGRATIONS = resolve(REPO_ROOT, "pkgs/migrations");
const EXT_SCENE3D = resolve(REPO_ROOT, "pkgs/ext-scene3d");
/** Not linted itself, but its use of core counts. */
const POLKA_WEB = resolve(REPO_ROOT, "pkgs/polka-web");
/** Workspaces analyzed together, so usage across the package boundary counts. */
const PACKAGES = [
	{ dir: WEB, workspace: "pap" },
	{ dir: CORE, workspace: "@paplico/core" },
	{ dir: MIGRATIONS, workspace: "@paplico/migrations" },
	{ dir: EXT_SCENE3D, workspace: "@paplico/ext-scene3d" },
];
const APPLY_MODE = process.argv.includes("--apply");

const SKIP_NAMES = new Set([
	"constructor",
	"dispose",
	"destroy",
	"[Symbol.dispose]",
	"[Symbol.asyncDispose]",
	"[Symbol.iterator]",
	"[Symbol.asyncIterator]",
	"toString",
	"valueOf",
	"toJSON",
]);

const SKIP_FILE_PATTERNS = [
	/\/\.next\/(?:dev\/)?types\/routes\.d\.ts$/,
	/\/src\/instrumentation\.ts/,
	/\/src\/proxy\.ts/,
	/\/src\/app\/manifest\.ts/,
	/\/src\/app\/layout\.ts/,
	/\/src\/app\/(.*\/?)(page|route|global-error|layout|manifest)\.tsx?/,
	/\/src\/utils\/testDocument\.ts$/,
	/\/src\/stubs\//,
	/\/src\/mdx-components\.tsx$/,
];

function shouldSkipFile(filePath: string): boolean {
	return SKIP_FILE_PATTERNS.some((pattern) => pattern.test(filePath));
}

const TEST_FILE_PATTERNS = [
	/\.test\.tsx?$/,
	/\/test(?!Document)[A-Z]\w*\.ts$/,
	/\.fixtures\.ts$/,
	/\/testUtils\//,
	/\/vitest\.[^/]*\.ts$/,
];

function isTestFile(filePath: string): boolean {
	return TEST_FILE_PATTERNS.some((pattern) => pattern.test(filePath));
}

/** Whether a reference in `refFile` is a test of what `declFile` declares. What
 *  test helpers declare is there for tests, so tests do use it. */
function isTestReference(refFile: string, declFile: string): boolean {
	return isTestFile(refFile) && !isTestFile(declFile);
}

const IGNORE_COMMENTS = [
	"lint-unused-ignore",
	// Public API that nothing inside Paplico calls
	"lint-unused-exclude-public-api",
];

function hasIgnoreComment(node: {
	getLeadingCommentRanges(): Array<{ getText(): string }>;
}): boolean {
	return node
		.getLeadingCommentRanges()
		.some((c) =>
			IGNORE_COMMENTS.some((marker) => c.getText().includes(marker)),
		);
}

function canUnexport(node: {
	isExported(): boolean;
	isDefaultExport(): boolean;
}): boolean {
	return node.isExported() && !node.isDefaultExport();
}

function isContractMember(cls: ClassDeclaration, name: string): boolean {
	for (const impl of cls.getImplements()) {
		try {
			if (impl.getType().getProperty(name)) return true;
		} catch {}
	}
	let base = cls.getBaseClass();
	while (base) {
		if (base.getInstanceMember(name) ?? base.getStaticMember(name)) return true;
		base = base.getBaseClass();
	}
	return false;
}

/** `test-only`: nothing but tests refers to it, not even its own file. */
type Usage = "unused" | "test-only" | "private-only" | "used";
type PropertyAccessIndex = Map<string, Set<string>>;

type ReferenceSite = { file: string; classStart: number };
/** Maps a declaration node to every identifier in the project that resolves to it. */
type ReferenceIndex = Map<ts.Node, ReferenceSite[]>;

/**
 * Resolves every identifier once through the type checker so that usage
 * can be decided without a per-symbol findReferences() project walk.
 * It only ever proves that a reference exists; it never proves absence,
 * so callers fall back to findReferences() when it reports nothing useful.
 */
function buildReferenceIndex(
	project: Project,
	files: SourceFile[],
): ReferenceIndex {
	const checker = project.getTypeChecker().compilerObject;
	const index: ReferenceIndex = new Map();

	for (const sf of files) {
		const file = sf.getFilePath();
		const classStack: number[] = [];

		const visit = (node: ts.Node) => {
			const isClass = ts.isClassDeclaration(node);
			if (isClass) classStack.push(node.getStart());

			if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
				const site = { file, classStart: classStack.at(-1) ?? -1 };
				for (const decl of resolveDeclarations(checker, node)) {
					if ((decl as { name?: ts.Node }).name === node) continue;
					const sites = index.get(decl);
					if (sites) sites.push(site);
					else index.set(decl, [site]);
				}
			}

			ts.forEachChild(node, visit);
			if (isClass) classStack.pop();
		};
		visit(sf.compilerNode);
	}

	return index;
}

function resolveDeclarations(
	checker: ts.TypeChecker,
	node: ts.Identifier | ts.PrivateIdentifier,
): readonly ts.Declaration[] {
	let symbol =
		ts.isShorthandPropertyAssignment(node.parent) && node.parent.name === node
			? checker.getShorthandAssignmentValueSymbol(node.parent)
			: checker.getSymbolAtLocation(node);
	if (symbol && symbol.flags & ts.SymbolFlags.Alias) {
		symbol = checker.getAliasedSymbol(symbol);
	}
	return symbol?.getDeclarations() ?? [];
}

/** Usage that the references to a declaration in `declFile` amount to. */
function classifyUsage<T>(
	references: Iterable<T>,
	declFile: string,
	getFile: (reference: T) => string,
	isExternal: (reference: T) => boolean,
): Usage {
	let hasTestReference = false;
	let hasOwnReference = false;
	for (const reference of references) {
		if (isTestReference(getFile(reference), declFile)) hasTestReference = true;
		else if (isExternal(reference)) return "used";
		else hasOwnReference = true;
	}
	// A test needs the export of what is otherwise used in its own file.
	if (hasOwnReference) return hasTestReference ? "used" : "private-only";
	return hasTestReference ? "test-only" : "unused";
}

function indexedUsage(
	index: ReferenceIndex,
	decl: ts.Node,
	declFile: string,
	isExternal: (site: ReferenceSite) => boolean,
): Usage {
	return classifyUsage(
		index.get(decl) ?? [],
		declFile,
		({ file }) => file,
		isExternal,
	);
}

/** Resolves `@/` to the `src` of the package that the importing file is in. */
function createResolutionHost(
	host: ts.ModuleResolutionHost,
	getOptions: () => ts.CompilerOptions,
) {
	const createResolver = (options: ts.CompilerOptions) => {
		const cache = ts.createModuleResolutionCache(
			REPO_ROOT,
			(name) => name,
			options,
		);
		return (name: string, containingFile: string) =>
			ts.resolveModuleName(name, containingFile, options, host, cache)
				.resolvedModule;
	};
	const options = getOptions();
	const resolveDefault = createResolver(options);
	const resolveInPolkaWeb = createResolver({
		...options,
		paths: { "@/*": [`${POLKA_WEB}/src/*`] },
	});

	return {
		resolveModuleNames: (names: string[], containingFile: string) => {
			const resolveName = containingFile.startsWith(`${POLKA_WEB}/`)
				? resolveInPolkaWeb
				: resolveDefault;
			return names.map((name) => resolveName(name, containingFile));
		},
	};
}

function buildPropertyAccessIndex(files: SourceFile[]): PropertyAccessIndex {
	const index: PropertyAccessIndex = new Map();

	const add = (name: string, filePath: string) => {
		if (!name) return;
		const set = index.get(name);
		if (set) {
			set.add(filePath);
			return;
		}
		index.set(name, new Set([filePath]));
	};

	for (const sf of files) {
		const filePath = sf.getFilePath();

		for (const access of sf.getDescendantsOfKind(
			SyntaxKind.PropertyAccessExpression,
		)) {
			add(access.getName(), filePath);
		}

		for (const access of sf.getDescendantsOfKind(
			SyntaxKind.ElementAccessExpression,
		)) {
			const arg = access.getArgumentExpression();
			if (!arg) continue;
			if (
				Node.isStringLiteral(arg) ||
				Node.isNoSubstitutionTemplateLiteral(arg)
			) {
				add(arg.getLiteralText(), filePath);
			}
		}
	}

	return index;
}

function hasExternalPropertyAccess(
	index: PropertyAccessIndex,
	name: string,
	declFilePath: string,
): boolean {
	const files = index.get(name);
	if (!files) return false;
	for (const filePath of files) {
		if (filePath !== declFilePath && !isTestReference(filePath, declFilePath)) {
			return true;
		}
	}
	return false;
}

function hasTestPropertyAccess(
	index: PropertyAccessIndex,
	name: string,
	declFilePath: string,
): boolean {
	return [...(index.get(name) ?? [])].some((filePath) =>
		isTestReference(filePath, declFilePath),
	);
}

/**
 * privateOnlyIsFinal: the caller reacts to "unused" only, so an index hit
 * inside the declaring file already settles the verdict.
 */
function analyzeUsage(
	node: {
		compilerNode: ts.Node;
		findReferences(): ReferencedSymbol[];
		getSourceFile(): { getFilePath(): string };
	},
	index: ReferenceIndex,
	privateOnlyIsFinal: boolean,
): Usage {
	const declFile = node.getSourceFile().getFilePath();

	const indexed = indexedUsage(
		index,
		node.compilerNode,
		declFile,
		(site) => site.file !== declFile,
	);
	if (indexed === "used") return "used";
	if (indexed === "private-only" && privateOnlyIsFinal) return "private-only";

	return classifyUsage(
		listReferences(node),
		declFile,
		(ref) => ref.getSourceFile().getFilePath(),
		(ref) => ref.getSourceFile().getFilePath() !== declFile,
	);
}

function analyzeMemberUsage(
	node: {
		compilerNode: ts.Node;
		findReferences(): ReferencedSymbol[];
	},
	owningClass: ClassDeclaration,
	index: ReferenceIndex,
	privateOnlyIsFinal: boolean,
): Usage {
	const classFile = owningClass.getSourceFile().getFilePath();
	const classStart = owningClass.getStart();

	const indexed = indexedUsage(
		index,
		node.compilerNode,
		classFile,
		(site) => site.file !== classFile || site.classStart !== classStart,
	);
	if (indexed === "used") return "used";
	if (indexed === "private-only" && privateOnlyIsFinal) return "private-only";

	return classifyUsage(
		listReferences(node),
		classFile,
		(ref) => ref.getSourceFile().getFilePath(),
		(ref) => {
			const refClass = ref
				.getNode()
				.getFirstAncestorByKind(SyntaxKind.ClassDeclaration);
			return (
				refClass?.getSourceFile().getFilePath() !== classFile ||
				refClass.getStart() !== classStart
			);
		},
	);
}

function listReferences(node: {
	findReferences(): ReferencedSymbol[];
}): ReferencedSymbolEntry[] {
	return node
		.findReferences()
		.flatMap((group) => group.getReferences())
		.filter((ref) => !ref.isDefinition());
}

function runTypecheck(phase: "before" | "after"): void {
	try {
		for (const { workspace } of PACKAGES) {
			execSync(`yarn workspace ${workspace} typecheck --pretty false`, {
				cwd: REPO_ROOT,
				stdio: "inherit",
			});
		}
	} catch (error) {
		throw new Error(
			`[lint-unused] typecheck failed (${phase} apply): ${String(error)}`,
		);
	}
}

async function main() {
	if (APPLY_MODE) runTypecheck("before");

	// web's tsconfig already pulls in the core modules it imports; core's own
	// tests and web-unreachable modules are added on top.
	const project = new Project({
		tsConfigFilePath: `${WEB}/tsconfig.json`,
		resolutionHost: createResolutionHost,
	});
	project.addSourceFilesAtPaths([
		`${CORE}/src/**/*.ts`,
		`!${CORE}/src/assets/_update.deno.ts`,
		`${MIGRATIONS}/src/**/*.ts`,
		`${EXT_SCENE3D}/src/**/*.ts`,
		`${POLKA_WEB}/src/**/*.{ts,tsx}`,
	]);

	const projectFiles = project
		.getSourceFiles()
		.filter((sf) =>
			PACKAGES.some(({ dir }) => sf.getFilePath().startsWith(`${dir}/`)),
		);
	const files = projectFiles.filter((sf) => !shouldSkipFile(sf.getFilePath()));
	const polkaFiles = project
		.getSourceFiles()
		.filter((sf) => sf.getFilePath().startsWith(`${POLKA_WEB}/`));
	const propertyAccessIndex = buildPropertyAccessIndex([
		...files,
		...polkaFiles,
	]);
	// Skipped files still reference the lint targets, so index all of them.
	const referenceIndex = buildReferenceIndex(project, [
		...projectFiles,
		...polkaFiles,
	]);

	const result: Record<string, string[]> = {};
	const originalSources = new Map<string, string>();
	let removedCount = 0;
	let privatizedCount = 0;
	let unexportedCount = 0;

	const rememberOriginal = (sf: SourceFile) => {
		const filePath = sf.getFilePath();
		if (!originalSources.has(filePath)) {
			originalSources.set(filePath, sf.getFullText());
		}
	};

	for (const sf of files) {
		const rel = sf.getFilePath().replace(`${REPO_ROOT}/`, "");

		const entries: string[] = [];

		// --- Interfaces ---
		for (const iface of sf.getInterfaces()) {
			if (hasIgnoreComment(iface)) continue;

			const usage = analyzeUsage(iface, referenceIndex, !canUnexport(iface));
			if (usage === "test-only") {
				entries.push(
					`[used by tests only] interface ${iface.getName()}: L${iface.getStartLineNumber()}`,
				);
				continue;
			}
			if (usage === "unused") {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					iface.remove();
					removedCount += 1;
					continue;
				}
				entries.push(
					`[unused] interface ${iface.getName()}: L${iface.getStartLineNumber()}`,
				);
			} else if (usage === "private-only" && canUnexport(iface)) {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					iface.setIsExported(false);
					unexportedCount += 1;
					continue;
				}
				entries.push(
					`[internal only usage] export interface ${iface.getName()}: L${iface.getStartLineNumber()}`,
				);
			}
		}

		// --- Type aliases ---
		for (const ta of sf.getTypeAliases()) {
			if (hasIgnoreComment(ta)) continue;

			const usage = analyzeUsage(ta, referenceIndex, !canUnexport(ta));
			if (usage === "test-only") {
				entries.push(
					`[used by tests only] type ${ta.getName()}: L${ta.getStartLineNumber()}`,
				);
				continue;
			}
			if (usage === "unused") {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					ta.remove();
					removedCount += 1;
					continue;
				}
				entries.push(
					`[unused] type ${ta.getName()}: L${ta.getStartLineNumber()}`,
				);
			} else if (usage === "private-only" && canUnexport(ta)) {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					ta.setIsExported(false);
					unexportedCount += 1;
					continue;
				}
				entries.push(
					`[internal only usage] export type ${ta.getName()}: L${ta.getStartLineNumber()}`,
				);
			}
		}

		// --- Classes ---
		for (const cls of sf.getClasses()) {
			if (hasIgnoreComment(cls)) continue;

			const className = cls.getName() ?? "(anonymous)";
			const clsUsage = analyzeUsage(cls, referenceIndex, !canUnexport(cls));

			if (clsUsage === "test-only") {
				entries.push(
					`[used by tests only] class ${className}: L${cls.getStartLineNumber()}`,
				);
				continue;
			}

			if (clsUsage === "unused") {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					cls.remove();
					removedCount += 1;
					continue;
				}
				entries.push(
					`[unused] class ${className}: L${cls.getStartLineNumber()}`,
				);
				continue;
			}

			if (clsUsage === "private-only" && canUnexport(cls)) {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					cls.setIsExported(false);
					unexportedCount += 1;
				} else {
					entries.push(
						`[internal only usage] export class ${className}: L${cls.getStartLineNumber()}`,
					);
				}
			}

			const members = [
				...cls.getMethods(),
				...cls.getProperties(),
				...cls.getGetAccessors(),
				...cls.getSetAccessors(),
			];

			for (const member of members) {
				if (hasIgnoreComment(member)) continue;

				const name = member.getName();
				if (SKIP_NAMES.has(name)) continue;
				if (isContractMember(cls, name)) continue;

				const scope = name.startsWith("#")
					? "private"
					: (member.getScope() ?? "public");
				const usage = analyzeMemberUsage(
					member,
					cls,
					referenceIndex,
					scope === "private",
				);
				if (usage === "used") continue;

				if (
					scope !== "private" &&
					hasExternalPropertyAccess(propertyAccessIndex, name, sf.getFilePath())
				) {
					continue;
				}
				const stat = member.isStatic() ? "static " : "";
				const line = member.getStartLineNumber();

				// A test that casts to `any` leaves no reference to find.
				if (
					usage === "test-only" ||
					(usage === "unused" &&
						hasTestPropertyAccess(propertyAccessIndex, name, sf.getFilePath()))
				) {
					entries.push(
						`[used by tests only] ${scope} ${stat}${className}.${name}: L${line}`,
					);
					continue;
				}

				if (usage === "private-only" && scope !== "private") {
					if (APPLY_MODE) {
						rememberOriginal(sf);
						member.setScope(Scope.Private);
						privatizedCount += 1;
						continue;
					}
					entries.push(
						`[private only usage] ${scope} ${stat}${className}.${name}: L${line}`,
					);
				} else if (usage === "unused") {
					if (APPLY_MODE) {
						rememberOriginal(sf);
						member.remove();
						removedCount += 1;
						continue;
					}
					entries.push(
						`[unused] ${scope} ${stat}${className}.${name}: L${line}`,
					);
				}
			}
		}

		// --- Functions ---
		for (const fn of sf.getFunctions()) {
			if (hasIgnoreComment(fn)) continue;
			const name = fn.getName();
			if (!name) continue;
			const usage = analyzeUsage(fn, referenceIndex, !canUnexport(fn));
			if (usage === "test-only") {
				entries.push(
					`[used by tests only] function ${name}: L${fn.getStartLineNumber()}`,
				);
				continue;
			}
			if (usage === "unused") {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					fn.remove();
					removedCount += 1;
					continue;
				}
				entries.push(`[unused] function ${name}: L${fn.getStartLineNumber()}`);
			} else if (usage === "private-only" && canUnexport(fn)) {
				if (APPLY_MODE) {
					rememberOriginal(sf);
					fn.setIsExported(false);
					unexportedCount += 1;
					continue;
				}
				entries.push(
					`[internal only usage] export function ${name}: L${fn.getStartLineNumber()}`,
				);
			}
		}

		if (entries.length > 0) result[rel] = entries;
	}

	if (APPLY_MODE) {
		if (removedCount === 0 && privatizedCount === 0 && unexportedCount === 0) {
			console.log(
				JSON.stringify(
					{ removedCount, privatizedCount, unexportedCount, touchedFiles: 0 },
					null,
					2,
				),
			);
			reportEntries(result);
			return;
		}

		await project.save();

		try {
			runTypecheck("after");
		} catch (error) {
			for (const [path, content] of originalSources.entries()) {
				writeFileSync(path, content, "utf-8");
			}
			throw error;
		}

		console.log(
			JSON.stringify(
				{
					removedCount,
					privatizedCount,
					unexportedCount,
					touchedFiles: originalSources.size,
				},
				null,
				2,
			),
		);
		// What only tests use is left for a person to decide on.
		reportEntries(result);
		return;
	}

	reportEntries(result);
}

/** Prints the entries, and fails the run when one of them is an error. */
function reportEntries(result: Record<string, string[]>): void {
	for (const [file, entries] of Object.entries(result)) {
		console.log(`\n${file}:`);
		for (const entry of entries) {
			const prefix = isError(entry) ? "error:" : "warn: ";
			console.log(`  ${prefix} ${entry}`);
		}
	}

	const allEntries = Object.values(result).flat();
	const total = allEntries.length;
	const errorCount = allEntries.filter(isError).length;
	console.log(`\n${total} entries in ${Object.keys(result).length} files`);

	if (errorCount > 0) process.exitCode = 1;
}

function isError(entry: string): boolean {
	return (
		entry.startsWith("[unused]") || entry.startsWith("[used by tests only]")
	);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
