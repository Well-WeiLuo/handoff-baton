#!/usr/bin/env node
/**
 * 交接棒 CLI · 零依赖
 *
 * 全机只有一份索引（catalog）。查找顺序：--catalog > BATON_ROOT > location.json > 默认 $DSH_HOME/baton。
 * 文档可以放在任何地方，索引行负责记住它在哪。
 *
 * 用法：
 *   baton init [--dir <位置>]
 *   baton doctor [--json]
 *   baton snippet
 *   baton write --json payload.json [--dir <文档目录>] [--catalog <索引目录>] [--dry-run]
 *   baton new --title "标题"
 *   baton adopt <文件...>
 *   baton scan [--roots a;b] [--adopt]
 *   baton resolve [--json]
 *   baton list [--open]
 *   baton status [--json]
 *   baton touch <文件|路径> [--status 进行中|已接手|已关闭]
 *   baton drift <文件> [--workspace <目录>]
 *   baton verify <文件> / update <文件> / code <文件> / archive <文件> / sync / prune
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

import {
  DEFAULT_WINDOW,
  HANDOFF_RATIO,
  SECTIONS,
  STATUS_CLOSED,
  STATUS_OPEN,
  STATUS_PICKED,
  STATUSES,
  WARN_RATIO,
  appendIndex,
  applyMetadata,
  archiveDocument,
  deleteDocument,
  entryId,
  entryLabel,
  localIso,
  makeCodes,
  makeId,
  parseEntryMarker,
  parseEntryMarkers,
  parseHeader,
  parseIndex,
  pruneIndex,
  removeIndexRows,
  renderDocument,
  resolveIndex,
  syncIndex,
  touchIndexEntry,
  verifyDocument,
  writeHandoff,
} from '../lib/protocol.js'
import { inspectIndex } from '../lib/maintenance.js'
import { DEFAULT_STALE_HOURS, ageHours, parseKeyFiles, summarizeDrift } from '../lib/drift.js'
import { resolveRowPath, toIndexPath } from '../lib/paths.js'
import { formatEntryList, sectionDigest } from '../lib/format.js'
import { selectEntries, selectorFrom } from '../lib/select.js'
import {
  agentsCandidates,
  agentsSnippet,
  bootstrapDir,
  diagnoseCatalog,
  initCatalog,
  registeredPaths,
  resolveCatalog,
  scanHandoffs,
} from '../lib/catalog.js'

/** --json 时失败也吐结构化结果，方便脚本消费。 */
let jsonMode = false

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next === undefined || next.startsWith('--')) args[key] = true
      else {
        args[key] = next
        i += 1
      }
    } else args._.push(token)
  }
  return args
}

function fail(message, code = 2) {
  process.stderr.write(`baton: ${message}\n`)
  if (jsonMode) process.stdout.write(`${JSON.stringify({ ok: false, error: message })}\n`)
  process.exit(code)
}

function gitHead(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {
    return 'none'
  }
}

function readPayload(args) {
  const path = args['json']
  if (typeof path !== 'string') fail('write 需提供 --json <file>（或 --json - 从标准输入读取）')
  let raw
  if (path === '-') raw = readFileSync(0, 'utf8')
  else raw = readFileSync(resolve(path), 'utf8')
  raw = raw.replace(/^\uFEFF/u, '')
  try {
    return JSON.parse(raw)
  } catch (error) {
    fail(`JSON 解析失败：${error.message}`)
    return {}
  }
}

/** 解析目录；未初始化时按情况给提示，绝不回退到当前目录。 */
function catalog(args, options = {}) {
  const info = resolveCatalog({ catalog: typeof args.catalog === 'string' ? args.catalog : undefined })
  if (!info.initialized && options.allowUninit !== true) {
    fail(
      `还没有交接目录（找不到 INDEX.md）。先运行 baton init 选择位置；默认位置是 ${join(bootstrapDir(), 'INDEX.md')}。`,
      1,
    )
  }
  return info
}

function readEntries(info) {
  if (!info.initialized) return []
  return parseIndex(readFileSync(info.indexPath, 'utf8'))
}

function docTitle(text, fallback) {
  return (text.match(/^# 交接棒 · (.+)$/mu) ?? [])[1]?.trim() ?? fallback
}

async function cmdCheck(args) {
  const tokens = Number(args.tokens)
  if (!Number.isFinite(tokens) || tokens <= 0) fail('check 需提供 --tokens <正数>')
  const window = Number(args.window) > 0 ? Number(args.window) : DEFAULT_WINDOW
  const pct = (tokens / window) * 100
  const ratio = tokens / window
  const tier = ratio >= HANDOFF_RATIO ? 'handoff' : ratio >= WARN_RATIO ? 'warn' : 'ok'
  const advice =
    tier === 'handoff'
      ? '上下文已到交接线：先写交接文档、开新会话，再继续干活'
      : tier === 'warn'
        ? '上下文过半：准备收尾，把下一步写清楚'
        : '上下文健康：继续'
  const result = {
    tokens,
    window,
    pct: Math.round(pct * 10) / 10,
    tier,
    advice,
    warnAt: Math.round(WARN_RATIO * 100),
    handoffAt: Math.round(HANDOFF_RATIO * 100),
  }
  if (args.json) process.stdout.write(`${JSON.stringify(result)}\n`)
  else {
    process.stdout.write(
      `上下文 ${tokens.toLocaleString()} / ${window.toLocaleString()} token（${result.pct}%）\n` +
        `档位：${tier}（${result.warnAt}% 提醒，${result.handoffAt}% 交接）\n` +
        `建议：${advice}\n`,
    )
  }
}

async function cmdInit(args) {
  let result
  try {
    result = await initCatalog({
      dir: typeof args.dir === 'string' ? args.dir : undefined,
      force: args.force === true,
    })
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error), 1)
    return
  }
  const out = {
    root: result.root,
    indexPath: result.indexPath,
    locationPath: result.locationPath,
    createdIndex: result.createdIndex,
    snippet: agentsSnippet(result.indexPath),
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
    return
  }
  process.stdout.write(`交接目录：${result.root}\n`)
  process.stdout.write(`索引：${result.indexPath}${result.createdIndex ? '（新建）' : '（已存在，未改动）'}\n`)
  if (result.locationPath === null) {
    process.stdout.write('位置记录：未写（BATON_ROOT 生效中，只建目录；要把它固定成全机索引就加 --force）\n')
  } else {
    process.stdout.write(`位置记录：${result.locationPath}\n`)
  }
  process.stdout.write('\n下一步：把下面这段贴进 AGENTS.md（用户级），别的会话才找得到这里。\n\n')
  process.stdout.write(`${out.snippet}\n`)
}

