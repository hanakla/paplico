---
name: paplico-core-dev
description: Paplico drawing engine (core/) architecture, change impact, and development guide. Trigger when adding, changing, or refactoring code within core/; working on renderer, tools, collaboration, or data model.
---

# Paplico Core Development Guide

Scope: `pkgs/core/src/` (`@paplico/core`). External boundary is `Paplico.ts` (facade) plus the entry barrels listed in `pkgs/core/package.json` `exports`. No references to React, Valtio stores, Next.js, or anything in `pkgs/web`. Paths below written as `core/...` are relative to `pkgs/core/src/`.

## Module Diagram

```
Paplico.ts (facade — public API boundary)
  ├── PaplicoCommands / PaplicoSelection / PaplicoTools / PaplicoShortcuts
  ├── SpatialIndex          (hit testing via Quadtree — document/SpatialIndex.ts)
  ├── collaboration/        (Collaboration | PartyServerCollaboration | E2EECollaboration; the app picks one)
  │   └── YjsProvider       (owns the Y.Doc + UndoManager; single source of truth)
  ├── scene3d/          (three.js runtime, lazy-loaded chunk — VRM figures,
  │                          primitives, lineart, vanishing points)
  └── RenderOrchestrator (renderer/)
      ├── CanvasTarget           (DOM canvas wrapper, resize, viewport state)
      ├── RenderScheduler        (rAF scheduling, dirty → full/fullTransformOnly/
      │                            fullInteraction/viewportBlit/viewportSettle/
      │                            overlayOnly)
      ├── document cache registry (DocumentCaches per document, shared by canvases and exports)
      ├── UILayer                (renderer/ui/ — overlays, gizmos, guides, cursors)
      ├── one offscreen SceneRenderer (exports, thumbnails, bucket fill)
      │
      └── per canvas target: CanvasTargetPresenter + CanvasTargetCaches + SceneRenderer

renderer/canvas/ (six layers; a module imports only from its own or a lower one)
  ├── 05_canvas/      — a live canvas: CanvasTargetPresenter (owns the store texture),
  │                     planStoreRedraw (blit / one rect / whole), drawStoreToCanvas,
  │                     OutlineViewRenderer
  ├── 04_scene/       — a whole document into one texture: planScene decides a
  │                     DrawNodeMode per node, SceneRenderer records the plan,
  │                     encode*.ts / bake*.ts / surfaces.ts draw the parts
  ├── 03_elements/    — functions only: drawElement → drawPath, drawText, drawImage,
  │                     drawMesh, drawBlend, drawScene3D; drawClipSilhouette
  ├── 02_primitives/  — drawing without knowledge of element types
  │   ├── blit.ts (every blit and blend), FilterRenderer (filter registry and chains),
  │   │     BackdropSnapshot (backdrop capture/pyramid), ColorBakeAtlas,
  │   │     SoftProofPass, WetEdgePass
  │   ├── strips/     — StripRenderer (resident strips) + StripCoverage (GPU coverage)
  │   └── brush/      — stroke engines and their shaders
  │       ├── BrushRenderer — owns DabRenderer, RibbonRenderer, WetStrokeRenderer and BrushBuffers; dispatches by engine
  │       ├── DabEvaluator (curve matrix -> dab instances) + TipMaskBuilder
  │       ├── RibbonGenerator (bezier ribbon instances)
  │       ├── MixPass / MixStrokeRenderer (colour mixing off the live backdrop)
  │       ├── BlurStrokeRenderer (strokes that blur the backdrop)
  │       └── WetStrokeRenderer — drives WetLayerPass, the watercolour field simulation
  ├── 01_caches/      — what outlives a frame: DocumentCaches, CanvasTargetCaches
  │                     and the caches they own, ImageTextureStore, cacheKeys
  └── 00_gpu/         — GPU resources without knowledge of documents: BufferArena,
                        TexturePool, RenderPass, RenderSurface, SharedBindLayouts,
                        BlurPyramid, MeshLitPass

renderer/filters/ (one folder per filter: <Name>Filter/<Name>Filter.ts
  │                 holds class <Name>FilterHandler, its WGSL and its tests;
  │                 counts as layer 2)
  ├── BlurFilter/, DropShadowFilter/, HKBloomFilter/, ...
  ├── svg/                       (svg:* group: SvgFilterHandlerBase and other
  │     svg-shared files, plus Svg<Name>Filter/ folders)
  └── shared/                    (files used by several filters and
        cross-filter visual tests)
        ├── Solid3DFilterHandlerBase   (what Extrude3D/Revolve3D tell the
        │     renderer about their solid; draws nothing itself)
        ├── Solid3DPasses, ExtrudeMeshBaker, RefractionCompositor (the GPU
        │     passes of the solids, driven by canvas/04_scene)
        └── JumpFloodDistanceField     (shared JFA distance field — outline,
              drop-shadow spread, inner glow)
```

> Names drift as the code moves. `ls` the directory rather than trusting this
> diagram blindly.

## Why the Architecture Is This Way

### Why normalized data model (Document.objects + ID references)

Elements are stored flat in `Document.objects` and referenced by ID from `Layer.elementIds` and `Group.childIds`. This avoids deep nesting, which would make Yjs CRDT merges unreliable — concurrent edits to elements in different layers would conflict if the tree structure required parent-path-aware merging. Flat storage means each element is an independent Y.Map, mergeable without knowing its position in the tree.

### Why all mutations go through YjsProvider

Undo/redo and real-time collaboration both depend on Yjs tracking every change. If you mutate state directly, UndoManager misses it and undo breaks. If you bypass Yjs, remote peers never see the change. There is no exception to this rule.

### Why renderer/ has no dependency on collaboration/ or tools/

The renderer is a pure read-only consumer of document state. If it depended on collaboration, device-loss recovery would need to reason about network state. If it depended on tools, adding a tool would risk breaking rendering. The isolation also means the renderer can be tested with a plain Document object — no Yjs setup needed.

