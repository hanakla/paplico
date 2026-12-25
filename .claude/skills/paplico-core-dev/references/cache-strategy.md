# Core Cache Strategy Reference

This is the inventory of current cross-call and cross-frame reuse under
`core/`. It covers content/derived-data caches, GPU resource caches and pools,
in-flight work deduplication, and dirty-state mechanisms that decide when a
cache is valid. It deliberately excludes one-shot local variables and domain
state that is not retained to avoid work.

Paths written as `canvas/...` are relative to `core/renderer/`.

## Vocabulary and the current rendering model

| Term | Meaning in this codebase |
| --- | --- |
| **Content cache** | Reuses a result derived from document data, normally with an ID plus a fingerprint/hash. |
| **Resource cache** | Reuses a GPU texture, buffer, bind group, pipeline, or WebGL target while its shape/identity remains compatible. |
| **Pool** | Reuses frame-transient resources by slot or descriptor. A pool does not assert that the rendered content is still valid. |
| **In-flight deduplication** | Stores a pending `Promise` or key so concurrent requests share one asynchronous load or render. |
| **Index / dirty state** | Retains derived lookup data or batches invalidations. It controls cache validity but is not necessarily a content cache. |
| **Staged entry** | Written while a frame is recorded, readable at once, and kept only after the submit. |

### The store holds the drawn document

`CanvasTargetPresenter` keeps one store texture per canvas. It shows the
document in the view plus a pan margin, and it is never rotated. Its state is a
`DrawnStore`: placement, draw settings, the nodes that were drawn, and what is
still missing from it.

`planStoreRedraw` compares each frame with that state. The frame then blits the
store, redraws one rect and copies the other texels, or redraws everything. A
redraw goes into a new texture from the `TexturePool`, and the previous one
returns to the pool after the submit.

- `deferredPictures` lists the elements that a follow-up frame has to redraw,
  such as those drawn from a bake of another density. Each has its region and
  the bytes that replacing its bake takes of the budget.
- `isFinal` is false while something in the picture waits for a load.
- `drawSettingsKey` holds the settings that change the whole picture. A new
  setting of that kind must go into it, or the store keeps the old look.

`RenderOrchestrator.invalidateDocumentCache()` drops the store of every canvas.
The caches below stay, so the next redraw is a full one with warm caches.

There is no cache per layer. A layer whose elements did not change is drawn
again wherever the redrawn rect covers it.

Sources: `canvas/05_canvas/{CanvasTargetPresenter,planStoreRedraw}.ts`.

## Lifetime and invalidation map

Choose the owner by what the result depends on. A result that depends on the
view must not go into `DocumentCaches`, because several canvases and the
exports share it.

| Lifetime | Main owners | Reset / eviction boundary |
| --- | --- | --- |
| One submit | `BufferArena` slots, `ColorBakeAtlas` slots, `BackdropSnapshot` captures, `BrushBuffers`, scratch masks of a render without target caches | `SceneRenderer.afterSubmit`, or the start of the next frame |
| Per document | `DocumentCaches` | Deleted owner, LRU of `MAX_CACHED_DOCUMENTS` documents, `RenderOrchestrator.dropDocumentCaches` |
| Per canvas target | `CanvasTargetCaches`, the store, and the `TexturePool`, `BindGroupCache`, strip pages, and mixing results of its `SceneRenderer` | Canvas destruction, device-loss release, budget. `CanvasTargetCaches` also resets when the canvas switches to another document |
| Per renderer / engine | `ImageTextureStore`, `BrushTextureStore`, `FilterRenderer` temp textures, gradient generators, text layouts, spatial/definition indexes | Engine/renderer destruction, document delta, explicit clear, device recovery, or their budget |
| Process/module singleton | font assets and glyph outlines, colour engine import/LUT cache, lazy Scene3D service | Explicit loader/backend replacement where available; otherwise process lifetime |

An isolated target draws documents that reuse the live one's id with other
content. `RenderOrchestrator.getDocumentCacheKey` therefore gives it
`DocumentCaches` of its own.

### Commit, abort, and safe destruction

A texture or buffer that recorded commands use must not be destroyed before the
submit.

- `DefTextureCache`, `MaskAtlas`, and the filtered bakes stage what a frame
  writes. `commitStaged` runs after the submit. `abortStaged` runs when
  recording failed, and the committed entries are still intact then.
