# Rasterization resolution (DPI / R)

## Why R exists

A filter kernel works on texels. When the texture of a filtered element is sized
at `element-bounds × viewport-zoom`, every zoom step, display DPI and export
scale changes the texel grid and the kernel discretization, and the result
wobbles. The document therefore has a **rasterization resolution R**, analogous
to Illustrator's "Document Raster Effects Settings". Strokes, solids and
the filter chains of an export rasterize at R. The table below lists the rest.

## Definition of R

- `Document.rasterizationDpi?: number` (`schema.ts`). DPI unit. Default 72;
  `undefined` is treated as 72. It's document meta, alongside `colorProfile` /
  `hdr`.
- **R = rasterizationDpi / 72.** 72 DPI → R = 1.0 = 1 texel per world px.
- The renderer computes `rasterScale = (document.rasterizationDpi ?? 72) / 72`
  where it needs it. It depends on the document alone, never on the view.

## Which density each texture gets

| Texture | Density | Where |
| --- | --- | --- |
| Isolated appearances (wash, blending or filtered fills and strokes) | R | `planIsolatedBake` |
| Live preview of a wash | `min(R, display density)` | `resolveTransientWashDomain` |
| Filter chain in an export | R | `planFilterBake` |
| Filter chain on screen | follows the zoom in steps | `planFilterBake`, `interactiveBakeDensity` |
| 3D solids (extrude3d, revolve3d) | R | `planSolids` |
| Source of a repeat | R | `encodeRepeat` |
| Backdrop of mixing and blur strokes | R | `planBackdropRead` |
| Backdrop filters | `min(R, step of the zoom)` on screen, R in an export | `planBackdropFilter` |
| Backdrop of glass solids | texels of the target | `computeGlassBackdropRequest` |
| Clip masks and object masks | zoom of the target | `computeMaskCoverage` |

An on-screen filter chain takes the density step at or above the zoom. There are
two steps per doubling of the zoom, and a tolerance keeps a wobbling pinch from
flipping between two of them. A texel budget caps the density of large elements,
but never below R. The grid thus holds still between two steps, and
`FilteredElementCache` can reuse a bake during a pan and a small zoom.

A chain whose filters all declare `cropSafe` bakes only the part of the element
that the view needs. The crop is cut on the texel grid of the world, so a pan does
not move the kernel. A backdrop chain that maps each pixel to itself is captured
at the zoom of the picture it reads, because no grid changes its result.

A fixed density buys stability for a **kernel** and pays for it in resolution. A
mask has no kernel: it is drawn once and sampled, so its resolution is not a means
to an end, it is the output. Baking one at R costs the mask's edge whatever the
screen is showing it at, for nothing in return. Bound its growth by shrinking what
the texture covers instead, as `computeMaskCoverage`
(`renderer/canvas/04_scene/bakeMasks.ts`) does.

## Filter contract

`FilterSceneInfo.dpiScale` is the number of **texels of the source texture per
world unit**. A handler scales every spatial parameter (blur radius, kernel size)
by it. The value differs between a live bake, an export and a backdrop pass, so a
parameter that is not scaled changes its look at a density step and in the export.
`DpiInvariance.visual.test.ts` in `renderer/filters/shared/` covers this.

The result is placed by its world bounds and `uvRect`, so the blit rescales it to
the display size.

## Persistence & collaboration

- **Write:** `PaplicoCommands.setRasterizationDpi(dpi)` →
  `YjsProvider.setRasterizationDpi(dpi)` → `yMeta.set("rasterizationDpi", dpi)`.
- **Default / cleanup:** on document set, `yMeta` gets `rasterizationDpi ?? 72`;
  `delete("rasterizationDpi")` is handled so a document swap doesn't leak a stale
  value.
- **Undo:** NOT tracked by `UndoManager` (same as other meta settings — changing
  the raster DPI is not an undoable edit).
- **Read:** `extractDocumentFromYDoc` reads `yMeta.get("rasterizationDpi")` and
  falls back to 72 unless it's a finite, positive number.
- **File io:** persisted through `io/papf/`. Migration
  `pkgs/migrations/src/migrations/20260705_mig_rasterization_dpi.ts` backfills 72 for documents
  saved before the field existed (meta-schema minor bump; the field is optional
  so serialization is otherwise automatic).

## Gotchas / open edges

- **A custom element gets R as `rasterScale`.** Its definition chooses the size of
  its picture. The 3D scenes of `@paplico/ext-scene3d` clamp the scale to
  [0.25, 4] and a side to 2048 px, since a full 3D scene is a different memory
  tradeoff from a filter bake. Zoom never re-renders scenes; changing the
  document DPI does. The editor view of a scene is drawn at screen density.
- **Any new code that samples a filtered or rasterized intermediary** must not
  size it with the raw viewport zoom. The grid would change on every zoom frame,
  no cache entry would survive, and the texture would have no upper bound:
  `bounds × zoom` grows until it hits the device dimension limit, which is 8192 or
  16384 — 268 MB to 2 GB for a single texture. Use R, or `interactiveBakeDensity`
  when the result has to look sharp on screen.
- The GPU max texture dimension can clamp the density below the requested value
  for very large elements; treat `sceneInfo.dpiScale` (the actual texels per
  world unit) as authoritative, not `rasterizationDpi / 72`. A filter chain that
  was clamped this way is not kept (`matchesDensity`).