### Why tools receive ToolContext (callbacks) instead of direct access

Tools need to create/update elements but must not know about Yjs internals. ToolContext provides `previewUpdate`, `strokeComplete`, etc. as injected callbacks. This keeps tools testable with mock callbacks and prevents tools from accidentally bypassing YjsProvider.

### Why Appearance unifies fill/stroke/filter into one array

Before this design, fill, stroke, and post-processing were separate properties on `ArtObject`. This made ordering impossible — you couldn't put a drop shadow between two fills. By unifying everything as `Appearance<T>` entries in `ArtObject.filters[]`, draw order is simply array order. `ContentAppearance` acts as a marker for where the element's own content (text body, group children) renders relative to fills and strokes.

### Why each canvas has a store texture

`CanvasTargetPresenter` draws the document into a store: a texture that shows the
view plus a pan margin and is never rotated. A pan or a cursor move copies the
store to the canvas. An edit redraws one rect of it, and the other texels are
copied. `planStoreRedraw` makes that decision by comparing the frame with what the
store shows. A partial redraw must give the same pixels as a whole one, so
everything that reads neighbouring pixels has to report how far it reads.
`invalidateDocumentCache()` drops the store and leaves the caches.

### Why there are two cache owners

`DocumentCaches` holds what follows from the document alone: outlines, dabs, text
paths, pattern textures, 3D meshes. Every canvas and every export shares it.
`CanvasTargetCaches` holds what depends on one canvas: transforms on the GPU,
strips, filter bakes, masks. A view-dependent result in `DocumentCaches` would make
two canvases of one document evict or misread each other's entries. Full cache
policy → `references/cache-strategy.md`.

### Why every use of a uniform gets its own slot

WebGPU reads buffer values when the queue runs the commands, not at draw call time. Two draws that share a buffer both see the value written last. `BufferArena` therefore hands out a slot per use and rewinds after the submit. A pass on another target takes a viewport slot of its own, so there is no global viewport to override and restore, and all passes of a frame record into one encoder. Only the strip coverage has a submit of its own, just before it.

### Why planning is separate from recording

`planScene` decides how each node is drawn before any command is recorded. Culling, masks, surfaces, and backdrop reads are then known up front, so the first backdrop capture can cover every reader and masks can be baked in batches. `SceneRenderer` and the `encode*.ts` functions carry the plan out. Put a new "how is this drawn" rule into the plan, not into the recording.

### Why RenderScheduler resolves dirty reasons into strategies

Not all changes need the same rendering work. A cursor move or a pan during interaction blits the store and redraws only the overlay (`viewportBlit`). The frame after the gesture settles blits it too when it maps 1:1 onto the view (`viewportSettle`). An async resource load redraws the document while keeping its caches (`overlayOnly`). A document change redraws the region that the changed elements touch (`full`), or everything when their ids are unknown. Without this, every mouse move would trigger a full pipeline pass, killing frame rate.

### Why the brush renderers cache dabs and batch ribbons

Each brush stroke is composed of hundreds of dab sprites. Evaluating them every frame would be far too slow, so DabRenderer caches a committed stroke's dab list in StampCache and keeps it resident in BoundedStampStore; a pan or zoom re-draws without re-evaluating. Ribbons are one instance per bezier segment, and RibbonRenderer accumulates consecutive ribbons that share a pass, bindings and texture into one instanced draw.

### Why paths render as coverage strips

Path fills and geometric strokes do not go through the GPU rasterizer as
triangles. `drawPath.ts` flattens the outline once per scale bucket in
element-local space (`OutlineCache`) and maps it into the texel space of the
pass being encoded. On the CPU, `renderer/geometry/strips/` only lays the
lines out: it sorts them into 4×4-px tiles and groups the tiles into
4-px-tall strips (the Vello GPU sparse-strips scheme). `StripRenderer.upload`
places the strips in a page that `StripPagePool` keeps resident on the GPU,
and `StripCoverage` integrates the nonzero winding per pixel into the page's
8-bit alpha slots with compute kernels (`stripCoverage.wgsl.ts`), once per
frame before the submit. `strip.wgsl` draws one quad per strip, multiplying
the alpha into the paint stage shared with `unified.wgsl` (`paintCommon.wgsl`).
The location, batch and dispatch records the kernels read are generated from
the field tables in `stripTypes.ts` and `stripCoverageLayout.ts`, and both
shaders find a slot's texels through `stripPageCommon.wgsl.ts`.

This buys three things at once. The flattening tolerance is a screen-pixel
budget, so curves stay smooth at any zoom. Coverage is exact area, so there is
no fringe geometry, no MSAA and no stencil attachment anywhere in the document
passes. And a stroke is the nonzero union of its tessellation triangles, so a
semi-transparent stroke never darkens where it overlaps itself.

The price is CPU layout and a coverage dispatch on frames that change the
raster key: zoom, rotation, a transform edit, or a sub-pixel pan. Whole-texel
pans and paint changes reuse the resident strips and upload only a draw record. The
pass's texel space comes from `RenderPass.viewportUniform`
(`computePassDeviceTransform`). A pass whose encoder has another viewport bound
than its `RenderPass` tells will rasterize into the wrong space, so open passes
with `bindRenderPass` / `beginOffscreenPass` and bind group 0 only from
`pass.viewportUniform`.

### Why CubicBezierSegment stores cp1/cp2 as relative offsets

Control points are stored relative to their anchor (cp1 relative to start, cp2 relative to end). This means moving an anchor automatically moves its handles without extra code. If they were absolute, every anchor move would require manually updating both handles — easy to forget and a source of bugs.

## Change Impact Guide

### Adding a new element type

**Impact:** schema → YjsProvider → drawElement → SpatialIndex → (tool) → (export) → (io)

