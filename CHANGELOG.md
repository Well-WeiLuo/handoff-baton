# Changelog

## 0.8.0 · 2026-12-04

多份交接合并。

- 技能新增「合并多份交接」：两行以上 `⟦baton⟧` 口令加合并字样即触发；七节合并规则写死（并集 + 来源标注、下一步去重、关键文件取较新），需要人判断的列成问题而不是自己拍板
- 合并产出一份新文档，原两份保留并在索引里标为已关闭；协议不变，仍是 v1
- 新增 `parseEntryMarkers`：扫描整条消息的所有口令行并判定合并意图（目标 ≥ 2 且含合并字样）
- `baton entry "<消息>"` 现在会列出所有目标并打印判定：合并请求 / 多目标待确认 / 单目标
- 测试 120 项（新增合并解析 1 项、文档约定 1 项）

## 0.7.2 · 2026-11-29

越线即提醒，不再等下一轮。

- 60% / 80% / 压缩后的提醒改为在越线的那一步就判定（原来只在每轮第一步，长任务跑到结束都不一定弹）
- 过半这档仍只在轮首说，避免打断工具循环；80% 与压缩后允许轮中插话
- 注入的提醒仍由客户端横幅显示——横幅和模型看到的是同一条消息，删掉注入等于删掉横幅
- 测试 118 项（新增轮中判定 2 项）

## 0.7.1 · 2026-11-29

横幅样式对齐宿主卡片，修深色模式不可读。

- 原样式用了不存在的 `--dsw-alias-bg-l1`，回落到写死的浅色 `#fff8e8`；深色模式下文字是白色，和浅底叠在一起几乎看不见
- 改用宿主自己的 composer 卡片材质：`--dsw-specific-menu` 半透明背景 + `--dsw-menu-backdrop-filter` + `--dsw-elevation-panel` 投影，文字用 `--dsw-alias-label-primary` / `-dimmed`，浅色深色都跟随主题
- 尺寸对齐 GoalBar / TodoPanel：36px 高、13px 字、标签 500 字重、右侧 24px 圆形关闭键
- 样式改为注入一段带 id 的 `<style>`（幂等），顺带支持 hover 状态

## 0.7.0 · 2026-11-29

压力提醒改由客户端横幅显示，不再依赖模型转述。

- 新增 `client.js` 和 `dsh.client`：在 `conversation.composer.dock` 注册横幅，监听会话里的 `baton-nudge`，显示 20 秒或点 × 关闭
- 横幅不进入模型上下文，不依赖模型自觉，也不会每轮重复
- 移除 0.6.2 的 `relaySeparator` / 分隔行方案；nudge 文本恢复为纯提醒，`AGENTS.md` 改为「用户会在客户端看到横幅，模型不要重复」
- 保留 0.6.1 的窗口补全：会话中途加载 / 重启续接后仍能判 60% / 80%
- 测试 116 项（补窗口 2 项；分隔行用例移除）

## 0.6.2 · 2026-11-29（已被 0.7.0 取代）

分隔行可配置，默认换成更醒目的样式。

- 默认分隔行从 `========` 改为 `!!!交接棒!!!：`
- 新增 `relaySeparator` 配置；留空或非字符串时回落默认值
- 提醒只在本轮回复输出一次：注入文本和全局规则都明确「后续轮次不要重复」，避免历史里的 nudge 被每轮重播
- 测试 117 项（新增自定义分隔 1 项）

## 0.6.1 · 2026-11-29

压力提醒在「会话中途加载 / DSH 重启后续接」时静默失效的修复。

- 根因：`request/context` 只在会话开始时追加一次；插件此时若尚未加载，`state.window` 永远是 0，`pickNudge` 直接返回 null，只有压缩后的提醒还能发
- 修法：`session/event` 与 `agent/pre-step` 里用 `session.requestContext()` 补 `contextWindow`；补到之后 60% / 80% 档恢复正常
- 可见性：nudge 文本追加提示——用户看不到注入消息，助手必须在回复末尾用一行 `========` 分隔并显式提醒用户
- 测试 116 项（新增补窗口 2 项）

