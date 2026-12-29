import path from "node:path";
import { defineConfig } from "vitest/config";

const GPU_TEST_PATTERN = "**/*.visual.test.ts";
const BASE_EXCLUDE = ["**/node_modules/**", "**/dist/**"];

export default defineConfig({
	test: {
		environment: "happy-dom",
		globals: true,
		setupFiles: ["@paplico/core/testUtils/vitestSetup"],
		// GitHub runners expose no WebGPU adapter.
		exclude: process.env.CI
			? [...BASE_EXCLUDE, GPU_TEST_PATTERN]
			: BASE_EXCLUDE,
		testTimeout: 30_000,
		// three-vrm imports "three" itself, so it has to go through the alias too.
		server: {
			deps: { inline: ["@pixiv/three-vrm", /three-vrm/, "@cantoo/pdf-lib"] },
		},
	},
	resolve: {
		alias: [
			{
				find: /^three$/,
				replacement: path.resolve(
					__dirname,
					"./src/stubs/three-webgpu-compat.ts",
				),
			},
		],
	},
});
