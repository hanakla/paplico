# Rendering Pipeline Reference

Paths written as `canvas/...` are relative to `core/renderer/`.

## Why the pipeline is structured this way

The renderer must handle thousands of elements across multiple layers with blend modes, filters, and clip groups while maintaining 60fps during pan/zoom. This drives the major design decisions:

- **A store texture per canvas** holds the drawn document with a pan margin around the view, so a pan copies pixels and a small edit redraws one rect
- **Planning is separate from recording.** `planScene` decides how each node is drawn, and `SceneRenderer` only carries it out
- **Numbered layers** keep GPU resources, caches, drawing operations, element types, the scene, and the live canvas from knowing the layers above them
- **One uniform slot per use** lets all passes of a frame record into one encoder
- **Finished bakes are kept** across frames, because a filter chain costs more than anything else in a frame

## Layers

A module in `canvas/` imports only from its own or a lower layer. `canvas/layering.test.ts` and Biome's `noRestrictedImports` enforce it. `renderer/filters/` counts as layer 2. No file lies loose in `canvas/`.

| Layer | Holds | Put new code here when it |
| --- | --- | --- |
| `00_gpu` | `BufferArena`, `TexturePool`, `RenderPass`, `RenderSurface`, `SharedBindLayouts`, `BlurPyramid`, `MeshLitPass` | manages a GPU resource and knows nothing of documents |
| `01_caches` | `DocumentCaches`, `CanvasTargetCaches`, and the caches they own | must outlive a frame |
| `02_primitives` | `blit.ts`, `FilterRenderer`, `BackdropSnapshot`, `ColorBakeAtlas`, `strips/`, `brush/` | draws something without knowing the element type |
| `03_elements` | one draw function per element type, `drawElement` | depends on an element type. Functions only: a GritQL rule forbids classes |
| `04_scene` | `planScene.ts`, `SceneRenderer`, `encode*.ts`, `bake*.ts`, `surfaces.ts` | decides or records how nodes combine |
| `05_canvas` | `CanvasTargetPresenter`, `planStoreRedraw.ts`, `drawStoreToCanvas.ts`, the outline view | concerns a live canvas and not an export |

## Render trigger → strategy

`RenderScheduler` collects dirty reasons (document change, viewport change, preview update, etc.) and resolves them into one strategy per frame:

- `full` — document mutation, editing scope change, resize, collaboration sync. Also a viewport change during a gesture while a preview or other volatile content is on screen
- `fullTransformOnly` — shape-preserving changes (move, paste, duplicate). Local bounds stay valid
- `viewportBlit` — viewport change during a gesture, and selection / cursor changes. Also a `render` dirt during a gesture, which waits for the settle frame
- `viewportSettle` — the frame after a viewport gesture ends
- `overlayOnly` — preview update, async resource load, and the follow-up frames that replace stale bakes

A strategy is a hint, not a decision. `planStoreRedraw` compares the frame with the store and chooses what to draw. A `viewportBlit` frame draws when the store cannot serve the view, and a `full` frame draws one rect when it knows what changed.

`markDirty` takes the changed element ids. A content dirt without ids loses the tracking for that frame, and the whole store is redrawn. Pass the ids.

## One live frame

`RenderOrchestrator.render` acquires the `DocumentCaches` of the document and calls `CanvasTargetPresenter.render`, then `UILayer.render` on the same encoder, then submits.

1. **`syncDocument`** brings `DocumentCaches` and `CanvasTargetCaches` up to date with the change list, and resolves the `DocumentPlanStructure` and the `TransientPlan`.
2. **`planStoreRedraw`** returns `viewport-blit` or `redraw`.
3. **`drawStore`** acquires a new store texture, calls `planScene` and `planKeptPictures`, and records with `SceneRenderer.render`. Texels that stay are copied from the previous store. The outline view uses `beginRender` / `drawOutlineView` / `finishRender` instead.
4. **`drawStoreToCanvas`** puts the store onto the canvas with exposure, soft proof, pixel preview, or the dot grid. `encodeEditorView` draws `isolatedEdit.editorView` over it, the editor of a custom element.
5. **`afterSubmit`** keeps the new store, commits staged cache entries, destroys retired resources, and rewinds the arenas. When recording failed, **`abort`** keeps the previous store and drops the staged entries.

### What `planStoreRedraw` decides

The store is never rotated. It has the density of the view and a pan margin around it.

- **`viewport-blit`**: the store is still right for the view. During a zoom gesture the store is stretched until the gesture ends.
- **`redraw` of one rect**: possible when the view is not rotated, the density and the draw settings are the same, and the changed elements are known. The rect covers the old and the new bounds of what changed and the bands that a pan exposed. It grows until every backdrop read that it touches lies inside it as a whole. The other texels are copied.
- **`redraw` of the whole store**: everything else. The outline view never redraws one rect.