1. `schema.ts` — Define type extending `ArtObject`, add to `AnyArtObject` union
2. `renderer/canvas/03_elements/drawElement.ts` — Add a case that calls a new `draw<Type>.ts` in the same directory (follow `drawImage.ts`). Write functions, not a class: a GritQL rule forbids classes there. Return `true` while something the element needs is still loading
3. `SpatialIndex` — Add bounds calculation. **Without this, selection and hit-testing won't work for the new type**
4. `YjsProvider` — Existing generic element methods usually suffice. Only add methods if the new type has nested Y.Map/Y.Array structures
5. `core/tools/` — New tool if needed
6. `core/io/` — Artboard export (`IExporter` implementations, public via `@paplico/core/export`) and papf (CBOR) serialization

**Easy to miss:**
- SpatialIndex bounds — the element will render but be unselectable
- `encodeDrawNodes` walks groups and opens surfaces for blend modes, so the new type works inside a Group without extra code
- `computeElementPaintHash` in `cacheKeys.ts` has a `default` branch that hashes fills and strokes only. A type whose look comes from other fields compiles there, and its kept filter bakes then miss some changes
- An element that is built from other elements must name them in `getContainerChildIds` (`schema.ts`) or, when it does not contain them, in `collectShapeSourceIds` (`planScene.ts`). Otherwise the plan does not update it when a source changes
- `samplesInlineMask` (`planScene.ts`) returns false for unknown types. They are masked on a surface, which is right for blits and slower than needed for strips
- `drawClipSilhouette`, `OutlineViewRenderer`, and `ExtrudeMeshBaker` switch over the type and end in `neverReached`, so the compiler points at them

### Adding a new tool

**Impact:** tools/ → Paplico.ts (registration only)

1. `core/tools/` — Implement `Tool` interface. Constructor takes `ToolContext` + options
2. `Paplico.ts` — Register in tool switching

Tools are isolated. Adding one cannot break rendering or collaboration. The key contract is: tools produce document mutations through ToolContext callbacks, never directly.

Test with `testUtils/pointerEvent.ts` — `ev()`, `testViewport`, `testCanvasWidth`, `testCanvasHeight`.

### What kind of filter it is

A `Filter2DHandler` either deforms geometry or processes a texture, never both.
`RegisterableFilterHandler` states the allowed shapes. Split a filter that needs
both into two handlers.

| Kind | Type signature | Hook | Examples |
|------|----------------|------|----------|
| **Geometry modifier** | segments → segments | `preProcess`, `preProcessAppearance` | zigzag, corner radius |
| **Image effect** | raster → raster (same size) | `postProcess` | blur, drop shadow, frost glass, pixelate, halftone |
| **Underlay** | silhouette → raster beneath the element | `postProcessUnderlay`, next to `postProcess` | drop shadow |
| **3D solid** | none; it replaces the flat look | `replacesElementRender` returns true | **extrude3d / revolve3d** (shared `Solid3DFilterHandlerBase`) |

A handler does not know the canvas renderer. It gets textures and an encoder
(`Filter2DPassBindings`) and draws into `targetTexture`.

fill/stroke are not handled by a filter. `drawPathAppearances` draws them.

A 3D solid is not a filter pass either. Its handler only describes the solid:
margin, params, colors, and the def ids that it references. `bakeSolid3D.ts` and
`encodeSolidNode.ts` in `renderer/canvas/04_scene/` drive `Solid3DPasses`, which
builds the mesh and draws it at its own bounds. An enabled solid suppresses the
element's own fill/stroke through the processor-agnostic
`isElementRenderReplaced(element, filterRenderer)`. See "3D features" below.

### Adding an image-effect filter (postProcess) or geometry modifier (preProcess)

**Impact:** schema → Filter2DHandler → WGSL shader → FilterRenderer registration

1. `schema.ts` — Define params and filter type extending `Appearance<T>`, add to `Filter` union
2. Implement `Filter2DHandler` (`canvas/02_primitives/FilterRenderer.ts`) — `initialize`, `onScaleFilter`, `getExpansionMargin`, `getDetailDensity`, `getBackdropFootprint`, and either `preProcess` (geometry) or `postProcess` (pixels). `postProcess` gets `sourceTexture`/`targetTexture` of the **same** size
3. WGSL shader as `<filterName>.wgsl.ts` in the filter's own folder `core/renderer/filters/<Name>Filter/`, next to `<Name>Filter.ts`
4. `RenderOrchestrator.createSharedResources` — Register with `FilterRenderer.registerHandler` under the processor name

