# Brush engine

## What the engine is

A brush is a settings object; **the settings decide which of four pipelines
draws the stroke, and how it reaches the picture.** Nothing about a
stroke's appearance is decided by the tool that made it.

```
BrushSettings
  ├── engine: "dab" | "ribbon" | "geometric"
  ├── properties: Partial<Record<BrushPropertyId, BrushPropertyConfig>>
  │                        base value + curves, evaluated per dab
  ├── tip / stroking / grain / wetEdge / mixing / wet / inputDynamics
  ├── paintMode: "buildup" | "wash"
  └── strokeOpacity, randomSeed
```

Files:

| Concern | Path (under `core/`) |
| --- | --- |
| v1 -> v2 migration | `pkgs/migrations/src/brushV2/` |
| Property registry, domains | `brush/properties.ts` |
| Curve baking / evaluation | `brush/curves.ts`, `brush/evaluateProperties.ts` |
| Dab generation | `renderer/canvas/02_primitives/brush/DabEvaluator.ts` |
| Dab instance ABI | `renderer/canvas/02_primitives/brush/DabInstanceLayout.ts` |
| Tip falloff LUT | `renderer/canvas/02_primitives/brush/TipMaskBuilder.ts` |
| Ribbon geometry | `renderer/canvas/02_primitives/brush/RibbonGenerator.ts` |
| Colour mixing | `renderer/canvas/02_primitives/brush/MixPass.ts`, `MixStrokeRenderer.ts` |
| Wet layer driver, both entrances | `renderer/canvas/02_primitives/brush/WetStrokeRenderer.ts` |
| Wet layer simulation | `renderer/canvas/02_primitives/brush/WetLayerPass.ts` |
| Wet edge | `renderer/canvas/02_primitives/WetEdgePass.ts` |
| Backdrop blur strokes | `renderer/canvas/02_primitives/brush/BlurStrokeRenderer.ts` |
| Owner of the dab, ribbon and wet routes per `SceneRenderer` | `renderer/canvas/02_primitives/brush/BrushRenderer.ts` |
| Dab route | `renderer/canvas/02_primitives/brush/DabRenderer.ts` |
| Dab GPU residency | `renderer/canvas/01_caches/BoundedStampStore.ts` |
| Ribbon route + batching | `renderer/canvas/02_primitives/brush/RibbonRenderer.ts` |
| Live stroke dabs | `renderer/canvas/02_primitives/brush/LiveDabAccumulator.ts` |
| Frame buffer pools | `renderer/canvas/02_primitives/brush/BrushBuffers.ts` |
| PathMeta / ColorStops writer | `renderer/canvas/02_primitives/brush/strokeMeta.ts` |
| Render requirements of a settings object | `brush/access.ts` |
| Live stroke input session | `brush/BrushStrokeSession.ts` |
| Shaders | `renderer/canvas/02_primitives/brush/{brushDab,dabColor,brushMix,colorMix,strokeWidthCommon,blurStroke,wetLayerSeed,wetLayerDiffuse,wetLayerFinish,ribbonStroke}.wgsl.ts`, `renderer/canvas/02_primitives/wetEdge.wgsl.ts` |

## Routing

`BrushSettings.engine` is the single routing decision. `drawPathAppearances`
(`03_elements/drawPath.ts`) reads it once per stroke appearance.

```ts
type BrushEngineKind = "dab" | "ribbon" | "geometric"
```

**Read it from the stored value, never from the flat brush-panel view.** That
view drops paint mode, curves and the wet/mixing config, so a route taken from
it silently selects the wrong pipeline — the failure is a plausible-looking
stroke, not an error.

