---
name: paplico-releasenote
description: Rules for writing and editing package changelog entries (`pkgs/*/CHANGELOG.md`) and the desktop app release notes (`pkgs/desktop/RELEASE_NOTES.md`) in Paplico. Trigger when adding a changelog entry, writing release notes, or changing a package's public behaviour that needs a changelog line.
---

# Paplico Release Notes

Readers scan only the first few words of each entry to decide whether it concerns them. Every rule below serves that.

## Before writing

1. Read the section you are adding to: the sections of the target version listed in Sections below.
2. Pick the section from the reason for the change, then the group from Categories below. Add the entry under the group that section already has.
3. Do not invent an `[Unreleased]` section. Put the entry in the version section the user names.

## Sections

A version holds these sections in this order. Leave out a section with no entries. The section tells the reader why the change was made.

| Section                    | What goes under it                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------- |
| `### Breaking API Changes` | Every signature change, rename, removal and changed default key. A flat list without groups.      |
| `### Features`             | New capabilities, and behaviour that changes without breaking the API.                            |
| `### Fixes`                | Bugs the user saw.                                                                                |
| `### Performance`          | Speed, stalls and memory use.                                                                     |
| `### Refactoring`          | Changes to how the package is built inside that leave its behaviour and its imports as they were. |
| `### Misc`                 | Dependency bumps, files in the published package and documentation.                               |

A breaking change made for a feature, fix or refactoring is written twice. The `Breaking API Changes` entry names the API to rewrite. The entry in the section of its reason says what changed for the user.

## Structure

- Under each section but `Breaking API Changes`, group entries under a bold top-level bullet and nest the entries beneath it.
- The group heading is a category, never an operation or a condition.
  - ✗ **Alt+drag duplicate in the select tool** → ✓ **Tools**
  - ✗ **Rotated and scaled groups** → ✓ **Elements**
- A bug in drawing or compositing belongs under **Renderer**, not under the brush or filter the user was using.

## Categories (`pkgs/core`)

Use one of these group headings. Do not add one. A change that fits none goes under the nearest heading.

| Heading      | What goes under it                                                                                                                 |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| **Tools**    | Everything a tool does, including the eyedropper. Name the tool in the entry, or in a nested bullet when several entries share it. |
| **Elements** | Paths, compound paths, groups, clip groups, masks, images, gradients, mesh warp, repeat, guides.                                   |
| **Filters**  | Every filter. Name the filter in a nested bullet.                                                                                  |
| **Brushes**  | Brush engine, presets and textures.                                                                                                |
| **Text**     | Layout, writing modes, fonts.                                                                                                      |
| **Color**    | Color spaces, color adjustment, blend modes, composition modes.                                                                    |
| **Document** | The document file, artboards, layers, selection, locks, clipboard, viewport, commands, shortcuts, collaboration.                   |
| **Export**   | PNG, AVIF, PSD, SVG and timelapse.                                                                                                 |
| **Renderer** | Anything wrong or slow in what the canvas draws.                                                                                   |
| **Package**  | Entry points, utils, host configuration, dependencies.                                                                             |

Other packages have too few entries for a fixed list. Name the group after the feature.

## Desktop app release notes (`pkgs/desktop/RELEASE_NOTES.md`)

Each version section of the desktop app's release notes becomes the body of its GitHub release on the public repository. Its readers are app users (illustrators and hobbyists), so it uses its own sections and a friendlier, end-user tone instead of the terse package changelog style.

- Start every version section with the one-line emoji legend right under `## [YY.M.N] - YYYY-MM-DD`, so each GitHub Release body is self-contained:

  ```markdown
  🎉 New feature / 新機能 ￤⚡️ Update / アップデート ￤ 🛠️ Bug fix / バグ修正 ￤ 🧪 Beta / ベータ
  ```

