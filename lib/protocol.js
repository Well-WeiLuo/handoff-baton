/**
 * 交接棒 v1 协议核心实现（零依赖，Node >= 20）
 *
 * 一个交接文档 = HTML 注释头（机读）+ 七个章节（人读/模型读）。
 * 任何模型只要能读写文件，就能生成和消费这个格式。
 */
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

export const PROTOCOL_VERSION = 'baton:v1'

export const SECTIONS = [
  ['goal', '目标 / Goal'],
  ['status', '现状 / Status'],
  ['files', '关键文件 / Key files'],
  ['blockers', '卡点与风险 / Blockers'],
  ['next', '下一步 / Next'],
  ['constraints', '约束 / Constraints'],
  ['evidence', '证据 / Evidence'],
]

export const DEFAULT_DIR = 'handoff'
export const DEFAULT_WINDOW = 800000
export const WARN_RATIO = 0.6
export const HANDOFF_RATIO = 0.8

/** 本地时间 + 时区偏移，如 2026-11-29T00:41:43+08:00 */
export function localIso(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const offset = -date.getTimezoneOffset()
  const sign = offset >= 0 ? '+' : '-'
  const abs = Math.abs(offset)
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`
  )
}

/** 展示用路径：工作区内用相对路径，否则绝对路径。 */
export function displayPath(file, base = process.cwd()) {
  const rel = relative(resolve(base), resolve(file))
  if (!rel.startsWith('..') && !rel.includes(':')) return rel.replace(/\\/gu, '/')
  return file.replace(/\\/gu, '/')
}

/** 工作区标识：只写工作区名或相对路径，绝不写绝对路径（防止把本机目录结构带进文档）。 */
export function workspaceLabel(workspace, base = process.cwd()) {
  const raw = typeof workspace === 'string' ? workspace.trim() : ''
  if (raw === '') return '.'
  const abs = resolve(raw)
  const name = basename(abs)
  const rel = relative(resolve(base), abs)
  if (rel === '' || rel === '.') return name || '.'
  if (!rel.startsWith('..') && !/^[A-Za-z]:/u.test(rel)) return rel.replace(/\\/gu, '/')
  return name || '.'
}

/** 把任意标题压成安全文件名片段；保留中文。 */
export function slugify(input, fallback = 'handoff') {
  const text = String(input ?? '')
    .trim()
    .replace(/[\s/\\:*?"<>|]+/gu, '-')
    .replace(/[^\p{L}\p{N}\-_]/gu, '')
    .replace(/-{2,}/gu, '-')
    .replace(/^-|-$/gu, '')
  return text.slice(0, 48) || fallback
}

/** 20261129-0045-标题 */
export function makeId(date, slug) {
  const d = date instanceof Date ? date : new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`
  return `${stamp}-${slugify(slug)}`
}

/** 打码：密钥、Bearer、常见 token 形态。 */
export function sanitize(text) {
  return String(text ?? '')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gu, 'sk-***')
    .replace(/\b(ghp|github_pat)_[A-Za-z0-9_]{8,}/gu, '$1_***')
    .replace(/\b(AKIA|ASIA)[A-Z0-9]{12,}/gu, '$1***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]{12,}/giu, '$1***')
    .replace(/((?:api[_-]?key|token|secret|password)\s*[:=]\s*)["']?[A-Za-z0-9._\-]{8,}["']?/giu, '$1***')
}

function toList(value) {
  if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean)
  if (typeof value === 'string') {
    return value
      .split(/\r?\n/u)
      .map((line) => line.replace(/^\s*(?:[-*]|\d+[.)])\s*/u, '').trim())
      .filter(Boolean)
  }
  return []
}

function bullets(items, empty = '（无）') {
  const list = toList(items)
  if (list.length === 0) return `- ${empty}`
  return list.map((item) => `- ${sanitize(item)}`).join('\n')
}