async function cmdSnippet(args) {
  const info = resolveCatalog({ catalog: typeof args.catalog === 'string' ? args.catalog : undefined })
  const indexPath = info.indexPath ?? join(bootstrapDir(), 'INDEX.md')
  const text = agentsSnippet(indexPath)
  if (args.json) process.stdout.write(`${JSON.stringify({ indexPath, initialized: info.initialized, snippet: text }, null, 2)}\n`)
  else process.stdout.write(`${text}\n`)
}

async function cmdDoctor(args) {
  const info = resolveCatalog({ catalog: typeof args.catalog === 'string' ? args.catalog : undefined })
  const extraAgents = typeof args.agents === 'string' ? args.agents.split(';').filter(Boolean) : []
  const report = diagnoseCatalog(info, {
    staleDays: Number(args['stale-days']) > 0 ? Number(args['stale-days']) : undefined,
    agents: extraAgents,
  })
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...report, snippet: report.ok ? undefined : agentsSnippet(info.indexPath ?? join(bootstrapDir(), 'INDEX.md')) }, null, 2)}\n`)
    process.exitCode = report.ok ? 0 : 1
    return
  }
  for (const check of report.checks) {
    const mark = check.level === 'ok' ? '✓' : check.level === 'warn' ? '!' : '✗'
    process.stdout.write(`${mark} ${check.message}\n`)
  }
  if (!report.ok) {
    process.stdout.write(`\n按上面 ✗ 处理；AGENTS.md 片段可用 baton snippet 取。\n`)
    process.exitCode = 1
  }
}

async function cmdWrite(args) {
  const payload = readPayload(args)
  const info = catalog(args)
  const workspace = resolve(typeof args.workspace === 'string' ? args.workspace : process.cwd())
  const docDir = resolve(typeof args.dir === 'string' ? args.dir : info.root)
  const document = {
    ...payload,
    workspace: payload.workspace ?? workspace,
    git: payload.git ?? gitHead(workspace),
    model: payload.model ?? process.env.DSH_MODEL ?? 'unknown',
    session: payload.session ?? process.env.DSH_SESSION_ID ?? 'none',
  }
  if (args['dry-run'] === true) {
    const text = renderDocument(document)
    const check = verifyDocument(text)
    if (args.json) {
      process.stdout.write(`${JSON.stringify({ ok: check.ok, problems: check.problems, warnings: check.warnings, preview: text }, null, 2)}\n`)
    } else {
      process.stdout.write(text)
      for (const warning of check.warnings) process.stderr.write(`注意：${warning}\n`)
      process.stderr.write(check.ok ? '（预览，尚未写盘；移除 --dry-run 后将落盘）\n' : `（未通过校验：${check.problems.join('; ')}）\n`)
    }
    process.exitCode = check.ok ? 0 : 1
    return
  }
  const result = await writeHandoff(document, {
    dir: docDir,
    catalog: info.root,
    archive: args['no-archive'] !== true,
    workspace,
    cwd: workspace,
  })
  if (args.quiet === true) {
    process.stdout.write(`${result.short}\n`)
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  }
  for (const hint of inspectIndex(readEntries(info), {}).hints) process.stderr.write(`注意：${hint}\n`)
}

async function cmdNew(args) {
  const info = catalog(args)
  const dir = resolve(typeof args.dir === 'string' ? args.dir : info.root)
  await mkdir(dir, { recursive: true })
  const payload = {
    title: typeof args.title === 'string' ? args.title : '未命名交接',
    name: typeof args.name === 'string' ? args.name : '',
    goal: '（待补）',
    status: '（待补）',
    files: '（待补）',
    next: '（待补）',
    blockers: '（无）',
    constraints: '（无）',
    evidence: '（无）',
  }
  const stamp = new Date()
  const baseId = makeId(stamp, payload.title)
  const git = gitHead(process.cwd())
  let file = ''
  let id = ''
  // 独占创建：同一分钟同名不会覆盖，自动加 -2、-3 后缀
  for (let n = 1; n <= 50; n += 1) {
    id = n === 1 ? baseId : `${baseId}-${n}`
    const candidate = join(dir, `${id}.md`)
    const text = renderDocument({ ...payload, id, workspace: process.cwd(), git })
    try {
      await writeFile(candidate, text, { flag: 'wx' })
      file = candidate
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (n === 50) fail(`同一分钟同名文件太多，放弃：${baseId}`, 1)
    }
  }
  const out = { file, id, indexPath: null, note: '骨架不登记索引；补齐七节后运行 baton adopt <文件> 登记' }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
}

async function cmdAdopt(args) {
  const info = catalog(args)
  const files = args._.map((file) => resolve(file))
  if (files.length === 0) fail('adopt 需要至少一个文件路径')
  const status = typeof args.status === 'string' ? args.status : STATUS_OPEN
  if (!STATUSES.includes(status)) fail(`--status 只能是 ${STATUSES.join(' / ')}`)
  const added = []
  const rejected = []
  for (const file of files) {
    if (!existsSync(file)) {
      rejected.push({ file, reason: '文件不存在' })
      continue
    }
    const text = readFileSync(file, 'utf8').replace(/^\uFEFF/u, '')
    if (parseHeader(text) === null) {
      rejected.push({ file, reason: '没有 baton:v1 头，不是交接文档' })
      continue
    }
    const header = parseHeader(text) ?? {}
    await appendIndex(info.root, file, {
      title: docTitle(text, basename(file, '.md')),
      status,
      workspace: typeof args.workspace === 'string' && args.workspace.trim() !== '' ? args.workspace.trim() : header.workspace,
      name: typeof args.name === 'string' ? args.name : header.name,
    })
    added.push({ file, path: toIndexPath(info.root, file), status })
  }
  if (args.json) process.stdout.write(`${JSON.stringify({ indexPath: info.indexPath, added, rejected }, null, 2)}\n`)
  else {
    for (const item of added) process.stdout.write(`已登记：${item.file}（${item.status}）\n`)
    for (const item of rejected) process.stdout.write(`跳过：${item.file} — ${item.reason}\n`)
    if (added.length > 0) process.stdout.write(`索引：${info.indexPath}\n`)
  }
  process.exitCode = rejected.length > 0 && added.length === 0 ? 1 : 0
}

async function cmdScan(args) {
  const info = resolveCatalog({ catalog: typeof args.catalog === 'string' ? args.catalog : undefined })
  const extraRoots = typeof args.roots === 'string' ? args.roots.split(';').filter((item) => item.trim() !== '') : []
  const roots = [process.cwd(), ...extraRoots]
  if (info.initialized) {
    for (const entry of readEntries(info)) {
      const abs = resolveRowPath(info.root, entry.path)
      if (abs !== null && existsSync(abs)) roots.push(dirname(abs))
    }
  }
  const found = scanHandoffs(roots, { maxDepth: args.depth, limit: args.limit })
  const registered = info.initialized ? registeredPaths(info) : new Set()
  const unregistered = found.filter((doc) => !registered.has(doc.path.toLowerCase().replace(/\\/gu, '/')))
  if (args.adopt === true) {
    if (!info.initialized) fail('还没有交接目录，先 baton init')
    for (const doc of unregistered) {
      await appendIndex(info.root, doc.path, {
        title: doc.title,
        status: STATUS_OPEN,
        workspace: doc.workspace,
      })
    }
  }
  const payload = {
    root: info.root,
    scanned: roots,
    found: found.length,
    unregistered: unregistered.map((doc) => ({ path: doc.path, title: doc.title, created: doc.created, workspace: doc.workspace })),
    adopted: args.adopt === true ? unregistered.length : 0,
  }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    return
  }
  process.stdout.write(`扫描 ${roots.length} 个根目录，找到 ${found.length} 份交接文档。\n`)
  if (unregistered.length === 0) {
    process.stdout.write('都已在索引里，没有漏登记的。\n')
    return
  }
  process.stdout.write(`未登记 ${unregistered.length} 份：\n`)
  for (const doc of unregistered) {
    const name = doc.name === '' ? '' : `#${doc.name} — `
    process.stdout.write(`  ${doc.path} — ${name}${doc.title}\n`)
  }
  process.stdout.write(args.adopt === true ? '已全部登记。\n' : '确认后加 --adopt 登记，或用 baton adopt <文件> 逐个登记。\n')
}