`resolveBrushRenderRequirements(settings)` in `brush/access.ts`
is the one place that derives what the renderer must arrange from the
settings. It returns `engine`, `requiresIsolation`, `wetEnabled`,
`mixingEnabled`, `backdropBlurEnabled`, `strokeOpacity` and `wetEdge`.
`requiresIsolation` is true for wash paint mode on any non-geometric engine.
`wetEnabled`, `mixingEnabled` and `backdropBlurEnabled` are true for dab
strokes only, and the blur takes precedence: a blur stroke paints no pigment,
so `wetEnabled` and `mixingEnabled` are false whenever it is on. `wetEdge` is undefined
whenever the stored `wet.enabled` is true, whichever engine the settings
name. `planScene`, `planStoreRedraw`, `bakeFilters.ts` and
`findStrokeAppearance` all read this function.

Every brush draw takes two arguments. `StrokeDrawInput` is the stroke.
`BrushDrawBindings` is where it lands: the pass's viewport uniform buffer, the
transforms bind group and the mask bind group. `drawPathAppearances` derives
them from its `RenderPass`. The wet, mixing and blur routes draw into textures
of their own, so they acquire a viewport uniform from `BufferArena`.

```
DabRenderer.render(pass, input, bindings)     draws at once
RibbonRenderer.enqueue(pass, input, bindings) batch; flushes itself when pass,
                                              bindings or resolved texture differ
RibbonRenderer.flush()                        called before anything else draws
                                              into the pass, and before the pass
                                              is suspended or closed
DabRenderer.renderWetSeeds(pass, input, bindings, mixed?)
DabRenderer.prepareMixed(input, mixed, bindings)  builds the mixing draw state
DabRenderer.drawMixedChunk(pass, state, first, count)
```

**New code that draws into an open pass must flush the ribbons first.** A
batch that is still pending lands on top of what was drawn after it.

## How a stroke reaches the picture

`planScene` classifies the node of the stroke from its settings:

| Settings | Route | Why |
| --- | --- | --- |
| plain dab / ribbon | inline in the open pass | nothing to isolate |
| `paintMode: "wash"` | isolated appearance (`encodeFilterBake`) | `strokeOpacity` must apply once, not per dab |
| `wet.enabled` | isolated appearance | migration forces wash (see below) |
| `mixing.enabled` | `BackdropBreak` (`encodeBackdropNode`) | needs the picture *below* the stroke |
| `backdropBlur.enabled` | `BackdropBreak` (`encodeBackdropNode`) | shows the picture *below* the stroke, blurred, through the dab coverage |

Two consequences that are not visible from the settings:

- **A wet brush is always a wash brush.** The brush v2 migration forces
  `paintMode: "wash"` whenever `wet.enabled` is true, so a wet stroke always
  arrives through the isolation route and never through the inline stroke
  branch. Code that hooks wet rendering into the inline branch never runs.
- **An isolated appearance does not see the backdrop.** It is drawn alone into
  a transparent texture, so nothing beneath it is in there. Its result is also
  kept across frames under a key that knows nothing of the backdrop. A stroke
  that reads what is beneath it must be a `BackdropBreak` node: the open pass
  ends at the stroke's z-order, the stroke is drawn from the picture so far, and
  the pass is reopened. On a path, mixing and blur therefore win over isolation
  in `planScene`.

Rule of thumb: **a stroke that reads what is beneath it belongs on the
backdrop route; a stroke that only needs isolation from itself belongs on
the isolation route.**

## Properties and the curve matrix

`BRUSH_PROPERTY_REGISTRY` (`brush/properties.ts`) defines every modulatable
property: its `domain`, clamp range, default base, and UI group.

```
scale  domain: value = base * clamp(1 + Σ curves, 0, MAX_SCALE_FACTOR)
offset domain: value = base + Σ curves
                       then clamped to [min, max]
```

A property config is `{ base, curves?: BrushCurve[] }`; a curve is
`{ input: BrushInputId, points: [x, y][] }`, baked into a 256-bin LUT once per
stroke (`bakeBrushProperties`) and sampled per dab (`evalBrushProperty`).

Inputs (`BrushInputId`): `pressure`, `speedFine`, `speedGross`, `accel`,
`tiltMagnitude`, `tiltAzimuth`, `twist`, `direction`, `strokeT`, `fade`,
`distance`, `randomPerDab`, `randomPerStroke`.