/** 生成交接文档全文。 */
export function renderDocument(input) {
  const created = input.created ?? localIso()
  const id = input.id ?? makeId(new Date(created), input.title ?? 'handoff')
  const header = [
    `<!-- ${PROTOCOL_VERSION}`,
    `id: ${id}`,
    `created: ${created}`,
    ...input.updated ? [`updated: ${sanitize(input.updated)}`] : [],
    `workspace: ${sanitize(workspaceLabel(input.workspace, input.base ?? process.cwd()))}`,
    `git: ${sanitize(input.git ?? 'none')}`,
    `model: ${sanitize(input.model ?? 'unknown')}`,
    `session: ${sanitize(input.session ?? 'none')}`,
    '-->',
  ].join('\n')

  const body = SECTIONS.map(([key, label], index) => {
    const value = input[key]
    const rendered = key === 'goal' ? sanitize(toList(value)[0] ?? value ?? '（待补）') : bullets(value)
    return `## ${index + 1}. ${label}\n\n${rendered}`
  }).join('\n\n')

  return `${header}\n\n# 交接棒 · ${sanitize(input.title ?? '未命名交接')}\n\n${body}\n`
}

/** 解析头部字段。 */
export function parseHeader(text) {
  const match = String(text).match(/<!--\s*baton:v1\s*([\s\S]*?)-->/u)
  if (!match) return null
  const fields = {}
  for (const line of match[1].split(/\r?\n/u)) {
    const idx = line.indexOf(':')
    if (idx <= 0) continue
    fields[line.slice(0, idx).trim()] = line.slice(idx + 1).trim()
  }
  return fields
}

/** 校验文档是否符合协议。problems 是硬错（不通过），warnings 是建议（不拦，`--strict` 才拦）。 */
export function verifyDocument(text) {
  const problems = []
  const warnings = []
  if (!text || typeof text !== 'string') return { ok: false, problems: ['empty document'], warnings }
  const header = parseHeader(text)
  if (!header) problems.push('missing baton:v1 header')
  else if (!header.id || !header.created) problems.push('header missing id/created')

  SECTIONS.forEach(([, label], index) => {
    const heading = `## ${index + 1}. ${label}`
    const at = text.indexOf(heading)
    if (at < 0) {
      problems.push(`missing section: ${heading}`)
      return
    }
    const rest = text.slice(at + heading.length)
    const nextAt = rest.search(/\n## /u)
    const content = (nextAt < 0 ? rest : rest.slice(0, nextAt)).trim()
    if (content.length < 2) problems.push(`section empty: ${heading}`)
    else if (/（待补）|\(TODO\)/iu.test(content)) warnings.push(`section still a placeholder: ${heading}`)
  })

  const size = Buffer.byteLength(text, 'utf8')
  if (size > 64 * 1024) problems.push('document larger than 64KB; trim before handoff')
  else if (size > 8 * 1024) warnings.push(`document is ${Math.round(size / 1024)}KB; 8KB is the recommended ceiling`)
  return { ok: problems.length === 0, problems, warnings }
}

/**
 * 接棒口令：新消息第一个非空行以标记开头，才认为这次启动了交接。
 * 正常输入法打不出 ⟦⟧，所以几乎不会误触；ASCII 别名留给吞符号的编辑器。
 */
export const ENTRY_MARKER = '⟦baton⟧'
export const ENTRY_ALIASES = ['<<baton>>', '[[baton]]']

/**
 * 判断一条消息是不是接棒口令。
 * 只看第一个非空行：以标记开头才算，否则一律当普通对话（技能视为不存在）。
 */
export function parseEntryMarker(text) {
  const first = String(text ?? '')
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== '')
  if (!first) return { active: false }
  const marker = [ENTRY_MARKER, ...ENTRY_ALIASES].find((m) => first.startsWith(m))
  if (!marker) return { active: false }
  const rest = first.slice(marker.length).trim()
  return { active: true, marker, path: rest === '' ? undefined : rest }
}