async function cmdVerify(args) {
  const file = args._[0]
  if (!file) fail('verify 需提供文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`找不到文件：${target}`, 1)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const result = verifyDocument(text)
  const header = parseHeader(text)
  const strict = args.strict === true
  const passed = result.ok && (!strict || result.warnings.length === 0)
  if (args.json) process.stdout.write(`${JSON.stringify({ file: target, header, ok: result.ok, strict, ...result }, null, 2)}\n`)
  else if (result.ok) {
    process.stdout.write(`通过：${target}\n`)
    for (const warning of result.warnings) process.stdout.write(`- 注意：${warning}\n`)
    if (strict && result.warnings.length > 0) process.stdout.write('（--strict：存在告警即视为不通过）\n')
  } else {
    process.stdout.write(`不通过：${target}\n- ${result.problems.join('\n- ')}\n`)
    for (const warning of result.warnings) process.stdout.write(`- 注意：${warning}\n`)
  }
  process.exitCode = passed ? 0 : 1
}

async function cmdUpdate(args) {
  const file = args._[0]
  if (!file) fail('update 需提供文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`找不到文件：${target}`, 1)
  const info = catalog(args)
  const payload = readPayload(args)

  // 先确认目标是普通文件、确实是 baton:v1 交接：update 会整份重写，误指普通文件就等于覆盖它
  let targetStat
  try {
    targetStat = statSync(target)
  } catch (error) {
    fail(`读不到文件状态：${target}（${error instanceof Error ? error.message : String(error)}）`, 1)
  }
  if (!targetStat.isFile()) fail(`不是普通文件，拒绝更新：${target}`, 1)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const header = parseHeader(text)
  if (header === null || !header.id || !header.created) {
    fail(`目标不是有效的 baton:v1 交接文档（缺协议头 id/created），拒绝更新：${target}`, 1)
  }
  const current = verifyDocument(text)
  if (!current.ok) {
    fail(`现有交接文档校验不通过，拒绝更新：${current.problems.join('; ')}`, 1)
  }

  const title = typeof payload.title === 'string' && payload.title.trim() !== ''
    ? payload.title
    : docTitle(text, basename(target))
  const next = renderDocument({
    ...payload,
    title,
    id: header.id,
    created: header.created,
    updated: localIso(),
    workspace: payload.workspace ?? header.workspace,
    git: payload.git ?? header.git,
    model: payload.model ?? header.model,
    session: payload.session ?? header.session,
  })
  const check = verifyDocument(next)
  if (!check.ok) fail(`更新后未通过校验：${check.problems.join('; ')}`, 1)
  // 临时文件 + rename：写到一半崩掉不会留下半截交接
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, next, 'utf8')
    await rename(tmp, target)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    fail(`写入失败，原文件未改动：${error instanceof Error ? error.message : String(error)}`, 1)
  }
  const touched = await touchIndexEntry(info.root, target, { title }).catch(() => ({ updated: false }))
  const out = {
    file: target,
    title,
    indexPath: touched.updated ? info.indexPath : undefined,
    registered: touched.updated === true,
    warnings: check.warnings,
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
}

async function cmdSync(args) {
  const info = catalog(args)
  const names = readdirSync(info.root).filter((name) => /\.md$/iu.test(name) && name !== 'INDEX.md')
  const docs = names.map((name) => {
    const text = readFileSync(join(info.root, name), 'utf8').replace(/^\uFEFF/u, '')
    return { path: name, title: docTitle(text, basename(name, '.md')) }
  })
  const report = await syncIndex(info.root, docs, { apply: args.fix === true })
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ root: info.root, ...report }, null, 2)}\n`)
    process.exitCode = report.changed === 0 ? 0 : report.applied ? 0 : 2
    return
  }
  if (report.changed === 0) {
    process.stdout.write('索引与目录一致。\n')
    return
  }
  if (report.unregistered.length > 0) process.stdout.write(`未登记文件：${report.unregistered.join('、')}\n`)
  if (report.missingFiles.length > 0) process.stdout.write(`指向已删除文件：${report.missingFiles.join('、')}\n`)
  for (const item of report.titleMismatch) {
    process.stdout.write(`标题不一致：${item.path}（索引「${item.indexTitle}」/ 文档「${item.docTitle}」）\n`)
  }
  if (report.applied) process.stdout.write('已修复。\n')
  else {
    process.stdout.write('添加 --fix 执行修复（未登记条目以「进行中」补登；仅删除指向不存在文件的条目）。\n')
    process.exitCode = 2
  }
}

async function cmdCode(args) {
  const file = args._[0]
  if (!file) fail('code 需要文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`找不到文件：${target}`, 1)
  const workspace = typeof args.workspace === 'string' ? resolve(args.workspace) : process.cwd()
  const relative = target.startsWith(workspace) ? target.slice(workspace.length + 1) : target
  const codes = makeCodes(relative.replace(/\\/gu, '/'), { displayPath: relative.replace(/\\/gu, '/') })
  if (args.json) process.stdout.write(`${JSON.stringify({ file: target, ...codes }, null, 2)}\n`)
  else if (args.long) process.stdout.write(`长码（跨模型，粘贴至新对话首条消息）：\n${codes.long}\n`)
  else {
    process.stdout.write(`短码（同一模型，粘贴至新会话首条消息）：\n${codes.short}\n`)
    process.stdout.write(`\n仅发送标记 ${codes.bare} 亦可：表示接手全局索引中处于进行中的那一份（多份时将列出候选）。\n`)
    process.stdout.write('跨模型，或对方未安装本技能时，添加 --long 输出长码。\n')
  }
}

async function cmdEntry(args) {
  const text = args._.length > 0
    ? args._.join(' ')
    : (typeof args.text === 'string' ? args.text : readFileSync(0, 'utf8'))
  const parsed = parseEntryMarkers(text)
  if (args.json) {
    process.stdout.write(`${JSON.stringify(parsed)}\n`)
    process.exit(parsed.active ? 0 : 1)
  }
  if (!parsed.active) {
    process.stdout.write(`${JSON.stringify(parsed)}\n`)
    process.exit(1)
  }
  if (parsed.targets.length === 1) {
    const [only] = parsed.targets
    process.stdout.write(`已识别接棒口令（标记 ${only.marker}）\n`)
    process.stdout.write(only.path ? `目标：${only.path}\n` : '目标：未指定，使用 baton resolve 确定（多份时将列出候选）\n')
    return
  }
  process.stdout.write(`已识别 ${parsed.targets.length} 个接棒口令：\n`)
  parsed.targets.forEach((target, index) => {
    process.stdout.write(`  ${index + 1}. ${target.path ?? '（未指定路径）'}\n`)
  })
  process.stdout.write(parsed.mergeIntent
    ? '判定：合并请求（多份交接合并成一份新交接）\n'
    : '判定：多目标，但没有合并意图；先问用户是接手其中一份，还是合并\n')
}

async function cmdArchive(args) {
  const file = args._[0]
  if (!file) fail('archive 需提供文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`找不到文件：${target}`, 1)
  const info = catalog(args)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const result = verifyDocument(text)
  if (!result.ok) fail(`文档未通过校验，已拒绝归档：${result.problems.join('; ')}`, 1)
  const header = parseHeader(text) ?? {}
  const status = typeof args.status === 'string' ? args.status : STATUS_OPEN
  const indexPath = await appendIndex(info.root, target, {
    title: docTitle(text, basename(target, '.md')),
    status,
    workspace: header.workspace,
  })
  process.stdout.write(`已写入索引：${indexPath}\n`)
}

async function cmdDrift(args) {
  const file = args._[0]
  if (!file) fail('drift 需要文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`未找到文件：${target}`, 1)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const header = parseHeader(text) ?? {}
  const keyFiles = parseKeyFiles(text)
  const candidates = []
  if (typeof args.workspace === 'string') candidates.push({ dir: resolve(args.workspace), source: '--workspace' })
  if (typeof header.workspace_root === 'string') candidates.push({ dir: resolve(header.workspace_root), source: 'header' })
  candidates.push({ dir: resolve(dirname(target), '..'), source: '文档上级目录' })
  candidates.push({ dir: resolve(process.cwd()), source: '当前目录' })
  candidates.push({ dir: dirname(target), source: '文档所在目录' })
  const picked = candidates.find((cand) => keyFiles.some((rel) => existsSync(resolve(cand.dir, rel)))) ?? candidates[candidates.length - 1]
  const workspace = picked.dir
  const staleHours = Number(args['stale-hours']) > 0 ? Number(args['stale-hours']) : DEFAULT_STALE_HOURS
  const age = ageHours(header.created)
  const created = Date.parse(String(header.created ?? ''))

  const files = keyFiles.map((relPath) => {
    const abs = resolve(workspace, relPath)
    if (!existsSync(abs)) return { path: relPath, exists: false, changed: false }
    const mtime = statSync(abs).mtimeMs
    const changed = Number.isFinite(created) ? mtime > created + 1000 : false
    return { path: relPath, exists: true, changed }
  })

  let git = null
  const head = gitHead(workspace)
  if (head !== 'none' && typeof header.git === 'string' && header.git !== '' && header.git !== 'none') {
    try {
      const ahead = Number(execFileSync('git', ['rev-list', '--count', `${header.git}..HEAD`], {
        cwd: workspace,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 4000,
      }).trim())
      if (Number.isFinite(ahead)) git = { from: header.git, to: head, ahead }
    } catch {
      git = null
    }
  }

  const report = summarizeDrift({ doc: basename(target), ageHours: age, files, git, staleHours, force: args.force === true })

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ file: target, workspace, workspaceSource: picked.source, ...report }, null, 2)}\n`)
  } else {
    process.stdout.write(`检查：${basename(target)}\n`)
    process.stdout.write(`工作区：${workspace}（来自${picked.source}）\n`)
    process.stdout.write(`${report.summary}\n`)
    for (const detail of report.details) process.stdout.write(`· ${detail}\n`)
    if (report.advice !== '') process.stdout.write(`建议：${report.advice}\n`)
  }
  process.exitCode = report.level === 'drift' ? 2 : 0
}