- `Solid3DPasses.abort` and `MixStrokeRenderer.abort` drop the entries whose
  commands never ran.
- A replaced or evicted resource goes into the pending list of its cache.
  `flushDeferredDestroys` or `flushPendingDestroy` destroys it after the submit.
  Textures without a cache go into `SceneResources.deferredTextures`.

Keep the destruction right after the submit and do not postpone it further.
WebKit keeps a destroyed texture resident until every bind group that references
it is collected. `BindGroupCache.trim` drops unused slots after each submit for
the same reason.

A new GPU cache must declare which object performs its final `destroy()` and
which mechanism defers replacement destruction.

### GPU budget

`RenderOrchestrator` gives every open canvas an equal share of the GPU cache
budget. `splitGpuCacheBudget` divides that share among the caches.
`filteredElementBudgetBytes` hands what the other caches leave to the filtered
bakes, which are the costliest results to rebuild. Image textures have an amount
of their own on top (`imageTextureBudgetBytes`).

A budget must not free what the current frame uses. Below the working set of one
frame, it would free that set every frame and allocate it again. `TexturePool`
and `FilterRenderer` keep what the last frames used (`IdleClock`), and
`FilteredElementCache` keeps the entries of the current frame.
`texturePoolBudgetBytes` also raises the budget of the pool with the size of the
render target.

`RenderScheduler` calls its idle callback when nothing has been drawn for
`IDLE_EVICT_MS`, because eviction at frame start never runs while no frame is
drawn.

Every limit on the bytes or texels of textures is a constant in
`canvas/00_gpu/gpuCacheBudget.ts`. Put a new one there, too.

Sources: `renderer/RenderOrchestrator.ts`, `canvas/04_scene/SceneRenderer.ts`,
`canvas/00_gpu/{gpuCacheBudget,IdleClock}.ts`.

## Per-document caches (`DocumentCaches`)

Every canvas that shows the document and its exports share them. Nothing in
them depends on where a view is.

| Cache | Retained value and key | Validity / invalidation |
| --- | --- | --- |
| Element slots | Transform slot number per element ID. Slot 0 is the identity. | A deleted element frees its slot for reuse. |
| `outline` (`OutlineCache`) | Element-local fill polylines or stroke triangles; key `(elementId, variant)`, 6 variants per element | Geometry hash and scale bucket must match. |
| `groupPathMemo`, `groupPathUnionMemo`, `meshWarpMemo`, `blendMemo` (`FingerprintMemo`) | Group outlines and their unions, mesh warps, blend steps; CPU-only | The fingerprint of the sources must match. |
| `stamp` (`StampCache`) | Evaluated dab instances of a stroke, with a lease in `stampStore` | The key holds the settings fingerprint and a hash of the stroke input. Byte-budgeted LRU. It keeps one key per path ID, so an edit replaces the previous entry. |
| `stampStore` (`BoundedStampStore`) | One GPU buffer with the resident dabs | A lease lives as long as its `StampCache` entry. A stroke that does not fit is uploaded per frame. |
| `defs` (`DefTextureCache`) | Rasterized patterns and vector brush tips; key def ID plus target size. A paint gets the texture of the pattern size through `getPattern` | The content revision must match. LRU of 32 entries, grown to what the document uses. |
| `appearance` (`AppearanceCache`) | Opaque `{ hash, destroy() }` per appearance; key `${elementId}::${appearanceUid}` | The handler compares the hash. See "3D solids". |
| `appearancePasses`, `fillGeometryHashes`, `textDraws`, `blendDraws`, `placedTextOutlines`, `washKeys`, `hoistedBlends`, `clipPathStrokes` | What is worked out of an object; `WeakMap` by object | An edit replaces the object, and its entry goes with it. |
| `elementOwners` | The elements that each element shapes; `WeakMap` by `Document.objects` | Every change of the document replaces the key. |
| `expandAppearancePresets` | Elements with the filters of their preset refs | `appearancePresetsRevision` grows when the presets change, and when a filter is registered. The structure, the bounds and the defs compare it. |
| `textPaths` and its companions | See "Text and font caches" | |

`DocumentCaches.applyDocumentChanges` drops the entries of deleted elements. It
returns at once for a change list without deletions, because the entries validate
themselves. A one-shot export must not call it, or it would prune what the live
canvases use.

