---
name: paplico-review
description: Multi-perspective code review process for Paplico PRs and large diffs — architecture bloat/branching, coverage gaps across element/container walks, duplication (DRY/SSoT), cross-tool operation consistency, and security (scripting, collaboration, files, desktop, server, outbound data). Trigger when asked to review a PR, a branch, or a large diff in this repository.
---

# Paplico PR Review

## Prerequisites

Read `.claude/skills/paplico-core-dev/SKILL.md` first — it is the architecture
knowledge base (module diagram, Change Impact Guide, the two Yjs enumerations,
`neverReached` walks, geometry-vs-blit dichotomy, renderer gotchas). This skill
does not duplicate it. Load the relevant `paplico-core-dev/references/*.md`
when a perspective touches that area (e.g. `rendering-pipeline.md` for
renderer changes, `collaboration.md` for Yjs changes, `tools.md` for tool
changes).

## Process

1. **Fetch the diff exactly once**: `gh pr diff <N> > <scratchpad>/pr<N>.diff`
   (or `git diff <base>...<head>` for a local branch). All later work reads
   this file. Never re-fetch the diff or re-read the same code "to be sure" —
   summarize what is already known instead.
2. **Launch one review agent per perspective, in parallel, in a single
   message.** Each agent prompt must contain everything already known so the
   agent starts reviewing, not re-investigating: the diff file path, the PR
   summary/body, the PR's own acknowledged-limitations list, and the warning
   that the working tree may contain stacked follow-up changes (GitButler
   stacks) — findings must be limited to changes present in the diff.
3. **Restrict each agent to its single perspective** and require the output
   format below. Also require each agent to list what it checked and found
   fine — absence of findings must be distinguishable from absence of
   checking.
4. **Personally verify every high-severity finding** by reading the cited
   code before reporting it. Agent reports are file:line-cited claims, not
   verified facts.
5. **Merge**: dedupe cross-agent findings (the same root cause is often found
   by several agents), separate PR-acknowledged limitations from real gaps,
   and lead the report with the conclusion.

Perspectives 1–4 below are the default set. Perspective 5 joins them when
its trigger in that section matches the diff. Add or swap perspectives
when the PR's nature calls for it (e.g. a perf-focused perspective for a
rendering PR, a migration-safety perspective for a schema/format PR).

## Perspective 1 — Architecture (bloat / branching)

Look for:

- More added code than the problem needs. Name the root cause, then the
  smallest change that removes it, and compare its size with the non-test
  lines the diff adds. For each remaining part of the diff, ask what breaks
  without it. A part that nothing depends on once the root cause is fixed is
  a finding: guards against a state that can no longer occur, the same check
  repeated at every reader instead of once at the writer, rewrites unrelated
  to the problem. When the smaller change is cheap to try, apply it in a
  scratch copy and run the PR's own tests against it. Report the line counts
  of both and any behaviour the smaller change gives up.
- New machinery that an existing mechanism already covers. Before accepting
  any new pipeline, cache, dispatch path, or overlay plumbing, name the
  existing counterpart (the blit family, the cache classes in
  `renderer/canvas/01_caches`, the `encode*` / `bake*` functions in
  `renderer/canvas/04_scene`, `renderer/ui` builders/lowering)
  and ask what the existing one cannot do. "It cannot" must be traceable to a
  concrete limitation, not convenience.
- Reducible branching: scattered per-type special cases that belong in an
  existing dispatch (`isContainer` / `getContainerChildIds` /
  `drawElement` dispatch), repeated identical conditions, nesting that
  early returns would flatten.
- Code in the wrong place. Check every file that the diff adds or moves under
  `pkgs/core/src/`, and every import between its directories, against
  `pkgs/core/architecture-guideline.md`.
- Over-abstraction: unused options/parameters, exports nothing imports
  (`yarn lint:unused` catches most), identity type intersections
  (`X & { field }` where `field` is already required on `X` — delete the
  type; schema.ts types must not be redefined).
- Hot-path waste: per-input-event reconstruction of state the render side
  already caches (fingerprint caches exist for a reason — an uncached
  parallel resolution on the input path is a finding), and functions with
  hidden side effects that re-run expensive rebuilds per call.

Require the agent to also list large additions it judged **valid** with a
one-line reason each — a large but cohesive module is not bloat, and the
report must not cry wolf.

## Perspective 2 — Coverage gaps

Method: **enumerate first, then diff-match.** From the kind of change the PR
makes, pick the matching "Adding a ..." section in paplico-core-dev's Change
Impact Guide, enumerate every site in the codebase that special-cases the
changed kind, then check each site against the diff. Generic search handles:
`isContainer`, `getContainerChildIds`, `childIds`, `type === "<kind>"`, the
`neverReached` walks.

Sites that leak for **any** new element/container kind (verified leak points,
not tied to one feature):

- **Copy/duplicate/paste child collection** — `PaplicoCommands.
collectElementsByIds` / `collectGroupChildren` / `getTopLevelElements` /
  `pasteElements`. A container kind missing here shares children between the
  original and the copy (the clone id-remap passes through IDs outside the
  set) — a silent data-corruption class of bug.