async function cmdStatus(args) {
  const info = resolveCatalog({ catalog: typeof args.catalog === 'string' ? args.catalog : undefined })
  if (!info.initialized) {
    process.stdout.write('还没有交接目录。运行 baton init 选择位置（默认 $DSH_HOME/baton）。\n')
    return
  }
  const entries = readEntries(info)
  const report = inspectIndex(entries, {
    staleDays: args['stale-days'],
    closedDays: args['closed-days'],
    maxClosed: args['max-closed'],
  })
  const missing = entries.filter((entry) => {
    const abs = resolveRowPath(info.root, entry.path)
    return abs === null || !existsSync(abs)
  })
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ root: info.root, ...report, missing: missing.map((e) => e.path) }, null, 2)}\n`)
    return
  }
  process.stdout.write(`交接目录：${info.root}\n`)
  process.stdout.write(`交接索引：${report.summary}\n`)
  if (missing.length > 0) process.stdout.write(`· ${missing.length} 条索引指向的文件不存在：${missing.slice(0, 5).map((e) => e.path).join('、')}（报告给用户，不要自己找替代）\n`)
  if (report.hints.length === 0) {
    process.stdout.write('没有滞留项，也没有需要清理的条目。\n')
    return
  }
  for (const hint of report.hints) process.stdout.write(`· ${hint}\n`)
}

async function cmdList(args) {
  const info = catalog(args)
  const entries = readEntries(info)
  const openOnly = args.open === true
  const shown = entries.filter((entry) => !openOnly || entry.status !== STATUS_CLOSED)
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ root: info.root, entries }, null, 2)}\n`)
    return
  }
  if (shown.length === 0) {
    process.stdout.write(openOnly ? '当前没有进行中的交接\n' : '索引还是空的\n')
    return
  }
  process.stdout.write(`${formatEntryList(shown, { root: info.root, showPaths: args.paths === true })}\n`)
}