Every key starts with the ID of the owning element, followed by a colon when
there is more. `parseKeyOwnerId` reads the ID back, and pruning depends on it. A
key in another form is pruned while it is still in use. `cacheKeys.ts` holds the
key builders: `scopedKey` and the `build*Key` functions. Build every key of an
element there.

`planScene.ts` holds the `DocumentPlanStructure` and the `TransientPlan` in a
`WeakMap` by `DocumentCaches`. See `references/rendering-pipeline.md`.

Sources: `canvas/01_caches/{DocumentCaches,cacheKeys,FingerprintMemo,OutlineCache,StampCache,BoundedStampStore,DefTextureCache,AppearanceCache}.ts`,
`canvas/02_primitives/brush/DabRenderer.ts`.

## Per-canvas caches (`CanvasTargetCaches`)

| Cache | Retained value and key | Validity / invalidation |
| --- | --- | --- |
| `transforms` (`TransformTable`) | Composed matrix per element slot, parent map, local bounds, and the GPU buffer | A change list marks the changed elements. Without one, everything is rebuilt. |
| `strip` (`StripCache`) | `ResidentStrips` in a page of `StripPagePool`; key `(elementId, variant)`, 6 entries per element | The raster key must match: linear transform, sub-pixel phase, geometry hash, scale bucket, params mode. The pass rect must lie inside the coverage rect, and the page must still hold the entry (`ResidentStrips.isLive`). Whole-texel pans reuse it. Paint is not part of the key. |
| `filteredElement` (`FilteredElementCache`) | One finished bake per element ID | See "Filtered element bakes". |
| `gradient` (`GradientCache`) | Uniform and stops buffers with their bind group, for linear and radial gradients | Fingerprint of gradient, bounds, geometry, and transform slot. |
| `masks` (`MaskAtlas`) | Clip and object masks. Masks up to `MAX_ATLASED_MASK_DIM` share one atlas texture, larger ones have their own. | Fingerprint of sources, texture size, zoom, and coverage bounds. A change of a dependency drops the mask. A mask whose content was not final is dropped after the submit. |
| `scene3d` (`Scene3DTextureCache`) | Picture of a 3D scene per element, plus one for the open editor | See "Scene3D caches". |

`CanvasTargetCaches.applyDocumentChanges` applies the change list. Without a
list it drops the masks and the filtered bakes, because the key of a filtered
bake does not hold the shape of the element. A changed def drops the filtered
bakes too, because it is not reported as a change of the elements that use it.

Sources: `canvas/01_caches/{CanvasTargetCaches,TransformTable,StripCache,StripPagePool,GradientCache,MaskAtlas}.ts`.

### Filtered element bakes

`FilteredElementCache` keeps one finished bake per element ID, as a cache-owned
copy of the texture. `canvas/04_scene/bakeFilters.ts` compares the hash every
frame. The cache itself never validates.

| Bake | Key builder | Density |
| --- | --- | --- |
| Post-filter chain (`planFilterBake`) | `buildFilteredElementKey`: density, rounded texture bounds, filters, paint hash, underlay or bake | Steps of the zoom, two per doubling, with a texel budget |
| Isolated appearances (`planIsolatedBake`) | `buildIsolatedAppearancesKey`: raster scale, the same content, every local appearance | Raster scale, so a pan or a zoom reuses it |
| Wash | `buildWashResultKey`: segments, filters, opacity, transform, raster scale, bounds | Raster scale |

- A bake is kept only when it is final: every image, text, and brush texture in
  it had arrived, and it has the density that was planned.
- Not kept: a bake with a backdrop reader inside, a bake of an element that a
  preview or a drag overrides, and a bake past `maxEntryBytes`.
- A bake inside a cropped bake is drawn for that render only. The outer bake is
  what later frames reuse.
- `findStaleBake` returns the bake of the same content at another density. The
  frame draws it when the budget of replaced bakes is used up. See "Bakes that
  wait after a zoom" in `references/rendering-pipeline.md`.
- `evictChanged` drops an entry when a change touches the element, a container
  above it, or anything in its `dependencyIds`. The key does not hold the
  geometry of a filtered element, so a missing dependency shows as a bake that
  does not follow an edit.
- Budget eviction is LRU and skips the entries that the current frame used.

Sources: `canvas/01_caches/FilteredElementCache.ts`,
`canvas/04_scene/{bakeFilters,encodeFilterBakes}.ts`.

## GPU resource reuse and pools