- **`Paplico.applyElementResize`** — a per-type branch chain; an unhandled
  type is a silent no-op on selection-handle resize.
- **LayerPanel DND resolution** — making a container expandable in the panel
  without adding it to drop resolution makes child drags a silent no-op.
- **Per-tool child expansion** — tools that recurse into containers
  (e.g. `EraserTool`'s group expansion) each have their own walk.
- **The two Yjs enumerations** — `objectToStoredFields` (create) +
  `updateElement` field lists (mutate); a field in only one saves once and
  never updates again. `yjsFieldCoverage.test.ts` guards this.
- **SpatialIndex** — bounds + hit test; without them the element renders but
  is unselectable. Also check bounds against what the feature actually
  paints, not its nominal box (extrapolation/expansion can escape the AABB).
- **Per-element render properties** — the geometry-draw vs texture-blit
  dichotomy (see core-dev): a property wired only into the geometry pipeline
  silently does nothing for blit-drawn elements.

Cross-cutting rules:

- **Twin logic**: when the diff fixes or migrates one copy of logic that
  exists in more than one place, grep for the other copies — a data-model
  change applied to one twin and not the other is a high-severity finding
  (known example: the deform logic in `MeshDeformTool` has a twin in
  `PaplicoCommands.computePerspectiveWarpUpdates`).
- **Removed schema fields**: fields deleted from schema.ts still compile at
  stale write sites hidden behind `as Partial<...>` casts — grep every
  removed field name across the repo.
- **Limitations cross-check**: compare found gaps against the PR body's
  acknowledged-limitations list. Acknowledged ones go in a separate "known
  limitations" section; a real limitation missing from that list is itself a
  (low) finding.

## Perspective 3 — Duplication (DRY/SSoT)

Priority order matters:

1. **Duplication newly created by the PR** (the same algorithm written twice
   within the diff, or copied from an existing module into a new one) —
   highest priority, must be fixed in the PR.
2. **The Nth copy of an existing convention** (cache-class skeletons, shader
   uniform blocks, command shells that mirror an existing command) — report
   as low with "extract in a separate PR (all N at once)".

What to check:

- **Shared basis modules**: when the PR adds code to a domain that already
  has a shared utility module, verify the new code imports its primitives
  instead of re-deriving them locally. A shared constant placed in the
  common module while the algorithm around it is copied into each caller is
  the classic tell.
- **Tool-layer interaction logic**: drag math, modifier-key behaviors, and
  overlay UI-data building tend to get copied between tools with only the
  coordinate space differing. The fix shape: extract a pure function into
  the domain's utility module, keep the coordinate transform at each call
  site. A comment saying "mirrors <other tool>" is a confession, not
  documentation.
- **Command/provider shells**: compare new create/release/update commands
  against the existing commands of the same shape before accepting a
  near-identical copy; heavy shared paths usually already exist one level
  down.

Require the agent to also list pairs it investigated that turned out NOT to
be duplication (name-similarity false positives), so the report is
trustworthy.

## Perspective 4 — Cross-feature operation consistency (UX)

Applies whenever the PR makes a second tool or feature operate on a data
structure another one already edits, or reimplements an interaction that
exists elsewhere. Compare per operation:

- **Gesture meanings**: double-click, Delete, Alt/Shift-drag, and their
  priority when targets overlap — the same gesture on the same structure
  must mean the same thing in both places.
- **Drag start**: grab-offset delta + movement threshold vs direct position
  assignment (teleport on first move). The engine convention is delta-based
  with a small screen-px threshold.
- **Undo granularity**: the engine convention is override-preview during the
  drag + one document commit on pointer-up. Per-frame Yjs writes during a
  drag are a finding — they split one drag into multiple undo steps via
  `captureTimeout` and spam collaboration traffic.
- **Selection model**: single vs multi/marquee — a difference must be
  justified by the data (e.g. an editor bound to a single inspectable
  object), not accidental.
- **Overlay visuals**: marker shape per object kind, hit radii, theme colors
  (`renderer/ui/theme.ts`, `primitives.ts`) — same semantic object, same
  marker.
- **Shared helpers actually shared**: a helper added generically to a common
  module but called from only one of the two features is usually a
  one-line-fix inconsistency.

Judge feature-split validity separately from behavior drift: splitting the
editing across two tools can be correct while the shared behaviors still
must match.

## Perspective 5 — Security

Launch this perspective when the diff touches any domain below. Give the
agent only the sections of the domains the diff touches.

Threat model: anything that crosses into the app from outside is untrusted.
That is a document someone else made, data another participant writes into a
room, a call from the script worker, and a request to the server. Every check
asks what that other party can make the app or the server do.

Each item states the rule first. The names after "Known sites" are where the
rule applies in the current code; apply the rule to any new site the same way.

### Scripting

Triggers: `pkgs/syrup`, `pkgs/web/src/feats/scripting/`, `automationFileSystem`.

- **A script reaches nothing the user did not hand it.** The worker holds
  only compiled code, so every reach goes through a host call. Known sites:
  handle forging in `runner/marshal.ts`; `RunnerBroker` calling a function
  the declarations in `feats/scripting/api.ts` do not expose.
- **A script touches only files the user picked in a dialog or the directory
  of the open document.** Known sites: token issuing in
  `automationFileSystem` and its Rust counterpart; path resolution that lets
  `..` or an absolute path escape that directory.

### Collaboration

Triggers: `pkgs/core/src/collaboration/`, `pkgs/partykit-collab-server`,
`pkgs/web/server.mjs`, awareness, anything that shows room data in the UI.

- **Room data never makes a participant read local files, list local
  resources, or send them back to the room.**
- **The synced document and awareness carry nothing about a participant
  beyond what they chose to show.** Known sites: account IDs, email
  addresses, OS user names inside absolute paths (a linked file's
  `sourcePath` is absolute while the document has no file), local font or ICC
  profile paths, image metadata, each transport's `setLocalStateField` calls.
- **Room data never reaches the DOM as HTML.** Known sites: participant
  names, awareness fields, element names, text elements. Treat a new
  `innerHTML` / `dangerouslySetInnerHTML` as a finding unless its input is
  app-owned.
- **The server decides permissions; it never trusts what a client says about
  itself.** Known sites: `readonly` is a value each client sets in its own
  awareness, so the server must reject writes from a read-only participant
  on its own; room tokens in `pkgs/partykit-collab-server/src/roomToken.ts`.
- **With E2EE, the server never receives plaintext or keys.** Keys also stay
  out of URL queries and logs.
- **A relay listens only where it has to.** Known site: the interface
  `pkgs/web/server.mjs` binds to; listening on the whole LAN lets anyone on
  the network join a room.

### Files

Triggers: document and file import (papf, papb, .ai, SVG, PSD, ICC profiles,
fonts), linked files.

- **A stored path reaches only the file the user linked.** Known sites: a
  `sourcePath` resolves absolute paths and `..` as is, and
  `read_linked_image` in `pkgs/desktop/src-tauri/src/linked_files.rs` checks
  only the extension. Trace whether a path written by another participant or
  by a crafted file gets read on the participant's machine, and whether the
  read image is then synced to the room. Also check whether a link can point
  at a URL or a network share.
- **Opening a file never contacts the network.** Known sites: SVG external
  references (`<image href>`, `<use>`, CSS `url()`).
- **Strings from a file never reach the DOM as HTML.**
- Huge arrays or deep nesting that exhaust memory or the stack fall under
  the severity rule below.

### Desktop

Triggers: `pkgs/desktop/src-tauri/`, capabilities, URL opening, deep links.

- **A capability or a `#[tauri::command]` states the paths it allows.**
  Known site: `fs:allow-read-file` and `fs:allow-write-file` in
  `pkgs/desktop/src-tauri/capabilities/default.json` have no path scope, so
  one XSS in the webview reads and writes any file.
- **A URL from a document, a room or a deep link never opens `file://` or a
  custom scheme, and a deep link triggers nothing without user
  confirmation.** Known site: `openExternalUrl` hands the URL to the OS
  opener.

### Server

Triggers: `pkgs/web/src/app/api/`, `pkgs/web/src/proxy.ts`, auth,
`pkgs/web/supabase/migrations/`.

- **A route that takes an ID checks that the caller owns it.** Known sites:
  `rooms/[roomId]`, `user/[uuid]/avatar`, `auth/delete-account`.
- **A new table enables RLS and has policies.**
- **An auth flow never lets the caller choose an external redirect target.**
  Known site: `auth/oauth`.

### Information leaving the app

Triggers: Sentry, logging, CSP, `pkgs/web/src/app/api/dev/`.

- **Sentry events and logs carry no absolute paths and no document
  content.**
- **Dev-only APIs answer only in development.** Known site:
  `saveDevRecord` returns null outside development, so its routes answer 404.
- **A wider CSP `connect-src` states its reason.**

### Severity

- A path that reads, writes or sends a participant's data without their
  action is high.
- A crash or freeze on a participant's machine caused by collaboration
  performance or by a huge file is low and accepted by default; do not
  require a fix in the PR.
- One party's input that stops the server is medium, because it affects
  every room.

## Output format

Every agent, and the final report, must:

- Lead with the conclusion (one paragraph: overall verdict + finding counts).
- Findings ordered by severity (high/medium/low) with repo-relative
  `file:line`, the evidence (quoted code or cited symbol), and the concrete
  user-visible consequence.
- Use verification vocabulary precisely: 「確認した」 only for code actually
  read / commands actually run; behavioral consequences not reproduced are
  「〜と予想する（未検証）」.
- Separate sections: PR-acknowledged known limitations; areas checked and
  found fine; things unverifiable in this environment (on-device feel,
  visual results — per project rules, browser verification is the user's).