## 0.6.0 · 2026-11-29

索引可操作：能按属性找到一条再改、删、看。

- 新增统一选择器：位置参数按「完整路径 → 精确名称 → id 前缀 → 标题包含 → 路径包含」匹配，flag 过滤 `--status / --since / --before / --workspace / --name / --title / --id`；命中多条一律列候选，`--all` 才批量
- 新增 `baton find`：按选择器筛，输出同 list；`baton show <术语>`：路径、id、接棒码、七节摘要
- 新增 `baton set <术语> --name/--title/--workspace`：只改元数据，同时写回文档头与 H1，文件名不动
- 新增 `baton rm <术语> [--doc keep|archive|delete]`：默认只摘索引行；archive 搬进 archive/；delete 才删文件并要 `--yes`；还在用的条目要 `--force`；跨链接或目录外一律不搬不删
- 新增 `baton close / baton reopen`
- `/baton show` / `/baton find` 只读直达；rm / set / close 这类破坏性动词在斜杠里只给用法与确认提示
- 测试 114 项（新增 select 8 项、命令解析 1 项）

## 0.5.3 · 2026-11-29

列表可读性：多条交接不再堆在一起。

- `baton list` 按状态分组（进行中 → 已接手 → 已关闭），组内按更新时间从新到旧
- 每行只显示「名称/标题 · 时间 · 工作区」，列宽按中日韩字符宽度对齐；默认不吐完整路径，加 `--paths` 才展开
- 时间同年只写 `MM-DD HH:mm`，跨年补年份；文件丢失的条目在名称后标「（文件缺失）」
- `/baton list` 用同一套排版；`--json` 输出不变
- 测试 105 项（新增 `test/format.test.mjs` 4 项）

## 0.5.2 · 2026-11-29

外部审查的 P0/P1 修复：路径越界、误覆盖、并发丢失、同名歧义。

- `prune --apply` 改用 `realpathSync.native` 校验真实归属：catalog 里挂的符号链接 / Windows junction 指向外部时，一律不搬文件，只摘索引行（普通 `realpathSync` 在 Windows 不解析 junction，已改为 native）
- `update` 拒绝覆盖普通文件：目标必须是普通文件、带有效的 `baton:v1` 头（id + created）、且现有内容校验通过；写入改临时文件 + rename，中途失败不留半截文档
- 索引锁不再超时降级：拿不到锁最多等 5 秒后如实失败（`BATON_LOCK_WAIT_MS` 可调）；锁里记 pid 与时间戳，超过 30 秒视为陈旧锁可自动破掉
- `prune` 的读-改-写整体进锁，不再用加锁前的旧快照覆盖别人的写入
- `touch` 匹配改为「绝对路径 → 名称 → 文件名」，命中多条时返回候选并要求指定完整路径，不再改第一条
- `baton new` 改独占创建（`wx`），同一分钟同名自动加 `-2`、`-3` 后缀，不覆盖已有骨架
- 脱敏补齐：`sk_live_` / `rk_test_`、`xoxb-`、`AIza`、`npm_`、JWT、PEM 私钥块
- 测试 101 项（新增 `test/safety.test.mjs` 7 项：链接越界、误覆盖拒绝、锁超时与陈旧锁、同名歧义、同分钟覆盖、脱敏）

## 0.5.1 · 2026-11-29

实测事故：`/baton` 的 now / pick 在任何对话里都报「无法将请求排入对话（宿主模块不可用）」，压力提醒也一次没触发过。

