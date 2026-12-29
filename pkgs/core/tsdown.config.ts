import { isBuiltin } from "node:module";
import { defineConfig } from "tsdown";

export default defineConfig({
	entry: [
		"src/index.ts",
		"src/schema.ts",
		"src/document/index.ts",
		"src/brush/index.ts",
		"src/collaboration/index.ts",
		"src/color/index.ts",
		"src/io/index.ts",
		"src/io/export/index.ts",
		"src/tools/index.ts",
		"src/timelapse/index.ts",
		"src/typography/index.ts",
		"src/renderer/filters/index.ts",
		"src/customElement/index.ts",
		"src/customElement/samples/index.ts",
		"src/utils/index.ts",
		"src/infra/index.ts",
	],
	format: "esm",
	dts: true,
	clean: true,
	// pngjs only backs the PNG decode fallback for Node WebGPU; it stays an
	// optional peer so browser bundles never pull in its Node built-ins.
	deps: { neverBundle: ["pngjs"], onlyBundle: ["jscolorengine"] },
	plugins: [emptyNodeBuiltinsOfJsColorEngine()],
});

/**
 * jscolorengine is bundled so that a browser app needs no alias for the Node
 * built-ins it requires. The engine hands it bytes, so the code that reads
 * files and URLs never runs.
 */
function emptyNodeBuiltinsOfJsColorEngine() {
	const EMPTY_MODULE_ID = "\0empty-node-builtin";
	return {
		name: "empty-node-builtins-of-jscolorengine",
		resolveId(source: string, importer: string | undefined) {
			if (!importer?.includes("/jscolorengine/")) return null;
			return isBuiltin(source) ? EMPTY_MODULE_ID : null;
		},
		load(id: string) {
			return id === EMPTY_MODULE_ID ? "module.exports = {};" : null;
		},
	};
}
