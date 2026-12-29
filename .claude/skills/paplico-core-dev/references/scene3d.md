# 3D scenes (atari / reference scenes)

**3D scenes are unrelated to the extrude3d appearance.** extrude3d is a 2D
element's own appearance (self-built WebGPU, no three.js). A 3D scene is a
**custom element of `@paplico/ext-scene3d`** (`pkgs/ext-scene3d`) for building
rough 3D layouts ("atari") a comic artist traces over — primitives, poseable VRM
figures, and camera-derived perspective guides. It is a reference aid,
deliberately **not** a full 3D editor. The extension is the only three.js user.

Paths below are in `pkgs/ext-scene3d/src/` unless they start with `core/`.

## Boundary to core

- Core knows nothing of 3D scenes. It sees a `CustomElement` with the
  `customType` `"paplico/scene3d"` (`SCENE3D_TYPE`). Never add a branch on that
  type to core.
- Core still reads the former `scene3d` elements and `scenes3d` of old documents
  (`core/io/legacyStorage.ts`). The migration `20261230_mig_scene3d_custom_element`
  turns them into custom elements.
- The extension imports core through its public entries only.
- The host registers `createScene3DElement()` in the `customElements` option and
  calls `connectScene3DPerspectiveGuides(paplico)`.
- The React panels belong to the app (`Scene3DToolControls`,
  `Scene3DNodeActions`, `useScene3DTool`). The extension never touches them.

## Data model (`schema.ts`)

- `schema.ts` holds every type that a document stores, and nothing else.
  `scene3dData.ts` checks such data and gives its default values.
- `Scene3DElement` is a `CustomElement` whose `data` is `Scene3DElementData`: its
  **own** `camera`, `displayMode: "lineart" | "flat"`, optional `lineart`
  (`Lineart3DParams`) and `lightDir`. `Scene3DPictureData` adds `view`,
  which only an editor view has and no document stores.
- The scene itself is an entry of `Document.customElementSharedData`, named by
  `sharedDataId`. Its `data.nodes` is a `Scene3DNode[]`. One scene, many elements
  → the same scene appears in several frames from different camera angles.
- `Scene3DNode` union: `primitive` (shape + `Transform3D`), `figure`
  (VRM `resourceUid` + `Transform3D` + `VRMPoseData`), `mesh` (static glTF
  `resourceUid` + `Transform3D`). The files live in `Document.resources`, and
  `CustomElementSharedData.resourceUids` has to name them.
- Guard: `isScene3DElement`. Units are meters (VRM/glTF convention).
- Data read from the document is a Valtio proxy, and `structuredClone` throws on
  it. Copy it with `deepClone` of `valtio/vanilla/utils`.

## three.js boundary

- three.js is a **lazy-loaded chunk** reached only through `loadScene3DService()`
  (`loadScene3DService.ts`). `types.ts` keeps three's types out of the
  `Scene3DServiceApi` signatures. The entry must not statically import `three`;
  `importBoundary.test.ts` guards the module graph.
- A bundler has to route `three` to `@paplico/ext-scene3d/three-webgpu-compat`,
  so that only the WebGPU build of three.js is loaded.
- `Scene3DService.ts` draws with the `GPUDevice` of core and returns a
  `GPUTexture`. `runtime/SceneInstanceStore.ts` diffs node JSON to apply changes;
  `runtime/primitives.ts` builds primitive meshes; `runtime/GLBMeshCache.ts`
  caches static-mesh geometry.
- `runtime/WorldGuides.ts` draws the world axes and the floor grid of the scene
  editor (`showsWorldGuides`). They are on the layer of the shadow catcher, so
  that the line art draws no outlines around them.
- `flat/FlatPipeline.ts` draws the flat view. It blends in linear light and
  converts to sRGB afterwards, on colors without their alpha.
- `lineart/LineartPipeline.ts` — depth/normal edge-detection post-process
  (`Lineart3DParams`: `lineWidthPx`, `depthEdgeThreshold`,
  `creaseAngleDeg`, `color`). The atari deliverable; shading/material are not the
  point.
- `vrm/` — `VRMFigureManager.ts` (load/pose figures), `ikSolver.ts` (CCD IK on
  normalized bones), `pose.ts`, `presetPoses.ts`.
- `perspective/vanishingPoints.ts` + `projection.ts` — pure, three-free; derive
  vanishing points from a scene camera so the pen tool can snap strokes to
  perspective. Core only gets world-space 2D guide data
  (`Paplico.setPerspectiveGuides`).

## Rendering

- `Scene3DPictures.resolve` starts the render of a missing picture and returns the
  last one that landed, so an edited scene keeps its old picture until the new
  one is there. `prepareForExport` waits for the picture and its models.
- `core/renderer/canvas/01_caches/ImageTextureStore.ts` copies the returned
  texture, and `drawCustomElement` blits the copy.

## Tool (`Scene3DTool.ts`)

- Two states of a scene, which `getSceneState` tells apart with `inEditor`:
  - Selected: a click with the 3D tool selects the element. Camera moves are
    written to `element.data.camera`. Nodes cannot be picked or added.
  - Open: a double click with the 3D tool or the select tool opens the scene
    editor (`enterEditorForElement`). Its camera is `state.editorCamera`, and it
    never writes the camera of the element. A double click beside every node
    closes it, once the second press is released without a drag.
- The scene editor is `isolatedEdit.editorView`, a `CustomElement` outside the
  document that `buildEditorView` (`editorView.ts`) widens to the whole canvas.
  Its rect follows the picture that landed. Moving the rect first would stretch
  the old picture.
- In the editor a drag turns the camera wherever it starts, and a click picks a
  node. In a selected scene only a drag inside its rect turns it. The press
  carries its click in `CameraDragState.onClick`.
- `buildCameraControls` (`cameraControls.ts`) draws the view ball and the pan,
  dolly and frame buttons. It works in screen pixels, so they keep their size
  and stay upright at any zoom and rotation of the canvas.
- Mode ladder selected → object → pose; Escape climbs back down. Camera orbit/pan/dolly,
  object gizmos, and pose bone handles are UILayer overlays hit-tested via
  `uiHitTest` (hitId), not hand-written distance math.
- Drags preview with `previewCustomElement` and `previewCustomElementSharedData`, and write to
  the document on release.