**Easy to miss:**
- `onScaleFilter` — Without this, spatial filter params don't scale during export and the filter looks wrong at non-1x resolution
- `getExpansionMargin(filter, bounds?)` — Without this, blur/shadow effects get clipped to element bounds. It is a **symmetric scalar** margin; the optional `bounds` (planned content size in world px) lets zoom/rotate-style filters derive it from the content diagonal. A filter whose output is off-center (like a 3D projection) still cannot express its bounds through it
- `getBackdropFootprint(filter, bounds)` and `getDetailDensity(filter)` are required. The footprint is how far (world px) one output pixel reads its input, counting every sampling offset in the shader; any filter with a postProcess reads the backdrop once `applyToBackdrop` is set, and a partial redraw widens what it redraws by this. `bounds` is the captured region, so a read that follows the element's size returns `Math.hypot(bounds.width, bounds.height)`. `getDetailDensity` is the texels per world px past which the output shows no more detail (4 per sigma for a pure Gaussian blur), `Number.POSITIVE_INFINITY` when the output keeps its input's detail
- `cropSafe: true` makes two promises at once. Kept bakes of the chain are cut to the view plus the summed `getBackdropFootprint`, so the footprint must count every sampling offset even for a filter that never reads the backdrop. And the chain runs on the padded pool texture: `sceneInfo.textureSize` and `sourceWorldSize` include the padding, UV [0,1] is not the content, and every position comes from `(texel - sourceContentOffset) / dpiScale + coordinateSpace.sourceOffset`. One undeclared filter turns both off for the whole chain. Add a case to `filters/shared/CroppedBake.visual.test.ts` when declaring it
- Per-frame GPU resource hooks — `startFrame()` (reset per-frame pools), `releaseFrame(release)` (hand frame-scoped textures back), `flushPendingDestroy()` (drain the handler's own deferred destroys, right after the submit), `trimUnusedTextures()` (free intermediates kept for reuse, after an export). One handler serves every canvas and the exports, so it must not keep state of one element between passes
- Distance-to-silhouette effects should build on the shared `JumpFloodDistanceField` (outline, drop-shadow spread and inner glow do) instead of per-pixel neighbourhood scans — an O(weight²) scan saturates the GPU at high DPI
- `getRenderConfigure(filter)` → a partial `FilterRenderRequirements` merged over the defaults (`resolveRenderConfigure`): only `needsSourceTexture` is true by default. Omit it entirely for a plain filter. With `needsBackdrop:true` (frost glass) `sourceTexture` holds what lies behind the element, and the node becomes a `BackdropBreak`. Declare `needsMask` to get the shape of the element as `maskTexture`, and `needsSourceGraphic` to get the chain's input as it was before the first pass
- `Appearance.applyToBackdrop` sends any image effect to the backdrop. The filter must not assume that `sourceTexture` holds the element
- `onAdjustColor(params, adjustColor)` — implement it if the filter has `Color` fields (light/shadow/tint/etc.), or those colors are invisible to the document-wide color collect/adjust feature (`utils/color.ts`). Mirror `DropShadowFilterHandler.onAdjustColor`
- Spatial params must scale by `sceneInfo.dpiScale`, which is **texels per world px of the source texture**, NOT the canvas zoom — see "Rasterization resolution" below

### Adding a per-element rendering property (mask, clip, tint, …)

**Impact:** schema → YjsProvider (both enumerations) → the transforms buffer /
shaders → **every** path that puts an element's pixels on the canvas → SpatialIndex

An element's pixels reach the target through two mechanisms, and they behave
completely differently for anything applied per element:

| Mechanism | Applies per-element GPU state? |
|-----------|-------------------------------|
| Geometry draw (strip / unified / dab / ribbon pipelines) | Yes — samples the mask group (BG3) and the transforms-buffer entry |
| **Texture blit** (`blitTexture`, `blitQuad`, `blitMesh`, `drawSurface`, glass from `Solid3DPasses`) | **No** — each takes what it applies as an argument |

So a property wired only into the geometry shaders silently does nothing for
every blit-drawn element, and the failure is invisible: no error, the element
just renders as if the property were absent. Blit-drawn elements need the
property applied to their surface instead, as `SurfaceComposite` does with
opacity, blend mode, and masks.

Express the routing rule as **one predicate in the plan**, not as a growing
chain of special cases at the draw sites. Masks do it like this: `planMasks` in
`planScene.ts` asks `samplesInlineMask` and turns every other node into an
`OnDemandSurface`, whose composite applies the mask. Fixing blit sites one bug
report at a time is how a feature ships four times and is still broken.

**Easy to miss:**
- Every `DrawNodeMode` has its own route in `encodeDrawNodes`. A property that
  is applied in the `Inline` and `OnDemandSurface` routes is still missing from
  filter bakes, repeats, and `encodeBackdropNode`
- Glass without a mask, a filter, or a surface around it is composed straight
  onto the target. There is no surface to act on afterwards. `composeThroughLayer`
  in `encodeSolidNode.ts` is the route that has one
- A solid of a transformed element is a rotated quad (`world-quad` placement).
  That is **the normal case** for 3D solids, not a corner. A mask chain covers
  only upright surfaces, so the solids are first drawn into an upright one
- Images and 3D scenes are always a blit, even with no filter
- **A world-space sampled texture must span where the element actually paints,
  not its flat bounds.** A mask treats "outside the texture" as uncovered, so a
  texture sized to `calculateElementBounds` crops a 3D solid to its pre-extrude
  footprint and silently cuts off everything the solid paints beyond it. Use
  `getNodeBounds`, which includes the margins of the filters
- SpatialIndex — a property that removes part of an element should remove the
  same part from hit testing, or the invisible area still swallows clicks

### Adding a new brush

**Impact:** brush settings → assets → BrushTextureStore → the engine its route
selects

1. `core/schema.ts` — extend `BrushSettings` (or add a property to
   `BRUSH_PROPERTY_REGISTRY` if the value should be curve-modulated)
2. `core/assets/` or `core/brush/presets.ts` — texture, generated procedurally
   if it can be
3. `BrushTextureStore` — register the texture
4. the engine for the route (`BrushSettings.engine` decides): dab strokes
   go through `DabEvaluator` + `brushDab.wgsl`, ribbons through
   `RibbonGenerator` + `ribbonStroke.wgsl`

### Brush engine v2: what decides where a stroke is drawn

`BrushSettings.engine` is the single routing decision, read once per stroke by
the caller. **Read it from the stored value, never from the flat brush-panel
view** — that view drops paint mode, curves and wet/mixing config, so a route
taken from it silently picks the wrong pipeline.

Which pipeline draws a stroke follows from its settings, and only the first
answer is the inline stroke branch:

- **plain dab / ribbon** — drawn inline in the open pass.
- **wash paint mode** — drawn into a per-appearance isolation texture
  (`planIsolatedBake`), with `strokeOpacity` applied once when that texture
  composites. This is what keeps a self-crossing stroke from darkening at the
  crossing.
- **wet** — the brush v2 migration forces a wet brush into wash paint mode,
  so **every wet stroke is a wash stroke** and arrives through the isolation
  route. The wet simulation stands in for the appearance's offscreen render.
- **mixing and backdrop blur** — need the picture that exists *below* the
  stroke, which an isolation texture does not hold. The node is a
  `BackdropBreak`, as glass is: the pass ends at the stroke's z-order,
  `encodeBackdropNode` draws the stroke, and the pass is reopened.

**A stroke that reads what is beneath it belongs on the backdrop route.
A stroke that only needs isolation from itself belongs on the appearance route.**

Full detail — the settings model, dab generation, wash, mixing, the wet layer,
ribbons, the caches and what can be tested — is in `references/brush-engine.md`.

### Per-dab and per-path GPU data layouts

Two structs carry everything the dab shaders read, and both have exactly one
definition:

- **`DabInstanceLayout.ts`** — the dab instance ABI, **frozen at 24 floats**.
  New per-dab data reuses a slot or bit-packs into one (five wet coefficients
  share a slot at 6 bits each; colour-dynamics offsets ride in two slots as
  snorm). Widening the instance would cost every non-wet brush the same bytes.
  Pack signed values as snorm, not as offset unorm, so an unwritten dab decodes
  to zero rather than to a maximum-magnitude offset.
- **`02_primitives/brush/dabColor.wgsl.ts`** — `PATH_META_WGSL` (the struct) and
  `PATH_META_FLOATS` (its stride). Every shader that indexes the path meta
  buffer includes the former; every CPU writer strides by the latter. **A second
  copy of the struct, or a second hand-written CPU writer, desynchronizes the
  stride the moment either side gains a field** — and index 0 still lines up, so
  the failure only appears with two or more paths in a batch.

### Changing the rendering pipeline

**Impact varies. Key areas:**

- **Layers** — put code in the lowest layer of `renderer/canvas/` that knows enough for it, and import only downwards. `layering.test.ts` and Biome enforce it
- **Plan first** — a rule about how a node is drawn goes into `planScene`. A new kind of node needs a `DrawNodeMode`, its route in `encodeDrawNodes`, and bounds that cover everything it paints
- **Partial redraws** — `planStoreRedraw` must know every input that changes pixels. A new frame-wide setting goes into `drawSettingsKey`. An effect that reads around itself reports its reach. Otherwise the picture is right after a full redraw and stale or cut after an edit. Test it in `partialRedraw.visual.test.ts`
- **Passes** — take the pass that a function returns, close a pass before its target is read, and flush the ribbons before a blit into an open pass. See "Passes" in `references/rendering-pipeline.md`
- **Uniforms** — acquire a slot of `BufferArena` for each use. Never write twice to one buffer within a frame, because every draw then sees the last value
- **Cache** — for any new cache texture, define its owner, key, invalidation, and safe destroy point; see `references/cache-strategy.md`
- **Rasterization resolution** — a pass with a kernel takes a density that stays still while the view moves; one without (mask, clip, blend separation) stays at the zoom of its target and bounds its *coverage* instead; see the "Rasterization resolution" section

### Changing collaboration / adding synced state

**Impact:** YjsProvider → extractDocumentFromYDoc → (UndoManager)

YjsProvider has two sync modes:
- **Full sync** — `extractDocumentFromYDoc` converts entire Y.Doc → Document. Used for structural changes (layer add/remove) and undo/redo
- **Delta sync** — `onObjectsChange` callback sends only added/updated/deleted object IDs. Used for normal element edits. Much cheaper than full sync

To add new persistent data:
1. Add Y.Map/Y.Array to YjsProvider and mutation methods
2. Add reading logic in `extractDocumentFromYDoc`
3. Add delta sync support if the data changes frequently (otherwise full sync is fine)
4. If it should be undoable, add the Y type to UndoManager's tracked roots

**A new `ArtObject` field must be added to two separate enumerations.**
`objectToStoredFields` writes an element on **create**; `updateElement` writes
single fields on **mutate**, matching each key against `SCALAR_FIELDS` /
`JSON_FIELDS` and **silently dropping anything in neither**. A field added to
only one of them saves once and then never updates again — the symptom is a
control that appears to do nothing at all, with no error anywhere.
`yjsFieldCoverage.test.ts` holds the two in sync; keep it passing rather than
re-deriving the invariant by hand.

Both enumerations, and every other walk that switches on `AnyArtObject["type"]`
(the Yjs serializer, the papf GC reachability sweep, the clone id remap, the def
subtree walks), list all cases and end in `neverReached(element, …)` from
`utils/lang`. That is what makes adding a ninth element type a compile error
instead of a silent omission — without it the new type compiles cleanly and is
then quietly unpersisted, unreachable, or un-remapped.

### Changing hit-testing / snapping

**Impact:** SpatialIndex → utils/geometry/elementBounds

SpatialIndex uses Quadtree for spatial queries and maintains a parent-group reverse index for O(1) lookups. Bounds are computed in `utils/geometry/elementBounds.ts`. Snapping (`snapElements`, `snapArtboard`) aligns to artboard edges, element edges, and center lines.

New element types need bounds calculation in `utils/geometry/elementBounds.ts` — without it, the element is invisible to all spatial queries.

## Rasterization resolution (DPI / R)

**R = `Document.rasterizationDpi / 72`** is the fixed resolution of the document;
72 DPI = 1 texel per world px. Isolated appearances, washes, 3D solids, and the
sources of a repeat are drawn at R, decoupled from viewport zoom and display DPI,
so kernels and tessellation stay stable across zoom.

A filter chain on screen follows the zoom in steps, two per doubling
(`interactiveBakeDensity`). A bake then stays valid during a pan and a small zoom,
and the result is as sharp as the view needs. An export never goes above R.
`FilterSceneInfo.dpiScale` tells the filter the density it got.

**A fixed density is for kernels, and only for kernels.** Ask of an offscreen
pass: does anything in it read neighbouring texels at a radius given in world
units? If yes, its density must not follow every zoom frame. If no — masks, clip
groups, blend separation — the pass draws something and puts it back on screen,
so its resolution *is* its output, and fixing the scale spends the edge for
nothing: clip outlines come out visibly softer. Bound those passes by shrinking
what the texture covers instead.

**A stroke simulation has its own fixed resolution, derived from the stroke.**
`resolveSimulationDomain(bounds, brushSize, deviceMaxTextureSide)` gives the wet layer
and any other neighbourhood-reading stroke pass a world-per-texel taken from the
brush size (96 texels per brush diameter, clamped), never from the viewport or
from R, and tiles it with overlap when it outgrows one texture. That is what
makes bleeding and mixing a pure function of the stroke — and it is why the
composite that puts the result on screen has to filter (see the gotchas).

Full detail — which density each texture gets, the filter contract,
persistence/sync/migration, and gotchas — is in `references/rasterization-dpi.md`.

## 3D features (two unrelated subsystems)

Paplico has two independent 3D features — **do not conflate them**:

- **extrude3d appearance** — a *2D element's own appearance* (self-built WebGPU,
  no three.js). Its handler describes the solid, and `encodeSolidNode.ts` draws
  it: opaque solids as layers in place of the flat look, glass solids over the
  picture beneath them at their z-order. Flat fill/stroke is suppressed by the
  processor-agnostic `isElementRenderReplaced`.
  Detail → `references/extrude-3d-appearance.md`.
