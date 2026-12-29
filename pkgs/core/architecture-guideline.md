# Where code goes in core

This document decides what each directory of `pkgs/core/src/` holds.

## How to decide

Place code by whose knowledge it is.
Apply these rules from the top, and take the first one that fits.

1. If one area uses the code, it goes into that area.
2. If two or more areas use it, it goes into the area that owns the knowledge.
   - Example: editing, drawing and exports all read the width of a stroke. The brush owns that knowledge, so the code goes into `brush/`.
3. If it knows nothing about Paplico, it goes into `utils/`.

These are not reasons for a place:

- It does not use the GPU. A calculation that only drawing needs goes into `renderer/`, with or without the GPU.
- It is a pure function.
- The import checks accept it there.
- Another area may need it one day. Move it when that happens.

Existing code that breaks these rules does not allow new code to break them.

## Directories

### The root of `src/`

- Holds: `Paplico*.ts`, `schema.ts`, `errors.ts`, `index.ts`, `dev-hmr.ts`
- Does not hold: anything else

`schema.ts` holds the types of the saved document, and checks that need nothing but those types.
A type that only appears during a calculation goes into the area that uses it.

### `utils/`

Parts that can be explained without Paplico.

- Holds: math, strings, events, key input, calculations on points, segments and matrices
- Does not hold:
  - Code that knows what an element, a layer or an appearance means. It goes into `document/`.
  - Readers of external formats. They go into `io/`.
  - WebGPU helpers. They go into `renderer/`.
  - Code that a single area uses. It goes into that area.

Inside `utils/`:

| Place       | Holds                                                                                                                                                    | Does not hold                                                  |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Root        | Strings, numbers, events, key input                                                                                                                      | Geometry                                                       |
| `geometry/` | Calculations on points, segments, path geometry, matrices and boxes. Its subdirectories are layers, and each one imports only from itself or a lower one | Functions that read the `filters` or the parents of an element |

### `document/`

The meaning of the document itself.
This is the knowledge on which editing, hit tests, exports and drawing must agree.

- Holds:
  - The order of layers, locks, and the resolution of appearance references
  - The final shape and bounds of an element
  - Indexes that find elements
  - Functions that create default values
- Does not hold:
  - Shapes that only drawing uses. The outline of a solid, a mesh, or the source shape of a texture goes into `renderer/`.
  - Shapes that only an export uses. They go into `io/`.
  - Steps that change the document. They go into `PaplicoCommands.ts` or `collaboration/`.
  - Caches of the renderer, and state that exists only while drawing

When in doubt, ask whether the code would still be needed without drawing.
If not, it does not belong in `document/`.

Inside `document/`:

| Place              | Holds                                                                                                                                 | Does not hold                            |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Root               | The structure of the document: layers, locks, appearance references, indexes, units, default values                                   | Calculation of the shape of an element   |
| `elementGeometry/` | The final shape and bounds of an element: geometry filters, strokes, compound paths, groups, and what a filter must answer about them | A step on the way to a mesh or a texture |

### `brush/`

The definition of brushes, and the rules that turn input into width and opacity.

- Holds: reading brush settings, presets, pressure and tilt curves, the width and opacity at a point
- Does not hold: packing of stamps, shaders and pipelines. They go into `renderer/canvas/02_primitives/brush/`.

### `color/`

Color values and conversion between color spaces.

- Holds: transfer functions, interpolation of colors, ICC profiles, the CMYK approximation, the soft proof table
- Does not hold: code that collects or replaces the colors of elements. It goes into `document/`.

### `typography/`

Turning a string into placed glyphs.

- Holds: font management, line breaking, vertical writing, glyph layout, caret positions
- Does not hold:
  - Drawing glyphs on screen. It goes into `renderer/`.
  - Editing gestures. They go into `tools/`.
  - Listing the fonts of the device. It goes into `infra/`.

Inside `typography/`:

| Place    | Holds                                                                                             | Does not hold                                    |
| -------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Root     | Layout of a text: line breaking, vertical writing, text on a path or in a region, caret positions | Reading of font files                            |
| `fonts/` | Loading of fonts, and what is read from a font file: glyphs, colors, axes, supported scripts      | Decisions that depend on the text around a glyph |

### `scene3d/`

Rendering a 3D reference scene into an image.
Only this directory and `stubs/` may use three.js.

- Holds: building the scene, poses, line art, perspective guides
- Does not hold: extruding and revolving 2D elements. Those are filters, so they go into `renderer/`.

