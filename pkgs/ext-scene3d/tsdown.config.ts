import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts", "src/stubs/three-webgpu-compat.ts"],
	format: "esm",
	dts: true,
	clean: true,
});
