# Extrude3D appearance

The 3D-extrusion appearance of a 2D element (Path / Compound path / Group / Text /
Image / Blend): a filter that puts the element's outline on screen as a lit,
extruded solid in place of its flat fill/stroke, via a self-built WebGPU mesh
pipeline. `revolve3d` is the same machinery with another mesh.

## Definition & core

`extrude3DFilter` only describes the solid. It has no `setup` and owns no GPU
resources. `solid3DParams.ts` (`renderer/filters/shared/`) supplies
what extrude and revolve share:

- It is in `SOLID_MESH_BUILDERS`: the solid replaces the flat 2D look.
- `getReads()` returns `backdrop: true` for glass.
- `getExpansionWorldMargin()` is an upper bound on how far the solid can escape the
  flat outline. Viewport culling uses it, so a bound that is too small makes a
  solid vanish at the edge of the view.

The drawing lives in `renderer/canvas/`, which never imports from `filters/`:

- `04_scene/planSolid3D.ts` — which solids an element becomes, their projection,
  and the flat look of each surface. It builds or reuses the meshes and records no
  commands. `SOLID_MESH_BUILDERS` (`renderer/geometry/solidMesh.ts`) supplies the
  mesh of each processor.
- `04_scene/bakeSolid3D.ts` — bakes the solids, and composes glass with what lies
  beneath it. `encodeSolidNode.ts` records them into the scene.
- `02_primitives/bakeSolidMesh.ts` — builds a mesh and renders it with
  `MeshLitPass`.
- `02_primitives/glass.ts` — warps the backdrop under glass, cuts the glass out of
  a copy of the target, and draws the underlays.

The element's own flat fill/stroke render is suppressed by the
**processor-agnostic `isElementRenderReplaced(element, filterLookup)`**
(`document/elementGeometry/filterCapabilities.ts`). Appearance resolution and
`drawBlend` ask it, and it is true when some enabled appearance renders the element
in place of its flat look. Never gate this on a processor name.

### Opaque path — `encodeOpaqueSolids`

- `planElementFilters` (`04_scene/bakeFilters.ts`) puts the filter into a `solids`
  run. The raster filters of the element form a `filter-chain` run after it.
- `planSolids` builds or reuses the meshes. `bakeSolid` renders one or reuses its
  bake, right after the flat look of its surface was drawn. A **blend** yields one solid per blend instance, each with its own params.
- `createSolidLayers` returns one `BackdropEffectLayer` per solid. Its surface
  carries the projected bounds, the `uvRect`, and a `quad` when the element has a
  transform. The scene pass blits it there, not at the element's flat bounds.
- The filter chain runs over a copy of the last solid's picture
  (`bakeFilteredSolid`), because the bake itself belongs to the cache.

### Glass path — `encodeGlassSolids`

Glass extrudes (ior>1 / aberration / blur — `extrudeNeedsBackdrop`) need the picture
at the element's z-order, so `planScene` marks the node `BackdropBreak` and
`encodeBackdropNode` draws it:

- `prepareBackdropReads` plans every visible glass solid before the scene pass and
  announces its request to `BackdropSnapshot`, so that one capture serves many.
- When the scene reaches the node, the open pass ends. The solids are baked, the
  backdrop is acquired, and the refraction is composed. Then the pass is reopened.
  The bake needs that break as well: a depth-tested mesh pass cannot nest inside
  another render pass.
- Without anything else in the way, the solid is drawn straight onto the target
  (`composeGlassOntoTarget`). Masks, filters after the glass, and surfaces around
  the node need a layer of its own (`openGlassLayer` / `closeGlassLayer`).
- With several glass solids in one layer, the layer works on a copy of the target,
  so that a later solid refracts the earlier ones.
- A drop shadow directly after the glass goes *beneath* it. `bakeSolidUnderlays`
  builds it from the coverage of the solid through `postProcessUnderlay`, since the
  colors of glass contain the backdrop. The filters after that run on the composed
  picture.
- In a mask there is no picture beneath, so the lit surface is drawn without
  refraction.

### Mesh, GPU pass, cache

- `buildSolidOutline` (`renderer/geometry/solidOutline.ts`) exhaustively switches over the element type (a `neverReached`
  default forces a decision when a new element type is added; mesh, scene3d and
  repeat return null). A stroke is swept into the outline, so an open stroked path
  extrudes its painted region. A group extrudes the world-space union of every
  descendant's outline.
- Albedo: a path with only a solid fill uses the plain color. Otherwise the flat
  look is drawn into a texture first (`SolidAlbedoBake`) — for a group by drawing
  its children without the 3D filter.
- A text without a loaded outline adds nothing yet. Its id comes back in
  `pendingTextIds`.
- Mesh: `renderer/geometry/extrudeMesh.ts` (pure CPU — flatten →
  polygon-clipping union → earcut caps → side walls/bevels; positions rebased
  to the outline center for fp32 depth precision; per-face surface `uv2` for
  material patterns).
- GPU pass: `MeshLitPass` (`renderer/canvas/00_gpu/MeshLitPass.ts`) — generic
  `Material3D` lit mesh via `meshLit.wgsl.ts`. Depth pre-pass (front-most only) +
  color pass, MSAA-resolved internally (the rest of the renderer antialiases
  analytically; a raster 3D silhouette has no such coverage, so without MSAA the
  background shows through seams/edges).
- Cache: `AppearanceCache` in `DocumentCaches`, one entry per solid, with two
  keys. `buildExtrudeMeshKey` covers the outline, the params that shape the mesh
  (depth, bevel) and the flattening tolerance. Rotation, lighting, material and the
  element transform stay out, so rotating, moving or relighting reuses the mesh.
  `buildExtrudeBakeKey` covers rotation, perspective, material, the raster scale,
  the paint and the pattern revision. The element transform is applied when the bake is blitted, so a
  move does not render the solid again.
