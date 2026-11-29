# Task Handoff Baton · dsh-handoff-baton

English | [简体中文](https://github.com/WeiLuo114514/handoff-baton/blob/main/docs/README.zh-CN.md)

Turn "one conversation that keeps growing" into "one document plus one marker".

A DeepSeek Harness plugin, a model-agnostic skill, and a zero-dependency CLI. When the context is about to run out, it turns the current work into a seven-section handoff document, files it in an index, and emits a continuation phrase a new session can act on directly.

## Why a handoff at all

A long conversation is charged on every request: 300k tokens of history are replayed each turn. In a real 30-day bill, 57% of the spend went to cached context replay, at an average of 359k tokens per request.

Opening a new session has always been cheaper. The reason it rarely happens is the retelling — requirements, progress, constraints, and what not to touch. This plugin turns that retelling into one symbol.

## What's in the box

| Piece | What it does |
| --- | --- |
| Protocol `baton:v1` | An HTML comment header plus seven sections. Plain Markdown, so any model that can read files can consume it. |
| Skill `baton-handoff` | Decides when a handoff is due, checks your existing archive convention, asks before writing, then writes, verifies, files, and emits the phrase. |
| Plugin | Two tools, one `/baton` command, one pressure nudge. |
| CLI `baton` | 15 subcommands, no dependencies, Node >= 20. Works without the plugin and without the host. |

The seven sections are: Goal / Status / Key files / Blockers / Next / Constraints / Evidence.

## Install

```sh
# DSH plugin (profile: desktop or web; restart afterwards)
dsh plugin --profile desktop add dsh-handoff-baton

# or from a local directory
dsh plugin --profile desktop add "file:/absolute/path/dsh-handoff-baton"
```

After the restart: the plugin page reads "任务交接棒" (Task Handoff Baton), the skill is `baton-handoff`, the tools are `baton_check` and `baton_handoff`, and the command is `/baton`.

## Pick up a handoff

In the new session, make this the first message:

```
⟦baton⟧ handoff/2026-11-29-0045-x.md
```

A bare `⟦baton⟧` continues from the open entry in `handoff/INDEX.md`, but only when exactly one entry is open. With several open, it lists the candidates and asks instead of guessing: picking the wrong task in a zero-context session is silent and expensive.

Only the first non-empty line counts. Anything without the marker is ordinary chat, so the skill cannot misfire. ASCII fallbacks: `<<baton>>`, `[[baton]]`.

For another model, or a host without the skill installed, use the long form:

```
⟦baton⟧ 读 handoff/2026-11-29-0045-x.md（交接棒 v1 协议），从「下一步」第 1 条继续。
- 只按「关键文件」读真正需要的文件，别全量加载
- 动文件前先跟我确认
```

## Slash commands

| Command | Effect |
| --- | --- |
| `/baton` | Write a handoff. Asks for confirmation before anything is written. |
| `/baton <title>` | Same, with a title. |
| `/baton pick [path]` | Continue from a handoff. Without a path it resolves the index first. |
| `/baton status` | Context usage plus an index summary. |
| `/baton list` | List existing handoffs. |
| `/baton help` | Usage. |

`/baton` and `/baton pick` only queue a sentence for the next turn; the model still writes the document. `status` and `list` answer immediately and cost no model call.

## Index lifecycle

`handoff/INDEX.md` holds one line per handoff:

```
- [Audio pipeline](20261129-0939-audio.md) — 进行中 · 2026-11-29T09:39
```

- States: 进行中 (open) → 已接手 (picked up) → 已关闭 (closed). "Live" means open or picked up, and ordering uses the update time, not the creation time.
- The receiving session flips a line to 已接手 after reading; the sender flips it to 已关闭 when the task ends. `baton touch <file> --status ...` does it in one command.
- `baton resolve` decides what a bare marker means: one target (exit 0), several candidates (exit 2), none (exit 1).
- `baton sync [--fix]` reconciles the directory with the index: unregistered files, entries pointing at deleted files, mismatched titles.
- `baton status` reports stuck entries (not updated for 7 days) and closed entries worth archiving. `baton prune` moves them to `handoff/archive/`; it reports by default and never deletes.

## Drift check

Before continuing from an older handoff, `baton drift` verifies three facts in one pass: the key files it lists still exist, whether they changed after the document was written, and how many commits the repository moved since. It runs only when the document is older than 12 hours, so a same-day handoff pays nothing; `--force` overrides, `--stale-hours` tunes the gate.

The check is filesystem and git only — no model call, no rewriting, no verdict. Its output is evidence plus one line of advice: re-read the files it names before trusting the document.

## CLI

```sh
node bin/baton.mjs check --tokens 300000 --window 800000
node bin/baton.mjs write --json payload.json [--dry-run] [--quiet]
node bin/baton.mjs update handoff/2026-11-29-0045-x.md --json payload.json
node bin/baton.mjs verify handoff/2026-11-29-0045-x.md [--strict]
node bin/baton.mjs code handoff/2026-11-29-0045-x.md [--long]
node bin/baton.mjs entry "⟦baton⟧ handoff/x.md"
node bin/baton.mjs archive handoff/x.md
node bin/baton.mjs list [--open]
node bin/baton.mjs status [--stale-days 7] [--closed-days 30] [--max-closed 20]
node bin/baton.mjs drift handoff/2026-11-29-0045-x.md [--force]
node bin/baton.mjs resolve [--json]
node bin/baton.mjs touch handoff/x.md [--status 进行中|已接手|已关闭]
node bin/baton.mjs sync [--fix]
node bin/baton.mjs prune [--older-than 30] [--apply]
node bin/baton.mjs new --title "标题"
node bin/baton.mjs init [--dir handoff]
```

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `registerSkill` | `true` | Register the `baton-handoff` skill |
| `registerTools` | `true` | Register `baton_check` / `baton_handoff` |
| `registerCommand` | `true` | Register `/baton` |
| `defaultDir` | `handoff` | Handoff directory, relative to the workspace |
| `nudge` | `true` | Pressure reminders |
| `minTokens` | `0` | Stay quiet below this usage; reduces noise, never changes the thresholds |
| `warnRatio` | `0.6` | Halfway warning |
| `handoffRatio` | `0.8` | Handoff threshold |
| `staleDays` | `7` | Days without an update before an entry counts as stuck |
| `closedDays` | `30` | Days before a closed entry is eligible for archiving |
| `maxClosed` | `20` | Closed entries above this prompt a cleanup |

## How reminders work

The plugin subscribes to two host events: `session/event` for token usage and the context window, and `agent/pre-step` to decide once per turn.

Detection runs in the plugin process and costs no tokens. Only when a threshold is crossed does it inject a single line (about 25 tokens), at most once per session per tier — at 60%, at 80%, and after a compaction. There is no per-turn polling and no periodic prompt.

## Portability

- Whole package: `skills/` + `bin/` + `lib/`. Copy it anywhere Node >= 20 exists.
- Skill only: copy `skills/baton/` and write documents by hand; the CLI is optional.
- Claude Code: place it at `~/.claude/skills/baton-handoff/` — the directory name must match the frontmatter `name`.
- Codex / Cursor / others: merge `SKILL.md` into `AGENTS.md` or `.cursor/rules`, and keep `references/PROTOCOL.md` beside it.

## Limits

- Triggering still depends on the model or on you typing the command.
- Without host usage data, reminders switch off entirely.
- A timestamp cannot tell "actively worked" from "abandoned", so stuck-entry wording is a question, not a verdict.
- The index is not a backup of the conversation; export the original session separately if you need it.
- Verified mainly on Windows with DSH; cross-model was verified at the document level, not as a live trigger in another client.

## License

MIT
