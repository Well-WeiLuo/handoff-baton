# 任务交接棒 · dsh-handoff-baton

[English](https://github.com/WeiLuo114514/handoff-baton/blob/main/README.md) | 简体中文

把「一条会话聊到爆」变成「一份文档 + 一个标记」。

DeepSeek Harness 插件 + 跨模型通用技能 + 零依赖 CLI。上下文即将耗尽时，将当前工作整理为七节交接文档、归档至索引，并生成新会话可直接使用的接棒口令。

## 为什么需要交接

长会话的每一次请求都要重放全部历史。一条 30 万 token 的会话，每轮都在为这 30 万 token 付费。真实账单中，30 天开销的 57% 花在缓存命中的上下文重放上，平均每请求 35.9 万 token。

新开会话一直更便宜，真正让人却步的是重新转述：需求、进度、约束、以及哪些东西不能动。本插件把这次转述压缩为一个标记。

## 组成

| 组成 | 说明 |
| --- | --- |
| 协议 `baton:v1` | 一个 HTML 注释头 + 七个章节。纯 Markdown，任何能读取文件的模型都能读取。 |
| 技能 `baton-handoff` | 判断何时交接，检查你已有的归档约定，写入前询问，随后写入、校验、归档并输出口令。 |
| 插件 | 两个工具、一个 `/baton` 指令、一个压力提醒。 |
| CLI `baton` | 15 个子命令，零依赖，Node >= 20。不安装插件、不依赖宿主也能使用。 |

七个章节为：目标 / 现状 / 关键文件 / 卡点与风险 / 下一步 / 约束 / 证据。

## 安装

```sh
# DSH 插件（profile 用 desktop 或 web，装完重启）
dsh plugin --profile desktop add dsh-handoff-baton

# 或从本地目录安装
dsh plugin --profile desktop add "file:/绝对路径/dsh-handoff-baton"
```

重启后：插件页显示「任务交接棒」，技能名为 `baton-handoff`，工具为 `baton_check` 与 `baton_handoff`，指令为 `/baton`。

## 接手一份交接

在新会话的首条消息中使用：

```
⟦baton⟧ handoff/2026-11-29-0045-x.md
```

仅发送裸标记 `⟦baton⟧` 时，将接手 `handoff/INDEX.md` 中处于进行中的那一份；但仅当恰好一条时才直接使用。多于一条时会列出候选并询问，不自行选择——在零上下文的新会话里接错任务是静默且代价高昂的。

只检查第一个非空行：没有标记即视为普通对话，技能不会误触。ASCII 备写形式为 `<<baton>>`、`[[baton]]`。

跨模型，或宿主未安装本技能时，使用长码：

```
⟦baton⟧ 读 handoff/2026-11-29-0045-x.md（交接棒 v1 协议），从「下一步」第 1 条继续。
- 只按「关键文件」读真正需要的文件，别全量加载
- 动文件前先跟我确认
```

## 斜杠指令

| 指令 | 作用 |
| --- | --- |
| `/baton` | 编写交接。落盘前会先确认。 |
| `/baton <标题>` | 同上，并指定标题。 |
| `/baton pick [路径]` | 接手。未给路径时先查询索引。 |
| `/baton status` | 查看上下文用量与索引概况。 |
| `/baton list` | 列出已有交接。 |
| `/baton help` | 用法。 |

`/baton` 与 `/baton pick` 只将一条指令排入对话，文档仍由模型撰写；`status` 与 `list` 直接回答，不产生模型调用。

## 索引生命周期

`handoff/INDEX.md` 每行记录一次交接：

```
- [音频管线](20261129-0939-audio.md) — 进行中 · 2026-11-29T09:39
```

- 状态：进行中 → 已接手 → 已关闭。「在用」包含前两者，排序使用更新时间而非创建时间。
- 接手方读取后将对应行改为「已接手」；发出方在任务结束时改为「已关闭」。`baton touch <文件> --status ...` 可一步完成。
- `baton resolve` 判断裸标记应接手哪一份：唯一目标（退出码 0）、多份候选（退出码 2）、无可用条目（退出码 1）。
- `baton sync [--fix]` 对账目录与索引：未登记文件、指向已删除文件的条目、标题不一致。
- `baton status` 报告滞留条目（超过 7 天未更新）与值得归档的已关闭条目。`baton prune` 将其移入 `handoff/archive/`，默认只报告，不删除。

## 漂移检查

接手一份旧交接之前，`baton drift` 用一趟文件系统与 git 核对三件事：文档列出的关键文件是否还在、写完后是否被改动、仓库又走了多少个提交。默认只在文档写于 12 小时以前时才检查，当天的交接零开销；`--force` 可强制，`--stale-hours` 可调门槛。

它不调用模型、不改文档，也不下结论，只给证据加一句建议：先复核点名的文件，再决定文档里的结论还算不算数。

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

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `registerSkill` | `true` | 是否注册 `baton-handoff` 技能 |
| `registerTools` | `true` | 是否注册 `baton_check` / `baton_handoff` |
| `registerCommand` | `true` | 是否注册 `/baton` 指令 |
| `defaultDir` | `handoff` | 交接目录，相对当前工作区 |
| `nudge` | `true` | 是否启用压力提醒 |
| `minTokens` | `0` | 已用量低于此值时不再提醒；仅减少提醒，不改变阈值 |
| `warnRatio` | `0.6` | 过半提醒阈值 |
| `handoffRatio` | `0.8` | 交接阈值 |
| `staleDays` | `7` | 超过多少天未更新视为滞留 |
| `closedDays` | `30` | 已关闭超过多少天可归档 |
| `maxClosed` | `20` | 已关闭条目超过多少条提示清理 |

## 提醒如何工作

插件订阅两个宿主事件：`session/event` 用于获取 token 用量与上下文窗口，`agent/pre-step` 用于在每轮开始时判定一次。

判定在插件进程内完成，不消耗 token。只有当跨越阈值时才注入一行（约 25 token），且每会话每档最多一次——分别在 60%、80%、以及发生压缩之后。没有逐轮轮询，也没有周期性提示。

## 跨模型使用

- 整个包：`skills/` + `bin/` + `lib/`，复制到任何有 Node >= 20 的环境即可。
- 仅技能：复制 `skills/baton/`，按协议手写文档；CLI 为可选项。
- Claude Code：放置于 `~/.claude/skills/baton-handoff/`，目录名必须与 frontmatter 的 `name` 一致。
- Codex / Cursor / 其他：将 `SKILL.md` 并入 `AGENTS.md` 或 `.cursor/rules`，并保留 `references/PROTOCOL.md`。

## 局限

- 触发仍依赖模型判断或你主动执行指令。
- 没有宿主用量数据时，提醒功能整体关闭。
- 时间戳无法区分「仍在推进」与「已经搁置」，因此滞留提示是询问，不是结论。
- 索引不是对话备份；需要原始记录请另行导出会话。
- 主要在 Windows + DSH 环境验证；跨模型仅在文档层面验证，未在其他客户端实测触发。

## 许可

MIT