/** 生成接棒码：带路径的短码 + 裸标记 + 自解释长码。 */
export function makeCodes(file, options = {}) {
  const display = options.displayPath ?? file
  const short = `${ENTRY_MARKER} ${display}`
  const bare = ENTRY_MARKER
  const long = [
    `${ENTRY_MARKER} 读 ${display}（交接棒 v1 协议），从「下一步」第 1 条继续。`,
    '- 只按「关键文件」读真正需要的文件，别全量加载',
    '- 动文件前先跟我确认',
  ].join('\n')
  return { short, bare, long }
}

/**
 * 索引维护：状态三态 + 更新时间 + 唯一/歧义解析。
 *
 * 行格式（v2）：`- [标题](相对路径) — 进行中 · 2026-11-29T09:50`
 * v1 行（`· 2026-11-29`，只有日期）照读，时间按当天 00:00 算。
 */
export const STATUS_OPEN = '进行中'
export const STATUS_PICKED = '已接手'
export const STATUS_CLOSED = '已关闭'
export const STATUSES = [STATUS_OPEN, STATUS_PICKED, STATUS_CLOSED]

const INDEX_HEADING = '# 交接索引'
const INDEX_NOTE = '> 每行一次交接。「进行中」「已接手」都算在用，新窗口接最近更新的那份。'

/** 索引用到分钟的时间戳。 */
export function formatUpdated(date = new Date()) {
  return localIso(date).slice(0, 16)
}

/** 生成一行索引。 */
export function formatIndexLine({ title, path, status = STATUS_OPEN, updated = formatUpdated() }) {
  return `- [${title}](${path}) — ${status} · ${updated}`
}

/** 解析一行索引；不是索引行返回 null。 */
export function parseIndexLine(line) {
  const match = String(line ?? '').match(/^\s*-\s*\[([^\]]*)\]\(([^)]*)\)\s*—\s*([^·\n]+?)\s*(?:·\s*([^\n]+?))?\s*$/u)
  if (!match) return null
  const [, title, path, status, updated] = match
  return {
    title: title.trim(),
    path: path.trim(),
    status: status.trim(),
    updated: (updated ?? '').trim(),
    raw: line,
  }
}

/** 去掉 UTF-8 BOM：Windows 编辑器保存的文件常带。 */
function stripBom(text) {
  return String(text ?? '').replace(/^\uFEFF/u, '')
}

/** 取整份索引里的所有条目。 */
export function parseIndex(text) {
  const entries = []
  for (const line of stripBom(text).split(/\r?\n/u)) {
    const entry = parseIndexLine(line)
    if (entry) entries.push(entry)
  }
  return entries
}

/** 条目时间（毫秒）；缺时间或写坏的算 0。 */
export function indexTime(entry) {
  const raw = String(entry?.updated ?? '').trim()
  if (raw === '') return 0
  const normalized = /^\d{4}-\d{2}-\d{2}$/u.test(raw) ? `${raw}T00:00` : raw
  const stamp = Date.parse(normalized)
  return Number.isFinite(stamp) ? stamp : 0
}

function indexRows(text) {
  return stripBom(text)
    .split(/\r?\n/u)
    .filter((row) => row.trim() !== '' && !row.startsWith('#') && !row.startsWith('>'))
}

function joinIndex(rows) {
  return `${[INDEX_HEADING, '', INDEX_NOTE, '', ...rows].join('\n')}\n`
}

/** 写临时文件再 rename：同一目录内原子替换，崩溃不会留半截索引。 */
async function atomicWrite(path, text) {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, path)
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => {})
    throw error
  }
}

/**
 * 索引锁：目录当锁（mkdir 原子）。拿不到就等一小会儿；
 * 超时后照常执行——宁可偶尔并写，也不把用户的命令卡死。
 */
