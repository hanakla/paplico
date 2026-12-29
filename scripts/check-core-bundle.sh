#!/usr/bin/env bash
# Installs the packed @paplico/core into an empty project and bundles it for the
# browser. Fails when an app would need an alias or an optional package for it.
set -euo pipefail

cd "$(dirname "$0")/.."
work_dir="$(mktemp -d)"
trap 'rm -rf "$work_dir"' EXIT

for package in avif-hdr core; do
	yarn workspace "@paplico/$package" build
	yarn workspace "@paplico/$package" pack -o "$work_dir/$package.tgz"
done

vite_version="$(node -p "require('vite/package.json').version")"
mkdir "$work_dir/app"
cd "$work_dir/app"

cat > package.json <<JSON
{
	"private": true,
	"type": "module",
	"dependencies": {
		"@paplico/avif-hdr": "file:../avif-hdr.tgz",
		"@paplico/core": "file:../core.tgz",
		"vite": "$vite_version"
	},
	"overrides": { "@paplico/avif-hdr": "file:../avif-hdr.tgz" }
}
JSON
cat > main.js <<'JS'
import { Paplico } from "@paplico/core";
import { defineCustomElement } from "@paplico/core/custom-element";

console.log(Paplico, defineCustomElement);
JS
echo '<script type="module" src="/main.js"></script>' > index.html

npm install --no-audit --no-fund --ignore-scripts
npx vite build 2>&1 | tee build.log

# Vite only warns about Node built-ins, and leaves a module that throws.
if grep -q "externalized for browser compatibility" build.log; then
	echo "@paplico/core pulls Node built-ins into a browser bundle." >&2
	exit 1
fi