- 根因：插件用 `import('@deepseek-ai/dsh-llm')` 取宿主的 `createUserMessage`，该宿主里动态 import 落空，函数恒为 undefined——排队与提醒同时静默失效
- 修法：新增 `lib/message.js` 本地消息工厂（role + 随机 id + 深拷贝后深冻结，与宿主 `createMessage` 同形），插件不再依赖任何宿主模块
- 排队逻辑抽到 `lib/queue.js`（followup / send / inbox 三条入口 + 两种失败原因），首次被单测覆盖
- 压力提醒恢复：60% / 80% / 压缩后三条提醒重新生效
- 排队失败的话术拆成两种：没有会话（新建对话页面）与没有排队入口，各自给出下一步，不再笼统一句「宿主模块不可用」
- 接棒口令容错：标记后面可以直接贴 `baton list` 的整行或 markdown 链接，行尾的 `.md` 路径会被自动取出（纯路径与名称写法照旧）
- 测试新增 11 项（消息形状、id 唯一、深冻结、深拷贝隔离、不再动态 import；三条排队入口、两种失败、话术区分；口令容错）

## 0.5.0 · 2026-11-29

全局唯一索引。修的是实测事故：索引跟着工作目录各写一份，换个会话就找不到上一份交接。

- 新增交接目录（catalog）概念：全机只有一份索引，查找顺序 `--catalog` > `BATON_ROOT` > `$DSH_HOME/baton/location.json` > 默认 `$DSH_HOME/baton/`；找不到就报「未初始化」，绝不回退到当前目录另建一份
- 新增 `baton init`：首次使用时选定位置，写 `location.json`；已存在的索引不覆盖
- 新增 `baton doctor`：体检目录、索引、每条路由是否可达、AGENTS.md 规则块、滞留条目；全本地文件操作，不花 token
- 新增 `baton snippet`：打印要贴进 AGENTS.md 的规则片段（带 `baton:catalog` 标记）
- 新增 `baton scan` / `baton adopt`：扫出没登记的交接文档并登记进索引；`scan` 默认只报告，`--adopt` 才写
- 索引行支持第三列工作区，并支持三种路径：裸文件名（同目录）、相对路径（相对索引目录）、绝对路径（文档在项目里）；`prune` 不再搬动项目里的文件，只摘索引行
- 新增可选「名称」：用户自定义副标题（≤ 24 字），`/baton 钩锁` 直接给名称，写进头 `name:`、索引行尾 `#钩锁`、标题下的 `> 名称：钩锁`；`baton list` 把名称排在标题前，`/baton pick 钩锁` 可按名称接手，重名时列候选不猜；没名称时一切退回原样
- `baton init` 不会悄悄改指已存在的目录（要 `--force`），`BATON_ROOT` 生效时只建目录、不写机器级位置记录——避免一次临时操作把全机索引指走
- `baton resolve` 会核对目标文件是否还在：唯一那条指向的文件缺失时报告用户，不硬找
- `/baton scan` / `/baton doctor` / `/baton snippet` 直接回答，不再被当成「名称」去写交接（之前 `/baton scan` 会排队写一份叫 scan 的交接）
- 校验加严：目标为空、或现状与下一步同时为空，判不通过——空壳交接会占住索引还骗过接手方
- 插件配置改名：`catalogDir` / `docsDir`（旧 `defaultDir` 仍兼容，等同 `docsDir`）
- `baton drift` 找工作的目录时支持 `--workspace`、`--workspace_root` 头字段、文档上级目录、当前目录多级回退，并说明用了哪一个
- 技能与协议文档改写：删掉「在项目里建 handoff/INDEX.md」这条老规矩
- 测试 76 项（新增 catalog 10 项，改 1 项）

## 0.4.1 · 2026-11-29

仓库迁移。

- GitHub 用户名由 WeiLuo114514 改为 Well-WeiLuo，`repository` / `homepage` / `bugs` 与 README 互链同步更新
- 旧地址由 GitHub 301 重定向到新仓库，已发布的 0.4.0 里的链接仍然可用

## 0.4.0 · 2026-11-29

接手前的漂移检查。