| Component | Reuse key / mechanism | Eviction and destruction |
| --- | --- | --- |
| `TexturePool` | `width × height × format × sampleCount × usage`. `acquire` rounds the size up to 128 texels. `acquireExact` does not. | A released texture is available at once. Idle textures leave least recently released first: when they expire, when the pool is over budget, or when a new allocation would exceed it. |
| `BufferArena` | Uniform, storage, viewport, and vertex slots, handed out in order | `rewind()` after the submit. A uniform or storage slot that grows retires its old buffer until then. |
| `BindGroupCache` | Uniform slot index plus the buffer and one to three textures, all compared by identity | `trim(usedSlots)` after each submit |
| `StripPagePool` | Pages of an rgba8unorm alpha texture (one texel per slot, one channel per row), an rgba8unorm params texture on demand, and a strip instance buffer. Batches bump-allocate inside a page. | Over the budget, a new batch resets the longest-idle page that the frame has not used, which invalidates its entries. A frame that needs more grows the pool past the budget. At frame start, expired pages are destroyed, oldest first, until the pool fits. |
| `ColorBakeAtlas` | Slots of small surfaces in shared 2048-texel pages | Slots last for one submit. Pages stay allocated. |
| `BackdropSnapshot` | One capture and blur pyramid per density, shared by the announced requests | A draw reported through `noteDraw` patches the capture or has it taken again. A level that changed by half or more is rebuilt whole. Textures return to the pool at frame end. |
| `MixStrokeRenderer` | Result per mixing stroke. The key contains the content beneath the stroke. | Byte budget, least recently used first; deleted element; `trimIdle` |
| `FilterRenderer` | Temporary textures per `(width, height, format)`, about 48 sizes at most | Expiry, a byte limit at frame start, `trimIdle`, and `releaseIsolatedRenderTextures` after an export |

A pooled texture can be larger than its content. Read the content through the
`uvRect` of its `RenderSurface`.

Sources: `canvas/00_gpu/{TexturePool,BufferArena}.ts`,
`canvas/01_caches/{BindGroupCache,StripPagePool}.ts`,
`canvas/02_primitives/{ColorBakeAtlas,BackdropSnapshot,FilterRenderer}.ts`,
`canvas/02_primitives/brush/MixStrokeRenderer.ts`.

## Brushes, fills, gradients, and images

### Brush textures and batches

- `BrushTextureStore` is a device-lifetime map from brush UID to `GPUTexture`
  and dimensions. Default texture loading is one-shot. Def-rasterized textures
  are aliases and `DefTextureCache` keeps their ownership; ordinary textures are
  released by the store. There is no LRU or capacity policy.
- `BrushTextureArrayBuilder` caches `texture_2d_array` resources by the sorted,
  deduplicated brush UID set joined with `|`. Source texture revision is not in
  the key. The builder owns all arrays until `destroy()`.
- `BrushBuffers` pools instance GPU buffers by frame slot.
  `BrushRenderer.beginFrame` rewinds them. A slot's buffer grows when
  the need exceeds it and is replaced by a smaller one when the need drops
  two power-of-two steps. The PathMetas and ColorStops of a frame's draws
  share stroke meta pages. A page owns two storage buffers and one group(1)
  bind group, and a draw addresses its slice with dynamic offsets. A ribbon
  batch larger than a page's window gets a page of its own size.
- `RibbonRenderer` keeps its batch CPU arrays as grow-only `FloatArena`s and
  caches texture views by UID.
- `DabRenderer` caches views by texture and owns the falloff LUT, the blank
  grain texture and the array builder. It keeps the group(0) bind group of
  the previous draw and reuses it while the next draw binds the same
  resources. A live stroke has a grow-only buffer of its own, and each frame
  uploads only the newly committed dabs and the volatile tail.
- `WetLayerPass` retires the frame's uniform buffers and field textures one
  frame late, in `WetStrokeRenderer.releaseFrame`, which
  `BrushRenderer.endFrame` calls before the submit.

Sources: `canvas/02_primitives/brush/{BrushTextureStore,BrushTextureArrayBuilder,BrushRenderer,BrushBuffers,DabRenderer,RibbonRenderer,WetStrokeRenderer,WetLayerPass}.ts`.

### Fill and gradient resources

- Vertices of the unified pipeline go into reusable chunks of `BufferArena`.
  This is frame-local resource reuse, not a document-content cache.
- `GradientCache` covers only linear/radial gradient fills and strokes. Free,
  mesh, and pattern paints take their uniforms from `BufferArena`, and so does a
  render without target caches.