**Speed inputs are world-based.** Normalization divides world speed by a
reference speed (`inputDynamics.speedRef`, or `clamp(size * 0.06, 0.5, 2.0)`
when unset), never by viewport zoom, so the same stroke produces the same dab
list at any zoom and on any collaborating client.

**Settings that feed input computation are not properties.** `speedRef`, the
speed EMA time constants and the direction filter live in `InputDynamicsConfig`
and carry no curves — a speed curve wired into `speedRef` would recurse.

`brush/evaluateProperties.ts` owns baking and evaluation; both the dab evaluator
and the ribbon generator resolve through it, so a property's domain and clamping
behave identically whichever engine draws the stroke.

## Dab generation

`evaluateDabs(segments, settings, options): DabBuffer` walks the stroke's
segments and emits dab instances.

- **Spacing** takes the earlier of a distance threshold (`size * spacing`) and a
  timed interval (`1000 / dabsPerSecond`), Krita-style. Both accumulators reset
  per emitted dab.
- **A held stylus still sprays.** A zero-length segment accrues no distance but
  does accrue time, so it emits at the timed interval at its anchor and decays
  both speed EMAs toward zero. Without this an airbrush held in place lays down
  nothing at all, because the sample walk is driven by arc length.
- **Chunked evaluation is bit-identical to a whole-stroke one** as long as every
  chunk receives the same `totalLength`. `DabEvalState` carries the walk state
  (velocity EMAs, accumulators, RNG state, previous anchor) between chunks; the
  live stroke path re-fits only the tail and resumes.
- **Alpha depends on paint mode.** Buildup applies MyPaint's `opaque_linearize`
  so overlapping dabs at a given spacing sum to the intended opacity; wash writes
  `flow` directly, because `strokeOpacity` is applied once at composite time.
- Output is `{ data, count, mixParams, state, totalLength }`. `mixParams` is a
  separate per-dab `vec4` array (colorRate / alphaRate / smudgeLength) allocated
  only when `mixing.enabled` — the instance ABI has no room for it.

## Per-dab and per-path GPU layouts

### Dab instance — `DabInstanceLayout.ts`

**Frozen at 24 floats (96 bytes).** CPU writers, the WGSL struct
(`generateDabInstanceWgsl`) and the layout tests all derive from this module.

New per-dab data reuses a slot or bit-packs into one, because widening the
instance costs every brush the same bytes whether it uses the field or not:

- `packedColorShift0/1` — `pack2x16snorm` of the hue/saturation/value offsets.
  **Pack signed values as snorm, not as offset unorm**: an unwritten dab then
  decodes to zero shift instead of a maximum-magnitude one.
- `packedWetCoefficients` — five wet field coefficients at 6 bits each. 1.6% of
  a coefficient's range, below what a diffusion coefficient can show.
- `packedMeta` — path index in the low bits, texture-array layer above.

### Path meta — `dabColor.wgsl.ts`

`PATH_META_WGSL` (the struct) and `PATH_META_FLOATS` (its stride) are the single
definition. Every shader that indexes the path meta buffer includes the former —
the dab shader, the mix pass and the ribbon shader all read the same buffer.

**A second copy of the struct, or a second hand-written CPU writer,
desynchronizes the stride the moment either side gains a field.** Index 0 still
lines up, so the symptom only appears with two or more paths in a batch: later
paths pick up a neighbour's colour, gradient and transform index.

Every CPU writer goes through `strokeMeta.writeSinglePathMeta`. Single-stroke
routes reach it via `uploadSingleStrokeMeta`. The ribbon batch writer owns only
the shared colour-stop arena and delegates the fields. `RibbonRenderer`
resolves the ribbon texture aspect and passes it in.

## Colour resolution

`resolveDabColor(dab, pathMeta, worldPos, pathT, acrossDistance)` in
`dabColor.wgsl.ts` is the single definition of a dab's colour, included by the
fragment stage and by the mix pass so the two cannot disagree.