- 新增 `baton drift <file>`：核对文档列出的关键文件是否还在、写完后是否被改动、git 又走了多少个提交；有变化时退出码 2
- 默认只在文档写于 12 小时以前时才检查（`--stale-hours` 可调，`--force` 强制）；即时接力零开销
- 只做文件系统与 git 的事实核对，不做语义判断、不改文档，结论是「建议复核」而不是「文档已过期」
- `/baton pick` 接手超过 12 小时的交接时，会在排队的指令里附一句漂移检查提醒
- 技能第 5 步加入「超过 12 小时先跑 drift」
- 测试 66 项（新增 drift 7 项）

## 0.3.2 · 2026-11-29

npm 页面语言修正。

- 中文 README 移至 `docs/README.zh-CN.md`：npm 发布时会把根目录第一个 README 当作页面正文，之前误取中文版，导致英文用户看到中文
- 根目录只保留 `README.md`（英文），npm 页面稳定显示英文；中文版链接指向 GitHub

## 0.3.1 · 2026-11-29

文档与元数据修正。

- README 的中英文互链改为 GitHub 绝对地址，npm 页面不再跳到 404
- `package.json` 补 `homepage` / `bugs`，`repository` 指向 Well-WeiLuo/handoff-baton

## 0.3.0 · 2026-11-29

补完整性：先看后写、可续写、可对账、并发安全。

- `baton write --dry-run`：只渲染预览、不写盘；`--quiet` 只打印短码
- `baton_handoff` 加 `dryRun`：技能改成「先出预览给用户看，点头再落盘」，不再靠提示词自觉
- 新增 `baton update <file> --json payload.json`：就地改写七节，保留 `id` / `created`，头里加 `updated`，顺带刷新索引标题与时间
- 新增 `baton sync [--fix]`：目录与索引对账——未登记的补、指向已删文件的删、标题不一致的改；默认只报告
- `verify` 新增两类告警（章节仍是「（待补）」、单份超 8KB），`--strict` 时告警也算不通过
- 索引写入加目录锁 + 临时文件原子替换：多窗口同时交接不再互相覆盖，也不会留半截索引
- `/baton pick` 先查索引再排队：唯一时直接接手并告诉你哪份，多份直接给候选不排队，指定路径先校验存在
- `--json` 模式下失败也输出 `{ ok: false, error }`
- 测试 58 项（协议 13 + 文档 12 + 提醒 10 + 指令 7 + 索引 10 + 体检 6）
- 图标换成正式版：透明底、鲸鱼尾鳍递出接力棒，采用 256 PNG 内嵌 SVG（32KB），旧图备份在 `.preview/icon.old.svg`
- 全部用户可见文案改为正式书面语：插件名改为「任务交接棒」，工具描述、指令回执、提醒、体检提示、CLI 输出统一术语（接棒口令、进行中、在用）
- 新增 `COPY.md`：用户可见文案清单，标注可改项与不可改的结构字符串
- 中英双语：README 改为英文主文档并互链中文版；新增 `docs/DETAIL.en.md`，`locale/en.json` 的 `meta.detail` 指向英文正文（此前英文用户会看到中文详情页）

## 0.2.0 · 2026-11-29

索引维护。

- 索引行升级成 `- [标题](路径) — 状态 · YYYY-MM-DDTHH:mm`，状态三态：进行中 / 已接手 / 已关闭；只有日期的 v1 旧行照读（时间按当天零点）
- 新增 `baton resolve`：裸标记该接哪份。唯一目标退出 0 并给出路径；多份退出 2 并列候选；全关退出 1
- 新增 `baton touch <file> --status`：接手即标「已接手」，收尾标「已关闭」，顺带刷新更新时间
- `baton list` 显示状态与时间，`--open` 只看在用的
- 新增 `baton prune`：清理「已关闭且超过 N 天」的条目，默认只报告；`--apply` 挪进 `handoff/archive/`，不删除
- 「最近活跃」改为索引里的更新时间，不再按创建时间；裸标记只在唯一时直接接，多份列候选先问
- 索引读写忽略 BOM，Windows 编辑器保存过的索引不会污染行
- 新增 `baton status`：体检索引——在用/已关闭计数、超过 `--stale-days`（默认 7）天没更新的滞留任务、已关闭是否该归档；`/baton status` 也会带同样的提示
- 写交接后自动体检，有滞留或可清理项就在 stderr 提示一句（不打断 JSON 输出）
- `resolve` 命中超过 7 天没更新的条目时加一句「可能已经过时」
- 配置新增 `staleDays`（7）/ `closedDays`（30）/ `maxClosed`（20）
- 体检是纯数据计算：CLI 与斜杠指令直接给用户看，不花模型调用；只有 `baton_handoff` 工具的 `hints` 会进上下文（且仅在非空时）
- 测试 54 项（协议 11 + 文档 12 + 提醒 10 + 指令 7 + 索引 8 + 体检 6）

