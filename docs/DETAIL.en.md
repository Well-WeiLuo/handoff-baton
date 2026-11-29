# Task Handoff Baton

When the context is about to run out, the current work becomes a handoff document filed in an index, plus a continuation phrase a new session can use directly.

## What it solves

- A single conversation growing past hundreds of thousands of tokens replays its full history on every request, raising both cost and latency.
- Opening a new session means restating requirements, progress, and constraints.
- Switching models means restating all of it again.

The handoff baton freezes "where things stand, what comes next, what must not change" into a seven-section document. A new session reads it and continues without a retelling.

## How it is used

1. When context passes halfway, or the user asks for a handoff, the skill evaluates pressure.
2. The skill checks whether the project already has an archive convention (`AGENTS.md`, `CLAUDE.md`, `memory/`, `docs/AI交接.md`, `handoff/`):
   - If one exists, it reuses that format and only asks whether to archive now and start a new session.
   - If not, it asks about archiving and format together, offering the standard seven sections, a compact five-line version, or export only.
3. After confirmation it writes the document, verifies it, appends the index, and emits the continuation phrase.
4. Paste the phrase as the first message in a new session.

## The continuation phrase

Only the first non-empty line is inspected: with the marker, a handoff starts; without it, the message is ordinary conversation.

```
⟦baton⟧
```
Bare marker: continue from the open entry in `handoff/INDEX.md`, the shortest form within one model. It is used directly only when exactly one entry is open; with several, the candidates are listed and you are asked — picking the wrong task costs more than one confirmation.

```
⟦baton⟧ handoff/2026-11-29-0045-dark-audio.md
```
Short form: a specific document.

```
⟦baton⟧ read handoff/2026-11-29-0045-dark-audio.md (baton:v1), continue from step 1 under Next.
- Read only the files you actually need from Key files; do not load everything.
- Confirm with me before modifying files.
```
Long form: another model, or a host without this skill installed.

ASCII fallbacks `<<baton>>` and `[[baton]]` are equivalent, for editors that swallow unusual symbols.

## Commands

Inside DSH, slash commands avoid the marker entirely:

```
/baton              write a handoff (next turn, confirm before writing)
/baton <title>      write with a title
/baton pick         continue; resolves the index when no path is given
/baton pick handoff/2026-11-29-0045-x.md
/baton status       context usage plus an index summary
/baton list         list existing handoffs
```

`/baton` and `/baton pick` only queue an instruction; the model writes the document. `status` and `list` answer directly and cost no model call. Without a path, `/baton pick` queries the index first: one open entry is queued and named, several are listed for you to choose.

## Editing and continuing

- A preview can be produced before anything is written: `dryRun: true` on the tool, `baton write --dry-run` in the CLI.
- To keep working on the same task, `baton update <file> --json payload.json` rewrites the seven sections in place, keeps `id` and `created`, and records `updated` in the header.
- When the index and the directory disagree, `baton sync` reports it; `--fix` also registers missing files, drops entries for deleted files, and corrects titles.
- Two checks are advisory: a section still reading "（待补）", and a document over 8KB. `verify --strict` treats them as failures.

## Index maintenance

There is exactly one index per machine, default `$DSH_HOME/baton/INDEX.md`. Its location lives in `location.json` and is mirrored in the `baton:catalog` block of `AGENTS.md`. Each line is one handoff: `- [Title](path) — 进行中 · 2026-11-29T09:50 · workspace · #name`; the path may be a bare filename (next to the index), relative to the index directory, or absolute (inside a project).

- The name (optional, ≤ 24 characters) is a user-defined subtitle: `/baton 钩锁` sets it, lists show it before the title, and `/baton pick 钩锁` picks by it; duplicates or a missing name fall back to title/path handling

- States: 进行中 (open) → 已接手 (picked up) → 已关闭 (closed). "Live" means the first two, ordered by update time rather than creation time.
- The receiving session flips the line to 已接手 after reading; the task ends with 已关闭. `baton touch <file> --status ...` does either.
- `baton resolve` decides a bare marker: one target / several candidates (exit 2) / none or a dead route (exit 1).
- `baton list --open` shows live entries and flags missing files. `baton prune` handles entries closed for more than N days — it reports first, and with `--apply` only moves documents inside the catalog, leaving project files alone.
- `baton doctor` checks the catalog, the index, every route, and the AGENTS.md rule block. `baton scan` finds unregistered documents; `baton adopt` registers them.
- `baton status` reports live and closed counts, entries untouched for over 7 days, and whether closed entries are worth archiving. `/baton status` includes the same hints.

The health check is pure data work: the script computes the result, and no model call is involved.

## Drift check

The project may keep moving after a handoff is written. `baton drift <file>` checks three facts in one filesystem-and-git pass: the listed key files still exist, whether they changed after the document was written, and how many commits the repository moved.

- Read-only, tens of milliseconds, no model call; exit code 2 when something moved
- Skipped automatically when the document is younger than 12 hours, so same-day handoffs cost nothing (`--force` overrides, `--stale-hours` tunes)
- Evidence and advice only: it never rewrites the document, changes a state, or declares the document obsolete

## Reminders

With the plugin installed, the host nudges once each at 60%, at 80%, and after a compaction (once per session per tier, about 25 tokens). Detection runs inside the plugin process and uses none of the conversation budget. A nudge is advice only; whether to hand off is the user's decision.

## Limits

- Old sessions are never closed or deleted automatically.
- The document holds only what a successor must know, not the full conversation; the default ceiling is 8KB.
- Cross-model use requires a model that can read and write workspace files (Claude Code, Codex, Cursor all can).
- Archiving covers the document and the index, not a binary backup of the original session.
- Secrets are masked on write, but a human read-through is still recommended.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `registerSkill` | `true` | Register the `baton-handoff` skill |
| `registerTools` | `true` | Register `baton_check` / `baton_handoff` |
| `catalogDir` | `''` | Index location; empty means auto-detect (`BATON_ROOT`, then `$DSH_HOME/baton`) |
| `docsDir` | `''` | Where documents are written; empty means next to the index (legacy `defaultDir` still accepted) |
| `nudge` | `true` | Pressure reminders at 60% / 80% / after compaction |
| `minTokens` | `0` | Stay quiet below this usage, to suppress short-session noise; thresholds are unchanged |
| `staleDays` | `7` | Days without an update before an entry counts as stuck |
| `closedDays` | `30` | Days before a closed entry is eligible for archiving |
| `maxClosed` | `20` | Closed entries above this prompt a cleanup |
| `registerCommand` | `true` | Register the `/baton` command |
| `warnRatio` | `0.6` | Halfway warning threshold |
| `handoffRatio` | `0.8` | Handoff threshold |
