# Core Cache Strategy Reference

Verified against `pkgs/core/src/` on 2026-07-10.

This is the inventory of current cross-call and cross-frame reuse under
`core/`. It covers content/derived-data caches, GPU resource caches and pools,
in-flight work deduplication, and dirty-state mechanisms that decide when a
cache is valid. It deliberately excludes one-shot local variables and domain
state that is not retained to avoid work.

## Vocabulary and the current rendering model

| Term | Meaning in this codebase |
| --- | --- |
| **Content cache** | Reuses a result derived from document data, normally with an ID plus a fingerprint/hash. |
| **Resource cache** | Reuses a GPU texture, buffer, bind group, pipeline, or WebGL target while its shape/identity remains compatible. |
| **Pool** | Reuses frame-transient resources by slot or descriptor. A pool does not assert that the rendered content is still valid. |
| **In-flight deduplication** | Stores a pending `Promise` or key so concurrent requests share one asynchronous load or render. |
| **Index / dirty state** | Retains derived lookup data or batches invalidations. It controls cache validity but is not necessarily a content cache. |

### `DocumentCache` is not a document-content cache

`CanvasLayer` renders document content directly every frame;
`invalidateDocumentCache()` only drops the composite frame cache that
viewport-only frames blit and reproject. The `DocumentCache` name refers to
persistent, size-matched GPU auxiliary textures only. Do not design an
invalidation path on the assumption that it stores rendered layer contents.

`DocumentCache` retains composite textures
(`capture`, `layer`, `prebuf`, `canvasBase`) and the previous-frame composite
that viewport blits and partial redraws read. A hit requires the texture to exist
with the requested width and height; a size mismatch replaces it.
`DocumentCache.destroy` is the only place that finally destroys them, while replaced
textures are deferred through `OffscreenPresenter` so an in-flight command buffer can
finish safely. `CanvasLayer` keeps whether the previous composite holds a valid
captured frame and which world region it covers.

The previous-frame composite is imported into the `FrameGraph` as a read of
`Canvas Clear` (partial-redraw restore) and `Viewport Blit`, and as a write of
`Capture Composite Frame`. The graph never releases it.

### Wash results

`WashResultCache` holds the isolated wash result per element. Each entry keeps a
texture leased from `TexturePool` until it is evicted. Frame resource release never
returns it because callers get a borrowed reference.

- Normal eviction (replacement, deleted element, idle expiry, byte budget) returns
  the texture through `OffscreenPresenter.deferDestroy`.
- `trimIdle` and `destroy` call `TexturePool.discard` between frames.
- The budget and the idle clock are per canvas target, not per document scope, so it
  is not registered with `RenderCacheManager`.

Sources: `renderer/canvas/CanvasLayer.ts` (`invalidateDocumentCache` and
`destroy`), `renderer/canvas/pipeline/DocumentCache.ts`,
`renderer/canvas/caches/WashResultCache.ts`.

## Lifetime and invalidation map

| Lifetime | Main owners | Reset / eviction boundary |
| --- | --- | --- |
| One render frame | `TexturePool` leases, `UniformScope`, draw-buffer pools, backdrop batches, filter ping-pong resources | Frame start/end, submit completion, or the next safe destroy point |
| Per `CanvasLayer` / canvas target | render caches, text/scene textures, clip masks, `DocumentCache` auxiliary textures | Canvas destruction, device-loss release, object removal, compatible descriptor miss |
| Per renderer / engine | embedded image textures, brush textures, filter pipelines, text layouts, spatial/definition indexes | Engine/renderer destruction, document delta, explicit clear, device recovery, or for image textures their budget |
| Process/module singleton | font assets and glyph outlines, colour engine import/LUT cache, lazy Scene3D service | Explicit loader/backend replacement where available; otherwise process lifetime |

GPU resource replacement must not destroy a texture or buffer referenced by an
already encoded command buffer. The renderer uses `OffscreenPresenter.deferDestroy`,
`pendingDestroy` queues, or submit-completion callbacks for that boundary. A new
GPU cache must declare which object performs its final `destroy()` and which
mechanism defers replacement destruction.

