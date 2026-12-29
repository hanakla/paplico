# Data Model Reference

All types defined in `core/schema.ts`.

## Why normalized (flat objects + ID references)

`Document.objects` is `Record<id, AnyArtObject>` — a flat map. Layers reference elements by `Layer.elementIds: string[]`. Groups reference children by `Group.childIds: string[]`.

This is normalized for two reasons:

1. **Yjs CRDT merging** — Each element is an independent Y.Map. Concurrent edits to different elements never conflict regardless of their position in the layer/group hierarchy. A nested tree structure would require Yjs to merge at every tree level, which is fragile and slow.

2. **O(1) element lookup** — Any code can access any element by ID without traversing the tree. The renderer, tools, and spatial index all benefit from this.

The tradeoff is that "move element to different layer/group" requires updating both the source and target ID arrays atomically. YjsProvider handles this in a single Yjs transaction.

## ArtObject base

Every element extends `ArtObject`:
- `id`, `opacity`, `blendMode`, `visible`, `locked` — standard properties
- `transform: ElementTransform` — position, scale, rotation relative to element origin
- `filters: Appearance<T>[]` — unified styling (see Appearance system below)

## Element types (AnyArtObject union)

- **Path** — Bezier segments + width. Stroke and/or fill via Appearances
- **Group** — `childIds: string[]` referencing other elements. Optional `clipPathId` for clipping mask. Optional `isolated` keeps the children's blend modes from what is under the group
- **ImageObject** — `resourceUid` referencing `Document.resources[uid]`, position + dimensions in world space
- **CompoundPath** — `sources: CompoundPathSource[]` with per-source `BooleanOperation`. Non-destructive boolean ops applied sequentially
- **TextElement** — Rich text content with `TextContent` / `TextStyle` / `TextLayout`. Optional `axisBinding` for text-on-path
- **MeshArtObject** (`type: "mesh"`) — Warp/deformation mesh: `vertices` + `faces` over a `width`×`height` region (edited by MeshDeformTool)
- **BlendObject** (`type: "blend"`) — Illustrator-style blend between `objectIds`, optionally distributed along a `spineSourceId` with `spacing` and `tiltToSpine`
- **CustomElement** (`type: "custom"`) — A rect whose picture comes from a definition that the host registers (see "Custom elements" below)

When adding a new element type: extend `ArtObject`, add to `AnyArtObject`, handle in renderer dispatch, spatial index bounds, and serialization.

## Appearance system (why fill/stroke/filter are unified)

`ArtObject.filters[]` contains `Appearance<T>` entries that control all visual output:

- **FillAppearance** — Fill color (`FillColor` = SolidColor | LinearGradient | RadialGradient | FreeGradient)
- **StrokeAppearance** — Stroke color + `BrushSettings` + width
- **ContentAppearance** — Marker for where element content renders (text body, group children)
- **BlurFilter, DropShadowFilter, FrostGlassFilter** — Post-processing (texture-based)
- **ZigzagFilter** — Pre-processing (geometry modifier)

Array order = draw order. This is the reason fill, stroke, and effects are in the same array: the user can put a drop shadow between two fills, or a blur before a stroke. Separate `fill`/`stroke`/`filters` properties would make this ordering impossible.

`Appearance.subFilters` scopes effects to a single appearance (e.g., blur only the second fill, not the whole element).

## Path geometry (CubicBezierSegment / PathSegment)

Why cp1/cp2 are relative offsets: Moving an anchor automatically moves its handles. If they were absolute, every anchor move would require updating both handles — easy to forget. Use `resolveSegment()` from `utils/geometry/primitives/segment.ts` to get absolute coordinates.

- `start` exists only on segment[0] of each subpath. All others use previous segment's `end`
- `isMoved: true` starts a new subpath (SVG moveTo equivalent)
- `isClosed: true` closes the current subpath (SVG Z equivalent)
- `PathSegment` extends `CubicBezierSegment` with `cornerRadius` for rounded corners

## Viewport

`Viewport { x, y, zoom, rotation }` — center of the viewport in world coordinates, plus scale and rotation. Used by `CanvasTargetPresenter` and `BufferArena` to compute uniform buffer values and by coordinate conversion utilities.

## Custom elements

`CustomElement` (`type: "custom"`) looks like an `ImageObject` to the 2D
pipeline: a placement rect (`x/y/width/height`) that shows a picture. The
definition registered for its `customType` makes the picture.

- `data` holds values that only the definition reads. Core never looks inside.
  They are `JsonValue`s, because each key is written as a JSON string. Declare
  their types with `type`: an `interface` is not assignable to `JsonValue`.
- `Document.customElementSharedData?: Record<string, CustomElementSharedData>` holds data that
  several elements share. An element points to it with `sharedDataId`.
- `resourceUids` names the files in `Document.resources` that the element or the
  shared data uses. The cleanup on save keeps only files that are named.
- `excludeFromExport` leaves the element out of exports.
- An element without a registered definition stays in the document and draws
  nothing.

Yjs: shared data lives under a `customElementSharedData` Y.Map, tracked by UndoManager. Each
top-level key of `data` syncs on its own, in elements and in shared data.

3D scenes are custom elements of `@paplico/ext-scene3d`. See
`references/scene3d.md`.

## DocumentResource (`Document.resources`)

`Document.resources` (`Record<string, DocumentResource>` keyed by `uid`, null-prototype) holds `EmbeddedFile` (`type: "file"`), `LinkedFile` (`type: "linked"`), and `ExternalProvidedFile` (`type: "external"`). Referenced by `resourceUid` from `ImageObject`, `BrushArtSource` (`{ kind: "file", resourceUid }`), the `resourceUids` of a `CustomElement` or a `CustomElementSharedData`, and `{ kind: "embedded", resourceUid }` `ProofProfileRef`. Binary resources (`EmbeddedFile` / `LinkedFile`) store `FILE` sections in `.papf`; `ExternalProvidedFile` stores only JSON metadata (`providerId`, `data`) resolved at render time by a host `ExternalSourceProvider`.
