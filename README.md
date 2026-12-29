**English** | [日本語](./README_ja.md)

<p align="center"><img src="./assets/logo.svg" width="360" alt="Paplico"></p>

# Paplico

![Paplico Screenshot](./assets/app-screenshot.png)

**Draw infinite. Refine forever — with Bézier precision and a modern experience.**

WebGPU-powered infinite canvas / vector drawing application with real-time collaboration.

## Features

- **Infinite Canvas** — Pan, zoom, and draw without boundaries
- **Fast Rendering** — Hardware-accelerated drawing that stays smooth on large canvases
- **Brushes That Stay Editable** — Paint like you would in any drawing app, then bend and redraw the line whenever you want
- **Real-time Collaboration** — Draw together, or open the same canvas from multiple devices on your own
- **Vector Path Editing** — Draw curves, then reshape them as much as you like
- **Shape & Text Tools** — Primitives, text on path, and Google Fonts integration
- **Mesh Deformation & Gradients** — Mesh-based deformation, linear/radial/mesh gradients
- **Post-processing Filters** — Blur, frost glass, drop shadow, and more
- **Automation Scripting** — Automate your work with scripts written in Syrup
- **Undo/Redo** — Full history, take back anything
- **Import/Export** — PNG / AVIF (HDR) / PSD export and portable `.papf` documents
- **Companion Mode** — Pair a phone or tablet and use it as a remote panel for brushes, colors, tools, and layers
- **Desktop App** — Runs as a native desktop app

## Tech Stack

| Category      | Technology                    |
| ------------- | ----------------------------- |
| Framework     | Next.js, React                |
| Rendering     | WebGPU (WGSL shaders)         |
| Styling       | Tailwind CSS                  |
| State         | Valtio                        |
| Collaboration | Yjs, y-websocket, PartyServer |
| Auth          | Supabase Auth                 |
| Serialization | CBOR                          |
| Desktop       | Tauri v2                      |
| Testing       | Vitest                        |
| Linting       | Biome                         |

## Packages

This is a Yarn 4 monorepo:

| Package                       | Description                                                                |
| ----------------------------- | -------------------------------------------------------------------------- |
| `pkgs/web`                    | Main application (Next.js)                                                 |
| `pkgs/core`                   | Drawing engine (`@paplico/core`)                                           |
| `pkgs/migrations`             | Migrations of documents saved by older versions (`@paplico/migrations`)    |
| `pkgs/desktop`                | Tauri v2 desktop app wrapper                                               |
| `pkgs/syrup`                  | Syrup scripting language: parser, type checker, JS emitter, worker sandbox |
| `pkgs/avif-hdr`               | AVIF HDR encode/decode                                                     |
| `pkgs/partyserver-collab-server` | PartyServer server for cloud collaboration mode                            |

## Getting Started

### Prerequisites

- Node.js 24+
- Yarn 4 (via Corepack)
- A browser with WebGPU support (Chrome / Edge 113+)

### SSL Certificates

The dev server (Next.js + WebSocket, and the collab server on wrangler dev) runs over HTTPS and reads a certificate from the `.certs/` directory at the repository root:

```
.certs/
├── localhost-key.pem   # Private key
└── localhost-cert.pem  # Certificate
```

Generate them with [mkcert](https://github.com/FiloSottile/mkcert):

```bash
mkcert -install
mkdir -p .certs
mkcert -key-file .certs/localhost-key.pem -cert-file .certs/localhost-cert.pem localhost
```

### Install & Run

```bash
yarn install

# Start development (Supabase + Next.js dev server + Storybook + collab server on wrangler dev)
yarn dev
```

The dev server runs at `https://localhost:5005`.

### Test & Lint

```bash
# Run tests
yarn workspace pap test

# Visual regression tests
yarn workspace pap test:visual

# Type check
yarn workspace pap typecheck

# Lint and auto-fix
yarn lint:fix
```

## Architecture Overview

### Coordinate Systems

1. **Screen Space** — Browser viewport pixels (origin: top-left, Y-down)
2. **World Space** — Logical drawing coordinates (origin: center, Y-up, zoom-independent)
3. **NDC** — Normalized device coordinates for WebGPU shaders

All element data is stored in world coordinates.

### Data Flow

```
User Input → Tool → PaplicoCommands → YjsProvider → Yjs Doc
                                                       ↓
                              React ← Valtio ← syncYjsToValtio
                                                       ↓
                                              WebSocket → Remote peers
```

### Rendering

Viewport-based WebGPU rendering with viewport culling, layer texture caching, and dirty-flag incremental updates. See `specification.md` for the full technical specification.

## License

Each package carries its own license. Read the license file of the package you use.

| Package                               | License           | License file                                                           |
| ------------------------------------- | ----------------- | ---------------------------------------------------------------------- |
| `pkgs/core`                           | AGPL-3.0-or-later | [LICENSE](./pkgs/core/LICENSE)                                         |
| `pkgs/migrations`                     | AGPL-3.0-or-later | [LICENSE](./pkgs/migrations/LICENSE)                                   |
| `pkgs/web`                            | AGPL-3.0-or-later | [LICENSE](./pkgs/web/LICENSE)                                          |
| `pkgs/desktop`                        | AGPL-3.0-or-later | [LICENSE](./pkgs/desktop/LICENSE)                                      |
| `pkgs/partyserver-collab-server`         | AGPL-3.0-or-later | [LICENSE](./pkgs/partyserver-collab-server/LICENSE)                       |
| `pkgs/syrup`                          | MIT               | [LICENSE](./pkgs/syrup/LICENSE)                                        |
| `pkgs/tauri-plugin-query-local-fonts` | MIT               | [LICENSE](./pkgs/tauri-plugin-query-local-fonts/LICENSE)               |
| `pkgs/avif-hdr`                       | BSD-2-Clause      | [LICENSE](./pkgs/avif-hdr/LICENSE), [PATENTS](./pkgs/avif-hdr/PATENTS) |

Third-party code and assets inside a package keep their own terms. Each package states them next to the files they cover.