function selectFrom(args, info, options = {}) {
  const skip = new Set(options.skip ?? [])
  return selectEntries(readEntries(info), info.root, selectorFrom({
    terms: args._,
    status: skip.has('status') ? undefined : args.status,
    name: skip.has('name') ? undefined : args.name,
    title: skip.has('title') ? undefined : args.title,
    workspace: skip.has('workspace') ? undefined : args.workspace,
    id: skip.has('id') ? undefined : args.id,
    since: args.since,
    before: args.before,
  }))
}

function describeMatches(matches) {
  return matches.map((item, index) => {
    const target = item.resolvedPath ?? item.entry.path
    return `  ${index + 1}. ${entryLabel(item.entry)} — ${item.entry.status} · ${item.entry.updated} — ${target}`
  }).join('\n')
}

function selectOne(args, info, options = {}) {
  const selected = selectFrom(args, info, options)
  if (selected.matches.length === 0) fail(`没有匹配的交接：${args._.join(' ') || '（无术语）'}`, 1)
  if (selected.matches.length > 1) {
    fail(`命中 ${selected.matches.length} 条，请用更精确的术语（支持 id 前缀）：\n${describeMatches(selected.matches)}`, 2)
  }
  return selected.matches[0]
}

async function cmdFind(args) {
  const info = catalog(args)
  const selected = selectFrom(args, info)
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ root: info.root, ...selected }, null, 2)}\n`)
    return
  }
  if (selected.matches.length === 0) {
    process.stdout.write('没有匹配的交接。\n')
    return
  }
  process.stdout.write(`${formatEntryList(selected.matches.map((item) => item.entry), { root: info.root, showPaths: args.paths === true })}\n`)
}

async function cmdShow(args) {
  const info = catalog(args)
  const match = selectOne(args, info)
  const abs = match.resolvedPath ?? match.entry.path
  const exists = existsSync(abs)
  const payload = { ...match.entry, id: entryId(match.entry), resolvedPath: abs, exists }
  if (args.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    return
  }
  const lines = []
  if (match.entry.name !== '') lines.push(`名称：${match.entry.name}`)
  lines.push(`标题：${match.entry.title}`)
  lines.push(`状态：${match.entry.status} · ${match.entry.updated}`)
  if (match.entry.workspace !== '') lines.push(`工作区：${match.entry.workspace}`)
  lines.push(`id：${payload.id}`)
  if (!exists) {
    lines.push(`文件：（缺失）${abs}`)
    process.stdout.write(`${lines.join('\n')}\n`)
    process.exitCode = 1
    return
  }
  const stat = statSync(abs)
  lines.push(`文件：${abs}（${Math.round((stat.size / 1024) * 10) / 10}KB）`)
  lines.push(`接棒码：${makeCodes(abs).short}`)
  try {
    const text = readFileSync(abs, 'utf8')
    lines.push(`七节：${sectionDigest(text)}`)
    const header = parseHeader(text) ?? {}
    const age = ageHours(header.created)
    if (age !== null && age >= 12) {
      lines.push(`提示：写于 ${age >= 48 ? `${Math.round(age / 24)} 天` : `${Math.round(age)} 小时`}前，接手前先跑 baton drift`)
    }
  } catch {
    // 读不动就只报文件本身
  }
  process.stdout.write(`${lines.join('\n')}\n`)
}

async function cmdSet(args) {
  const fields = ['name', 'title', 'workspace'].filter((key) => typeof args[key] === 'string')
  if (fields.length === 0) fail('set 至少给 --name / --title / --workspace 之一')
  const info = catalog(args)
  const match = selectOne(args, info, { skip: ['name', 'title', 'workspace'] })
  const abs = match.resolvedPath ?? match.entry.path
  if (!existsSync(abs)) fail(`文件不存在：${abs}`, 1)
  const text = readFileSync(abs, 'utf8').replace(/^\uFEFF/u, '')
  const header = parseHeader(text)
  if (header === null || !header.id || !header.created) fail(`目标不是有效的 baton:v1 交接文档：${abs}`, 1)
  const before = verifyDocument(text)
  if (!before.ok) fail(`现有交接文档校验不通过，拒绝改：${before.problems.join('; ')}`, 1)
  const next = applyMetadata(text, { name: args.name, title: args.title })
  const after = verifyDocument(next)
  if (!after.ok) fail(`改完校验不通过：${after.problems.join('; ')}`, 1)
  const tmp = `${abs}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, next, 'utf8')
    await rename(tmp, abs)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    fail(`写入失败，原文件未改动：${error instanceof Error ? error.message : String(error)}`, 1)
  }
  const title = typeof args.title === 'string' && args.title.trim() !== '' ? args.title.trim() : docTitle(next, basename(abs))
  const touched = await touchIndexEntry(info.root, abs, {
    title,
    name: args.name === undefined ? undefined : args.name,
    workspace: args.workspace,
  }).catch(() => ({ updated: false }))
  const out = {
    file: abs,
    title,
    name: args.name === undefined ? match.entry.name : args.name,
    registered: touched.updated === true,
  }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
}