async function withIndexLock(dir, run) {
  const lock = join(dir, '.index.lock')
  const deadline = Date.now() + 1500
  for (;;) {
    try {
      await mkdir(lock)
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') return run()
      if (Date.now() >= deadline) return run()
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  try {
    return await run()
  } finally {
    await rm(lock, { force: true, recursive: true }).catch(() => {})
  }
}

/** 追加索引行（幂等：同一路径只保留一行，新行排末尾）。 */
export async function appendIndex(dir, file, meta = {}) {
  const indexPath = join(dir, 'INDEX.md')
  const relative = meta.relative ?? file
  const line = formatIndexLine({
    title: meta.title ?? relative,
    path: relative,
    status: meta.status ?? STATUS_OPEN,
    updated: meta.updated ?? formatUpdated(),
  })
  await mkdir(dir, { recursive: true })
  await withIndexLock(dir, async () => {
    const existing = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : ''
    const rows = indexRows(existing).filter((row) => parseIndexLine(row)?.path !== relative)
    await atomicWrite(indexPath, joinIndex([...rows, line]))
  })
  return indexPath
}

/**
 * 改某一行的状态/时间。文件和索引都在才改；找不到返回 updated:false，交给调用方决定怎么提示。
 */
export async function touchIndexEntry(dir, file, patch = {}) {
  const indexPath = join(dir, 'INDEX.md')
  if (!existsSync(indexPath)) return { updated: false, reason: '缺少 INDEX.md' }
  const result = await withIndexLock(dir, async () => {
    const text = await readFile(indexPath, 'utf8')
    let hit = false
    const rows = stripBom(text).split(/\r?\n/u).map((line) => {
      const entry = parseIndexLine(line)
      if (hit || entry === null || entry.path !== file) return line
      hit = true
      return formatIndexLine({
        title: patch.title ?? entry.title,
        path: entry.path,
        status: patch.status ?? entry.status,
        updated: patch.updated ?? formatUpdated(),
      })
    })
    if (!hit) return { updated: false, reason: '索引里没有这一条' }
    await atomicWrite(indexPath, rows.join('\n'))
    return { updated: true, indexPath }
  })
  return result
}

/**
 * 裸标记该接哪份：没关闭的都算在用，按更新时间从新到旧。
 * 只有一份 → unique；多份 → ambiguous（调用方必须列候选来问）；纯没有 → none。
 */
export function resolveIndex(entries, options = {}) {
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 5
  const byTime = (a, b) => indexTime(b) - indexTime(a)
  const live = entries.filter((entry) => entry.status !== STATUS_CLOSED).sort(byTime)
  if (live.length === 1) return { kind: 'unique', target: live[0], candidates: live }
  if (live.length > 1) return { kind: 'ambiguous', candidates: live }
  const all = [...entries].sort(byTime).slice(0, limit)
  return { kind: 'none', candidates: all }
}

/**
 * 清理：已关闭且更新时间早于 N 天的条目。
 * apply 时把文档挪进 `handoff/archive/`（不删），并从索引里去掉那几行。
 */
export async function pruneIndex(dir, options = {}) {
  const olderThanDays = Number(options.olderThanDays) > 0 ? Number(options.olderThanDays) : 30
  const apply = options.apply === true
  const indexPath = join(dir, 'INDEX.md')
  if (!existsSync(indexPath)) return { candidates: [], moved: [], indexPath: null }
  const text = await readFile(indexPath, 'utf8')
  const entries = parseIndex(text)
  const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000
  const candidates = entries.filter((entry) => entry.status === STATUS_CLOSED
    && indexTime(entry) > 0
    && indexTime(entry) < cutoff)
  if (!apply || candidates.length === 0) return { candidates, moved: [], indexPath }
  const archiveDir = join(dir, 'archive')
  await mkdir(archiveDir, { recursive: true })
  const moved = []
  for (const entry of candidates) {
    const from = join(dir, entry.path)
    const to = join(archiveDir, basename(entry.path))
    if (existsSync(from)) {
      await rename(from, to)
      moved.push({ from: entry.path, to: `archive/${basename(entry.path)}` })
    }
  }
  const dropped = new Set(candidates.map((entry) => entry.path))
  const rows = indexRows(text).filter((row) => {
    const entry = parseIndexLine(row)
    return entry === null || !dropped.has(entry.path)
  })
  await withIndexLock(dir, () => atomicWrite(indexPath, joinIndex(rows)))
  return { candidates, moved, indexPath }
}

/**
 * 比对目录里的文档与索引，找出三类漂移：文件没登记、索引指向已删文件、标题不一致。
 * @param entries - parseIndex 的结果。
 * @param docs - [{ path, title? }]，由调用方扫目录得到。
 */
export function classifyIndex(entries, docs) {
  const indexed = new Map((entries ?? []).map((entry) => [entry.path, entry]))
  const files = new Map((docs ?? []).map((doc) => [doc.path, doc]))
  const unregistered = (docs ?? []).filter((doc) => !indexed.has(doc.path)).map((doc) => doc.path)
  const missingFiles = (entries ?? []).filter((entry) => !files.has(entry.path)).map((entry) => entry.path)
  const titleMismatch = []
  for (const entry of entries ?? []) {
    const doc = files.get(entry.path)
    if (doc?.title !== undefined && doc.title !== '' && doc.title !== entry.title) {
      titleMismatch.push({ path: entry.path, indexTitle: entry.title, docTitle: doc.title })
    }
  }
  return { unregistered, missingFiles, titleMismatch }
}

/**
 * 修漂移：把目录里的文档与索引对齐。
 * apply=false 只报告；apply=true 删掉指向已删文件的行、改正标题、补登记新文件。
 */
export async function syncIndex(dir, docs, options = {}) {
  const indexPath = join(dir, 'INDEX.md')
  const entries = existsSync(indexPath) ? parseIndex(await readFile(indexPath, 'utf8')) : []
  const drift = classifyIndex(entries, docs)
  const changed = drift.unregistered.length + drift.missingFiles.length + drift.titleMismatch.length
  if (options.apply !== true || changed === 0) return { ...drift, changed, applied: false }
  await withIndexLock(dir, async () => {
    const text = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : ''
    const missing = new Set(drift.missingFiles)
    const fixTitle = new Map(drift.titleMismatch.map((item) => [item.path, item.docTitle]))
    const rows = indexRows(text)
      .filter((row) => {
        const entry = parseIndexLine(row)
        return entry === null || !missing.has(entry.path)
      })
      .map((row) => {
        const entry = parseIndexLine(row)
        if (entry === null) return row
        const title = fixTitle.get(entry.path)
        return title === undefined ? row : formatIndexLine({ ...entry, title })
      })
    const additions = drift.unregistered.map((path) => formatIndexLine({
      title: docs.find((doc) => doc.path === path)?.title ?? path,
      path,
      status: STATUS_OPEN,
    }))
    await atomicWrite(indexPath, joinIndex([...rows, ...additions]))
  })
  return { ...drift, changed, applied: true }
}

/** 写文档 + 可选归档索引，返回路径与接棒码。 */
export async function writeHandoff(input, options = {}) {
  const dir = resolve(options.dir ?? DEFAULT_DIR)
  await mkdir(dir, { recursive: true })
  const stamp = new Date()
  const baseId = input.id ?? makeId(stamp, input.title ?? 'handoff')
  let id = baseId
  for (let n = 2; existsSync(join(dir, `${id}.md`)); n += 1) id = `${baseId}-${n}`
  const file = join(dir, `${id}.md`)
  const text = renderDocument({ ...input, id })
  const check = verifyDocument(text)
  if (!check.ok) {
    const error = new Error(`generated document failed verification: ${check.problems.join('; ')}`)
    error.problems = check.problems
    throw error
  }
  await writeFile(file, text, 'utf8')
  let indexPath = null
  if (options.archive !== false) {
    indexPath = await appendIndex(dir, basename(file), {
      title: input.title ?? id,
      status: '进行中',
      date: localIso(stamp).slice(0, 10),
    })
  }
  const display = options.relativePath ?? displayPath(file, options.cwd ?? process.cwd())
  return { file, dir, indexPath, ...makeCodes(display) }
}

/** 兼容旧前缀；目录本身不作为文档。 */
export function isHandoffFile(name) {
  return /\.md$/iu.test(name)
}

export { dirname }