## 0.1.0 · 2026-11-29

首个版本。

- 交接棒协议 v1：HTML 注释头 + 七节正文，跨模型可读
- 技能 `baton-handoff`：判断压力 → 查用户已有归档习惯 → 确认 → 写文档 → 归档 → 出接棒码
- 工具 `baton_check`：按 token 数给 ok / warn / handoff 档位
- 工具 `baton_handoff`：一次调用完成写文档 + 追加索引 + 生成接棒码
- CLI `baton`：check / init / write / new / verify / code / archive / list，零依赖
- 自带测试 40 项：协议 11 项（自洽、缺章节、空章节、缺头、打码、slug、id、口令解析、写盘、索引幂等）+ 文档一致性 12 项（frontmatter、CLI 路径、命令清单、文件名约定、头部路径、口令可查、/baton 可查、歧义先问、files/版本）+ 提醒判定 10 项 + 指令解析 7 项

发布前修正：

- 头部 `workspace` 字段不再写绝对路径，只写工作区名或相对路径
- 技能与 README 的「拷哪个目录」说明改正：CLI 在包根 `bin/` 与 `lib/`，只拷 `skills/baton/` 时走手写路径
- 新增「没有 CLI 时」降级流程，技能不再隐含依赖 Node 或任何其他插件
- 新增 `test/docs.test.mjs` 防文档与实现脱节
- 新增 `PUBLISHING.md`：发布命令统一带 `--userconfig E:\DSH\.npmrc`
- 接棒口令加标记 `⟦baton⟧`（ASCII 别名 `<<baton>>` / `[[baton]]`）：新会话只认第一个非空行，没标记就当普通对话，避免误触
- 口令三型：裸标记（接 `handoff/INDEX.md` 最新一条）/ 短码（带路径）/ 长码（自解释，跨模型）
- CLI 新增 `entry` 子命令识别口令；`code` 默认只打短码，`--long` 才打长码
- 新增压力提醒钩子：挂 `agent/pre-step` + `session/event`，读 `assistant/message` 的 usage 与 `request/context` 的 contextWindow，在 60% / 80% / 压缩后各提醒一次（每会话每档一次，约 25 token）；判定在插件进程里，0 token
- 宿主 `@deepseek-ai/dsh-llm` 拿不到时自动降级：只注册技能与工具，不装钩子
- 配置新增 `nudge` / `warnRatio` / `handoffRatio`
- 新增 `/baton` 斜杠指令：`/baton [now|标题]` 写交接、`/baton pick [路径]` 接手、`/baton status` 看占比、`/baton list` 列已有交接；写与接手通过 `agent.followup()` 排进下一轮，status/list 直接回答不花模型调用
- 配置新增 `registerCommand`
- 裸标记接入改为「别猜」：进行中只有一份才直接用，多于一份列候选先问；文档与技能里写明并行任务一律用短码，裸标记只做同任务快速恢复
- 提醒新增 `minTokens`（默认 `0`）：已用量低于此值一条都不提醒，用来压掉小会话噪音；只减少提醒，不改动 60%/80% 两条比例线