async function cmdRm(args) {
  const mode = typeof args.doc === 'string' ? args.doc : 'keep'
  if (!['keep', 'archive', 'delete'].includes(mode)) fail('--doc 只能是 keep / archive / delete', 2)
  if (mode === 'delete' && args.yes !== true) fail('删除文件需要 --yes（只想摘索引就不用带 --doc delete）', 1)
  const info = catalog(args)
  const selected = selectFrom(args, info)
  if (selected.matches.length === 0) fail(`没有匹配的交接：${args._.join(' ') || '（无术语）'}`, 1)
  if (selected.matches.length > 1 && args.all !== true) {
    fail(`命中 ${selected.matches.length} 条，加 --all 才会一起处理：\n${describeMatches(selected.matches)}`, 2)
  }
  const open = selected.matches.filter((item) => item.entry.status !== STATUS_CLOSED)
  if (open.length > 0 && args.force !== true) {
    fail(`其中 ${open.length} 条还在用（进行中/已接手），先 close 或加 --force：\n${describeMatches(open)}`, 1)
  }
  const results = []
  for (const item of selected.matches) {
    const abs = item.resolvedPath ?? item.entry.path
    const row = { path: item.entry.path, label: entryLabel(item.entry), doc: 'kept' }
    if (!existsSync(abs)) {
      row.doc = 'missing'
      results.push(row)
      continue
    }
    if (mode === 'archive') {
      const moved = await archiveDocument(info.root, abs)
      row.doc = moved.moved ? `archived → ${moved.to}` : `未归档：${moved.reason}`
      if (!moved.moved && args.force !== true) {
        results.push(row)
        continue
      }
    } else if (mode === 'delete') {
      const deleted = await deleteDocument(info.root, abs)
      row.doc = deleted.deleted ? 'deleted' : `未删除：${deleted.reason}`
      if (!deleted.deleted) {
        results.push(row)
        continue
      }
    }
    results.push(row)
  }
  const droppable = results.filter((row) => !row.doc.startsWith('未'))
  const dropped = await removeIndexRows(info.root, droppable.map((row) => row.path))
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ root: info.root, mode, removedRows: dropped.removed, results }, null, 2)}\n`)
    return
  }
  for (const row of results) process.stdout.write(`- ${row.label}：文档 ${row.doc}\n`)
  process.stdout.write(`已从索引摘掉 ${dropped.removed} 条\n`)
}

async function cmdStatusSet(args, status) {
  const info = catalog(args)
  const match = selectOne(args, info)
  const abs = match.resolvedPath ?? match.entry.path
  const result = await touchIndexEntry(info.root, abs, { status })
  if (!result.updated) fail(`没改成：${result.reason}`, 1)
  process.stdout.write(`已更新索引：${entryLabel(match.entry)} → ${status}\n`)
}

async function cmdResolve(args) {
  const info = catalog(args)
  const entries = readEntries(info)
  const result = resolveIndex(entries)
  const decorate = (entry) => {
    const abs = resolveRowPath(info.root, entry.path)
    return { ...entry, resolvedPath: abs, exists: abs !== null && existsSync(abs) }
  }
  const payload = { root: info.root, ...result, candidates: (result.candidates ?? []).map(decorate) }
  if (result.kind === 'unique') payload.target = decorate(result.target)
  if (args.json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`)
    process.exitCode = result.kind === 'unique' && payload.target.exists ? 0 : result.kind === 'ambiguous' ? 2 : 1
    return
  }
  if (result.kind === 'unique') {
    const target = payload.target
    const staleDays = Number(args['stale-days']) > 0 ? Number(args['stale-days']) : undefined
    const stale = inspectIndex(entries, { staleDays }).stale.find((item) => item.entry.path === target.path)
    if (!target.exists) {
      process.stdout.write(`唯一在用的交接指向的文件不存在：${target.path}\n`)
      process.stdout.write('按规矩这要报告用户，不要自己找替代文件；可用 baton doctor 看全貌。\n')
      process.exitCode = 1
      return
    }
    const note = stale === undefined ? '' : `（${stale.days} 天没更新，可能已经过时）`
    process.stdout.write(`唯一目标：${target.resolvedPath}（${entryLabel(target)} · ${target.status} · ${target.updated}）${note}\n`)
    return
  }
  if (result.kind === 'ambiguous') {
    process.stdout.write(`存在 ${result.candidates.length} 份在用，无法代为选择：\n`)
    payload.candidates.forEach((entry, index) => {
      process.stdout.write(`  ${index + 1}. ${entryLabel(entry)} — ${entry.status} · ${entry.updated} — ${entry.resolvedPath}${entry.exists ? '' : '（文件缺失）'}\n`)
    })
    process.stdout.write('请向用户确认目标，或使用短码直接指定路径。\n')
    process.exitCode = 2
    return
  }
  process.stdout.write('当前没有在用（未关闭）的交接。\n')
  for (const entry of payload.candidates) process.stdout.write(`  参考：${entryLabel(entry)} · ${entry.status} · ${entry.updated} — ${entry.resolvedPath}\n`)
  process.exitCode = 1
}

