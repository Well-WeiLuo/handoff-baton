#!/usr/bin/env node
/**
 * 交接棒 CLI · 零依赖
 *
 * 用法：
 *   baton check --tokens 300000 [--window 800000] [--json]
 *   baton init [--dir handoff]
 *   baton write --json payload.json [--dir handoff] [--no-archive]
 *   baton new --title "标题" [--dir handoff]
 *   baton verify <file>
 *   baton code <file> [--workspace .]
 *   baton archive <file> [--dir handoff]
 *   baton list [--dir handoff]
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve, join, basename } from 'node:path'
import { execFileSync } from 'node:child_process'

import {
  DEFAULT_DIR,
  DEFAULT_WINDOW,
  HANDOFF_RATIO,
  STATUS_CLOSED,
  STATUS_OPEN,
  STATUS_PICKED,
  STATUSES,
  WARN_RATIO,
  appendIndex,
  localIso,
  makeCodes,
  makeId,
  parseEntryMarker,
  parseHeader,
  parseIndex,
  pruneIndex,
  renderDocument,
  resolveIndex,
  syncIndex,
  touchIndexEntry,
  verifyDocument,
  writeHandoff,
} from '../lib/protocol.js'
import { inspectIndex } from '../lib/maintenance.js'
import { DEFAULT_STALE_HOURS, ageHours, parseKeyFiles, summarizeDrift } from '../lib/drift.js'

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
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  await mkdir(dir, { recursive: true })
  const indexPath = join(dir, 'INDEX.md')
  if (!existsSync(indexPath)) {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(indexPath, '# 交接索引\n\n> 每行一次交接。新窗口优先读最新一条。\n', 'utf8')
  }
  process.stdout.write(`交接目录就绪：${dir}\n`)
}

async function cmdWrite(args) {
  const payload = readPayload(args)
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const workspace = resolve(typeof args.workspace === 'string' ? args.workspace : process.cwd())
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
  const result = await writeHandoff(document, { dir, archive: args['no-archive'] !== true, cwd: workspace })
  if (args.quiet === true) {
    process.stdout.write(`${result.short}\n`)
  } else {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  }
  try {
    const indexPath = join(dir, 'INDEX.md')
    if (existsSync(indexPath)) {
      const report = inspectIndex(parseIndex(readFileSync(indexPath, 'utf8')))
      for (const hint of report.hints) process.stderr.write(`注意：${hint}\n`)
    }
  } catch {
    // 体检失败不影响已经写好的交接
  }
}

async function cmdNew(args) {
  const payload = {
    title: typeof args.title === 'string' ? args.title : '未命名交接',
    goal: '（待补）',
    status: '（待补）',
    files: '（待补）',
    blockers: '（无）',
    next: '（待补）',
    constraints: '（无）',
    evidence: '（无）',
  }
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  await mkdir(dir, { recursive: true })
  const stamp = new Date()
  const file = join(dir, `${makeId(stamp, payload.title)}.md`)
  const text = renderDocument({ ...payload, workspace: process.cwd(), git: gitHead(process.cwd()) })
  const { writeFile } = await import('node:fs/promises')
  await writeFile(file, text, 'utf8')
  process.stdout.write(`${JSON.stringify({ file, ...makeCodes(file) }, null, 2)}\n`)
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
  const payload = readPayload(args)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const header = parseHeader(text) ?? {}
  const title = typeof payload.title === 'string' && payload.title.trim() !== ''
    ? payload.title
    : (text.match(/^# 交接棒 · (.+)$/mu) ?? [])[1] ?? basename(target)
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
  await writeFile(target, next, 'utf8')
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const touched = await touchIndexEntry(dir, basename(target), { title }).catch(() => ({ updated: false }))
  const out = { file: target, title, indexPath: touched.updated ? join(dir, 'INDEX.md') : undefined, warnings: check.warnings }
  process.stdout.write(`${JSON.stringify(out, null, 2)}\n`)
}

async function cmdSync(args) {
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  if (!existsSync(dir)) fail(`交接目录不存在：${dir}`, 1)
  const files = readdirSync(dir).filter((name) => /\.md$/iu.test(name) && name !== 'INDEX.md')
  const docs = files.map((name) => {
    const text = readFileSync(join(dir, name), 'utf8').replace(/^\uFEFF/u, '')
    const title = ((text.match(/^# 交接棒 · (.+)$/mu) ?? [])[1] ?? basename(name, '.md')).trim()
    return { path: name, title }
  })
  const report = await syncIndex(dir, docs, { apply: args.fix === true })
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ dir, ...report }, null, 2)}\n`)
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
  if (!file) fail('code 需提供文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`找不到文件：${target}`, 1)
  const workspace = typeof args.workspace === 'string' ? resolve(args.workspace) : process.cwd()
  const relative = target.startsWith(workspace) ? target.slice(workspace.length + 1) : target
  const codes = makeCodes(relative.replace(/\\/gu, '/'), { displayPath: relative.replace(/\\/gu, '/') })
  if (args.json) process.stdout.write(`${JSON.stringify({ file: target, ...codes }, null, 2)}\n`)
  else if (args.long) process.stdout.write(`长码（跨模型，粘贴至新对话首条消息）：\n${codes.long}\n`)
  else {
    process.stdout.write(`短码（同一模型，粘贴至新会话首条消息）：\n${codes.short}\n`)
    process.stdout.write(`\n仅发送标记 ${codes.bare} 亦可：表示接手 handoff/INDEX.md 中处于进行中的那一份（多份时将列出候选）。\n`)
    process.stdout.write('跨模型，或对方未安装本技能时，添加 --long 输出长码。\n')
  }
}

async function cmdEntry(args) {
  const text = args._.length > 0
    ? args._.join(' ')
    : (typeof args.text === 'string' ? args.text : readFileSync(0, 'utf8'))
  const parsed = parseEntryMarker(text)
  if (args.json || !parsed.active) {
    process.stdout.write(`${JSON.stringify(parsed)}\n`)
    process.exit(parsed.active ? 0 : 1)
  }
  process.stdout.write(`已识别接棒口令（标记 ${parsed.marker}）\n`)
  process.stdout.write(parsed.path ? `目标：${parsed.path}\n` : '目标：未指定，使用 baton resolve 确定（多份时将列出候选）\n')
}

async function cmdArchive(args) {
  const file = args._[0]
  if (!file) fail('archive 需提供文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`找不到文件：${target}`, 1)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const result = verifyDocument(text)
  if (!result.ok) fail(`文档未通过校验，已拒绝归档：${result.problems.join('; ')}`, 1)
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const header = parseHeader(text) ?? {}
  const title = (text.match(/^# 交接棒 · (.+)$/mu) ?? [])[1] ?? basename(target)
  const indexPath = await appendIndex(dir, basename(target), { title, status: '进行中', date: header.created?.slice(0, 10) })
  process.stdout.write(`已写入索引：${indexPath}\n`)
}

async function cmdDrift(args) {
  const file = args._[0]
  if (!file) fail('drift 需要文件路径')
  const target = resolve(file)
  if (!existsSync(target)) fail(`未找到文件：${target}`, 1)
  const text = readFileSync(target, 'utf8').replace(/^\uFEFF/u, '')
  const header = parseHeader(text) ?? {}
  const workspace = resolve(dirname(target), '..')
  const staleHours = Number(args['stale-hours']) > 0 ? Number(args['stale-hours']) : DEFAULT_STALE_HOURS
  const age = ageHours(header.created)
  const created = Date.parse(String(header.created ?? ''))

  const files = parseKeyFiles(text).map((relPath) => {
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

  const report = summarizeDrift({
    doc: basename(target),
    ageHours: age,
    files,
    git,
    staleHours,
    force: args.force === true,
  })

  if (args.json) {
    process.stdout.write(`${JSON.stringify({ file: target, ...report }, null, 2)}\n`)
  } else {
    process.stdout.write(`检查：${basename(target)}\n`)
    process.stdout.write(`${report.summary}\n`)
    for (const detail of report.details) process.stdout.write(`· ${detail}\n`)
    if (report.advice !== '') process.stdout.write(`建议：${report.advice}\n`)
  }
  process.exitCode = report.level === 'drift' ? 2 : 0
}

async function cmdStatus(args) {
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const indexPath = join(dir, 'INDEX.md')
  if (!existsSync(indexPath)) {
    process.stdout.write('暂无索引。可执行 baton init 创建，或直接使用 baton write 编写第一份。\n')
    return
  }
  const entries = parseIndex(readFileSync(indexPath, 'utf8'))
  const report = inspectIndex(entries, {
    staleDays: args['stale-days'],
    closedDays: args['closed-days'],
    maxClosed: args['max-closed'],
  })
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ dir, ...report }, null, 2)}\n`)
    return
  }
  process.stdout.write(`交接索引：${report.summary}\n`)
  if (report.hints.length === 0) {
    process.stdout.write('没有滞留项，也没有需要清理的条目。\n')
    return
  }
  for (const hint of report.hints) process.stdout.write(`· ${hint}\n`)
}

async function cmdList(args) {
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  if (!existsSync(dir)) fail(`交接目录不存在：${dir}`, 1)
  const files = readdirSync(dir).filter((name) => /\.md$/iu.test(name) && name !== 'INDEX.md').sort().reverse()
  if (files.length === 0) {
    process.stdout.write('暂无交接文档\n')
    return
  }
  const indexPath = join(dir, 'INDEX.md')
  const entries = existsSync(indexPath) ? parseIndex(readFileSync(indexPath, 'utf8')) : []
  const byPath = new Map(entries.map((entry) => [entry.path, entry]))
  const openOnly = args.open === true
  const rows = files
    .filter((name) => !openOnly || (byPath.get(name)?.status ?? STATUS_OPEN) !== STATUS_CLOSED)
    .map((name) => {
      const entry = byPath.get(name)
      return entry ? `${name} — ${entry.status} · ${entry.updated}` : `${name} — 未登记`
    })
  if (rows.length === 0) {
    process.stdout.write('当前没有进行中的交接\n')
    return
  }
  for (const row of rows) process.stdout.write(`${row}\n`)
}

async function cmdResolve(args) {
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const indexPath = join(dir, 'INDEX.md')
  if (!existsSync(indexPath)) fail(`还没有索引：${indexPath}`, 1)
  const entries = parseIndex(readFileSync(indexPath, 'utf8'))
  const result = resolveIndex(entries)
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ dir, ...result }, null, 2)}\n`)
    process.exitCode = result.kind === 'unique' ? 0 : result.kind === 'ambiguous' ? 2 : 1
    return
  }
  if (result.kind === 'unique') {
    const { target } = result
    const staleDays = Number(args['stale-days']) > 0 ? Number(args['stale-days']) : undefined
    const stale = inspectIndex(entries, { staleDays }).stale.find((item) => item.entry.path === target.path)
    const note = stale === undefined ? '' : `（${stale.days} 天没更新，可能已经过时）`
    process.stdout.write(`唯一目标：${target.path}（${target.title} · ${target.status} · ${target.updated}）${note}\n`)
    return
  }
  if (result.kind === 'ambiguous') {
    process.stdout.write(`存在 ${result.candidates.length} 份在用，无法代为选择：\n`)
    result.candidates.forEach((entry, index) => {
      process.stdout.write(`  ${index + 1}. ${entry.path} — ${entry.title} · ${entry.status} · ${entry.updated}\n`)
    })
    process.stdout.write('请向用户确认目标，或使用短码直接指定路径。\n')
    process.exitCode = 2
    return
  }
  process.stdout.write('当前没有在用（未关闭）的交接。\n')
  for (const entry of result.candidates) process.stdout.write(`  参考：${entry.path} — ${entry.title} · ${entry.status} · ${entry.updated}\n`)
  process.exitCode = 1
}

async function cmdTouch(args) {
  const file = args._[0]
  if (!file) fail('touch 需要文件路径')
  const status = typeof args.status === 'string' ? args.status : undefined
  if (status !== undefined && !STATUSES.includes(status)) fail(`--status 只能是 ${STATUSES.join(' / ')}`)
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const relative = basename(resolve(file))
  const result = await touchIndexEntry(dir, relative, status === undefined ? {} : { status })
  if (!result.updated) fail(`没改成：${result.reason}`, 1)
  process.stdout.write(`已更新索引：${relative} → ${status ?? '仅刷新时间'}\n`)
}

async function cmdPrune(args) {
  const dir = resolve(typeof args.dir === 'string' ? args.dir : DEFAULT_DIR)
  const olderThanDays = Number(args['older-than']) > 0 ? Number(args['older-than']) : 30
  const apply = args.apply === true
  const result = await pruneIndex(dir, { olderThanDays, apply })
  if (result.candidates.length === 0) {
    process.stdout.write(`没有超过 ${olderThanDays} 天的已关闭条目\n`)
    return
  }
  if (!apply) {
    process.stdout.write(`可清理 ${result.candidates.length} 条（已关闭且超过 ${olderThanDays} 天）：\n`)
    for (const entry of result.candidates) process.stdout.write(`  ${entry.path} — ${entry.title} · ${entry.updated}\n`)
    process.stdout.write('确认无误后添加 --apply：移入 handoff/archive/，不删除。\n')
    return
  }
  process.stdout.write(`已移入 archive/ 共 ${result.moved.length} 份：\n`)
  for (const moved of result.moved) process.stdout.write(`  ${moved.from} → ${moved.to}\n`)
}

const commands = {
  check: cmdCheck,
  entry: cmdEntry,
  init: cmdInit,
  write: cmdWrite,
  new: cmdNew,
  update: cmdUpdate,
  verify: cmdVerify,
  code: cmdCode,
  archive: cmdArchive,
  list: cmdList,
  status: cmdStatus,
  drift: cmdDrift,
  resolve: cmdResolve,
  touch: cmdTouch,
  sync: cmdSync,
  prune: cmdPrune,
}

function main() {
  const argv = process.argv.slice(2)
  const command = argv[0]
  if (!command || command === '--help' || command === '-h') {
    process.stdout.write(
      '交接棒 baton CLI\n' +
        '  baton entry "<消息>" [--json]            识别接棒口令（⟦baton⟧ / <<baton>>）\n' +
        '  baton check --tokens N [--window M] [--json]\n' +
        '  baton init [--dir handoff]\n' +
        '  baton write --json payload.json [--dir handoff] [--no-archive] [--dry-run] [--quiet]\n' +
        '  baton new --title "标题" [--dir handoff]\n' +
        '  baton update <file> --json payload.json [--dir handoff]    就地改写七节，保留 id/created\n' +
        '  baton verify <file> [--strict] [--json]\n' +
        '  baton code <file> [--workspace .] [--long] [--json]\n' +
        '  baton archive <file> [--dir handoff]\n' +
        '  baton list [--open] [--dir handoff]\n' +
        '  baton status [--stale-days 7] [--closed-days 30] [--max-closed 20] [--json]\n' +
        '  baton drift <file> [--stale-hours 12] [--force] [--json]   接手前核对地面有没有动过\n' +
        '  baton resolve [--dir handoff] [--json]    裸标记该接哪份（唯一 / 有歧义 / 没有）\n' +
        '  baton touch <file> [--status 进行中|已接手|已关闭] [--dir handoff]\n' +
        '  baton sync [--fix] [--dir handoff]             目录与索引对账\n' +
        '  baton prune [--older-than 30] [--apply] [--dir handoff]\n',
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
