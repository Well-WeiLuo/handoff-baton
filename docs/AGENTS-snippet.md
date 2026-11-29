# AGENTS.md 片段

`baton snippet` 会按当前机器的实际路径打印一份；下面是默认形态（索引在 `$DSH_HOME/baton/INDEX.md`）。贴进用户级 `AGENTS.md` 或项目 `AGENTS.md` 都可以，但建议只放在用户级，避免每个项目各说一套。

```markdown
<!-- baton:catalog E:/DSH/baton/INDEX.md -->
## 交接棒（baton）

- 全局索引只有一份：`E:/DSH/baton/INDEX.md`。不要在项目里另建 INDEX.md。
- 收到以 ⟦baton⟧ 开头的消息（裸标记）时：先读这份索引；在用（进行中/已接手）只有一条才接手，多条一律列候选问用户，不得自行选择。
- 索引行指向的文件不存在时：原样报告用户，不要自己找替代文件。
- 写交接：用 `baton write` 或插件工具登记到这份索引；文档可以放在项目里，但必须登记。
- 常用：`baton resolve`（该接哪份）、`baton doctor`（体检）、`baton scan`（找没登记的交接）、`/baton` 指令。
```

`baton:catalog` 这个注释是给 `baton doctor` 认的：它只检查这一行在不在，不做模糊匹配。路径以 `baton snippet` 打印的为准，换机器或搬家后重跑一次。
