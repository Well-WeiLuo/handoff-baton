/**
 * 列表的输出格式：按状态分组，组内按更新时间从新到旧，列宽对齐。
 *
 * 多个交接堆在一起很难扫读，所以状态当一级标题，时间放第二列，
 * 默认只显示「名称/标题 · 时间 · 工作区」，完整路径用 --paths 打开。
 */
import { existsSync } from 'node:fs'

import { SECTIONS, STATUS_CLOSED, STATUS_OPEN, STATUS_PICKED, entryLabel, indexTime } from './protocol.js'
import { resolveRowPath } from './paths.js'

const GROUP_ORDER = [STATUS_OPEN, STATUS_PICKED, STATUS_CLOSED]
const WIDE = /[\u1100-\u115f\u2e80-\u4dcf\u4e00-\u9fff\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/u

/** 显示宽度：中日韩全角落两个字符位。 */
function displayWidth(text) {
  let width = 0
  for (const char of String(text ?? '')) width += WIDE.test(char) ? 2 : 1
  return width
}

function padTo(text, width) {
  const gap = width - displayWidth(text)
  return gap > 0 ? `${text}${' '.repeat(gap)}` : text
}

/** 时间列：同年只写 MM-DD HH:mm，跨年补年份；解析不了就说时间未知。 */
export function shortStamp(updated, now = new Date()) {
  const raw = String(updated ?? '').trim()
  if (raw === '') return '时间未知'
  const stamp = indexTime({ updated: raw })
  if (!Number.isFinite(stamp) || stamp <= 0) return '时间未知'
  const date = new Date(stamp)
  const pad = (n) => String(n).padStart(2, '0')
  const year = date.getFullYear() === now.getFullYear() ? '' : `${date.getFullYear()}-`
  return `${year}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** 七节概要：每节是几条要点或多少字，用于 show 的一行摘要。 */
export function sectionDigest(text) {
  const source = String(text ?? '')
  return SECTIONS.map(([, label], index) => {
    const heading = `## ${index + 1}. ${label}`
    const at = source.indexOf(heading)
    const short = label.split(' / ')[0]
    if (at < 0) return `${short}：缺失`
    const rest = source.slice(at + heading.length)
    const nextAt = rest.search(/\n## /u)
    const body = (nextAt < 0 ? rest : rest.slice(0, nextAt)).trim()
    if (/^（待补）$/u.test(body)) return `${short}：待补`
    if (/^（无）$/u.test(body)) return `${short}：无`
    const bullets = body.split(/\r?\n/u).filter((line) => /^\s*[-*]\s+/u.test(line)).length
    return `${short}：${bullets > 0 ? `${bullets} 条` : `${[...body].length} 字`}`
  }).join(' · ')
}

/**
 * 把索引条目排成给人看的文本。
 *
 * @param entries - parseIndex 的结果
 * @param options - root（catalog 目录，用于判存在）、showPaths（是否展开完整路径）、now
 */
export function formatEntryList(entries, options = {}) {
  const list = Array.isArray(entries) ? entries : []
  if (list.length === 0) return '索引还是空的。'
  const root = options.root ?? null
  const showPaths = options.showPaths === true
  const now = options.now instanceof Date ? options.now : new Date()

  const statuses = [...GROUP_ORDER]
  for (const entry of list) {
    const status = String(entry.status ?? '').trim()
    if (status !== '' && !statuses.includes(status)) statuses.push(status)
  }

  const groups = statuses
    .map((status) => ({
      status,
      items: list
        .filter((entry) => String(entry.status ?? '').trim() === status)
        .sort((a, b) => indexTime(b) - indexTime(a)),
    }))
    .filter((group) => group.items.length > 0)

  const rows = groups.flatMap((group) => group.items.map((entry) => {
    const abs = root === null ? null : resolveRowPath(root, entry.path)
    const missing = abs === null ? false : !existsSync(abs)
    return {
      group: group.status,
      label: `${entryLabel(entry)}${missing ? '（文件缺失）' : ''}`,
      stamp: shortStamp(entry.updated, now),
      workspace: String(entry.workspace ?? '').trim(),
      path: abs ?? entry.path,
    }
  }))

  const labelWidth = Math.min(60, Math.max(...rows.map((row) => displayWidth(row.label))))
  const stampWidth = Math.max(...rows.map((row) => displayWidth(row.stamp)))
  const workspaceWidth = Math.max(0, ...rows.map((row) => displayWidth(row.workspace)))
  const indent = '  '
  const lines = []
  const live = list.filter((entry) => entry.status !== STATUS_CLOSED).length
  lines.push(`交接索引：${root ?? '（未指定）'}（${list.length} 条，在用 ${live}）`)
  for (const group of groups) {
    lines.push('')
    lines.push(`${group.status}（${group.items.length}）`)
    for (const row of rows.filter((item) => item.group === group.status)) {
      const cells = [padTo(row.label, labelWidth), padTo(row.stamp, stampWidth)]
      if (workspaceWidth > 0) cells.push(padTo(row.workspace, workspaceWidth))
      lines.push(`${indent}${cells.join('  ').trimEnd()}`)
      if (showPaths) lines.push(`${indent}${indent}${row.path}`)
    }
  }
  return lines.join('\n')
}