Changed, moved, and live elements count as changed. So do the views of a 3D scene whose definition changed. A partial redraw must give the same pixels as a whole one, and `canvas/05_canvas/CanvasTargetPresenter.visual.test.ts` compares the two.

An effect that reads neighbouring pixels must report how far it reads, or a partial redraw leaves a seam. Filters do that with `getMaxSampleWorldDistance`.

### Bakes that wait after a zoom

A zoom gives filter bakes another density. Replacing all of them in one frame would allocate the new set on top of the old one, and WebKit frees a destroyed texture only after its bind groups are collected. So a frame replaces at most `PROGRESSIVE_BAKE_BYTES_PER_FRAME` of kept bakes and draws the others from the old density. They become the store's `deferredPictures`, each with its region and bytes. In the next `overlayOnly` frames `planStoreRedraw` selects from that list what the budget allows and redraws only the regions of those. The others go into `postponedRebakeIds`, and the frame draws them as they are where its rect touches them. The first replacement of a frame is always allowed. An outer bake waits while a bake inside it is stale.

`canvas/04_scene/planKeptPictures.ts` decides all of this before anything is recorded. It goes through `bakeQueue` once, in draw order, and writes `PlacedScenePlan.filterBakes`: draw the kept bake, bake and keep, or bake for this render only. `encodeFilterBake` follows the plan and keeps nothing that the plan does not mention. Every kept entry that a bake would replace counts, also one that covers too little after a zoom out. What a full cache has to evict for a new bake counts too, and `FilteredElementCache.setEvictionLimit` spreads larger evictions over several frames. A new bake that finds no room is drawn for this render only. It shows the right pixels, so no follow-up frame is asked for. Sizes are those of the pool textures, whose sides are multiples of 128. A bake that the cache would reject is never planned to be kept, or it would use up the budget in every frame.

## Planning (`canvas/04_scene/planScene.ts`)

- **`DocumentPlanStructure`** holds the draw nodes of the evaluated document, per `DocumentCaches`. A change list that keeps the hierarchy updates it in place in O(changed). Any other change rebuilds it.
- **`TransientPlan`** holds the nodes of `transientElements`: stroke previews, live strokes of peers, pattern edit ghosts. Its node indices go on after those of the structure. An id that the document holds too always means the document's object.
- **`planScene`** culls against the view and writes one `DrawNodeMode` per node. It allocates nothing per element that draws inline. It is the only place that decides how a node is drawn: `nodeDrawPlans` holds the element with the filters of its groups, its filter runs, knockout, blending, and whether it reads the backdrop. The draw functions read it and decide none of it again.
- **`PlacedScenePlan`** is what `planKeptPictures` makes of a `ScenePlan`. `SceneRenderer.render` takes only this type.

Both tables are a `DrawNodeTable`, whose arrays are read at `nodeIndex - baseNodeIndex`. Indexing them with a bare `nodeIndex` works for document nodes and fails for transient ones. Use the accessors: `selectNodeTable`, `getNodeBounds`, `getTransformSlot`, `getParentMatrix`, `findNodeById`, `getNodeElement`.

| `DrawNodeMode` | Node | Drawn by |
| --- | --- | --- |
| `Hidden` | culled, invisible, or filtered out | nothing |
| `Inline` | plain element or pass-through group | `drawElement` in the open pass |
| `OnDemandSurface` | blend mode of the element or of one of its appearances, group opacity, isolation, a clip or a mask that no shader can apply | a surface of its own, composited once |
| `PrebakedSurface` | raster filter, wash stroke, sub-filter that needs its appearance in a texture, repeat | `encodeFilterBake` / `encodeRepeat` |
| `BackdropBreak` | backdrop filter, glass, mixing stroke, backdrop blur stroke | `encodeBackdropNode`, after the pass has ended |

The plan also lists the pictures to make first (`bakeQueue`) and the masks: `maskBakes` in the order to draw them, `masksByNode`, and `inlineMaskedNodes`.

## Recording (`SceneRenderer.render`)

The order is fixed, and later steps read what earlier ones drew:

1. `runBakes` for the masks and defs at the start of `bakeQueue`: masks of clip paths, which need no def, then patterns and vector brush tips, then object masks, whose content can be painted with a def
2. `prepareBackdropReads` announces every backdrop read, so that the first capture covers all of them
3. `runBakes` for the rest of the queue: filter bakes, surfaces, solids, the sources of repeats, and the shared pages of `ColorBakeAtlas` with the small surfaces
4. The scene pass: the artboards, then each layer through `encodeDrawNodes` or `encodeLayerSurface`
5. `encodeIsolationDim` while something is edited in isolation