- **Scene3D (atari / reference scenes)** — a *distinct element type* (`scene3d`) +
  document-level shared scenes (`Document.scenes3d`), built on three.js
  (lazy-loaded, blitted like an image): primitives, poseable VRM figures + IK,
  lineart extraction, camera-derived perspective guides. A tracing aid, not a 3D
  editor. Detail → `references/scene3d.md`.

## Renderer gotchas (hard-won)

- **A pooled texture nobody wrote is invisible until it isn't.** Every path that
  acquires from `TexturePool` and hands the texture on must actually write it.
  An offscreen pass begins with its first draw, so a surface that draws nothing
  has not even been cleared: its clear waits in `pendingClears` until `closePass`
  or `clearPending` runs it. Read the texture without either, and it holds the
  previous user's content. Cold pool: fresh allocations read transparent and
  nothing shows. Warm pool: a ghost of an unrelated element. The symptom is not a
  wrong picture but *two renders of the same thing disagreeing*, so idempotency
  tests catch it and snapshots do not.
- **A kind written to storage must be read back by derivation, not by a list.**
  A working layer whose `transientKind` is written but not recognized on reading
  comes back ordinary — and undo, which re-extracts the whole document, turns it
  into a real layer with the mask's contents on the canvas. `isTransientLayerKind`
  derives the check from the const map so a new member cannot be dropped by
  omission.