- `GradientTextureGenerator` caches free-gradient raster textures by complete
  definition plus output size. It evicts entries unused for 10 frames or beyond
  32 entries, and reuses grow-only compute buffers.
- `MeshGradientTextureGenerator` actively caches prepared vertex/face/edge-curve
  GPU data by hash with the same 10-frame/32-entry policy. Its `textureCache`
  field currently has no `set()` call, so it is not an active texture cache.

Sources: `canvas/03_elements/{drawPath,paintBindGroup}.ts`,
`canvas/01_caches/GradientCache.ts`,
`renderer/generators/{GradientTextureGenerator,MeshGradientTextureGenerator}.ts`.

### Embedded images

`ImageTextureStore` holds the textures of embedded files for the whole
renderer, shared by every canvas target, so a second canvas showing the same
document does not decode and upload the images again. The key is the file UID
plus its content hash: one UID can carry other bytes in another revision of the
document. A file has up to two textures: a preview whose longer side is 512 px,
and the whole image. A draw no larger than 1.25 times the preview uses the
preview. `stateOf` reports which of them is loaded, and the paint hash of a
cached bake includes it.

A texture lives while some canvas holds it, and while the textures together
stay within `imageTextureBudgetBytes`, which is half of `gpuCacheBudgetBytes`
on top of the per-canvas shares. Past the budget, `beginFrame` frees the
textures used longest ago. It keeps every texture the latest frame with images
used, and every texture used within the last 2 s. A frame uses a texture when
it draws it, requests it, or asks for its state. A partial redraw counts with
the frame before it, and nothing is freed while an export holds loaded images
it has not drawn yet. The background prefetch of previews stops at the budget.

Source: `canvas/01_caches/ImageTextureStore.ts`.

## Text and font caches

| Component | Key and retained value | Invalidation / lifetime |
| --- | --- | --- |
| `TextRenderer.layoutCache` | Content/style/layout/path-binding key (intentionally excludes x/y) → layout result | Per-element prefix invalidation or full clear; `RenderOrchestrator` owns it. |
| `DocumentCaches.textPaths` | The text cache key → glyph paths plus local bounds | `pendingTextLoads` deduplicates async extraction, and `failedTextLoads` records the keys whose last load failed. `invalidateText` moves fresh paths to `staleTextPaths` so a prior path can render until replacement is ready. |
| `FontManager.glyphPathCache` | `postScriptName:cp<codePoint>`, `.notdef`, or vertical-glyph key → em-normalized outline | Process singleton; no explicit LRU/clear. Size is deliberately absent from the key. |
| Google/local loaders | Loaded font and in-flight promise keyed by `family:weight` or `postScriptName:weight` | Pending promises delete after settlement. Google list/files clear on API-key change; replacing the local backend replaces its loader and caches. |

`TextLayoutEngine` itself has no cross-call cache. Text bounds are an estimate
until the layout is done. `DocumentCaches.measuredTextBounds` keeps the measured
ones. The planner culls by them, and `CanvasTargetPresenter` reports them to the
spatial index only if they differ from the bounds known there.

Sources: `typography/TextRenderer.ts`, `canvas/03_elements/drawText.ts`,
`typography/fonts/{FontManager,FontLoader,GoogleFontsLoader,LocalFontsLoader}.ts`.

## Filter and appearance caches

- A filter keeps its pipelines in the closure of `setup()` for the lifetime of
  the device. `RenderOrchestrator.releaseGPUResources` destroys the handlers.
- Intermediates of a filter come from `TexturePool` through
  `io.acquireScratchTexture` and go back when the filter ends.
- `io.memo` keeps a result across frames in `filterTextures`
  (`canvas/01_caches/filterTextures.ts`): that of `CanvasTargetCaches`, or of
  `DocumentCaches` for a render without a canvas. Past
  `MAX_KEPT_FILTER_TEXTURE_BYTES` the oldest ones that the last render did not
  ask for go. With `dependsOnSource`, `buildFilterSourceKey` tells whether the
  input is the same. The result is made in every run while it cannot tell.
- `DocumentCaches.geometryFilterMemo` holds the results of geometry filters,
  keyed by the content of the segments and the parameters.