New work that draws element content must come after the defs in the queue, or patterns and vector brush tips are missing from it.

### Passes

- `ScenePlan.bakeQueue` lists every picture that is made before something shows it, each after the pictures inside it. `planBakeQueue` in `planScene.ts` decides the order and `lastConsumer`. `planKeptPictures.ts` gives each task its size and leaves out what is kept or not shown. `runBakes.ts` only follows the queue. A new kind of picture needs a `BakeTask` kind in all three, or the pass stops for each node that has one.
- A task with `postponedWith` runs just before its picture is drawn, which stops the pass: a node that blends with its target, and everything past `MAX_WAITING_BYTES`.
- `takeNodePicture` finds a picture through `surfaceKeysByNode` of what is being drawn, and what filters put beneath a node through `underlayKeysByNode`. Wrap the drawing of a node that the queue does not hold in `withoutBakedPictures`, or its content takes the pictures that were made for another target.
- `encodeDrawNodes` gets the open pass and returns the pass that is open at the end. Any step that draws elsewhere ends the pass and reopens it. Always go on with the returned pass.
- An offscreen pass begins on the GPU with its first draw. A surface whose first child draws elsewhere therefore costs no empty pass.
- `suspendPass` leaves a target that `reopenPass` continues. `closePass` ends a pass whose target is read next.
- A target that was left before its clear ran waits in `pendingClears`. `closePass` and `clearPending` run the clear. Read a target without either of them, and it still holds what the pooled texture had before.
- Ribbons are batched. `suspendPass` flushes them. A blit into an open pass has to call `brushRenderer.ribbons.flush()` first, or the ribbons land on top of it.

### Surfaces and masks

`openSurface` opens a transparent texture whose texels land one to one on those of its parent, unless the view is rotated. `compositeSurface` puts it back with opacity, blend mode, composition mode, and masks, and releases it.

A clip group that holds a single plain draw multiplies the mask in the element's shader (`inlineMaskedNodes`). Every other masked node is drawn to a surface and masked once. With a mask per draw, the lower of two overlapping draws would show through on the soft edge of the mask.

Masks lie in `MaskAtlas`. `computeMaskCoverage` draws them at the zoom of the target and crops them to the drawn region.

### Element dispatch

`drawElement` (`canvas/03_elements/drawElement.ts`) switches over the element type and ends in `neverReached`. Groups never reach it, because `encodeDrawNodes` walks them.

- Path → `drawPath`: fills and geometric strokes become coverage strips, dab and ribbon strokes go to `BrushRenderer`
- Compound path → `drawCompoundPath`: the boolean outline of its sources, drawn as a path
- Text → `drawText`: glyph outlines from `DocumentCaches.textPaths` go through the path route
- Image → `drawImage`: a blit
- Mesh → `drawMesh`: warped children
- Blend → `drawBlend`: interpolated paths
- Custom element → `drawCustomElement`: a blit of the picture that its definition returned
- Repeat → nothing here. `encodeRepeat` bakes the sources once and blits every copy

The function returns `true` when the element lacks an image, a brush texture, a text layout, or the picture of a custom element that is still loading. The frame then asks for another one after the load.

`paintBindGroup.ts` supplies the paint of textured fills and strokes.

### Transforms

`TransformTable` holds one composed matrix per element slot. `DocumentCaches` gives the slot numbers, and slot 0 is the identity. Geometry is uploaded in element-local space, so a move rewrites a slot and no geometry.

### Filters

`planElementFilters` splits the appearances of an element into runs, and `encodeFilterBake` carries them out. `FilterRenderer.applyFilters` runs one chain. It alternates between a temporary texture and the element's own texture, so a chain ends in the element's texture or is copied back to it. A chain that strips pool padding or reads the backdrop alternates between two temporary textures instead.

A chain whose filters all declare `cropSafe` runs on the padded pool texture as it is. A kept bake of such a chain covers only the part of the element that the view needs, and `FilteredElementCacheEntry.validBounds` records where it matches the whole bake.

Geometry filters (`preProcess`, `preProcessAppearance`) change the path before it is drawn and never touch textures.

A live bake follows the zoom in steps, two per doubling (`interactiveBakeDensity`). Isolated appearances, washes, repeats, and 3D solids use the raster scale of the document. A filter bake of an export never goes above it. See `references/rasterization-dpi.md`.

### Backdrop reads