Inside `scene3d/`:

| Place          | Holds                                                               | Does not hold                                        |
| -------------- | ------------------------------------------------------------------- | ---------------------------------------------------- |
| Root           | The service that renders a scene, and its types                     | How a kind of object is built                        |
| `lineart/`     | The passes that turn a rendered scene into lines                    | Materials of objects                                 |
| `perspective/` | Camera projection and vanishing points                              | three.js. The tools load this without the 3D runtime |
| `runtime/`     | three.js objects of the scene nodes, and the meshes that they share | Types of the saved scene. They go into `schema.ts`   |
| `vrm/`         | Human figures: loading, poses, inverse kinematics                   | Drag gestures on a joint. They go into `tools/`      |

### `renderer/`

Drawing to the screen and into exported images.

- Holds: GPU resources, planning and recording of a render, render caches, filter implementations, the pictures of the UI drawn over the canvas
- Does not hold:
  - Changes to the document
  - Pointer and keyboard input
  - Assembly of file formats

Inside `renderer/`:

| Place         | Holds                                                                    | Does not hold                                     |
| ------------- | ------------------------------------------------------------------------ | ------------------------------------------------- |
| Root          | The device and the canvases, the course of a frame, rendering of exports | How a single thing is drawn                       |
| `canvas/`     | Drawing the document, in one of the six layers                           | Files at its root, knowledge of `filters/`        |
| `filters/`    | Filter definitions, and the interface for writing filters                | Engine code that no filter uses                   |
| `geometry/`   | Meshes, and the shapes that become meshes                                | Code that creates GPU resources                   |
| `generators/` | Creation of gradient textures and buffers                                | How an element is drawn                           |
| `shaders/`    | Shaders used in two or more places                                       | A shader with one user. It goes next to that user |
| `ui/`         | Pictures of selection frames and handles, and their colors               | Drag calculations                                 |

### `io/`

Conversion between external formats and the document.

- Holds: reading and writing papf, the interface through which the app hands in the migrations of old documents, image and SVG export, SVG import, the shape of clipboard data
- Does not hold:
  - Choosing, opening and saving files. The app does that.
  - Access to the clipboard of the OS. It goes into `infra/`.
  - Migrations of old documents. They go into `pkgs/migrations`, which depends on core. Only tests of core import it.

Inside `io/`:

| Place         | Holds                                                                                    | Does not hold                                     |
| ------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------- |
| Root          | SVG import, the shape of clipboard data, the schema version, former names in storage, helpers for binary data                         | Anything that only one format needs               |
| `export/`     | One exporter per image format, with the encoders and the metadata that it needs          | Rendering of the pixels. It goes into `renderer/` |
| `papf/`       | Reading and writing of papf files and their container                                    | Conversion of old formats                         |

### `collaboration/`

Syncing the document, and the units in which a change is undone.

- Holds: the mapping to Yjs, transports, joining a room, undo groups
- Does not hold:
  - Editing steps. They go into `PaplicoCommands.ts`.
  - Code that reads environment variables of the app

### `tools/`

Turning pointer and key input into edits.

- Holds: the tools, drag calculations, snapping, tool settings
- Does not hold:
  - Geometry that is the same without the gesture. It goes into `document/` or `utils/geometry/`.
  - Building the pictures of overlays. It goes into `renderer/ui/`.
  - Receiving DOM events. It goes into `ui/`.

Inside `tools/`:

| Place         | Holds                                                                                           | Does not hold                                                 |
| ------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| Root          | One class per tool, the interface that they share, helpers for gestures                         | The calculation of a single tool, once it needs several files |
| `bucketFill/` | The calculation of the bucket fill: flood fill, leak detection, the path around the filled area | Pointer handling. It goes into `BucketFillTool.ts`            |

### `customElement/`

Elements that the host defines.

- Holds: `defineCustomElement`, `defineTool`, the registry of the definitions, and the `@paplico/core/custom-element` entry
- Does not hold:
  - The interface that gives the picture of an element. The renderer asks for the picture, so it goes into `renderer/`.
  - The definition of a single element. It goes into the package of the extension. `samples/` holds the elements that show how to use the API, and only the `@paplico/core/custom-element/samples` entry exports them.

### `editSessions/`

Edits with a start and an end, which keep temporary document state in between.

- Holds: pattern editing, mask editing
- Does not hold: an edit that a single action completes. It goes into `PaplicoCommands.ts`.

