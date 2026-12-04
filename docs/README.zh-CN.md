# 任务交接棒 · dsh-handoff-baton

[English](https://github.com/Well-WeiLuo/handoff-baton/blob/main/README.md) | 简体中文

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

仅发送裸标记 `⟦baton⟧` 时，将接手全局索引中唯一在用的那一份；仅当恰好一条时才直接使用。多于一条时列出候选并询问，不自行选择——在零上下文的新会话里接错任务是静默且代价高昂的。唯一那条指向的文件不存在时，报告用户，不自己找替代。

只检查第一个非空行：没有标记即视为普通对话，技能不会误触。ASCII 备写形式为 `<<baton>>`、`[[baton]]`。

## 合并多份交接

同一个任务被拆到多个窗口时，把几个口令一起贴给新会话，并说明要干什么：

```
⟦baton⟧ E:/handoff/2026-11-29-a.md
⟦baton⟧ E:/handoff/2026-11-29-b.md
把这两份合并成一份新交接
```

两行以上口令加合并字样，即为合并请求（`baton entry "<消息>"` 会打印判定）。七节怎么合并由技能写死：现状 / 卡点 / 约束 / 证据取并集并标 A、B 来源，下一步去重，关键文件冲突取较新的那份；需要人判断的——优先级、互相矛盾的约束、两份是否同一件事——列成问题而不是自己拍板。合并产出一份新文档，原两份保留并在索引里标为已关闭。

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
| `/baton <名称>` | 同上，并给一个名称：可选短标签（≤ 24 字），在列表里排第一显示。 |
| `/baton pick [路径或名称]` | 接手。未给参数时先查询索引；名称命中多份时列出候选并询问。 |
| `/baton scan [目录]` | 扫描没登记的交接文档（只报告，不写盘）。 |
| `/baton doctor` | 体检目录、索引、路由与 AGENTS.md 规则块。 |
| `/baton snippet` | 打印要贴进 AGENTS.md 的规则块。 |
| `/baton status` | 查看上下文用量与索引概况。 |
| `/baton list` | 按状态分组列出已有交接，组内按时间倒序。 |
| `/baton find [术语]` | 按名称 / 标题 / id / 路径筛选。 |
| `/baton show <术语>` | 看一条的详情：路径、id、七节摘要。 |
| `/baton help` | 用法。 |

`/baton` 与 `/baton pick` 只将一条指令排入对话，文档仍由模型撰写；`status` 与 `list` 直接回答，不产生模型调用。

## 全机一份索引

索引只有一份，默认 `$DSH_HOME/baton/INDEX.md`。位置记在 `$DSH_HOME/baton/location.json`，并镜像到 `AGENTS.md` 的 `baton:catalog` 规则块里（`baton snippet` 会打印）。查找顺序：`--catalog` → `BATON_ROOT` → `location.json` → 默认位置。都没有时命令会直说「先 init」，不会在你代码旁边另建一份——之前的坑正是「一份工作目录一份索引，下个会话根本看不见」。

文档可以放在任何地方，索引行负责记住它在哪：

```
- [音频管线](projects/audio/20261129-0939-audio.md) — 进行中 · 2026-11-29T09:39 · audio · #转录
```

- 末尾的 `· #名称` 是可选名称：用户自定义副标题（≤ 24 字，不能有 `·`、`[`、`]`、`#`、竖线和换行），`baton list` 会把它排在标题前面，方便一眼认出这份交接。没起名时列表退回显示标题；名称允许重复，`pick` 遇到重名会列候选而不是替你选。
- 裸文件名 = 与索引同目录；相对路径 = 相对索引目录；绝对路径 = 指向项目里。项目搬家后文档还在，只需修索引行；行指向的文件没了就报告，不猜。
- 状态：进行中 → 已接手 → 已关闭。「在用」包含前两者，排序使用更新时间而非创建时间。
- 接手方读取后将对应行改为「已接手」；发出方在任务结束时改为「已关闭」。`baton touch <文件> --status ...` 可一步完成。
- `baton resolve` 判断裸标记应接手哪一份：唯一目标（退出码 0）、多份候选（退出码 2）、没有或路由失效（退出码 1）。
- `baton doctor` 体检目录、索引、每条路由是否可达、`AGENTS.md` 规则块在不在；全本地文件操作，不花 token。
- `baton scan` 找出没登记过的 `baton:v1` 文档（例如项目被拷到新机器），`baton adopt` 把它们登记进索引；`baton sync [--fix]` 只对账索引旁边的那一份目录。
- `baton prune` 只把确实位于索引目录内的文档移入 `archive/`（用真实路径判断，符号链接 / junction 指向外部的一律不跟），项目里的文档只摘索引行；默认只报告，从不删除。

## 漂移检查

接手一份旧交接之前，`baton drift` 用一趟文件系统与 git 核对三件事：文档列出的关键文件是否还在、写完后是否被改动、仓库又走了多少个提交。默认只在文档写于 12 小时以前时才检查，当天的交接零开销；`--force` 可强制，`--stale-hours` 可调门槛。

它不调用模型、不改文档，也不下结论，只给证据加一句建议：先复核点名的文件，再决定文档里的结论还算不算数。

## CLI

```sh
node bin/baton.mjs init [--dir <位置>] [--force]            # 首次：选定索引位置
node bin/baton.mjs doctor [--json]                # 目录 / 索引 / 路由 / AGENTS.md 规则块
node bin/baton.mjs snippet                        # 打印要贴进 AGENTS.md 的规则块
node bin/baton.mjs check --tokens 300000 --window 800000
node bin/baton.mjs write --json payload.json [--dir <文档目录>] [--catalog <索引目录>] [--dry-run] [--quiet]
node bin/baton.mjs new --title "标题"
node bin/baton.mjs adopt <文件...>                # 把已有 baton:v1 文档登记进索引
node bin/baton.mjs scan [--roots a;b] [--adopt]   # 找出没登记的文档
node bin/baton.mjs update 2026-11-29-0045-x.md --json payload.json
node bin/baton.mjs verify 2026-11-29-0045-x.md [--strict]
node bin/baton.mjs code 2026-11-29-0045-x.md [--long]
node bin/baton.mjs entry "⟦baton⟧ x.md"
node bin/baton.mjs archive x.md [--status 进行中]
node bin/baton.mjs list [--open] [--paths]
node bin/baton.mjs find [术语] [--status S] [--since 7d] [--workspace W]
node bin/baton.mjs show <术语|id> [--json]
node bin/baton.mjs set <术语> [--name X] [--title Y] [--workspace W]
node bin/baton.mjs rm <术语> [--doc keep|archive|delete] [--yes] [--all] [--force]
node bin/baton.mjs close <术语> / reopen <术语>
node bin/baton.mjs status [--stale-days 7] [--closed-days 30] [--max-closed 20]
node bin/baton.mjs drift 2026-11-29-0045-x.md [--workspace <目录>] [--force]
node bin/baton.mjs resolve [--json]
node bin/baton.mjs touch <文件|路径> [--status 进行中|已接手|已关闭]
node bin/baton.mjs sync [--fix]
node bin/baton.mjs prune [--older-than 30] [--apply]
```

## 配置

| 键 | 默认 | 说明 |
| --- | --- | --- |
| `registerSkill` | `true` | 是否注册 `baton-handoff` 技能 |
| `registerTools` | `true` | 是否注册 `baton_check` / `baton_handoff` |
| `registerCommand` | `true` | 是否注册 `/baton` 指令 |
| `catalogDir` | `''` | 索引位置；空表示自动查找（`BATON_ROOT`，其次 `$DSH_HOME/baton`） |
| `docsDir` | `''` | 文档写在哪；空表示与索引同目录 |
| `defaultDir` | — | 旧配置名，等同 `docsDir`，已不推荐 |
| `nudge` | `true` | 是否启用压力提醒 |
| `minTokens` | `0` | 已用量低于此值时不再提醒；仅减少提醒，不改变阈值 |
| `warnRatio` | `0.6` | 过半提醒阈值 |
| `handoffRatio` | `0.8` | 交接阈值 |
| `staleDays` | `7` | 超过多少天未更新视为滞留 |
| `closedDays` | `30` | 已关闭超过多少天可归档 |
| `maxClosed` | `20` | 已关闭条目超过多少条提示清理 |

## 提醒如何工作

插件订阅两个宿主事件：`session/event` 用于获取 token 用量与上下文窗口，`agent/pre-step` 在每一步判定——越线即提醒，不再等下一轮；过半那档仍只在轮首说。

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