async function cmdTouch(args) {
  const file = args._[0]
  if (!file) fail('touch 需要文件路径（或名称）')
  const status = typeof args.status === 'string' ? args.status : undefined
  if (status !== undefined && !STATUSES.includes(status)) fail(`--status 只能是 ${STATUSES.join(' / ')}`)
  const info = catalog(args)
  const result = await touchIndexEntry(info.root, file, status === undefined ? {} : { status })
  if (!result.updated) {
    if (result.reason === 'ambiguous') {
      const lines = (result.candidates ?? []).map((entry, index) => {
        const abs = resolveRowPath(info.root, entry.path)
        return `  ${index + 1}. ${entryLabel(entry)} — ${entry.status} · ${entry.updated} — ${abs ?? entry.path}`
      })
      fail(`「${file}」命中 ${result.candidates?.length ?? 0} 条，无法代为选择（用完整路径再试）：\n${lines.join('\n')}`, 2)
      return
    }
    fail(`没改成：${result.reason}`, 1)
  }
  process.stdout.write(`已更新索引：${file} → ${status ?? '仅刷新时间'}\n`)
}

async function cmdPrune(args) {
  const info = catalog(args)
  const olderThanDays = Number(args['older-than']) > 0 ? Number(args['older-than']) : 30
  const apply = args.apply === true
  const result = await pruneIndex(info.root, { olderThanDays, apply })
  if (result.candidates.length === 0) {
    process.stdout.write(`没有超过 ${olderThanDays} 天的已关闭条目\n`)
    return
  }
  if (!apply) {
    process.stdout.write(`可清理 ${result.candidates.length} 条（已关闭且超过 ${olderThanDays} 天）：\n`)
    for (const entry of result.candidates) process.stdout.write(`  ${entry.path} — ${entry.title} · ${entry.updated}\n`)
    process.stdout.write('确认无误后添加 --apply：目录树内的文档移入 archive/，别处的只摘索引行、不动文件。\n')
    return
  }
  process.stdout.write(`已移入 archive/ 共 ${result.moved.length} 份：\n`)
  for (const moved of result.moved) process.stdout.write(`  ${moved.from} → ${moved.to}\n`)
  if (result.keptInPlace.length > 0) {
    process.stdout.write(`另有 ${result.keptInPlace.length} 份文档不在交接目录内，只摘了索引行、文件保留在原处：\n`)
    for (const path of result.keptInPlace) process.stdout.write(`  ${path}\n`)
  }
}

