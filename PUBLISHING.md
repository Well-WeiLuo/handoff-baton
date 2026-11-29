# 发布交接棒到 npm

只给本机用。所有命令都带 `--userconfig E:\DSH\.npmrc`：那个文件里配了 `cache=E:/DSH/.npm-cache`，登录 token 也会写到那儿，不碰 `%APPDATA%`，沙箱里也能跑。

## 0. 前置

- Node >= 20（本机 22.x 已验证）
- npm 账号，且能用 2FA / OTP

## 1. 登录（只需一次，token 会留在 E:\DSH\.npmrc）

```powershell
npm login --userconfig E:\DSH\.npmrc
npm whoami --userconfig E:\DSH\.npmrc   # 回显用户名才算成功
```

注意：`E:\DSH\.npmrc` 里会有 `_authToken`，别提交、别截图外传。

## 2. 发布前自检

```powershell
cd E:\DSH\projects\dsh-handoff-baton
node test/protocol.test.mjs
node test/docs.test.mjs
node --check index.js; node --check bin/baton.mjs; node --check lib/protocol.js
npm pack --dry-run --userconfig E:\DSH\.npmrc
```

`node --test` 在受限沙箱里会报 spawn EPERM，那是权限不是用例失败，直接跑两个测试文件即可。

`npm pack --dry-run` 应该看到 15 个文件左右、约 17KB；如果 `files` 里写了不存在的条目，`test/docs.test.mjs` 会先失败。

## 3. 发布

```powershell
npm publish --userconfig E:\DSH\.npmrc
```

- 包名 `dsh-handoff-baton` 在 registry 上未被占用（2026-11-29 查过 404）
- 首次发布用 `publishConfig.access: public`，无需额外参数
- 发布后核对：`npm view dsh-handoff-baton version --userconfig E:\DSH\.npmrc`

## 4. 发版号规矩

- 只有文档/文案修正 → patch（0.1.1）
- 新增工具参数或 CLI 子命令 → minor（0.2.0）
- 协议章节增删改名 → major，并在 `skills/baton/references/PROTOCOL.md` 第 7 节登记

改版本号时同步改 `CHANGELOG.md` 顶部小节，`test/docs.test.mjs` 会校验两者一致。

## 5. 常见拒绝

| 报错 | 原因 | 处理 |
| --- | --- | --- |
| `ENEEDAUTH` | 没登录或 token 过期 | 重跑第 1 步 |
| `E403 ... 2FA` | 账号开了 2FA | 加 `--otp <六位码>` |
| `E409 / 403 name taken` | 名字被人抢了 | 换名，同步改 README / locale / repository |
| `EPERM ... _cacache` | 没带 `--userconfig` | 补上，走工作区内 cache |