- A version holds `### ✨ Highlights / ハイライト` and then `### 🛠️ Fixes / 不具合修正` (when there are fixes).
- Inside Highlights, lead with top-level headline features, then group smaller items under `####` subheadings such as `#### 🖌️ Tools / ツール` and `#### 💡 Improvements / 使い心地` when helpful.
- Highlights are picked and written by hand, not a list of every commit.
- Prefix each highlight with an emoji tag (`🎉` new feature, `🧪` beta feature, `⚡️` update/improvement to an existing feature, `🛠️` bug fix), followed by a bold English / Japanese title, a blank line, 1–2 concise lines in English, another blank line, and 1–2 concise lines in Japanese. Take the Japanese UI names from `pkgs/web/src/locales/ja.ts`.

  ```markdown
  - 🎉 **Layer folders / レイヤーフォルダ**

    Group layers into folders to keep your canvas tidy, and toggle visibility or lock a whole folder at once.

    増えたレイヤーをフォルダにまとめて整理できるようになりました。<br />
    フォルダごとの表示切り替えやロックにも対応しました。
  ```

- Keep the tone approachable and concrete without overhyping:
  - Avoid developer or internal jargon (e.g., use `Connect Other Devices / 他の端末とつなぐ` instead of internal names, and `共有元の端末 / つないだ端末` instead of `ホスト側 / ゲスト側`).
  - Write Japanese entries as what changed in this release (`〜できるようになりました` / `〜られるようになりました` / `〜に対応しました` / `〜を追加しました`), not static manual phrasing (`〜できます` / `〜られます`).
  - Name what each noun and verb is about. Japanese lets you drop it, and the reader cannot fill it in. What the English line names, the Japanese line names too.
    - ✗ `読み込みが終わる前に` → ✓ `スナップショット一覧の読み込みが終わる前に`
  - End a Japanese title on a noun or a complete phrase, never in the middle of a sentence.
    - ✗ `スナップショット一覧の表示が速く` → ✓ `スナップショット一覧の表示を高速化`
  - Leave out the conditions you measured or reproduced under, unless the change applies only under them.
    - ✗ `大きなファイルのスナップショット一覧が早く表示される` → ✓ `スナップショット一覧が早く表示される`
- Fixes follow the Fixes entry form below.
- The version is `YY.M.N`: the year's last two digits, the month without zero-padding (e.g. `27.1.0`, never `27.01.0` — Tauri requires valid SemVer without leading zeros), and the count of releases in that month from 0, such as `26.12.0`. It lives in the root `package.json` only.
- A release renames `## [Unreleased]` to `## [YY.M.N] - YYYY-MM-DD` and sets the same version in the root `package.json` in the same commit. A version without its section fails the release workflow.

## Entry form

- Breaking API Changes:
  - A removal starts with `Remove` and the removed API, then `Use … instead.` Split items whose replacements differ.
    - ✗ ``Remove `getFontManager` and the `googleFontsApiKey` option. Pass a `GoogleFontsLoader` instead.`` → ✓ one entry each, with `paplico.fonts` and `GoogleFontsLoader` as their replacements
  - A rename or a changed signature states the new form, with the old one in the same sentence as `instead of …`.
- Features:
  - A new capability is stated in one sentence.
  - A changed behaviour is stated as the new behaviour, with the old one in the same sentence as `instead of …`.
    - ✓ `A click picks on release instead of on press.`
- Fixes: start with `Fix` and the symptom the user saw.
  - ✓ `Fix an Alt+drag copy starting 10 units away from its original and lagging behind the pointer.`
- Performance: state the speed the user notices, such as `… no longer get slower as the document grows`, never the mechanism that made it faster.
- Refactoring: state what moved or was split, and that imports are unchanged when they are.

## One sentence, unless the second carries something new

Keep a second sentence or a nested bullet only when it says what the first cannot: an API name needed to use the feature, the condition or scope the change applies to, a new value, or a dependency bump. Do not write:

- The symptom turned inside out: `It now works on such a group.`
- The symptom said again in the past: `A half-transparent shadow color used to cast a full shadow.`
- Internal causes and mechanisms: raster chunks, buffer ownership, how a migration measures something
- Which app component uses the API: `The ActionsPanel's flip buttons use it.`
- Why the change was made

Symptoms of one operation go in one entry. Two symptoms of the same Alt+drag are one `Fix`, not two.

## Before committing

Read each sentence you wrote, in both languages, as someone who has not seen the change. Rewrite it when one of these has no answer in the entry itself:

1. Which screen or feature is it about?
2. What was loading, slow, closed or broken?
3. What does the reader lose if this word is removed? If nothing, remove it.