## Renderer derived-data caches

`RenderCacheManager` is created per canvas target. On full render strategies it
prunes entries for objects no longer present; `full` also invalidates transform/
bounds state and clip masks. Its caches are not one generic policy: every cache
has its own key and resource lifetime.

| Cache | Retained value and key | Validity / invalidation | Ownership |
| --- | --- | --- | --- |
| `OutlineCache` | Element-local fill polylines or stroke triangles, geometry hash, scale bucket, local bounds; key `(elementId, variant)`, 6 variants per element | Geometry hash and scale bucket must match; removed-object prune. | CPU-only; `RenderCacheManager` |
| `StripCache` | `ResidentStrips` (the entry's strip instances and alpha slots in a `StripPagePool` page, anchor-relative device px), raster key (linear transform, sub-pixel phase, geometry hash, params mode), coverage rect; key `(elementId, "<variant>:<cacheKey>")` | Raster key must match, the pass rect must lie inside the coverage rect, and the page must still hold the entry (`ResidentStrips.isLive`); whole-texel pans reuse. Paint is not part of the key. | Entry is CPU-side; the page belongs to `StripFrame`'s pool |
| `GradientCache` | Dedicated uniform/stops buffers and BG2 bind group for linear/radial gradients | Caller key plus gradient/bounds/geometry/transform fingerprint. Replace/delete/clear destroys all owned buffers. | `GradientCache` |
| `CompoundPathCache` | Boolean-operation segments keyed by compound-path ID | Fingerprint includes source filters, transforms, and segments. Removed-object prune or clear. | CPU-only |
| `GroupPathCache` | Recursive group appearance segments keyed by group ID | Recursive child structure/segments/transforms fingerprint. Removed-object prune or clear. | CPU-only |
| `BlendCache` | Blend intermediates keyed by blend ID | Blend settings and source/spine filters, transforms, segments, opacity fingerprint. Removed-object prune or clear. | CPU-only |
| `StampCache` | CPU `StampBuffer` for generated brush stamps | Exact key is `path.id:fingerprint:nibAspect:hashStampInput`; viewport culling still runs each frame after a hit. | `RenderCacheManager` |
| `AppearanceCache` | Opaque `{ hash, destroy() }` per appearance | Key is `${elementId}::${appearanceUid}`. The handler owns hash semantics; replacing/removing queues entry-specific destruction until the next safe flush. | `AppearanceCache` |
| `BindGroupCache` | Immutable bind groups for a texture combination | Slot index plus one, two, or three `GPUTexture` identities must match. No explicit eviction; bind groups have no `destroy()`. | The renderer instance that owns the cache |

### Current `StampCache` pruning behavior

`RenderCacheManager.onDocumentChange()` derives an object ID by splitting only
on `::`, while `DabRenderer` creates stamp keys with a single `:` after
the path ID. Consequently, an `onDocumentChange()` prune does not match a stamp
key to a live object ID and removes those entries. Treat the stamp cache as
document-change-invalidated in the current implementation; do not rely on it
surviving a full render.

Sources: `renderer/canvas/caches/RenderCacheManager.ts`,
`renderer/canvas/caches/{Outline,Strip,Gradient,CompoundPath,GroupPath,Blend,Stamp,Appearance,BindGroup}Cache.ts`,
`renderer/canvas/elements/ElementRenderer.ts`,
`renderer/canvas/elements/GradientRenderer.ts`,
`renderer/canvas/pipeline/brush/DabRenderer.ts`.

## GPU resource reuse and pools

| Component | Reuse key / mechanism | Eviction and destruction |
| --- | --- | --- |
| `StripFrame` / `StripPagePool` | Resident pages: a 4096 × 256 rgba8unorm alpha texture (one texel per slot, one channel per row), an rgba8unorm params texture twice as tall on demand, and a strip instance buffer. Batches bump-allocate inside a page; `StripCoverage` fills the alphas of the frame's new batches with one compute pass in `finishFrame`, before the submit. Draw records are per-frame chunks. | Over the page budget (alpha, params and instances counted), a new batch resets the longest-idle page that the frame has not used, which invalidates its entries. A frame that needs more grows the pool past the budget; at frame start, pages idle for `IDLE_EVICT_FRAMES` and `IDLE_EVICT_MS` are destroyed, oldest first, until the pool fits. `CanvasLayer.destroy()` destroys everything. |
| `TexturePool` | Quantized `width × height × format × sampleCount × usage`; dimensions round to 128 px buckets | Returned pool-owned textures are available next frame. At frame start, pool memory over 128 MiB is evicted by bucket/Map insertion order, not a global LRU. `CanvasLayer.destroy()` destroys the pool. |
| `ClipMaskAtlas` | `clipPathId` plus fingerprint of quantized texture size, effective zoom, and coverage bounds | Matching clip masks skip rerasterization. Full/full-transform strategies invalidate all; inactive entries release. Large groups use padded, snapped coverage to reduce pan churn. Color masks persist across frames. |
| `ViewportManager` | Element-ID bounds cache; composed transform/parent-group data; grow-only transform GPU buffer, bind group, `ArrayBuffer`, and typed arrays | Full transform invalidation clears all derived state; preview geometry invalidates the element and ancestor groups. Buffers grow only when capacity is insufficient and are destroyed by `ViewportManager`. |
| `UniformScope` | No descriptor key: each offscreen/export/clip pass receives the next frame-local slot | Resets the slot index every frame and grows to peak concurrent passes. No budget eviction; `CanvasLayer` destroys all buffers. |
| `CompositeRenderer` | Frame-indexed pools for blit/quad/composite uniform buffers | Reuse by slot after frame reset; destroy releases buffers and the dummy base texture. |
| `BackdropEffectCoordinator` | One frame-local backdrop batch may share sharp capture and blur-pyramid levels when its union covers later requests | Draw dirtiness patches only intersecting capture/pyramid regions; at least 50% dirty coverage rebuilds a level. Frame textures return through deferred release and uniform buffers reuse frame slots. |
| `BackdropCaptureManager` | Reuses resample pipeline/layout/sampler for a compatible format | Each capture texture is created per request rather than pooled by this class. |
| `FilterRenderer` | One ping-pong filter texture per `(width, height, format)`, alternating with the chain's own unpadded source; a second one is created only for a chain that strips pool padding, reads the backdrop, or follows a self-sizing pass | Descriptor change moves old textures to `pendingDestroy`; the next safe frame flush destroys them. |

`OffscreenPresenter.deferDestroy()` is the bridge between a consumer and the
pool: pool-owned textures are released; non-pool textures are destroyed after
the in-flight work is safe. Use it instead of destroying a replacement texture
inside an encoded pass.

Sources: `renderer/canvas/pipeline/{TexturePool,ClipMaskAtlas,ViewportManager,UniformScope,CompositeRenderer,BackdropEffectCoordinator,BackdropCaptureManager,FilterRenderer,OffscreenPresenter}.ts`.

## Brushes, fills, gradients, and images

### Brush textures and batches

- `BrushTextureManager` is a device-lifetime map from brush UID to `GPUTexture`
  and dimensions. Default texture loading is one-shot. Def-rasterized textures
  are aliases and retain DefRasterizer ownership; ordinary textures are released
  by the manager. There is no LRU or capacity policy.
- `BrushTextureArrayBuilder` caches `texture_2d_array` resources by the sorted,
  deduplicated brush UID set joined with `|`. Source texture revision is not in
  the key. The builder owns all arrays until `destroy()`.
- `BrushFrameBuffers` pools instance GPU buffers by frame slot.
  `BrushRenderer.beginFrame` rewinds them. A slot's buffer grows when
  the need exceeds it and is replaced by a smaller one when the need drops
  two power-of-two steps. The PathMetas and ColorStops of a frame's draws
  share stroke meta pages. A page owns two storage buffers and one group(1)
  bind group, and a draw addresses its slice with dynamic offsets. Pages are
  rewound by `beginFrame` and are never dropped while the renderer lives. A
  ribbon batch larger than a page's window gets a page of its own size.
  `RibbonRenderer` keeps its batch CPU arrays as grow-only `FloatArena`s and
  caches texture views by UID.
  `DabRenderer` caches views by texture and owns the falloff LUT, the blank
  grain texture and the array builder. It keeps the group(0) bind group of
  the previous draw and reuses it while the next draw binds the same
  resources; `beginFrame`, `endFrame` and `destroy` drop it.
  `BrushRenderer.destroy()` frees all of it.
- `WetLayerPass` keeps its ping-pong field textures grow-only. It retires the
  frame's uniform buffers and field textures one frame late, in
  `WetStrokeRenderer.releaseFrame`, which `BrushRenderer.endFrame` calls from
  `CanvasLayer.releaseFrameResources`.

Sources: `renderer/canvas/pipeline/brush/{BrushTextureManager,BrushTextureArrayBuilder}.ts`,
`renderer/canvas/pipeline/brush/{BrushRenderer,BrushFrameBuffers,DabRenderer,RibbonRenderer,WetStrokeRenderer,WetLayerPass}.ts`.

### Fill and gradient resources

- `ElementRenderer` reuses a shared fill vertex buffer sized from the previous
  frame peak; first-frame and overflow paths use a per-draw buffer pool. This is
  frame-local resource reuse, not a document-content cache.
- `GradientCache` covers only linear/radial gradient fills and strokes. Free,
  mesh, and pattern gradients use separate paths.
- `GradientTextureGenerator` caches free-gradient raster textures by complete
  definition plus output size. It evicts entries unused for 10 frames or beyond
  32 entries, and reuses grow-only compute buffers.
- `MeshGradientTextureGenerator` actively caches prepared vertex/face/edge-curve
  GPU data by hash with the same 10-frame/32-entry policy. Its `textureCache`
  field currently has no `set()` call, so it is not an active texture cache.

Sources: `renderer/canvas/elements/{ElementRenderer,GradientRenderer}.ts`,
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

Source: `renderer/canvas/pipeline/ImageTextureStore.ts`.

## Text and font caches

| Component | Key and retained value | Invalidation / lifetime |
| --- | --- | --- |
| `TextRenderer.layoutCache` | Content/style/layout/path-binding key (intentionally excludes x/y) → layout result | Per-element prefix invalidation or full clear; `RenderOrchestrator` owns it. |
| `TextElementRenderer.pathCache` | The text cache key → glyph `Path[]` plus local bounds | A pending-key set deduplicates async extraction. Invalidated fresh paths move to `stalePathCache` so a prior path can render until replacement is ready. |
| `FontManager.glyphPathCache` | `postScriptName:cp<codePoint>`, `.notdef`, or vertical-glyph key → em-normalized outline | Process singleton; no explicit LRU/clear. Size is deliberately absent from the key. |
| Google/local loaders | Loaded font and in-flight promise keyed by `family:weight` or `postScriptName:weight` | Pending promises delete after settlement. Google list/files clear on API-key change; replacing the local backend replaces its loader and caches. |

`TextLayoutEngine` itself has no cross-call cache. Text bounds also feed the
shared `localBoundsCache`, which updates the spatial index only if precise bounds
change.

Sources: `typography/TextRenderer.ts`, `renderer/canvas/elements/TextElementRenderer.ts`,
`typography/fonts/{FontManager,FontLoader,GoogleFontsLoader,LocalFontsLoader}.ts`.

## Filter and appearance caches

- A normal `FilterHandler` keeps its initialized pipeline/layout/structured
  views for the handler lifetime. `FilterRenderer.destroy()` delegates handler
  cleanup.
- `DropShadowFilterHandler` reuses `originalCopyTexture` while dimensions
  match and defers an old texture's destruction through `FilterRenderer`.
- `PathUnionFilterHandler` is a 32-entry CPU LRU keyed by
  `hashSegments:segmentCount:mode`; it returns copies and does not memoize
  no-op or failed operations.
- `FrostGlassFilterHandler` retains H/V uniform buffers for its handler
  lifetime. By contrast, `BlurFilterHandler` creates pass-local uniforms and
  sampler resources; that is intentionally not a cache.

### Filtered element bakes

`FilteredElementCache` keeps one finished bake per element id: a cache-owned
copy of the texture the element's filter route produced. `CanvasLayer`
compares the entry's hash every frame; the cache itself never validates.

| Bake | Hash | Density |
| --- | --- | --- |
| Post-filter chain (`executeFilterPlans`) | Density, rounded texture bounds, underlay or bake, post filters, paint hash | Display zoom bucket; an export caps it at the raster scale |
| Per-appearance accumulator (`renderIsolatedAppearances`) | `appearances:` marker, the same content hash, every local appearance | Raster scale, so a pan or a zoom reuses it |
| Masked element (`applyPostMasks`) | Raster scale, rounded bounds, mask fingerprints, paint hash | Raster scale |

- A per-appearance bake is kept only when the frame baked it at the raster
  scale over the element's whole texture bounds: no pass culled, none shrunk
  to a texture limit, the target no coarser than the raster scale, and no
  text layout or brush texture still loading. A coarser target gets a coarser
  bake, which stays frame-local. Washes use `WashResultCache`; wet strokes
  and backdrop-reading filters stay frame-local.
- A zoom leaves the post-filter and masked bakes at another density. A frame
  re-bakes them up to `PROGRESSIVE_BAKE_BYTES_PER_FRAME` and draws the rest
  from the stale entry, which a captured frame remembers in `staleBakeDraws`.
  Each follow-up frame re-bakes as many of those as the same budget holds and
  redraws only the rects they were drawn in (`replacedBakes` of
  `planPartialRedraw`); the previous composite gives back everything else.
  The frame that replaced the last one asks for one frame of the whole store.
- `evictChanged` drops an entry when a document delta touches the element, a
  container above it, or anything in its `dependencyIds`.
- Budget eviction is LRU and skips the entries the current frame used. An
  evicted texture is destroyed by `flushPendingDestroy` after the submit.

Sources: `renderer/canvas/caches/FilteredElementCache.ts`,
`renderer/canvas/CanvasLayer.ts` (`executeFilterPlans`,
`computeIsolatedAppearancesBakeKey`, `renderIsolatedAppearances`,
`applyPostMasks`).

### Extrude3D

Extrude uses `AppearanceCache` in two layers:

1. The mesh entry hashes outline segments, depth, bevel, tolerance bucket, and
   UV inset. It deliberately excludes rotation, lighting, and element transform
   so those changes reuse vertex/index buffers.
2. The baked-output entry hashes material, rotation, perspective, zoom, pattern
   revision, and source readiness. Opaque postprocess copies a cache-owned result
   to a frame-owned pool texture so downstream release cannot destroy the cached
   original. Glass refraction remains a live, frame-local backdrop composite.

The glass driver is per canvas. Its frame entries, textures, and backdrop
requests release at frame end; `RefractionCompositor` uses a frame-slot uniform
pool and destroys it with the driver.

Sources: `renderer/canvas/pipeline/FilterRenderer.ts`,
`renderer/filters/{DropShadowFilter,PathUnionFilter,FrostGlassFilter,Extrude3DFilter}/*Filter.ts`,
`renderer/filters/shared/{ExtrudeRenderCache,ExtrudeMeshBaker,ExtrudeAppearanceRenderer,RefractionCompositor}.ts`.

## Scene3D caches

| Component | Strategy | Lifetime / invalidation |
| --- | --- | --- |
| `Scene3DElementRenderer` | Element ID → GPU texture plus a hash of scene nodes, camera, display/lineart/light, raster dimensions/scale, WebGL context epoch, and async-asset epoch | Shares pending render promises per element. Draws stale texture during a miss; replacement destroys the old texture. Renderer/device teardown destroys all textures. |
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

Sources: `renderer/canvas/elements/Scene3DElementRenderer.ts`, `scene3d/index.ts`,
`scene3d/Scene3DService.ts`, `scene3d/runtime/{SceneInstanceStore,GLBMeshCache}.ts`,
`scene3d/vrm/VRMFigureManager.ts`, `scene3d/lineart/LineartPipeline.ts`, `Paplico.ts`.

## Core indexes, loaders, and tool caches

| Component | Retained value / key | Invalidation and lifetime |
| --- | --- | --- |
| `SpatialIndex` | Bounds by element ID, Quadtree by layer ID, child→parent reverse index, objects `Map` keyed by source-record identity | Delta updates alter only affected bounds/tree/parents; document-reference change rebuilds indexes while retaining known text bounds. Owned by `Paplico`. |
| `DefIndex` | Member→def reverse index; def revision/fingerprint | Full sync rebuilds; object delta increments owning-def revision. The revision belongs in dependent render-cache keys. |
| Bucket Fill session | Flood mask, path, and bounds by fill-area ID | Click/cut/gap-closing recomputes an area; confirm/cancel/removal clears session data. |
| `PathEditTool.cachedControlPoints` | Path ID → screen/world handles | Viewport x/y/zoom change clears all; segment change clears one path; selection refresh clears all. |
| `ArtboardTool` handle cache | Four bounds values → eight resize handles | A one-entry replacement cache for tool lifetime. |
| Pressure curve memo | Control-point array identity → 256-bin LUT in a `WeakMap` | Garbage collection after key becomes unreachable; callers must provide a new array for changed points. |
| `ColorEngine` soft-proof LUT | Display space, intent, grid size, proof/display hashes → result promise | Rejected promise is removed; successful LUT has no capacity eviction. `Paplico` generation-gates stale async results after settings changes. |
| Timelapse player | Keyframe snapshot every 50 events plus final snapshot | Player lifetime; seek replays only the residual delta and final preview restores in O(1). |
| PAPF reader | Eager TOC maps (`byKey`, `fileByUid`) and sorted timelapse block list | `PapfFile` handle lifetime; embedded payload contents are loaded on demand rather than memoized. |

Sources: `document/{SpatialIndex,DefIndex}.ts`, `tools/{ToolContext,BucketFillTool,PathEditTool,ArtboardTool}.ts`,
`utils/pressureCurve.ts`, `color/ColorEngine.ts`, `timelapse/TimelapsePlayer.ts`, `io/papf/reader.ts`.

## Dirty batching and intentionally non-cache state

These mechanisms affect cache freshness but should not be mistaken for
cross-frame content caches:

- `RenderScheduler` coalesces dirty reasons in a per-frame set and retains a
  100 ms interaction settle window to choose `viewportBlit` / `fullInteraction`
  versus `viewportSettle` after the gesture, which blits a cache exact for the
  view and re-renders otherwise.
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

1. **Choose the lifetime first.** Document-derived results belong in a
   fingerprinted cache; same-frame scratch resources belong in a pool; one
   pending operation belongs in an in-flight map.
2. **Make the validity key complete.** Include every input that changes retained
   contents. Do not include transforms or lighting in a mesh key only when the
   cached resource is intentionally invariant to them, as Extrude mesh entries
   are.
3. **Attach invalidation to the real source of change.** Object deletion must
   prune ID-keyed entries; viewport descriptor changes must replace compatible
   resources; async context/asset epochs must participate in texture keys.
4. **Define GPU ownership and safe release.** State who calls `destroy()` and
   use deferred release when an encoder may still reference the resource.
5. **Do not invent a layer-content `DocumentCache` dependency.** The current
   renderer renders document content directly each frame.
6. **Document the policy here.** Record the retained value, key, hit path,
   invalidation/eviction, and owning destroy path before adding a new cache.