### `ui/`

Receiving DOM events and handing them to the tools.

- Holds: handling of pointer, keyboard, wheel and drop events
- Does not hold:
  - Pictures drawn over the canvas. They go into `renderer/ui/`.
  - What a gesture means. It goes into `tools/`.
  - React components. They go into the app.

### `timelapse/`

Recording, replaying and exporting the making of a drawing.

- Holds: thinning of the record, playback order, assembly of the video
- Does not hold: how the record is stored in papf. It goes into `io/papf/`.

### `infra/`

Code that differs by runtime environment.

- Holds: the clipboard, the fonts of the device, workarounds for browser bugs
- Does not hold: code that is the same in every environment

Only this directory may detect the environment.

### `assets/`, `stubs/`, `testUtils/`

- `assets/` holds the images that ship with the engine. It holds no logic.
- `stubs/` holds files that replace an external package at build time.
- `testUtils/` holds helpers that two or more tests use. Product code never imports it.

Inside `testUtils/`:

| Place       | Holds                                                    | Does not hold                                                |
| ----------- | -------------------------------------------------------- | ------------------------------------------------------------ |
| Root        | Helpers and mocks                                        | A helper that a single test uses. It goes into that test     |
| `assets/`   | Fonts and ICC profiles that tests load                   | Images that ship with the engine. They go into `src/assets/` |
| `fixtures/` | Saved documents, paths and strokes that reproduce a case | Code                                                         |

## Import direction

A file may import from its own directory and from the places on the right.
Every place may import `schema.ts` and `errors.ts`.
This table does not apply to tests.

| Place               | May import                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------- |
| `utils/`            | Nothing                                                                                     |
| `color/`, `assets/` | `utils/`                                                                                    |
| `brush/`            | `utils/`, `color/`, `assets/`                                                               |
| `document/`         | Everything above                                                                            |
| `typography/`       | Everything above                                                                            |
| `infra/`            | `utils/`, types of `typography/`                                                            |
| `scene3d/`          | `utils/`, `color/`, `document/`                                                             |
| `renderer/`         | Everything above, but only types of `scene3d/`                                              |
| `io/`               | `utils/`, `color/`, `brush/`, `document/`, `typography/`, `renderer/`                       |
| `collaboration/`    | `utils/`, `color/`, `brush/`, `document/`, `io/`                                            |
| `timelapse/`        | `utils/`, `document/`, `renderer/`, `io/`, `collaboration/`                                 |
| `tools/`            | `utils/`, `color/`, `brush/`, `document/`, `typography/`, `renderer/`, `scene3d/`, `infra/` |
| `customElement/`    | `utils/`, `document/`, `renderer/`, `tools/`                                                |
| `editSessions/`     | `utils/`, `document/`, `renderer/ui/`, `renderer/types.ts`, `collaboration/`                |
| `ui/`               | `utils/`, `document/`, `renderer/ui/`, `io/`, `tools/`, `infra/`                            |
| `Paplico*.ts`       | Everything but `testUtils/`                                                                 |

Only `renderer/` may import from inside `renderer/canvas/`.
When another place needs a calculation from there, move it to the area that owns the knowledge.

When a lower area needs an answer from a higher one, the lower area declares a type and the higher area implements it.
`FilterCapabilityLookup` in `document/` works this way.

## New directories

Add a directory under `src/` only when all of these are true:

- No existing area owns the knowledge.
- One sentence each can say what it holds and what it does not hold.
- It fits into the import table without a cycle.

A subdirectory of an area needs the same first two conditions.
Several files that serve one thing are the usual reason for one.

Add the section, or the row for a subdirectory, to this document at the same time.

## Examples

| Code                                               | Place                       | Reason                                                      |
| -------------------------------------------------- | --------------------------- | ----------------------------------------------------------- |
| The outline of a 3D solid                          | `renderer/geometry/`        | It is a step on the way to a mesh, and only drawing uses it |
| The combined shape of a compound path              | `document/elementGeometry/` | Drawing and hit tests must get the same shape               |
| The intersection of two segments                   | `utils/geometry/query/`     | The segments alone decide it                                |
| A function that returns the top fill of an element | `document/`                 | It knows what an appearance means                           |
| The area that the eraser touches                   | `tools/`                    | Only the eraser uses it                                     |
| The color of a handle                              | `renderer/ui/`              | It is a rule for the pictures drawn over the canvas         |