const commands = {
  adopt: cmdAdopt,
  archive: cmdArchive,
  check: cmdCheck,
  close: (args) => cmdStatusSet(args, STATUS_CLOSED),
  code: cmdCode,
  doctor: cmdDoctor,
  drift: cmdDrift,
  entry: cmdEntry,
  find: cmdFind,
  init: cmdInit,
  list: cmdList,
  new: cmdNew,
  prune: cmdPrune,
  reopen: (args) => cmdStatusSet(args, STATUS_OPEN),
  resolve: cmdResolve,
  rm: cmdRm,
  scan: cmdScan,
  set: cmdSet,
  show: cmdShow,
  snippet: cmdSnippet,
  status: cmdStatus,
  sync: cmdSync,
  touch: cmdTouch,
  update: cmdUpdate,
  verify: cmdVerify,
  write: cmdWrite,
}

function main() {
  const argv = process.argv.slice(2)
  const command = argv[0]
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(
      '交接棒 baton CLI\n' +
        '  baton init [--dir <位置>] [--force]          首次使用：选定交接目录并写 location.json\n' +
        '  baton doctor [--json]                        体检：目录 / 索引 / 路由 / AGENTS.md 规则块\n' +
        '  baton snippet                                打印要贴进 AGENTS.md 的规则片段\n' +
        '  baton entry "<消息>" [--json]                识别接棒口令（⟦baton⟧ / <<baton>>）\n' +
        '  baton check --tokens N [--window M] [--json]\n' +
        '  baton write --json payload.json [--dir <文档目录>] [--catalog <索引目录>] [--dry-run] [--quiet]\n' +
        '  baton new --title "标题"                    写一份待填的骨架（不登记索引）\n' +
        '  baton adopt <文件...> [--status 进行中]      把已有的交接文档登记进索引\n' +
        '  baton scan [--roots a;b] [--adopt] [--depth 4]  扫出没登记的交接文档\n' +
        '  baton update <file> --json payload.json      就地改写七节，保留 id/created\n' +
        '  baton verify <file> [--strict] [--json]\n' +
        '  baton code <file> [--workspace .] [--long] [--json]\n' +
        '  baton archive <file> [--status 进行中]       校验后登记进索引\n' +
        '  baton list [--open] [--paths] [--json]       按状态分组列出（组内按时间倒序）\n' +
        '  baton find [术语] [--status S] [--since 7d] [--workspace W]  按选择器筛选\n' +
        '  baton show <术语|id> [--json]                看一条的详情与七节摘要\n' +
        '  baton set <术语> [--name X] [--title Y] [--workspace W]      改元数据（同步文档头）\n' +
        '  baton rm <术语> [--doc keep|archive|delete] [--yes] [--all]  摘索引，默认不动文件\n' +
        '  baton close <术语>                          把状态改成已关闭\n' +
        '  baton reopen <术语>                         把已关闭的改回进行中\n' +
        '  baton status [--stale-days 7] [--closed-days 30] [--max-closed 20] [--json]\n' +
        '  baton drift <file> [--workspace <目录>] [--stale-hours 12] [--force]\n' +
        '  baton resolve [--json]                       裸标记该接哪份（唯一 / 有歧义 / 没有）\n' +
        '  baton touch <file|路径> [--status 进行中|已接手|已关闭]\n' +
        '  baton sync [--fix]                           目录与索引对账\n' +
        '  baton prune [--older-than 30] [--apply]      已关闭且过期的条目归档\n',
    )
    return
  }
  const handler = commands[command]
  if (!handler) fail(`未知命令：${command}（--help 查看用法）`)
  const args = parseArgs(argv.slice(1))
  jsonMode = args.json === true
  Promise.resolve(handler(args)).catch((error) => fail(error instanceof Error ? error.message : String(error), 1))
}

main()



