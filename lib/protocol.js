/**
 * 交接棒 v1 协议核心实现（零依赖，Node >= 20）
 *
 * 一个交接文档 = HTML 注释头（机读）+ 七个章节（人读/模型读）。
 * 任何模型只要能读写文件，就能生成和消费这个格式。
 */
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'

import { normalizeKey, resolveRowPath, toIndexPath } from './paths.js'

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

/** 打码：密钥、Bearer、常见 token 形态、JWT、PEM 私钥。 */
export function sanitize(text) {
  return String(text ?? '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/gu, '[PRIVATE KEY REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/gu, 'eyJ***')
    .replace(/\b(sk|rk)_(live|test)_[A-Za-z0-9]{8,}/gu, '$1_$2_***')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/gu, 'sk-***')
    .replace(/\b(ghp|gho|ghs|ghu|github_pat)_[A-Za-z0-9_]{8,}/gu, '$1_***')
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{8,}/gu, 'xox*-***')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/gu, 'AIza***')
    .replace(/\bnpm_[A-Za-z0-9]{20,}/gu, 'npm_***')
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
  const name = normalizeName(input.name)
  const header = [
    `<!-- ${PROTOCOL_VERSION}`,
    `id: ${id}`,
    `created: ${created}`,
    ...input.updated ? [`updated: ${sanitize(input.updated)}`] : [],
    ...name ? [`name: ${sanitize(name)}`] : [],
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

  const subtitle = name === '' ? '' : `> 名称：${name}\n\n`
  return `${header}\n\n# 交接棒 · ${sanitize(input.title ?? '未命名交接')}\n\n${subtitle}${body}\n`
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

/** 章节正文是不是「什么都没写」：空、只有（无）、只有（待补）。 */
function isBlankContent(content) {
  const text = String(content ?? '')
    .replace(/^\s*(?:[-*+]\s*)?/u, '')
    .trim()
  if (text === '') return true
  return /^（(?:无|待补|none)）$/iu.test(text) || /^\(?(?:TODO|none)\)?$/iu.test(text)
}

/** 校验文档是否符合协议。problems 是硬错（不通过），warnings 是建议（不拦，`--strict` 才拦）。 */
export function verifyDocument(text) {
  const problems = []
  const warnings = []
  if (!text || typeof text !== 'string') return { ok: false, problems: ['empty document'], warnings }
  const header = parseHeader(text)
  if (!header) problems.push('missing baton:v1 header')
  else if (!header.id || !header.created) problems.push('header missing id/created')

  const blanks = new Set()
  SECTIONS.forEach(([key, label], index) => {
    const heading = `## ${index + 1}. ${label}`
    const at = text.indexOf(heading)
    if (at < 0) {
      problems.push(`missing section: ${heading}`)
      return
    }
    const rest = text.slice(at + heading.length)
    const nextAt = rest.search(/\n## /u)
    const content = (nextAt < 0 ? rest : rest.slice(0, nextAt)).trim()
    if (content.length < 2) {
      problems.push(`section empty: ${heading}`)
      blanks.add(key)
      return
    }
    if (isBlankContent(content)) blanks.add(key)
    else if (/（待补）|\(TODO\)/iu.test(content)) warnings.push(`section still a placeholder: ${heading}`)
  })

  // 空壳交接比没交接更危险：接手方会当真。四节里目标必须写，现状和下一步不能同时空。
  if (blanks.has('goal')) problems.push('goal is empty: a handoff without a goal cannot be picked up')
  if (blanks.has('status') && blanks.has('next')) problems.push('status and next are both empty: nothing done, nothing to do next')
  if (blanks.has('files')) warnings.push('key files is empty: the next session cannot verify anything')

  const nameIssue = nameProblem(header?.name)
  if (nameIssue !== null) warnings.push(nameIssue)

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
 * 从口令正文里取目标路径。
 *
 * 三种写法都认：
 *   1. markdown 链接：[标题](E:/a.md)
 *   2. 列表行直接贴过来：`baton交接测试 — 已接手 · 时间 · 工作区 — E:/…/x.md`，取行尾那个 .md 路径
 *   3. 纯路径 / 名称：原样返回（名称留给上层按 #名称 匹配）
 */
function extractPathFromTail(tail) {
  const text = String(tail ?? '').trim()
  if (text === '') return undefined
  const link = text.match(/\]\(([^)\s]+\.md)\)/iu)
  if (link) return link[1].trim()
  const end = text.toLowerCase().lastIndexOf('.md')
  if (end >= 0) {
    let start = end
    while (start > 0 && !/[\s—–·|()[\],;]/u.test(text[start - 1])) start -= 1
    const candidate = text.slice(start, end + 3).trim()
    if (candidate !== '' && /[\\/:]/u.test(candidate)) return candidate
  }
  return text
}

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
  return { active: true, marker, path: extractPathFromTail(rest) }
}

