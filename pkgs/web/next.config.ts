import { existsSync } from "node:fs";
import path from "node:path";
import createMDX from "@next/mdx";
import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";

const isTauriBuild = process.env.TAURI_BUILD === "1";

// Importers for other applications' file formats are not part of every
// checkout; one without them builds with an empty list.
const documentImporters = existsSync(
	path.resolve(__dirname, "src/feats/documentImport/importers.private.ts"),
)
	? "./src/feats/documentImport/importers.private.ts"
	: "./src/feats/documentImport/importers.none.ts";

const nextConfig = {
	pageExtensions: ["js", "jsx", "md", "mdx", "ts", "tsx"],
	allowedDevOrigins: ["*.*.*.*"],
	reactCompiler: true,
	typescript: {
		ignoreBuildErrors: true,
	},
	env: {
		IS_TAURI_ENV: isTauriBuild ? "1" : "",
	},
	// jscolorengine requires `http` in its Node-only code paths; stub it out
	// of client bundles (`fs` is already excluded via its browser field).
	// `three` → the WebGPU build: three-vrm and three/addons import "three", so
	// without the alias the WebGPU build and the core build would both load.
	turbopack: {
		// The repo root, so @paplico/core sources are watched for Fast Refresh.
		root: path.resolve(__dirname, "../.."),
		resolveAlias: {
			http: { browser: "./src/stubs/empty.ts" },
			three: "@paplico/ext-scene3d/three-webgpu-compat",
			"#document-importers": documentImporters,
		},
	},
	webpack: (config, { isServer }) => {
		if (!isServer) {
			config.resolve.fallback = { ...config.resolve.fallback, http: false };
		}
		config.resolve.alias = {
			...config.resolve.alias,
			three$: "@paplico/ext-scene3d/three-webgpu-compat",
			"#document-importers$": path.resolve(__dirname, documentImporters),
		};
		return config;
	},
	...(isTauriBuild && {
		output: "export" as const,
		images: { unoptimized: true },
	}),
} satisfies NextConfig;

const withMDX = createMDX({
	options: {
		remarkPlugins: ["remark-gfm", "remark-cjk-friendly"],
		rehypePlugins: ["rehype-slug"],
	},
});

export default isTauriBuild
	? withMDX(nextConfig)
	: withSentryConfig(withMDX(nextConfig), {
			org: process.env.SENTRY_ORG,
			project: process.env.SENTRY_PROJECT,
			authToken: process.env.SENTRY_AUTH_TOKEN,
			silent: !process.env.CI,
			tunnelRoute: "/monitoring",
			sourcemaps: {
				deleteSourcemapsAfterUpload: true,
			},
		});
