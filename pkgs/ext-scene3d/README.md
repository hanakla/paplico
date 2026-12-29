# @paplico/ext-scene3d

Puts 3D scenes into a `@paplico/core` document as reference pictures: boxes and
other primitives, VRM figures that can be posed, and GLB models. A scene is
drawn as line art or with flat shading. Several elements can show the same scene
from different cameras.

## Install

```bash
npm install @paplico/core @paplico/ext-scene3d
```

## Bundler setup

three.js and `@pixiv/three-vrm` must share one WebGPU build of three.js. Alias
the bare `three` import to the module that this package ships for it.

Vite:

```typescript
// vite.config.ts
import { defineConfig } from "vite";

export default defineConfig({
	resolve: {
		alias: [
			{ find: /^three$/, replacement: "@paplico/ext-scene3d/three-webgpu-compat" },
		],
	},
});
```

Next.js, for both Turbopack and webpack:

```typescript
// next.config.ts
export default {
	turbopack: {
		resolveAlias: { three: "@paplico/ext-scene3d/three-webgpu-compat" },
	},
	webpack: (config) => {
		config.resolve.alias = {
			...config.resolve.alias,
			three$: "@paplico/ext-scene3d/three-webgpu-compat",
		};
		return config;
	},
};
```

## Usage

Register the element when you create the engine:

```typescript
import { Paplico } from "@paplico/core";
import {
	connectScene3DPerspectiveGuides,
	createScene3DElement,
} from "@paplico/ext-scene3d";

const paplico = await Paplico.create(canvas, {
	// ...the other options
	customElements: [createScene3DElement()],
});

// Optional: pen strokes snap to the vanishing points of the selected scene
const disconnect = connectScene3DPerspectiveGuides(paplico);
```

three.js is loaded when it is first needed.

### Add and edit a scene

`SCENE3D_TYPE` is the name of the tool and the `customType` of the elements:

```typescript
import { SCENE3D_TYPE } from "@paplico/ext-scene3d";

paplico.tools.setCurrentTool(SCENE3D_TYPE);
```

- A click on an element with the tool selects it. Camera moves are saved in the
  element.
- A double click with the tool or the select tool opens the scene editor on the
  whole canvas, where the objects are added and moved. Its camera is its own, so
  the element keeps its view. The editor shows the world axes and a grid of one
  meter on the floor, which neither the canvas nor an export has.
- A double click beside every object, or Escape, goes back to the canvas.

### Build your own panel

The tool draws a view ball and camera buttons on the canvas. It also has methods
for your own controls. `tool.state` is a
[Valtio](https://github.com/pmndrs/valtio) proxy with `selectedNodeId` and
`editorCamera`:

```typescript
import { Scene3DTool } from "@paplico/ext-scene3d";

const tool = paplico.tools.getCurrentTool();
if (tool instanceof Scene3DTool) {
	tool.addPrimitive("box");
	await tool.addModel(bytes, "figure.vrm");
	tool.setCameraOrbit(35, 20); // degrees
	tool.setCameraPosition([2, 1.5, 4]); // meters
	tool.setCameraFov(50);
	tool.frameSelectionOrScene();
}
```

`paplico.uiState.isolatedEdit` holds the id of the element that is edited.

## In the document

| Where | What |
| --- | --- |
| `CustomElement.data` | Camera, display mode, line art settings and light direction of one element |
| `CustomElement.sharedDataId` | Id of the scene that the element shows |
| `Document.customElementSharedData[id]` | The scene: its name, its nodes and the uids of its model files |
| `Document.resources` | The VRM and GLB files |

An element whose `excludeFromExport` is `true` is left out of exports.

Documents saved before 3D scenes moved to this package need the migrator of
`@paplico/migrations`.

## License

AGPL-3.0-or-later