/** 扫描整条消息里的所有接棒口令行，并判断是不是合并请求。 */
export function parseEntryMarkers(text) {
  const markers = []
  for (const line of String(text ?? '').split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    const hit = [ENTRY_MARKER, ...ENTRY_ALIASES].find((m) => trimmed.startsWith(m))
    if (hit) markers.push({ marker: hit, path: extractPathFromTail(trimmed.slice(hit.length).trim()) })
  }
  const mergeWord = /合并|整合|\bmerge\b/iu.test(String(text ?? ''))
  return { active: markers.length > 0, targets: markers, mergeIntent: markers.length > 1 && mergeWord }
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

/** 名称（用户自定义副标题）上限，按字符数算。 */
export const NAME_MAX = 24
/** 名称里会破坏索引行/表格的字符。 */
const NAME_FORBIDDEN = /[·\]\[#|]/gu

/**
 * 规范化名称：去换行、合并空白、去掉会破坏索引行的字符、截到 24 字。
 * 空值返回空字符串（表示没起名）。
 */
export function normalizeName(input) {
  const raw = String(input ?? '')
    .replace(/[\r\n\t]+/gu, ' ')
    .replace(NAME_FORBIDDEN, '')
    .replace(/\s{2,}/gu, ' ')
    .trim()
  return [...raw].slice(0, NAME_MAX).join('').trim()
}

/** 名称是否可用（给 verify 用：不抛错，只报告）。 */
export function nameProblem(name) {
  if (typeof name !== 'string') return null
  const raw = name.trim()
  if (raw === '') return null
  if ([...raw].length > NAME_MAX) return `name longer than ${NAME_MAX} characters`
  if (NAME_FORBIDDEN.test(raw)) return 'name contains characters that break the index row (· ] [ # |)'
  if (/[\r\n\t]/u.test(raw)) return 'name contains line breaks'
  return null
}

/** 列表里怎么称呼一份交接：有名称就名称在前，没有就退回标题。 */
export function entryLabel(entry) {
  const name = String(entry?.name ?? '').trim()
  const title = String(entry?.title ?? '').trim()
  if (name === '') return title
  if (title === '' || title === name) return name
  return `${name} — ${title}`
}

const INDEX_HEADING = '# 交接索引'
const INDEX_NOTE = '> 全机唯一索引。「进行中」「已接手」都算在用，新窗口接最近更新的那份。文档可放在任意位置，用相对路径或绝对路径指向它。'

/** 新建索引时写入的骨架。 */
export function renderEmptyIndex() {
  return `${[INDEX_HEADING, '', INDEX_NOTE, ''].join('\n')}\n`
}

/** 索引用到分钟的时间戳。 */
export function formatUpdated(date = new Date()) {
  return localIso(date).slice(0, 16)
}

/**
 * 生成一行索引。
 * 行尾依次是：更新时间 · 工作区（可选）· #名称（可选）；两段都可省略，省略时与旧格式一致。
 */
export function formatIndexLine({ title, path, status = STATUS_OPEN, updated = formatUpdated(), workspace, name }) {
  const label = String(workspace ?? '').replace(/[\r\n]+/gu, ' ').replace(/\s*·\s*/gu, ' ').trim()
  const tag = normalizeName(name)
  let tail = ''
  if (label !== '') tail += ` · ${label}`
  if (tag !== '') tail += ` · #${tag}`
  return `- [${title}](${path}) — ${status} · ${updated}${tail}`
}

/**
 * 解析一行索引；不是索引行返回 null。
 * 兼容四种行：v1 只有日期、v2 到分钟、v3 带工作区、v4 再带 #名称。
 * 名称用 # 前缀标识，所以工作区为空时也不会把名称误读成工作区。
 */
export function parseIndexLine(line) {
  const match = String(line ?? '').match(
    /^\s*-\s*\[([^\]]*)\]\(([^)]*)\)\s*—\s*([^·\n]+?)\s*(?:·\s*([^·\n]+?))?\s*(?:·\s*([^·\n]+?))?\s*(?:·\s*([^\n]+?))?\s*$/u,
  )
  if (!match) return null
  const [, title, path, status, first, second, third] = match
  const tails = [first, second, third].map((value) => String(value ?? '').trim()).filter((value) => value !== '')
  const nameTail = tails.find((value) => value.startsWith('#'))
  const others = tails.filter((value) => !value.startsWith('#'))
  return {
    title: title.trim(),
    path: path.trim(),
    status: status.trim(),
    updated: others[0] ?? '',
    workspace: others.slice(1).join(' · '),
    name: nameTail === undefined ? '' : nameTail.replace(/^#+/u, '').trim(),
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

/** 锁文件：目录当锁（mkdir 原子），里面记持有者，超过 30 秒视为上一个进程崩了。 */
const LOCK_NAME = '.index.lock'
const LOCK_STALE_MS = 30_000

function lockWaitMs() {
  const value = Number(process.env.BATON_LOCK_WAIT_MS)
  return Number.isFinite(value) && value > 0 ? value : 5000
}

function lockAgeMs(lock) {
  try {
    const owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'))
    if (Number.isFinite(owner?.at)) return Date.now() - owner.at
  } catch {
    // 没有 owner.json 时退回目录时间
  }
  try {
    return Date.now() - statSync(lock).mtimeMs
  } catch {
    return Infinity
  }
}

/**
 * 索引锁：拿不到就等，等到超时如实失败，绝不无锁写入。
 *
 * 读-改-写必须整个包在锁里（加锁后再读索引），否则会覆盖别人的改动。
 */
async function withIndexLock(dir, run) {
  const lock = join(dir, LOCK_NAME)
  const deadline = Date.now() + lockWaitMs()
  for (;;) {
    try {
      await mkdir(lock)
      await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8').catch(() => {})
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      if (lockAgeMs(lock) > LOCK_STALE_MS) {
        await rm(lock, { recursive: true, force: true }).catch(() => {})
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(`索引被另一个 baton 进程锁着：${lock}。确认没有别的会话在写后，可删掉这个目录重试`)
      }
      await new Promise((done) => setTimeout(done, 50))
    }
  }
  try {
    return await run()
  } finally {
    await rm(lock, { recursive: true, force: true }).catch(() => {})
  }
}

/**
 * 追加索引行（幂等：同一文件只保留一行，新行排末尾）。
 *
 * @param root - 交接目录（INDEX.md 所在目录）。
 * @param file - 文档路径，可绝对可相对；落在目录树内就记相对路径，否则记绝对路径。
 * @param meta - title / status / updated / workspace / relative（强制指定行内路径）。
 */
export async function appendIndex(root, file, meta = {}) {
  const indexPath = join(root, 'INDEX.md')
  const abs = resolve(root, String(file ?? ''))
  const rowPath = meta.relative ?? toIndexPath(root, abs)
  const line = formatIndexLine({
    title: meta.title ?? basename(abs),
    path: rowPath,
    status: meta.status ?? STATUS_OPEN,
    updated: meta.updated ?? formatUpdated(),
    workspace: meta.workspace,
    name: meta.name,
  })
  const targetKey = normalizeKey(abs)
  await mkdir(root, { recursive: true })
  await withIndexLock(root, async () => {
    const existing = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : ''
    const rows = indexRows(existing).filter((row) => {
      const entry = parseIndexLine(row)
      if (entry === null) return true
      const resolved = resolveRowPath(root, entry.path)
      return resolved === null || normalizeKey(resolved) !== targetKey
    })
    await atomicWrite(indexPath, joinIndex([...rows, line]))
  })
  return indexPath
}

/**
 * 改某一行的状态/时间。
 *
 * 匹配优先级：解析后的绝对路径 → 名称 → 文件名（basename）。
 * 只有唯一命中才动手；命中多条时返回 ambiguous 与候选，交给调用方问用户——
 * 这和 resolveIndex 的规矩一致，避免两个项目里同名的 README.md 被改错。
 */
export async function touchIndexEntry(root, file, patch = {}) {
  const indexPath = join(root, 'INDEX.md')
  if (!existsSync(indexPath)) return { updated: false, reason: '缺少 INDEX.md' }
  const wanted = String(file ?? '').trim()
  const targetKey = normalizeKey(resolveRowPath(root, wanted) ?? resolve(root, wanted))
  const wantedBase = basename(wanted)

  return withIndexLock(root, async () => {
    const text = await readFile(indexPath, 'utf8')
    const lines = stripBom(text).split(/\r?\n/u)
    const parsed = lines.map((line) => parseIndexLine(line))
    const all = parsed
      .map((entry, index) => (entry === null ? null : { index, entry, resolved: resolveRowPath(root, entry.path) }))
      .filter((item) => item !== null)

    const byPath = all.filter((item) => item.resolved !== null && normalizeKey(item.resolved) === targetKey)
    const byName = all.filter((item) => item.entry.name !== '' && item.entry.name === wanted)
    const byBase = all.filter((item) => basename(item.entry.path) === wantedBase)
    const hits = byPath.length > 0 ? byPath : byName.length > 0 ? byName : byBase

    if (hits.length === 0) return { updated: false, reason: '索引里没有这一条' }
    if (hits.length > 1) {
      return {
        updated: false,
        reason: 'ambiguous',
        candidates: hits.map((item) => item.entry),
      }
    }

    const hit = hits[0]
    const rows = lines.map((line, index) => {
      if (index !== hit.index) return line
      return formatIndexLine({
        title: patch.title ?? hit.entry.title,
        path: hit.entry.path,
        status: patch.status ?? hit.entry.status,
        updated: patch.updated ?? formatUpdated(),
        workspace: patch.workspace ?? hit.entry.workspace,
        name: patch.name ?? hit.entry.name,
      })
    })
    await atomicWrite(indexPath, rows.join('\n'))
    return { updated: true, indexPath }
  })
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
 * realpath 的安全包装：优先用原生实现。
 * Windows 上普通 realpathSync 不解析 junction，只有 .native 会，这里必须用 native。
 */
function safeRealPath(target) {
  try {
    const realpath = typeof realpathSync.native === 'function' ? realpathSync.native : realpathSync
    return realpath(target)
  } catch {
    return null
  }
}

/**
 * 这份文档能不能被搬走：只搬「真实路径」确实落在 catalog 里的普通文件。
 * 目录里挂了符号链接 / junction 时，真实路径会跑到外面，这时一律不搬。
 */
function isSafeToMove(rootReal, abs) {
  if (rootReal === null) return false
  const fileReal = safeRealPath(abs)
  const parentReal = safeRealPath(dirname(abs))
  if (fileReal === null || parentReal === null) return false
  try {
    if (lstatSync(abs).isSymbolicLink()) return false
  } catch {
    return false
  }
  const inside = (base, target) => {
    const rel = relative(base, target)
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  }
  return inside(rootReal, parentReal) && inside(rootReal, fileReal)
}

/**
 * 清理：已关闭且更新时间早于 N 天的条目。
 *
 * apply 时把 catalog 内（真实路径也在内的）文档挪进 `archive/`，只摘索引行；
 * 文档在别处、或路径经过符号链接/junction 时不动文件。
 * 整个读-改-写都在索引锁里，避免覆盖别人这期间写入的条目。
 */
export async function pruneIndex(root, options = {}) {
  const olderThanDays = Number(options.olderThanDays) > 0 ? Number(options.olderThanDays) : 30
  const apply = options.apply === true
  const indexPath = join(root, 'INDEX.md')
  if (!existsSync(indexPath)) return { candidates: [], moved: [], keptInPlace: [], indexPath: null }
  const cutoff = Date.now() - olderThanDays * 24 * 60 * 60 * 1000
  const expired = (entry) => entry.status === STATUS_CLOSED && indexTime(entry) > 0 && indexTime(entry) < cutoff

  if (!apply) {
    const candidates = parseIndex(await readFile(indexPath, 'utf8')).filter(expired)
    return { candidates, moved: [], keptInPlace: [], indexPath }
  }

  return withIndexLock(root, async () => {
    const text = await readFile(indexPath, 'utf8')
    const candidates = parseIndex(text).filter(expired)
    if (candidates.length === 0) return { candidates, moved: [], keptInPlace: [], indexPath }
    const archiveDir = join(root, 'archive')
    await mkdir(archiveDir, { recursive: true })
    const rootReal = safeRealPath(root)
    const moved = []
    const keptInPlace = []
    for (const entry of candidates) {
      const abs = resolveRowPath(root, entry.path)
      if (abs === null || !existsSync(abs)) continue
      if (normalizeKey(abs) === normalizeKey(indexPath) || !isSafeToMove(rootReal, abs)) {
        keptInPlace.push(entry.path)
        continue
      }
      let to = join(archiveDir, basename(abs))
      for (let n = 2; existsSync(to); n += 1) to = join(archiveDir, `${basename(abs, '.md')}-${n}.md`)
      await rename(abs, to)
      moved.push({ from: entry.path, to: toIndexPath(root, to) })
    }
    const dropped = new Set(candidates.map((entry) => entry.path))
    const rows = indexRows(text).filter((row) => {
      const entry = parseIndexLine(row)
      return entry === null || !dropped.has(entry.path)
    })
    await atomicWrite(indexPath, joinIndex(rows))
    return { candidates, moved, keptInPlace, indexPath }
  })
}

/**
 * 比对目录里的文档与索引，找出三类漂移：文件没登记、索引指向已删文件、标题不一致。
 * 索引行可能指向目录之外（分散放置），所以按解析后的绝对路径比对，不假设文档都在同一层。
 * @param entries - parseIndex 的结果。
 * @param docs - [{ path, title? }]，path 相对 root 或绝对。
 * @param options - { root }。
 */
export function classifyIndex(entries, docs, options = {}) {
  const root = resolve(options.root ?? '.')
  const docByKey = new Map((docs ?? []).map((doc) => [normalizeKey(resolve(root, doc.path)), doc]))
  const registered = new Map()
  const missingFiles = []
  for (const entry of entries ?? []) {
    const abs = resolveRowPath(root, entry.path)
    if (abs === null) continue
    const key = normalizeKey(abs)
    registered.set(key, entry)
    if (!existsSync(abs)) missingFiles.push(entry.path)
  }
  const unregistered = (docs ?? [])
    .filter((doc) => !registered.has(normalizeKey(resolve(root, doc.path))))
    .map((doc) => doc.path)
  const titleMismatch = []
  for (const entry of entries ?? []) {
    const abs = resolveRowPath(root, entry.path)
    if (abs === null) continue
    const doc = docByKey.get(normalizeKey(abs))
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
export async function syncIndex(root, docs, options = {}) {
  const indexPath = join(root, 'INDEX.md')
  const entries = existsSync(indexPath) ? parseIndex(await readFile(indexPath, 'utf8')) : []
  const drift = classifyIndex(entries, docs, { root })
  const changed = drift.unregistered.length + drift.missingFiles.length + drift.titleMismatch.length
  if (options.apply !== true || changed === 0) return { ...drift, changed, applied: false }
  const missingKeys = new Set(entries
    .filter((entry) => drift.missingFiles.includes(entry.path))
    .map((entry) => normalizeKey(resolveRowPath(root, entry.path) ?? '')))
  const titleByKey = new Map(drift.titleMismatch.map((item) => [normalizeKey(resolve(root, item.path)), item.docTitle]))
  await withIndexLock(root, async () => {
    const text = existsSync(indexPath) ? await readFile(indexPath, 'utf8') : ''
    const rows = indexRows(text)
      .filter((row) => {
        const entry = parseIndexLine(row)
        if (entry === null) return true
        const abs = resolveRowPath(root, entry.path)
        return abs === null || !missingKeys.has(normalizeKey(abs))
      })
      .map((row) => {
        const entry = parseIndexLine(row)
        if (entry === null) return row
        const abs = resolveRowPath(root, entry.path)
        const title = abs === null ? undefined : titleByKey.get(normalizeKey(abs))
        return title === undefined ? row : formatIndexLine({ ...entry, title })
      })
    const additions = drift.unregistered.map((path) => formatIndexLine({
      title: docs.find((doc) => doc.path === path)?.title ?? basename(path),
      path,
      status: STATUS_OPEN,
      name: docs.find((doc) => doc.path === path)?.name,
    }))
    await atomicWrite(indexPath, joinIndex([...rows, ...additions]))
  })
  return { ...drift, changed, applied: true }
}

/** 列表/选择器用的条目 id：文件名去掉 .md。 */
export function entryId(entry) {
  return basename(String(entry?.path ?? ''), '.md')
}

/**
 * 只改元数据（名称 / 标题），正文原样保留。
 *
 * 名称同时写三处：头里的 `name:`、标题下的 `> 名称：` 副标题、索引行（由调用方负责）。
 * 传空名称表示抹掉名字。标题只改 H1，文件名不动——id 才是身份。
 */
export function applyMetadata(text, patch = {}) {
  let out = String(text ?? '').replace(/^\uFEFF/u, '')
  if (patch.title !== undefined && String(patch.title).trim() !== '') {
    const title = String(patch.title).replace(/[\r\n]+/gu, ' ').trim()
    out = out.replace(/^# 交接棒 · .*$/mu, `# 交接棒 · ${sanitize(title)}`)
  }
  if (patch.name !== undefined) {
    const name = normalizeName(patch.name)
    if (/^name: .*$/mu.test(out)) {
      out = name === ''
        ? out.replace(/^name: .*\r?\n/mu, '')
        : out.replace(/^name: .*$/mu, `name: ${sanitize(name)}`)
    } else if (name !== '') {
      out = out.replace(/^(created: .*)$/mu, `$1\nname: ${sanitize(name)}`)
    }
    if (name === '') {
      out = out.replace(/^> 名称：.*\r?\n\r?\n/mu, '')
      out = out.replace(/^> 名称：.*\r?\n/mu, '')
    } else if (/^> 名称：/mu.test(out)) {
      out = out.replace(/^> 名称：.*$/mu, `> 名称：${sanitize(name)}`)
    } else {
      out = out.replace(/^(# 交接棒 · .*)$/mu, `$1\n\n> 名称：${sanitize(name)}`)
    }
  }
  return out
}

/**
 * 从索引里摘掉若干行（只动索引，不碰文件）。按行内原始路径匹配，整段读改写都在锁里。
 */
export async function removeIndexRows(root, paths) {
  const wanted = new Set((paths ?? []).map((path) => String(path ?? '').trim()).filter((path) => path !== ''))
  if (wanted.size === 0) return { removed: 0, indexPath: join(root, 'INDEX.md') }
  const indexPath = join(root, 'INDEX.md')
  if (!existsSync(indexPath)) return { removed: 0, indexPath }
  return withIndexLock(root, async () => {
    const text = await readFile(indexPath, 'utf8')
    let removed = 0
    const rows = indexRows(text).filter((row) => {
      const entry = parseIndexLine(row)
      if (entry === null) return true
      if (!wanted.has(entry.path)) return true
      removed += 1
      return false
    })
    if (removed > 0) await atomicWrite(indexPath, joinIndex(rows))
    return { removed, indexPath }
  })
}

/** 归档文档：只搬真实位于 catalog 内的普通文件；别处一律不动。 */
export async function archiveDocument(root, abs) {
  const rootReal = safeRealPath(root)
  if (!isSafeToMove(rootReal, abs)) return { moved: false, reason: '不在索引目录内或经过链接，未移动' }
  const archiveDir = join(root, 'archive')
  await mkdir(archiveDir, { recursive: true })
  let to = join(archiveDir, basename(abs))
  for (let n = 2; existsSync(to); n += 1) to = join(archiveDir, `${basename(abs, '.md')}-${n}.md`)
  await rename(abs, to)
  return { moved: true, to: toIndexPath(root, to) }
}

/** 删除文档：只删真实位于 catalog 内的普通文件；别处一律拒绝。 */
export async function deleteDocument(root, abs) {
  const rootReal = safeRealPath(root)
  if (!isSafeToMove(rootReal, abs)) return { deleted: false, reason: '不在索引目录内或经过链接，拒绝删除' }
  await rm(abs, { force: true })
  return { deleted: true }
}

/** 写文档 + 登记索引，返回路径与接棒码。
 *
 * options.dir   文档放哪（默认 handoff/，可指向项目里的目录）
 * options.catalog 索引在哪（默认与文档同目录）
 * options.workspace 工作区绝对路径，用来给索引行补工作区列
 */
export async function writeHandoff(input, options = {}) {
  const dir = resolve(options.dir ?? DEFAULT_DIR)
  const catalog = resolve(options.catalog ?? dir)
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
    const label = options.workspace === undefined
      ? undefined
      : workspaceLabel(options.workspace, options.base ?? process.cwd())
    indexPath = await appendIndex(catalog, file, {
      title: input.title ?? id,
      status: STATUS_OPEN,
      workspace: options.workspaceLabel ?? label,
      name: input.name,
    })
  }
  const display = options.relativePath ?? displayPath(file, options.cwd ?? process.cwd())
  return { file, dir, catalog, indexPath, ...makeCodes(display) }
}

/** 兼容旧前缀；目录本身不作为文档。 */
export function isHandoffFile(name) {
  return /\.md$/iu.test(name)
}

export { dirname }