- **One authority per stack.** Editing scopes and undo each had two entry points:
  one that knew about sessions and one that did not, and the UI used the second.
  A session pushes its working layer onto the scope stack, so popping that entry
  from underneath leaves it believing it is open with its layer stranded. Put the
  decision where the state lives (`PaplicoSelection` for the scope stack,
  `PaplicoCommands.undo` for history) and let every caller inherit it, rather
  than guarding the one path that was reported.
- **`elementsMap` is the whole document, not what the frame draws.** It holds
  `document.objects` entire: a hidden layer's content, and elements no layer
  reaches at all. Work that runs before the scene pass must walk the nodes of the
  plan and skip `DrawNodeMode.Hidden`, not the map. The plan also has nodes that
  no layer shows, such as the content of masks and patterns. `isLayerContent`
  tells them apart, as `prepareBackdropReads` does.
- **An owned element is reachable only through its owner.** Group children and
  mask content live only in `document.objects`; nothing else points at them.
  Deleting an owner — a layer included — takes them along (`withOwnedElements`),
  or they stay behind as orphans that every walk over `document.objects` still
  meets.
- **Bounds that are too small hide an element for good.** `planScene` culls by the
  node's bounds, and a culled element draws nothing that could correct them. A new
  way to paint outside the shape must widen the bounds in `planScene.ts`. Text
  bounds are an estimate until the layout is done, so the planner joins the last
  measured ones to them. Measured text bounds come before the text's transform,
  so a caller that has only those hands them to the hit-test index through
  `SpatialIndex.setMeasuredTextBounds`, which applies it.
- **Ancestor edges have one source.** `TransformTable` composes ancestors through
  `mapChildrenToParents` / `collectParentedChildIds`, whose edges
  include mesh children and masks. In the scene, read `getParentMatrix` or
  `TransformTable.parentMap`; a separate group-only parent map yields bounds that
  disagree with what the GPU draws.
- **Entering a canvas mode from a button leaves focus on the button.** Every
  canvas keybinding is gated on `canvasFocused`, so Escape does nothing until the
  user clicks the canvas — which a dimmed canvas invites least. Whatever starts
  the mode calls `PaplicoUI.focusCanvas()` itself; a call site cannot be relied on
  to remember, and there are already three of them.

- **The steps of `SceneRenderer.render` have a fixed order.** Work that draws
  element content with its real appearance must come *after* the `bake-def` tasks, or
  it renders before the pattern and brush textures exist and bakes the wrong
  thing. That is why clip masks come before the defs and object masks after them.
  Ordering bugs here produce plausible-looking output, not errors.
- **A transform is a matrix on the local origin.** `world = L·p + t`, and a
  container places its content by plain composition: `composeTransforms(parent,
  child)` is what the renderer, the bounds and the hit tests all apply. The
  point an element turns around exists only in the editing command, which
  folds it into the translation (`keepPointInPlace`, `applyWorldAffineToTransform`).
  Never derive a pivot from the element's bounds at render time: editing the
  geometry would then move the pivot and shift the drawing.
- **A child's transform is read through its parent.** Re-parenting an element
  by folding its old parent's transform into it is only correct when the new
  parent is the identity — with a rotated group two levels up it lands tens of
  units away. Go through the composed transform and back down with
  `solveChildTransform`. Bounds follow the same rule: apply the composed chain
  to the local box once (`planBoundsOf`); a parent transform on top of an
  already transformed, axis-aligned box encloses more than the element.