- The results of `io.dispatchDeferredTask` lie in `filterTextures` too, by
  element, filter and frame, so two views never replace each other's. When one
  changes, `FilterRenderer.getResultRevision` does too. The paint hash contains
  it, so every cached picture of the element misses. `DeferredFilterTasks`
  (`canvas/01_caches/`) holds the tasks from the request to the result, and
  only tells that a result arrived. `RenderOrchestrator` asks for the render.
- `Filter2DPassBindings.bufferArena` gives each pass of a filter a uniform
  buffer of its own.

### 3D solids

Extrude and revolve use `AppearanceCache` for three results:

1. The mesh. `buildExtrudeMeshKey` hashes outline segments, mesh params,
   tolerance bucket, and UV inset. It deliberately excludes rotation, lighting,
   and element transform so those changes reuse vertex/index buffers.
2. The baked picture, held with the mesh. `buildExtrudeBakeKey` hashes rotation,
   perspective, density, material, pattern revision, output margin, and paint.
3. The underlays of glass, such as its drop shadow. `Solid3DPasses` drops them
   when the element no longer has one.

The textures belong to the cache. A filter chain after a solid therefore runs
over a copy (`bakeFilteredSolid`). The refraction of glass is composed whenever
the glass is drawn and is not cached.

A blend bakes one solid per interpolated instance. `AppearanceCache.pruneInstances`
takes the live count. Without that call, the entries of removed steps stay until
the element is deleted.

Sources: `canvas/00_gpu/TextureReadback.ts`, `canvas/01_caches/DeferredFilterTasks.ts`,
`canvas/02_primitives/FilterRenderer.ts`, `canvas/04_scene/bakeSolid3D.ts`,
`renderer/filters/{DropShadowFilter,PathUnionFilter}/*Filter.ts`,
`renderer/filters/shared/{ExtrudeMeshBaker,Solid3DPasses,RefractionCompositor}.ts`.

## Scene3D caches

| Component | Strategy | Lifetime / invalidation |
| --- | --- | --- |
| `Scene3DTextureCache` | Element ID → GPU texture plus a key over scene nodes, camera, display/lineart/light, raster dimensions/scale, view window, WebGL context epoch, and async-asset epoch | One render per key is in flight. Draws the previous picture during a miss; a replaced texture is destroyed after the submit. The size follows the raster scale and not the zoom, so zooming never renders a scene again. Each canvas has one, and `RenderOrchestrator` makes one for each export, because exports can overlap. |
| `loadScene3DService()` | Module-level service promise and instance | One lazy singleton; no current reset API. |
| `SceneInstanceStore` | Scene ID → runtime scene; node ID → JSON fingerprint/object | Unchanged node JSON skips rebuild. Changed/removed nodes dispose; scene/service disposal clears entries. |
| `GLBMeshCache` | File UID → parsed group plus pending/failed state | Loaded clones share geometry/material. A failed UID does not retry until service disposal. |
| `VRMFigureManager` | Node ID → parsed/in-flight VRM; file UID → normalized rig; scene ID → live-node set | File change/removal/orphan completion disposes the VRM scene; rigs remain until `disposeAll()`. |
| `LineartPipeline` | Normal/depth, Sobel, and shadow render targets | Exact size hit; size miss disposes targets. Service destruction releases targets/materials/geometry. |
| Perspective guides | One source-derived guide set in `Paplico` | Recompute when source/camera/transform/preview changes; clear when source disappears. |

Scene asset arrival increments `assetsEpoch`; WebGL context loss/restoration
increments `contextEpoch`. Both are part of the 2D scene-texture validity key.
`scene3dDefPreviews` is not a cache: it is the authoritative transient preview
while dragging, outside Yjs.

Sources: `canvas/01_caches/Scene3DTextureCache.ts`, `scene3d/index.ts`,
`scene3d/Scene3DService.ts`, `scene3d/runtime/{SceneInstanceStore,GLBMeshCache}.ts`,
`scene3d/vrm/VRMFigureManager.ts`, `scene3d/lineart/LineartPipeline.ts`, `Paplico.ts`.

## Core indexes, loaders, and tool caches

