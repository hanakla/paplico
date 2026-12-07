/**
 * Regenerates every app icon from the SVG sources in assets/.
 *
 *   yarn icons:update
 *
 * Apple platforms get AppIcon-apple.svg, a full-bleed square, because macOS
 * and iOS draw the rounded mask themselves. Every other platform gets
 * AppIcon.svg, which carries its own rounded square.
 *
 * The web app gets the PWA manifest icons, the favicon and the home screen
 * icon for Safari. Next.js emits the <link> tags for the last two from their
 * file names in src/app.
 *
 * The iOS icons go into the Xcode project that `tauri ios init` generates.
 * That project is gitignored, so they are written only when it exists.
 */

import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = import.meta.dirname ?? dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dir, "..");
const DEFAULT_SOURCE = resolve(REPO_ROOT, "assets/AppIcon.svg");
const APPLE_SOURCE = resolve(REPO_ROOT, "assets/AppIcon-apple.svg");
const TAURI_ICONS_DIR = resolve(REPO_ROOT, "pkgs/desktop/src-tauri/icons");
const IOS_ICONSET_DIR = resolve(
	REPO_ROOT,
	"pkgs/desktop/src-tauri/gen/apple/Assets.xcassets/AppIcon.appiconset",
);
const WEB_PUBLIC_DIR = resolve(REPO_ROOT, "pkgs/web/public");
const WEB_APP_DIR = resolve(REPO_ROOT, "pkgs/web/src/app");
const MANIFEST_ICON_SIZES = [192, 512];
const FAVICON_SIZE = 64;

const workDir = mkdtempSync(join(tmpdir(), "paplico-icons-"));

try {
	const defaultIcons = generateIcons(DEFAULT_SOURCE, "default");
	const appleIcons = generateIcons(APPLE_SOURCE, "apple");
	const webIcons = generateIcons(
		DEFAULT_SOURCE,
		"web",
		[FAVICON_SIZE, ...MANIFEST_ICON_SIZES].flatMap((size) => [
			"-p",
			String(size),
		]),
	);

	cpSync(defaultIcons, TAURI_ICONS_DIR, {
		recursive: true,
		filter: (path) => !["ios", "icon.icns"].includes(basename(path)),
	});
	copyFileSync(
		join(appleIcons, "icon.icns"),
		join(TAURI_ICONS_DIR, "icon.icns"),
	);

	if (existsSync(IOS_ICONSET_DIR)) {
		cpSync(join(appleIcons, "ios"), IOS_ICONSET_DIR, { recursive: true });
	}

	for (const size of MANIFEST_ICON_SIZES) {
		copyFileSync(
			join(webIcons, `${size}x${size}.png`),
			join(WEB_PUBLIC_DIR, `icon-${size}.png`),
		);
	}
	copyFileSync(
		join(webIcons, `${FAVICON_SIZE}x${FAVICON_SIZE}.png`),
		join(WEB_APP_DIR, "icon.png"),
	);
	// The 180px iPhone icon is the size Safari wants for a home screen shortcut.
	copyFileSync(
		join(appleIcons, "ios/AppIcon-60x60@3x.png"),
		join(WEB_APP_DIR, "apple-icon.png"),
	);

	console.log("Regenerated app icons");
} finally {
	rmSync(workDir, { recursive: true, force: true });
}

/** Renders `source` with the Tauri CLI into a fresh work folder and returns that folder. */
function generateIcons(source: string, name: string, extraArgs: string[] = []) {
	const outDir = join(workDir, name);
	execFileSync(
		"yarn",
		[
			"workspace",
			"@paplico/desktop",
			"tauri",
			"icon",
			source,
			"-o",
			outDir,
			...extraArgs,
		],
		{ cwd: REPO_ROOT, stdio: ["ignore", "ignore", "inherit"] },
	);
	return outDir;
}