- **Documents older than 20260929 pivoted on the bounds.** `legacyPlacement.ts`
  holds that rule; a migration that has to reason about where an old document
  drew something goes through it instead of the current bounds code.
- **An editing session's authoring space must equal its storage space.** Tools
  author in world space. A session that stores its subject in some other frame
  (an owner's local space, say) has to convert on the way in *and* on the way
  out, covering elements added mid-session too — otherwise everything drawn or
  pasted during the session jumps by that frame's transform on the way out, while
  looking correct until then.
- **A session that edits the document in place has nothing to confirm.** Pattern
  edit expands a def into throwaway working copies, so its edits are held apart
  under an origin the main UndoManager does not track, and committing writes them
  back. Mask edit has one owner and edits the real objects, so there is nothing to
  confirm or discard — it is a scope to enter and leave. Copying the commit/cancel
  shape across cost real behaviour: the session's edits were tagged, and closing
  it destroyed the only stack that tracked them, so everything drawn into a mask
  became permanently unreachable by undo. Tag the session's own bookkeeping if it
  should not be an undo step; leave the user's edits untagged.
- **Offscreen culling.** A `RenderPass` with `cullBounds: null` does not cull, and
  one without `cullBounds` culls by its own viewport. `beginOffscreenPass` passes
  null, because the plan has already left out what the view does not show. A bake
  can draw content past the view (a blur, a kept bake). `DrawTarget.contentRegion`
  limits what a cropped bake draws. Leave it null for a bake of the whole element:
  cull that one by the canvas view, and later pans show a hole.
- **fp32 depth precision.** GPU geometry carrying absolute **world** coordinates
  (a group extrude) loses depth bits to catastrophic cancellation when multiplied
  by the mvp in fp32, so non-overlapping parts quantize to the same depth and
  fall back to draw order. Rebase positions to the outline center on the CPU and
  post-multiply the mvp by `T(center)` (`extrudeMesh` `rebaseToCenter`).
- **AppearanceCache** (`canvas/01_caches/AppearanceCache.ts`) is the generic per-
  `(elementId, appearanceUid)` cache an appearance handler stores opaque
  `{ hash, destroy() }` entries in; liveness/eviction is engine-driven. Use it
  for any cross-frame per-appearance GPU resource (the extrude mesh is its first
  user).
- **Never single-slot-cache a texture whose size alternates within a frame.**
  A "recreate when the size differs" cache
  churns hundreds of MB of zero-initialized allocations
  per second when differently-sized chains run each frame — the GPU **process
  CPU** saturates on allocation while the JS profiler and the pass-level GPU
  trace both look idle. Keep a small per-size map (FIFO/LRU-capped, deferred
  destroy) instead, and never evict entries already used in the current frame.
  Same class of bug: a `TexturePool` budget smaller than one frame's pooled
  working set makes `resetFrame` evict everything just to re-allocate it.
- **A `RenderSurface` tells who owns its texture.** `compositeSurface` releases the
  surface it draws. A frame texture (`createFrameTextureRef`) then returns to the
  pool, and a cache-owned one (`createBorrowedTextureRef`) stays. Do not touch a
  frame texture after its surface was composited. Filters
  write into the texture they get, so run them over a copy of a borrowed one, as
  `bakeFilteredSolid` does.

- **A colour attachment costs more bytes than its texels.** The guaranteed
  `maxColorAttachmentBytesPerSample` is 32, and the per-format cost is not the
  texel size: `rgba8unorm` costs **8**, `rgba16float` 8, `rg8unorm` 2,
  `r8unorm` 1. Three float fields plus one `rgba8unorm` already sit at the
  ceiling. Narrow formats are also how a pass gets more *blend states*: there is
  one per target, so values that accumulate (coverage) and values that should be
  taken from whichever draw covers the texel (a coefficient) cannot share a
  target — putting them together forces one of the two to be wrong.
- **`textureSample` must be called from uniform control flow.** Implicit
  derivatives are undefined inside a branch. Sample unconditionally and branch on
  the *result*; bind a 1×1 dummy texture for the case that does not want it.
- **A frame's GPU resources must not be destroyed at end of recording.** The
  orchestrator submits *after* `render()` returns, so a `releaseFrame` that calls
  `buffer.destroy()` invalidates the command buffer that still references it —
  and the whole frame silently produces nothing, not just that pass. Take uniforms
  from `BufferArena`, which retires its buffers until `rewind()`, or destroy in a
  hook that `SceneRenderer.afterSubmit` calls. Textures go to
  `TexturePool.release` or `SceneResources.deferredTextures`.
- **Compositing a fixed-R field onto a coarser target needs a box filter.** The
  simulation domain is sized from the stroke, not the viewport, so for a small
  brush it is several times finer than what it composites onto. One tap per
  target pixel then skips whole rows of the field: the result reads as stripes,
  or as a hole through the middle of a stroke. Average a box covering the target
  pixel's footprint.
- **A content key over document objects is an identity key.** Document updates
  are immutable, so object identity *is* content identity — a per-object serial
  is a complete content key and needs no deep hashing. It is not transitive on
  its own: a stroke that reads the *rendered result* of another stroke must
  embed that stroke's own key, or editing something only the lower stroke reads
  leaves the upper one serving a stale texture.

## Test-writing gotchas (GPU)

- **`copyTextureToBuffer` requires `bytesPerRow` to be a multiple of 256.** A
  64×64 rgba8 readback is 256 and works; 32×32 is 128 and the copy is dropped as
  a validation error — the test then reads an all-zero buffer and reports the
  renderer drew nothing. Wrap suspect submits in
  `pushErrorScope("validation")` / `popErrorScope()` before believing a blank
  result.
- **The test environment does not decode images by itself.** `vitestSetup.ts`
  replaces `createImageBitmap` with a stub that knows the size of a PNG and not its
  pixels. `BrushTextureStore` has a `pngjs` fallback for its base64 textures. For
  other code, test the generator that produces the pixels instead.
- **The plan caches on `document.objects` identity.** A test that mutates
  `doc.objects[id]` in place changes nothing the renderer can see — it keeps the
  cached structure and the previous element. Replace the map
  (`doc.objects = { ...doc.objects, [id]: next }`) the way a real edit does.
- **`webgpu-utils` cannot build a structured view for a fixed-size vector
  array.** `array<vec4f, 64>` in a storage binding throws `unknown type: vec4f`
  at `makeStructuredView`; declare it unsized (`array<vec4f>`) and size the
  buffer from the CPU.
- **Prove a test can fail before trusting it.** A test whose fixture accidentally
  satisfies the assertion by another route passes with the fix reverted, which is
  worse than no test. Revert the change, watch it fail, restore. Two shapes that
  invite this: a "spread further" assertion where an alpha curve saturates either
  way, and an overlap-based invalidation test whose fixture overlaps through a
  second path. `calculateElementBounds` includes stroke width, so bounds are
  wider than the geometry suggests — measure the real value rather than
  estimating it.

## Key Interfaces

| Interface | Location | Role |
|-----------|----------|------|
| `ArtObject`, `AnyArtObject` | schema.ts | Element base and union |
| `Document`, `Layer`, `Viewport` | schema.ts | Document structure |
| `Appearance<T>`, `Filter`, `FillColor` | schema.ts | Unified styling system |
| `CubicBezierSegment`, `PathSegment` | schema.ts | Path geometry (cp1/cp2 relative) |
| `ElementTransform` | schema.ts | Per-element transform |
| `Material3D`, `Extrude3DParams` | schema.ts | Shared 3D material + extrude appearance params |
| `Document.rasterizationDpi` | schema.ts | Fixed rasterization resolution (R = dpi/72) |
| `Tool`, `PointerEventData` | tools/Tool.ts | Tool contract |
| `ToolContext` | (injected via constructor) | Tool → engine bridge |
| `Filter2DHandler`, `Filter2DPassBindings` | canvas/02_primitives/FilterRenderer.ts | Filter processing contract and what one pass reads and writes |
| `FilterRenderRequirements` | canvas/02_primitives/FilterRenderer.ts | What a filter needs from the renderer (backdrop, mask, source, `cropSafe`) |
| `FilterCapabilities`, `isElementRenderReplaced` | document/elementGeometry/filterCapabilities.ts | What `document/` may ask of a filter; the processor-agnostic "an appearance renders the element in place of its flat look" (suppresses fill/stroke) |
| `Solid3DFilterHandlerBase` | filters/shared/Solid3DFilterHandlerBase.ts | Shared 3D-solid handler core (extrude3d / revolve3d subclasses) |
| `Solid3DPasses`, `ExtrudeMeshBaker`, `ExtrudeFrameEntry` | filters/shared/ | GPU passes of the solids, mesh build/bake core, and a baked solid |
| `MeshLitPass` | canvas/00_gpu/MeshLitPass.ts | Lit-mesh GPU pass |
| `JumpFloodDistanceField` | filters/shared/JumpFloodDistanceField.ts | Shared JFA distance field over an alpha silhouette |
| `ScenePlan`, `DocumentPlanStructure`, `TransientPlan`, `DrawNodeMode` | canvas/04_scene/planScene.ts | What a render draws and how |
| `OngoingSceneRender`, `SceneRenderState`, `DrawTarget`, `SceneRenderOptions` | canvas/04_scene/ongoingSceneRender.ts | What one render works with, what its draws change, the texture being drawn into, options of a render |
| `RenderPass` | canvas/00_gpu/RenderPass.ts | An open pass with its viewport, transforms, and cull bounds |
| `RenderSurface` | canvas/00_gpu/RenderSurface.ts | A drawn texture with its world placement and owner |
| `DocumentCaches`, `CanvasTargetCaches` | canvas/01_caches/ | Caches of a document and of a canvas |
| `AppearanceCache` | canvas/01_caches/AppearanceCache.ts | Per-(elementId, appearanceUid) cross-frame cache |
| `ICollaboration`, `CollaborationConfig` | collaboration/ICollaboration.ts | Network transport |
| `YjsProviderCallbacks` | collaboration/YjsProvider.ts | Outbound sync |
| `RendererState` | renderer/types.ts (factory: renderer/rendererState.ts) | Shared state shape |
| `FrameRequest`, `UIOverlayState` | renderer/types.ts | Render input |

## Reference Documents

- `references/extrude-3d-appearance.md` — extrude3d appearance filter (opaque `encodeOpaqueSolids` vs glass `encodeGlassSolids`), ExtrudeMeshBaker, GPU passes, mesh/cache
- `references/scene3d.md` — Scene3D atari feature: three.js boundary, scene data model, VRM/IK, lineart, perspective guides, Scene3DTool
- `references/brush-engine.md` — Brush settings model and curve matrix, routing and how a stroke reaches the picture, dab/path GPU layouts, wash, colour mixing, backdrop blur, the wet layer, ribbons, caches, testing constraints
- `references/rasterization-dpi.md` — Fixed rasterization resolution (R), which density each texture gets, filter contract, persistence, gotchas
- `references/rendering-pipeline.md` — Layers, one live frame (store, partial redraw), planning, recording order, passes and surfaces, uniforms and submits, GPU resource ownership, bind groups
- `references/cache-strategy.md` — Current store, cache, pool, dirty-state, and GPU resource ownership inventory
- `references/data-model.md` — Normalized data model, Appearance system, type relationships
- `references/collaboration.md` — Yjs integration, undo/redo, full vs delta sync
- `references/tools.md` — Tool interface, ToolContext, testing patterns
- `references/coordinate-system.md` — Coordinate transforms, viewport, hit testing
- `references/perf-profiling.md` — How to write a console monkey-patch CPU profiler for the render pipeline (zoom-slowness triage): access points via `window.__paplico`, stage tree, strategy/markDirty buckets, patching technique, recommended shape (auto 10s window, JSON output), gotchas