| Component | Retained value / key | Invalidation and lifetime |
| --- | --- | --- |
| `SpatialIndex` | Bounds by element ID, Quadtree by layer ID, child→parent reverse index, objects `Map` keyed by source-record identity | Delta updates alter only affected bounds/tree/parents; document-reference change rebuilds indexes while retaining known text bounds. Owned by `Paplico`. |
| `DefIndex` | Member→def reverse index; def revision/fingerprint | Full sync rebuilds; object delta increments owning-def revision. The revision belongs in dependent render-cache keys. |
| Compound path results (`resolveCompoundBoolean`) | Compound path ID → boolean segments with the fingerprint of the sources | Module-level LRU of 512 entries, shared by the renderer, the spatial index, and the bounds code. A deleted compound's entry ages out. |
| Bucket Fill session | Flood mask, path, and bounds by fill-area ID | Click/cut/gap-closing recomputes an area; confirm/cancel/removal clears session data. |
| `PathEditTool.cachedControlPoints` | Path ID → screen/world handles | Viewport x/y/zoom change clears all; segment change clears one path; selection refresh clears all. |
| `ArtboardTool` handle cache | Four bounds values → eight resize handles | A one-entry replacement cache for tool lifetime. |
| Pressure curve memo | Control-point array identity → 256-bin LUT in a `WeakMap` | Garbage collection after key becomes unreachable; callers must provide a new array for changed points. |
| `ColorEngine` soft-proof LUT | Display space, intent, grid size, proof/display hashes → result promise | Rejected promise is removed; successful LUT has no capacity eviction. `Paplico` generation-gates stale async results after settings changes. |
| Timelapse player | Keyframe snapshot every 50 events plus final snapshot | Player lifetime; seek replays only the residual delta and final preview restores in O(1). |
| PAPF reader | Eager TOC maps (`byKey`, `fileByUid`) and sorted timelapse block list | `PapfFile` handle lifetime; embedded payload contents are loaded on demand rather than memoized. |

Sources: `document/{SpatialIndex,DefIndex}.ts`, `tools/{ToolContext,BucketFillTool,PathEditTool,ArtboardTool}.ts`,
`utils/geometry/generate/compoundBake.ts`, `utils/pressureCurve.ts`, `color/ColorEngine.ts`, `timelapse/TimelapsePlayer.ts`, `io/papf/reader.ts`.

## Dirty batching and intentionally non-cache state

These mechanisms affect cache freshness but should not be mistaken for
cross-frame content caches:

- `RenderScheduler` coalesces dirty reasons in a per-frame set and retains a
  100 ms interaction settle window to choose `viewportBlit` / `fullInteraction`
  versus `viewportSettle` after the gesture, which blits a store exact for the
  view and redraws otherwise.
- `DocumentChangeSubscriber` incrementally updates `SpatialIndex` and clears
  changed bounds from Yjs deltas.
- `CanvasTarget` lazily memoizes its configured `GPUCanvasContext` until HDR
  reconfiguration or disposal.
- `GPUTimingProfiler` reuses two readback buffers and accumulates per-label
  timings until the reporting interval clears them.
- `computeWorldJoints()` and mesh-gradient edge maps are function-local memos;
  they exist only for one computation.
- `PaplicoUI.preToolingSnapshot` and pattern-edit working IDs are operation
  recovery state, not performance caches.

Sources: `renderer/{RenderScheduler,DocumentChangeSubscriber,CanvasTarget,GPUTimingProfiler}.ts`,
`collaboration/YjsProvider.ts`, `scene3d/vrm/ikSolver.ts`,
`utils/geometry/measure/meshTopology.ts`, `ui/PaplicoUI.ts`, `editSessions/PaplicoPatternEdit.ts`.

## Rules for adding or changing a cache

1. **Choose the lifetime first.** A document-derived result that no view changes
   belongs in `DocumentCaches`. A result that depends on the view or the target
   belongs in `CanvasTargetCaches`. Same-frame scratch resources belong in a
   pool. One pending operation belongs in an in-flight map.
2. **Make the validity key complete.** Include every input that changes retained
   contents. Leave an input out only when the cached resource is intentionally
   invariant to it, as the mesh of a 3D solid is to rotation and lighting.
3. **Attach invalidation to the real source of change.** Object deletion must
   prune ID-keyed entries, so add the cache to `applyDocumentChanges` of its
   owner. Async context/asset epochs must participate in texture keys.
4. **Define GPU ownership and safe release.** State who calls `destroy()`, defer
   the release until after the submit, and drop on abort what was never drawn.
5. **Bound its bytes.** Give a cache of GPU textures a share in
   `splitGpuCacheBudget` or a fixed limit, and do not evict what the current
   frame used.
6. **Document the policy here.** Record the retained value, key, hit path,
   invalidation/eviction, and owning destroy path before adding a new cache.
