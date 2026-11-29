/**
 * 选择器：所有针对单条交接的命令共用一套「怎么指到它」。
 *
 * 位置参数按优先级匹配：完整路径 → 精确名称 → id 前缀 → 标题包含 → 路径包含。
 * 命中多条的判断留给命令层（一律列候选，不猜）。
 * flag 做过滤：--status / --name / --title / --workspace / --id / --since / --before。
 */
import { resolve } from 'node:path'

import { indexTime } from './protocol.js'
import { normalizeKey, resolveRowPath } from './paths.js'

const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 }

/** 相对时长（7d / 12h）或绝对时间（2026-11-20 / ISO）；解析不了返回 null。 */
export function parseWhen(input, now = Date.now()) {
  const raw = String(input ?? '').trim()
  if (raw === '') return null
  const rel = raw.match(/^(\d+)\s*([smhdw])$/iu)
  if (rel) {
    const unit = UNIT_MS[rel[2].toLowerCase()]
    return now - Number(rel[1]) * unit
  }
  const stamp = Date.parse(raw)
  return Number.isFinite(stamp) ? stamp : null
}

/** 从命令参数拼选择器。 */
export function selectorFrom(options = {}, now = Date.now()) {
  const terms = (options.terms ?? []).map((term) => String(term ?? '').trim()).filter((term) => term !== '')
  return {
    term: terms.join(' '),
    status: typeof options.status === 'string' ? options.status : undefined,
    name: typeof options.name === 'string' ? options.name : undefined,
    title: typeof options.title === 'string' ? options.title : undefined,
    workspace: typeof options.workspace === 'string' ? options.workspace : undefined,
    id: typeof options.id === 'string' ? options.id : undefined,
    since: parseWhen(options.since, now),
    before: parseWhen(options.before, now),
  }
}

/**
 * 按选择器筛条目。
 * @returns { matches: [{ entry, resolvedPath, id, stamp }], level }
 */
export function selectEntries(entries, root, selector = {}) {
  const all = (entries ?? []).map((entry) => {
    const resolvedPath = root === null ? null : resolveRowPath(root, entry.path)
    return {
      entry,
      resolvedPath,
      id: String(entry?.path ?? '').replace(/\.md$/iu, '').split(/[\\/]/u).pop() ?? '',
      stamp: indexTime(entry),
    }
  })

  const filtered = all.filter((item) => {
    if (typeof selector.status === 'string' && selector.status !== '' && item.entry.status !== selector.status) return false
    if (typeof selector.workspace === 'string' && selector.workspace !== '' && item.entry.workspace !== selector.workspace) return false
    if (typeof selector.name === 'string' && selector.name !== '' && item.entry.name !== selector.name) return false
    if (typeof selector.title === 'string' && selector.title !== '' && !item.entry.title.includes(selector.title)) return false
    if (typeof selector.id === 'string' && selector.id !== '' && !item.id.toLowerCase().startsWith(selector.id.toLowerCase())) return false
    if (selector.since !== null && selector.since !== undefined && item.stamp < selector.since) return false
    if (selector.before !== null && selector.before !== undefined && item.stamp >= selector.before) return false
    return true
  })

  const term = String(selector.term ?? '').trim()
  if (term === '') return { matches: filtered, level: 'filter' }

  const lower = term.toLowerCase()
  const pathKey = normalizeKey(resolve(root ?? '.', term))
  const levels = [
    ['path', (item) => item.resolvedPath !== null && normalizeKey(item.resolvedPath) === pathKey],
    ['name', (item) => item.entry.name !== '' && item.entry.name.toLowerCase() === lower],
    ['id', (item) => item.id.toLowerCase().startsWith(lower)],
    ['title', (item) => item.entry.title.toLowerCase().includes(lower)],
    ['pathContains', (item) => item.entry.path.toLowerCase().includes(lower)],
  ]
  for (const [level, test] of levels) {
    const hits = filtered.filter(test)
    if (hits.length > 0) return { matches: hits, level }
  }
  return { matches: [], level: 'none' }
}