Gradient modes and what each can express:

| Mode | Input | Per-dab? |
| --- | --- | --- |
| solid | path meta colour | yes |
| within (bbox linear) | transformed dab centre | yes — the vertex stage builds `worldPos` from the dab centre only |
| along path | `dab.pathT` | yes |
| across width | signed distance across the stroke | **no** — varies within one dab |

Colour dynamics (hue / saturation / value) apply on top of the resolved colour,
so they compose with gradients and with mixing rather than replacing either.

The across-width mode is why mixing resolves at `acrossDistance = 0` (the
width's centre): mixing owns one colour per dab and cannot carry a gradient
inside a single dab.

## Paper grain

The dab fragment samples a paper texture at a **canvas-fixed UV**
(`worldPos / grainScale + perStrokeOffset`), so the grain stays put under the
stroke instead of travelling with each dab. Modes: `multiply`
(`α *= mix(1, g, strength)`) and `subtract` (`α = max(0, α - (1-g) * strength)`),
scaled by the dab's own `grainStrength`.

The grain texture and sampler are **bound unconditionally** — a 1×1 white
texture when the brush has none — because implicit derivatives require uniform
control flow, so the sample cannot sit inside the mode branch.

Built-in papers are generated, not shipped as assets
(`generatePaperGrainPixels` in `brush/presets.ts`): tiling value noise at two
frequencies, seeded into the document's embedded files and GC-protected
alongside the brush textures. The lattice wraps, which the repeating sampler
requires.

## Wash paint mode

A wash stroke renders its appearance into an isolation texture at opacity 1;
the appearance's opacity times `strokeOpacity` is applied once when that texture composites onto
the per-appearance accumulator. A self-crossing stroke therefore cannot exceed
`strokeOpacity` — with a hard tip and `flow: 1` the crossing and the arms read
identically, while a partly transparent tip (a ribbon texture, a soft dab) still
darkens where it overlaps but stays under the cap.

`planElementFilters` (`04_scene/bakeFilters.ts`) gates the route. It returns an
`isolated-appearances` run whose `IsolatedAppearance` entries carry `opacity`,
`isWash`, `wetEdge` and `wetStroke`. `planIsolatedBake` sizes the textures, and
`drawIsolatedAppearances` (`encodeFilterBakes.ts`) draws and composites them.

**Wet edge** (`WetEdgePass`) is a separable min-filter erosion producing a
rim mask, optionally blurred through a downsampling pyramid, then composited:
the rim darkens the straight colour and raises alpha. Wet edge and the wet layer
are exclusive — a wet stroke's rim comes from `edgeDarkening` instead.

Results are kept across frames per element in `FilteredElementCache`, keyed by
`buildWashResultKey` on the stroke's geometry, appearances, opacity, transform,
raster scale and texture bounds. The accumulator of a kept wash is clamped to
4096 px per side so that a large stroke's result fits the cache.

**A live preview is bounded by the viewport instead.** A transient wash preview
re-runs its isolation every frame and is uncacheable by design, so
`resolveTransientWashDomain` clips its bounds to the viewport (padded by the wet
edge's reach) and caps its resolution at the on-screen pixel density. Committed
strokes still render once at full document scale.

## Colour mixing

Mixing reads the composite below the stroke, so it runs on the backdrop route
(`encodeMixingStroke` → `MixStrokeRenderer.render`). Per stroke:

1. Capture the backdrop on the raster-scale grid (`BackdropSnapshot.acquireRegion`).
2. Evaluate the dabs and their `mixParams`.
3. For each chunk of 64 dabs, in order:
   - `cs_sample` — one workgroup per dab; 64 threads average the backdrop plus
     the stroke buffer painted so far across an 8×8 footprint weighted by the
     tip falloff LUT.
   - `cs_scan` — one thread walks the chunk in dab order:
     ```
     bucket = mix(sample, bucket, smudgeLength)
     rgb    = styleMix(bucket.rgb, brushColor.rgb, colorRate²)   // Krita's squared rate
     alpha  = mix(bucket.a, brushColor.a, alphaRate)
     ```
   - a ranged dab draw with the resolved colours, `DabRenderer.drawMixedChunk`.
     It uses the bind groups `prepareMixed` built.
4. Return the stroke texture as a `BackdropEffectLayer`. The caller draws it
   into the reopened pass.

`blendStyle` interpolates vivid (OkLCH, chroma-preserving) against muted (OkLAB,
straight-line); `sampleTrail` offsets the footprint along the stroke direction.

The bucket buffer persists across chunks, which makes the result a pure function
of (backdrop, dab list). Chunking is a fixed 64 — an adaptive split would make
the result depend on how the work happened to be divided.

A stroke that grows from frame to frame resumes from a frozen state: the stroke
texture and the bucket at a chunk boundary. The last two chunks are always
resolved again, because the end of a stroke still changes while it is drawn.

**Caching and invalidation.** A resolved stroke is kept across frames; its key
covers the stroke's own content, the rasterization grid, the visible world rect
(the backdrop capture ends at the edge of the store, so a stroke running past it
resolves differently once panned into view) and the identity of everything drawn below it
that overlaps it. Object identity is content identity, so a per-object serial
suffices — **except that it is not transitive**: a stroke that mixed from
another mixing stroke embeds that stroke's *result key*, or editing something
only the lower stroke reads leaves the upper one serving a stale texture.
`computeBackdropContentKey` (`04_scene/drawBackdropFilter.ts`) builds this part.

During a pan the kept result is shown even when only the visible rect differs.
The stroke's region is then reported as stale, and a later frame resolves it
against the backdrop of the view at rest.

Gradient and pattern stroke colours resolve per dab through `resolveDabColor`,
so they mix like solid ones.

## Backdrop blur

A blur stroke (`backdropBlur.enabled`) paints nothing of its own. It runs on
the same backdrop route as mixing (`encodeBlurStroke` → `BlurStrokeRenderer`):

1. `BackdropSnapshot.acquireRegion` for the backdrop, then `sampleBlur(sigma)`
   for the two shared-pyramid levels bracketing `sigma = radius × size / 2 × R`.
2. Draw the dabs into a coverage texture through `DabRenderer.render`; only
   the alpha is used.
3. One fullscreen pass (`blurStroke.wgsl`) lerps the levels and multiplies
   the coverage in.
4. The result is a `BackdropEffectLayer` with `coverage` set, so
   `drawCoveringSurface` punches the destination by the coverage before the
   src-over blit: where coverage is 1 the blurred backdrop replaces the sharp
   one outright.

`prepareBackdropReads` announces every blur stroke's request with
`BackdropSnapshot.planRequests`, so the shared capture's pyramid is deep enough
for the largest sigma. A capture made before the request was known can have too
few levels. It is dropped, and a new one is made for the stroke.

## Wet layer

A watercolour field simulation, `WetLayerPass`, run per stroke by
`WetStrokeRenderer`. `WetStrokeRenderer` has two entrances.
`renderAppearance` is the isolation route of a plain wet stroke and returns
the isolated surface. `renderMixed` composites a mixing stroke's pigment onto
MixStrokeRenderer's wash texture. The two differ only in how they compute the
effect bounds and the target's world origin. Tiling, seeding, diffusion and
release are one private path. `BrushRenderer` owns the single instance, and
MixStrokeRenderer reaches it through `brushRenderer.wet`. The steps:

1. **Seed** — the dabs rasterize into six colour attachments (`WET_SEED_TARGETS`
   in `brushDab.wgsl.ts`, fragment entry `fs_wet`).
2. **Diffuse** — 32 to 256 iterations of `wetLayerDiffuse.wgsl` on a grid that
   can be coarser than the seeds. `resolveWetFieldScale` and
   `resolveWetIterations` pick both from the bleed, because the reach of the
   diffusion grows with the grid spacing and the iteration count. Only pigment
   and moisture ping-pong; the seed targets stay bound read-only.
3. **Composite** — `wetLayerFinish.wgsl` decodes the log-space pigment density
   into premultiplied colour and shapes it with the paper and the drying rim.

### Seed target layout

| loc | Format | Contents | Blend |
| --- | --- | --- | --- |
| 0 | rgba16float | pigment: `rgb = colour * density`, `a = density` | additive |
| 1 | rgba16float | `rg = direction * coverage * directionality`, `b = coverage` | additive |
| 2 | rgba16float | `r = speed * cov`, `g = accel * cov`, `b = water`, `a = pooling` | additive |
| 3 | rg8unorm | absorption, granulation | src-alpha |
| 4 | rg8unorm | bleedSoftness, edgeDarkening | src-alpha |
| 5 | r8unorm | edgeRoughness | src-alpha |

Total 29 bytes per sample, against the guaranteed 32.

Why it is shaped this way:

- **The coefficients need their own targets** because there is one blend state
  per target. Coverage must accumulate additively; a coefficient must be taken
  from whichever dab covers the texel (`dst = mix(dst, value, coverage)`, driven
  by coverage in the fragment's alpha). Sharing a target forces one of the two
  to be wrong, and summing coefficients into an 8-bit target clips outright.
- **Narrow formats are what make it fit.** `rgba8unorm` costs 8 bytes per sample,
  not 4 — three float fields plus one `rgba8unorm` already reaches the ceiling.
  All five coefficients together cost 5 bytes as `rg8unorm` ×2 + `r8unorm`.
- **The coefficient targets clear to the stroke's base values**, so texels no dab
  covers still carry sane coefficients; the field targets clear to zero.
- Two things are deliberately not stored: the edge factor (a pure function of
  coverage, recomputed where used) and a second copy of coverage (it lives in
  the velocity field).

### Diffusion

The kernel reads **every coefficient per texel** — absorption, granulation and
bleed softness from the coefficient targets, wetness and directionality
recovered from the seeds by dividing out the coverage they were multiplied by.
That is what lets one stroke dry faster where it slowed, granulate only where it
pooled, and bleed softly at one end while staying sharp at the other.

Physics: explicit-Euler water diffusion (coefficient capped below the 0.25
stability limit), semi-Lagrangian pigment advection with a drift correction
(~3% per advected pixel), exponential drying. Invariants worth preserving —
nothing is created from nothing, a uniform field stays put, no water means no
bleed. Drying and advection scale with `dt`, so their totals do not depend on
the iteration count. The diffusion step deliberately does not.

### Domain

`resolveSimulationDomain(bounds, brushSize, maxTextureSide)` gives world-per-texel
from the brush size (96 texels per brush diameter, clamped to [0.125, 1]), never
from the viewport, and tiles with overlap when it outgrows one texture. That is
what makes bleeding a pure function of the stroke.

It also means the domain is several times finer than the target for a small
brush, so **the composite box-filters** over the field. One tap per target pixel
skips whole rows: the stroke draws with stripes, or with a hole through its
middle.

Picking up the colour underneath is *not* part of the wet layer — that is
mixing's responsibility, and mixing-resolved colours enter as the pigment seed.

## Ribbon strokes

`RibbonGenerator` emits one instance per segment (28 floats: cubic control
points, half-widths and signed stroke widths at both ends, arc-length offset,
UV mode, flips, tile spacing, opacity). Art brushes stretch one tile over the
path; pattern brushes repeat with optional gaps.

- Width and opacity evaluate the `size` and `flow` curves **at each segment's
  endpoints** and interpolate between them.
  A stroke whose settings carry no curves keeps the flat pressure factor.
- Tiling (stretch, UV offset, texture aspect, stamp angle) lives in the **path
  meta**, per path. A batch-wide uniform would let whichever ribbon was added
  last dictate the tiling of every ribbon in the batch.
- Ribbons take the wash route like dabs; nothing about the isolation is
  dab-specific.

## Caches

| Cache | Key | Owner |
| --- | --- | --- |
| Dab buffers | path id + settings fingerprint + texture layout + geometry hash | `StampCache`, in `DocumentCaches` |
| GPU dab residency | cache entry lease | `BoundedStampStore` ("Resident Dab Instances"), in `DocumentCaches` |
| Wash results | geometry + appearances + transform + raster scale + texture bounds | `FilteredElementCache`, in `CanvasTargetCaches` |
| Mixing results | stroke content + raster scale + visible rect + backdrop content key | `MixStrokeRenderer` |
| Tip falloff LUT data | hardness quantized to 32 layers | `TipMaskBuilder` |
| Tip falloff LUT GPU texture | one per DabRenderer | `DabRenderer` |
| Frame GPU instance buffer pool | frame slot | `BrushBuffers`, rewound by `BrushRenderer.beginFrame` |
| Stroke meta pages: PathMeta and ColorStops of many draws, with one group(1) bind group per page | page index; a draw addresses its slice with dynamic offsets | `BrushBuffers`, rewound by `BrushRenderer.beginFrame` |
| Dab group(0) bind group of the previous draw | identity of the uniform buffer, instance buffer, tip view, sampler and grain view | `DabRenderer`, dropped by `beginFrame`, `endFrame` and `destroy` |
| Ribbon batch CPU arrays | grow-only `FloatArena`, rewound per flush | `RibbonRenderer` |

A committed stroke is evaluated once. Its resident dabs then draw without an
upload, and only a stroke that does not fit the resident store uploads its
cached dabs per frame. A live preview bypasses `StampCache`, because its geometry
hash changes on every pointermove. `LiveDabAccumulator` keeps the finished part
of a growing stroke and re-evaluates only its tail. A preview that has to
redraw its beginning, such as a wash, uses a frame-pooled buffer instead.

The dab caches belong to the document, so every canvas and every export of it
shares them. The dab renderer receives them through getters and must resolve
them per use: the next render can draw another document.

Frame release order. `SceneRenderer` calls `BrushRenderer.beginFrame`, which
rewinds the pools and destroys outgrown live buffers. That happens one frame
late, after the previous submit. When the last pass is recorded it calls
`BrushRenderer.endFrame`, which calls `WetStrokeRenderer.releaseFrame`. That
retires WetLayerPass's frame buffers and fields. Seed textures go back through
the `deferDestroy` callback, which returns them to `TexturePool`. Evicted
residency ranges are freed in `DocumentCaches.flushDeferredDestroys`, right after
the submit. `SceneRenderer` creates the `BrushRenderer`, and
`SceneRenderer.destroy` destroys it with the wet, dab and ribbon renderers and
the pools. `RenderOrchestrator` passes in only the device-wide
`BrushTextureStore`, which outlives every canvas and is read through
`brushRenderer.textures`.

## Testing

What can and cannot be asserted:

- **Numeric and mechanism tests only.** Dab spacing, curve evaluation, mixing
  arithmetic against a TS reference recurrence, routing decisions, cache
  invalidation, determinism. Visual quality is judged by eye, not by comparison
  against a previous rendering.
- **The unit environment cannot decode embedded images** (`vitestSetup.ts`
  stubs `createImageBitmap`), so anything needing a real brush or paper texture cannot be asserted
  there. Test the generator that produces the pixels.
- **`copyTextureToBuffer` needs `bytesPerRow` to be a multiple of 256.** A 64×64
  rgba8 readback works; 32×32 is dropped as a validation error and the test then
  reads zeros and reports that the renderer drew nothing. Wrap a suspect submit
  in `pushErrorScope("validation")` before believing a blank result.
- **Prove a test can fail.** Revert the change, watch it fail, restore. Two
  shapes that invite a false pass here: a "spreads further" assertion where the
  alpha curve saturates either way, and an overlap-based invalidation test whose
  fixture overlaps through a second path. `calculateElementBounds` includes
  stroke width, so bounds are wider than the geometry suggests.
