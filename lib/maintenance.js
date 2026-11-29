/**
 * 索引体检：滞留任务与过期已关闭条目。
 *
 * 纯函数，读索引就能算，不花任何模型 token。
 * 只在用户主动的入口说（CLI status、/baton status、写交接之后的一句提示），
 * 不往对话里注入、不按轮检测。
 */
import { STATUS_CLOSED, indexTime } from './protocol.js'

export const DEFAULT_STALE_DAYS = 7
export const DEFAULT_CLOSED_DAYS = 30
export const DEFAULT_MAX_CLOSED = 20

const DAY_MS = 24 * 60 * 60 * 1000

function positive(value, fallback) {
  const num = Number(value)
  return Number.isFinite(num) && num > 0 ? num : fallback
}

function daysSince(entry, now) {
  const stamp = indexTime(entry)
  if (stamp <= 0) return null
  return Math.floor((now - stamp) / DAY_MS)
}

/**
 * 体检一份索引。
 * @param entries - parseIndex 的结果。
 * @param options - now / staleDays / closedDays / maxClosed。
 * @returns 在用、滞留、已关闭统计与可直接展示的提示句。
 */
export function inspectIndex(entries, options = {}) {
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now()
  const staleDays = positive(options.staleDays, DEFAULT_STALE_DAYS)
  const closedDays = positive(options.closedDays, DEFAULT_CLOSED_DAYS)
  const maxClosed = positive(options.maxClosed, DEFAULT_MAX_CLOSED)
  const list = Array.isArray(entries) ? entries : []

  const live = list.filter((entry) => entry.status !== STATUS_CLOSED)
  const closed = list.filter((entry) => entry.status === STATUS_CLOSED)

  const stale = live
    .map((entry) => ({ entry, days: daysSince(entry, now) }))
    .filter((item) => item.days !== null && item.days >= staleDays)
    .sort((a, b) => b.days - a.days)

  const overAge = closed
    .map((entry) => ({ entry, days: daysSince(entry, now) }))
    .filter((item) => item.days !== null && item.days >= closedDays)
    .sort((a, b) => b.days - a.days)

  const overCount = closed.length > maxClosed
  const hints = []
  if (stale.length > 0) {
    hints.push(`有 ${stale.length} 份交接超过 ${staleDays} 天未更新（最久 ${stale[0].days} 天）：${stale
      .slice(0, 3)
      .map((item) => item.entry.path)
      .join('、')}${stale.length > 3 ? ' 等' : ''}。可使用 baton touch 续期；已收尾的交接建议标记为已关闭。`)
  }
  if (overCount) {
    hints.push(`已关闭条目 ${closed.length} 条（超过 ${maxClosed}），建议使用 baton prune 将较早的交接移入 archive/。`)
  }
  if (overAge.length > 0) {
    hints.push(`其中 ${overAge.length} 份已关闭超过 ${closedDays} 天，可使用 baton prune --apply 一并归档。`)
  }

  return {
    live,
    stale,
    closed: { total: closed.length, overAge, overCount },
    hints,
    summary: `${live.length} 份在用，${closed.length} 份已关闭`,
  }
}