An effect that reads what lies beneath it ends the pass, reads the target through `BackdropSnapshot`, draws, and lets the pass go on. Requests of one density share one capture and one blur pyramid. `noteDraw` reports later draws, so that a capture that was drawn over is patched or taken again.

Inside a surface the picture beneath is spread over the scene target and the unfinished surfaces. `openPicture` composes them. Where the picture is unknown, as in a mask, `encodeBackdropNode` returns null and the element draws without the effect.

### 3D solids

`planSolid3D.ts` plans the solids, `bakeSolid3D.ts` bakes them and `encodeSolidNode.ts` draws them. Opaque solids are layers in place of the flat look. Glass goes through the backdrop route. The GPU passes are in `02_primitives/bakeSolidMesh.ts` and `02_primitives/glass.ts`. See `references/extrude-3d-appearance.md`.

## Exports, thumbnails, and the bucket fill

They use one offscreen `SceneRenderer` with `canvasTargetCaches: null`. It then takes its own scratch transforms and masks, which last for one submit, and the scene pictures that `RenderOrchestrator` made for that export. An export through a `targetId` uses the caches of that target.

An export plans and records through the same code as a live frame. Differences are options of `SceneRenderer.render`, such as `isExport` and `excludeDrafts`. A one-shot export must not call `DocumentCaches.applyDocumentChanges`, because it would prune what the live canvases use.

`releasePools` in `afterSubmit` frees the export-sized textures at once.

## Uniforms and submits

WebGPU reads a buffer when the queue runs the commands, not when a draw is recorded. Two draws that share a buffer both see the value written last.

- `BufferArena` gives every use a slot of its own: uniforms, storage, viewports, vertices. `rewind()` makes them available again after the submit.
- A pass on another target takes its own viewport slot (`bindTarget`, `beginOffscreenPass`). There is no global viewport to save and restore.
- Filter handlers are shared by all `SceneRenderer`s, so they get the `BufferArena` of the running one with the bindings of each pass.
- All passes of a frame record into one command encoder, which is submitted once. `StripCoverage.flush` has an encoder and a submit of its own just before it, called from `SceneRenderer`'s `closeScenePass`.

## GPU resource ownership

- `RenderOrchestrator` owns the device, `SharedBindLayouts`, the pipelines, `FilterRenderer` and its handlers, `BrushTextureStore`, `ImageTextureStore`, the gradient generators, the document cache registry, and the offscreen `SceneRenderer`
- Per canvas target it owns one `CanvasTargetPresenter`, one `CanvasTargetCaches`, one `SceneRenderer`, and one `UILayer`
- `SceneRenderer` owns the workspace of a render: `BufferArena`, `BindGroupCache`, `TexturePool`, `StripRenderer`, `BrushRenderer`, `BackdropSnapshot`, `MixStrokeRenderer`, `ColorBakeAtlas`, `MeshLitPass`
- `CanvasTargetPresenter` owns the store texture, which it borrows from the `TexturePool` of its `SceneRenderer`

`destroy()` must call the `destroy()` of everything the class owns. A missing call leaks GPU memory silently until the device runs out.

A texture that recorded commands use must outlive the submit. Return pool textures with `TexturePool.release`. Push others to `SceneResources.deferredTextures`, or let the owning cache defer them. `afterSubmit` destroys them.

On device loss `RenderOrchestrator.releaseGPUResources()` releases everything and `attemptRecovery()` initializes again.

What is made and destroyed with the device is in `resources` (`DeviceResources`), which is null until everything is made. To add a device-wide resource:

1. Add it to `DeviceResources`.
2. Make it in `createSharedResources`. After an `await` there, check that the device is still the current one.
3. Destroy it in `destroyDeviceResources`.

`FilterRenderer` is outside `resources`, because `registerFilter` uses it while the rest is still being made.

## Shader architecture

Shaders lie next to the code that uses them. `canvas/00_gpu/` holds the WGSL that several shaders include: `paintCommon`, `maskCommon`, `transformCommon`, `gradientCommon`. `core/renderer/shaders/` holds further shared shaders, and each filter keeps its own in `core/renderer/filters/<Name>Filter/`. `compileShaderModule` from `utils/wgpu-utils.ts` compiles them and returns typed `uniformViews` with automatic padding and alignment.

Bind groups of the element pipelines (`SharedBindLayouts`):

- Group 0 = viewport uniforms
- Group 1 = transforms, one matrix per element slot
- Group 2 = paint: gradient uniforms, color stops, mesh gradient storage, pattern texture
- Group 3 = mask: atlas texture, sampler, atlas rects

Strips add their page textures to group 1. Dab and ribbon shaders have layouts of their own, described in `references/brush-engine.md`.
