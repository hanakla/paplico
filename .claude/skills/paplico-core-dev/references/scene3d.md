# Scene3D (atari / reference scenes)

**Scene3D is unrelated to the extrude3d appearance.** extrude3d is a 2D element's
own appearance (self-built WebGPU, no three.js). Scene3D is a distinct **element
type + document-level shared scenes** for building rough 3D layouts ("atari") a
comic artist traces over — primitives, poseable VRM figures, and camera-derived
perspective guides. It is a reference aid, deliberately **not** a full 3D editor.
It is the engine's only three.js user.

## Data model (`schema.ts`)

- `Scene3DElement extends ArtObject` (`type: "scene3d"`): a 2D placement rectangle
  (`x/y/width/height`) that shows a rendered view of a shared scene. Carries
  `sceneId`, its **own** `camera` (`Scene3DCamera`), `displayMode: "lineart" |
  "flat"`, optional `lineart` (`Lineart3DParams`), `lightDir`, export inclusion.
  From the 2D pipeline it behaves like an `ImageObject`.
- `Document.scenes3d?: Record<string, Scene3DDef>` — shared scene definitions.
  One scene, many `Scene3DElement`s → the same scene appears in multiple panels
  from different camera angles. `Scene3DDef = { id, name?, nodes: Scene3DNode[] }`.
- `Scene3DNode` union: `primitive` (shape + `Transform3D` + params), `figure`
  (VRM `resourceUid` + `Transform3D` + `VRMPoseData`), `mesh` (static glTF `resourceUid` +
  `Transform3D`). VRM/glTF binaries live in `Document.resources` (`EmbeddedFile` / `LinkedFile`).
- Guard: `isScene3D`. Units are meters (VRM/glTF convention).

## three.js boundary (`core/scene3d/`)

- three.js is a **lazy-loaded chunk** reached only through `loadScene3DService()`
  (`scene3d/index.ts`); `scene3d/types.ts` keeps three's types out of the
  `Scene3DServiceApi` signatures. `core/` must not statically import `three` —
  there is a guard test on the module graph.
- `Scene3DService.ts` renders scenes off the main pipeline (its own three.js
  renderer / offscreen canvas). `runtime/SceneInstanceStore.ts` diffs node JSON to
  apply changes; `runtime/primitives.ts` builds primitive meshes;
  `runtime/GLBMeshCache.ts` caches static-mesh geometry.
- `lineart/LineartPipeline.ts` — depth/normal edge-detection post-process
  (`Lineart3DParams`: `lineWidthPx`, `depthEdgeThreshold`, `normalEdgeThreshold`,
  `creaseAngleDeg`, `color`). The atari deliverable; shading/material are not the
  point.
- `vrm/` — `VRMFigureManager.ts` (load/pose figures), `ikSolver.ts` (CCD IK on
  normalized bones), `pose.ts`, `presetPoses.ts`.
- `perspective/vanishingPoints.ts` + `projection.ts` — pure, three-free; derive
  vanishing points from a scene camera so a pen tool can snap strokes to
  perspective (the "3D → 2D tool" leak is limited to world-space 2D guide data).

## Rendering & tools

- `drawScene3D` (`renderer/canvas/03_elements/drawScene3D.ts`) blits the scene
  texture. `Scene3DTextureCache` (`01_caches/`) starts the render of a missing
  picture and returns the last one that landed, so an edited scene keeps its old
  picture until the new one is there. Exports wait for scene textures up front
  (`SceneRenderer.loadTextsAndScenes`).
- `tools/Scene3DTool.ts` + `tools/Scene3DController.ts` — enter-to-edit session
  (TextToolController pattern; owned by Paplico so it survives tool re-creation).
  Two ways in: clicking the element with the scene3d tool edits inside its
  frame and writes camera moves to `element.camera`; double-clicking it with
  the select tool opens the scene editor (`enterEditorForElement`), which
  draws the frame's view widened to the whole canvas
  (`encodeScene3DEditorView`, a `Scene3DViewWindow` render, so the
  scene first lands on its picture in the frame) through
  `Scene3DController.editorCamera` and never writes the element's camera.
  Mode ladder object → pose; Escape climbs back down. Camera orbit/pan/dolly,
  object gizmos, and pose bone handles are UILayer overlays hit-tested via
  `uiHitTest` (hitId), not hand-written distance math.
