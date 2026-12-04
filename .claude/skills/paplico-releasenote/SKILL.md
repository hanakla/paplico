---
name: paplico-releasenote
description: Rules for writing and editing package changelog entries (`pkgs/*/CHANGELOG.md`) in Paplico. Trigger when adding a changelog entry, writing release notes, or changing a package's public behaviour that needs a changelog line.
---

# Paplico Release Notes

Readers scan only the first few words of each entry to decide whether it concerns them. Every rule below serves that.

## Before writing

1. Read the section you are adding to (`### Added` / `Changed` / `Removed` / `Fixed` of the target version).
2. Pick the heading from Categories below. Add the entry under the heading that section already has.
3. Do not invent an `[Unreleased]` section. Put the entry in the version section the user names.

## Structure

- Under each `### Added` / `Changed` / `Removed` / `Fixed`, group entries under a bold top-level bullet and nest the entries beneath it.
- The group heading is a category, never an operation or a condition.
  - ✗ **Alt+drag duplicate in the select tool** → ✓ **Tools**
  - ✗ **Rotated and scaled groups** → ✓ **Elements**
- A bug in drawing or compositing belongs under **Renderer**, not under the brush or filter the user was using.
- Put **Breaking API changes** first in `### Changed`.

## Categories (`pkgs/core`)

Use one of these headings. Do not add one. A change that fits none goes under the nearest heading.

| Heading | What goes under it |
| --- | --- |
| **Breaking API changes** | Every signature change, removed field and changed default key. First in `### Changed`. |
| **Tools** | Everything a tool does, including the eyedropper. Name the tool in the entry, or in a nested bullet when several entries share it. |
| **Elements** | Paths, compound paths, groups, clip groups, masks, images, gradients, mesh warp, repeat, guides. |
| **Filters** | Every filter. Name the filter in a nested bullet. |
| **Brushes** | Brush engine, presets and textures. |
| **Text** | Layout, writing modes, fonts. |
| **Color** | Color spaces, color adjustment, blend modes, composition modes. |
| **Document** | The document file, artboards, layers, selection, locks, clipboard, viewport, commands, shortcuts, collaboration. |
| **Export** | PNG, AVIF, PSD, SVG and timelapse. |
| **Renderer** | Anything wrong or slow in what the canvas draws. |
| **Package** | Entry points, utils, host configuration, dependencies. |

Other packages have too few entries for a fixed list. Name the group after the feature, and put **Breaking API changes** first.

## Entry form

- Fixed: start with `Fix` and the symptom the user saw.
  - ✓ `Fix an Alt+drag copy starting 10 units away from its original and lagging behind the pointer.`
- Changed: state the new behaviour, with the old one in the same sentence as `instead of …`.
  - ✓ `A click picks on release instead of on press.`
- Added: state what was added in one sentence.
- Removed: name what was removed, then `Use … instead.` Split items whose replacements differ.
  - ✗ `` `getFontManager` and the `googleFontsApiKey` option. Pass a `GoogleFontsLoader` instead. `` → ✓ one entry each, with `paplico.fonts` and `GoogleFontsLoader` as their replacements
- Performance changes: state the speed the user notices, such as `… no longer get slower as the document grows`, never the mechanism that made it faster.

## One sentence, unless the second carries something new

Keep a second sentence or a nested bullet only when it says what the first cannot: an API name needed to use the feature, the condition or scope the change applies to, a new value, or a dependency bump. Do not write:

- The symptom turned inside out: `It now works on such a group.`
- The symptom said again in the past: `A half-transparent shadow color used to cast a full shadow.`
- Internal causes and mechanisms: raster chunks, buffer ownership, how a migration measures something
- Which app component uses the API: `The ActionsPanel's flip buttons use it.`
- Why the change was made

Symptoms of one operation go in one entry. Two symptoms of the same Alt+drag are one `Fix`, not two.
