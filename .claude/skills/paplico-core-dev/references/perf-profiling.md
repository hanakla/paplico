# Render-pipeline perf profiling (monkey-patch)

When a render path gets slow (the recurring one: **zoom becomes extremely
slow**), attribute the cost to a concrete stage with a console-pasted
monkey-patch that wraps the pipeline methods with `performance.now()` timers.

Default shape:

- **Auto start/stop over a fixed window** (e.g. 10s): on paste, immediately begin
  measuring and `setTimeout` the stop+print, so you just paste and interact — no
  manual reset/report juggling.
- **Print the result as a single JSON blob**, `JSON.stringify(result, null, 2)`
  in one `console.log` (not `console.table`), so the output is
  select-all-and-copy in one go.
- **Keep originals in a `{proto, name, orig}[]` list** and expose a `stop()` that
  restores them and clears the timer, and call the previous session's `stop()`
  before re-installing — so re-pasting never double-wraps.

CPU vs GPU: a monkey-patch measures **CPU wall-clock on the main thread** — how
long it takes to *record and submit* the frame, not how long the GPU takes to
*execute* it. For GPU-side timestamps use the Perf Check of the Development
menu (`pkgs/web/src/feats/devtools/perfCheck.ts`), which times every render pass
with timestamp queries.
The two are complementary: a frame that is cheap on CPU but janky on screen is a
GPU-execution problem; a frame expensive on CPU is a recording/allocation
problem the monkey-patch will localize.

## Access points (dev build only)

`window.__paplico` is assigned in `app/page.tsx` (`window.__paplico = p`) under
`NODE_ENV === "development"`. It is a debugging handle only; `core/dev-hmr.ts`
uses the instance passed to `registerForHotReload` instead. From it:

| Reach | Path from `window.__paplico` (`p`) | Notes |
|-------|-----------------------------------|-------|
| `RenderOrchestrator` | `p.renderer` | private `renderer` field; TS-private is reachable at runtime |
| target data map | `p.renderer.targets` | `Map<id, { target, kind, resources: { presenter, sceneRenderer, caches, uiLayer, context, ... } \| null }>` |
| `CanvasTargetPresenter` instance | `[...p.renderer.targets.values()][0].resources.presenter` | |
| `SceneRenderer` instance | `...[0].resources.sceneRenderer` | its `brushRenderer`, `stripRenderer`, `mixStrokes`, `backdropSnapshot` are fields |
| `CanvasTargetCaches` instance | `...[0].resources.caches` | |
| `UILayer` instance | `...[0].resources.uiLayer` | |
| `RenderScheduler` | `[...p.canvasTargets.values()][0].scheduler` | `canvasTargets: Map<id, CanvasTargetEntry>` |

TS `private` is a compile-time fiction; all of the above are plain properties at
runtime, so no bracket-notation escape is needed.

## Stage tree and where the boundaries are

One frame is `RenderOrchestrator.render(target, request, uiState)`. Inside it
(`renderer/RenderOrchestrator.ts`):

```
frame          RenderOrchestrator.render            // whole CPU frame
  ├─ presenter       CanvasTargetPresenter.render      // document
  │    ├─ syncDocument     document changes → caches and draw node tables
  │    ├─ drawStore        redraws the store; absent on a viewport-blit
  │    │    └─ SceneRenderer.render                    // records the scene
  │    │         ├─ prepareTransforms
  │    │         └─ encodeMasksAndDefs
  │    └─ encodeOutput     store → canvas
  ├─ uiLayer         UILayer.render                    // overlay layer
  ├─ device.queue.submit
  └─ afterSubmit     CanvasTargetPresenter.afterSubmit // keeps the store, frees resources
```

`planStoreRedraw` (inside `CanvasTargetPresenter.render`), `planScene` (inside
`drawStore`) and the `encode*` functions of `04_scene/` are module functions, so
a monkey-patch cannot wrap them. Read their cost as the rest of the method that
calls them, or use a CPU profile. `src/feats/devtools/perfCheck.ts` in `pkgs/web`
holds a ready list of patchable methods.

`request.strategy` (a `RenderStrategy`) is a field of the `FrameRequest`. That is
the second argument of `RenderOrchestrator.render` and the third of
`CanvasTargetPresenter.render`. Bucket frame cost by it to see *which* strategy
is slow — during pan/zoom the scheduler resolves to `viewportBlit` (or
`full` when a preview rides along). The strategy is only a request:
`planStoreRedraw` redraws on a `viewportBlit` frame too when the store no longer
covers the view. **Count the calls of `drawStore` per strategy** to see whether
the interaction fast path is actually engaging.

`RenderScheduler.markDirty(reason)` is the frame-request entry point; counting
its `reason` argument shows what keeps requesting frames during the gesture
(expected: mostly `"viewport"`; anything else appearing at viewport frequency is
a redraw the zoom should not be triggering).

## Technique

1. **Patch the prototype, not the instance** — get it with
   `Object.getPrototypeOf(instance)`. One patch then covers every target/canvas.
2. **Wrap with a try/finally timer** so an exception mid-frame still records and
   still restores `curFrame`.
3. **Open a frame-scoped breakdown in the frame-root wrapper**
   (`RenderOrchestrator.render`): stash the previous `curFrame`, install a fresh
   record, let inner wrappers write their `dt` into it, then on exit push the
   record and restore the previous one. Because the whole pipeline is
   synchronous on one thread, a single module-level `curFrame` is race-free —
   the save/restore only matters if a frame can re-enter (export mid-frame).
4. **Label stages explicitly.** `render` is a method on **several** prototypes
   (orchestrator, presenter, SceneRenderer, UILayer, the stroke renderers);
   keying stats by the method name alone silently merges them into one bogus
   bucket. Pass an explicit
   label per wrap.
5. **Make it idempotent and reversible.** Keep a `{proto, name, orig}[]` list;
   `stop()` restores every original, and re-installing calls the previous
   session's `stop()` first (otherwise you wrap the wrapper and double-count).

## Gotchas

- **Instances may not exist yet.** No canvas target ⇒ no `presenter`. Guard and
  bail with a message rather than patching `undefined`.
- **A device loss or an HDR toggle replaces what a canvas draws with.**
  `RenderOrchestrator` stays, but every presenter, `SceneRenderer` and
  `CanvasTargetCaches` is made anew. A prototype patch survives that (same
  class), but a cached *instance* reference or a patched *instance method*
  would not — patch the prototype.
- **CPU timing hides GPU cost and vice versa.** A slow-looking frame that is
  cheap in every CPU bucket means the cost is in GPU execution or in
  `getCurrentTexture()`/`submit` back-pressure — switch to the Perf Check.
- **Don't leave it installed.** It adds a closure to every frame; `stop()` when
  done. It lives in the console, not in `core/`.
