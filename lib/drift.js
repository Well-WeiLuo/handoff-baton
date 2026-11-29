/**
 * 漂移检查：接手旧交接前，确认地面有没有动过。
 *
 * 只做三件不需要模型、几十毫秒能完成的事：
 *   1. 文档列出的关键文件是否还在
 *   2. 这些文件在文档写完之后是否被改动
 *   3. git 在文档写完之后又走了多少个提交
 *
 * 刻意不做语义判断，也不改文档：漂移提示是「复核建议」，不是结论。
 */
export const DEFAULT_STALE_HOURS = 12
const HOUR_MS = 60 * 60 * 1000

function stripListMarker(line) {
  let text = String(line ?? '')
  for (;;) {
    const next = text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/u, '')
    if (next === text) break
    text = next
  }
  return text.trim()
}

/** 判断一个文件引用是不是「路径 — 说明」这种三段式。 */
function splitPathAndNote(line) {
  const text = stripListMarker(line).replace(/`/gu, '')
  const match = text.match(/^(.*?)\s+[—–-]\s+/u)
  if (match) return { path: match[1].trim(), note: text.slice(match[0].length).trim() }
  return { path: text, note: '' }
}

/**
 * 从文档正文中取出「关键文件」章节列出的路径。
 * @param markdown - 交接文档全文。
 * @returns 去重后的路径数组（保持出现顺序）。
 */
export function parseKeyFiles(markdown) {
  const text = String(markdown ?? '')
  const heading = text.match(/^## 3\. 关键文件 \/ Key files\s*$/mu)
  if (heading === null) return []
  const start = (heading.index ?? 0) + heading[0].length
  const rest = text.slice(start)
  const nextAt = rest.search(/\n## /u)
  const section = nextAt < 0 ? rest : rest.slice(0, nextAt)
  const seen = new Set()
  const paths = []
  for (const rawLine of section.split(/\r?\n/u)) {
    if (!/^\s*(?:[-*+]|\d+[.)])\s+/u.test(rawLine)) continue
    const { path } = splitPathAndNote(rawLine)
    const value = path.trim()
    if (value === '' || /^（(?:无|none)）$/iu.test(value)) continue
    if (seen.has(value)) continue
    seen.add(value)
    paths.push(value)
  }
  return paths
}

/** 文档写到现在过了多少小时。 */
export function ageHours(created, now = Date.now()) {
  const stamp = Date.parse(String(created ?? ''))
  if (!Number.isFinite(stamp)) return null
  return Math.max(0, (now - stamp) / HOUR_MS)
}

/**
 * 该不该查：太新的文档跳过，避免即时接力多付一次检查。
 */
export function shouldCheck(age, staleHours = DEFAULT_STALE_HOURS) {
  if (age === null || !Number.isFinite(age)) return true
  const limit = Number(staleHours) > 0 ? Number(staleHours) : DEFAULT_STALE_HOURS
  return age >= limit
}

function formatAge(hours) {
  if (hours === null || !Number.isFinite(hours)) return '时间未知'
  if (hours * 60 < 1) return '刚刚'
  if (hours < 1) return `${Math.round(hours * 60)} 分钟前`
  if (hours < 48) return `${Math.round(hours)} 小时前`
  return `${Math.round(hours / 24)} 天前`
}

/**
 * 汇总检查结果。
 * @param input - 文档路径、年龄、文件检查结果、git 结果、阈值。
 * @returns level（skipped / clean / drift）、一句摘要、逐条明细与给用户的建议。
 */
export function summarizeDrift(input = {}) {
  const staleHours = Number(input.staleHours) > 0 ? Number(input.staleHours) : DEFAULT_STALE_HOURS
  const age = Number.isFinite(input.ageHours) ? input.ageHours : null
  const files = Array.isArray(input.files) ? input.files : []
  const missing = files.filter((file) => file.exists === false)
  const changed = files.filter((file) => file.exists !== false && file.changed === true)
  const git = input.git ?? null
  const gitMoved = git !== null && Number(git.ahead) > 0
  const header = input.doc ?? '交接文档'

  if (input.force !== true && !shouldCheck(age, staleHours)) {
    return {
      level: 'skipped',
      ageHours: age,
      missing,
      changed,
      git,
      summary: `${header} 写于 ${formatAge(age)}，未超过 ${staleHours} 小时，跳过漂移检查`,
      details: [],
      advice: '',
    }
  }

  const details = []
  if (files.length > 0) {
    const missingText = missing.length === 0 ? '' : `，其中 ${missing.length} 个已不存在（${missing.map((f) => f.path).join('、')}）`
    const changedText = changed.length === 0 ? '' : `，${changed.length} 个在写完后被改动（${changed.map((f) => f.path).join('、')}）`
    details.push(`关键文件 ${files.length} 个${missingText}${changedText}`)
  } else {
    details.push('文档里没有列出关键文件，无法核对文件状态')
  }
  if (git === null) {
    details.push('git：不是 git 仓库，或头部没有记录提交')
  } else if (gitMoved) {
    details.push(`git：写完后又有 ${git.ahead} 个提交（${git.from} → ${git.to}）`)
  } else {
    details.push('git：写完之后没有新提交')
  }

  const drift = missing.length > 0 || changed.length > 0 || gitMoved
  const advice = drift
    ? '先复核上面提到的文件，再按「下一步」继续；文档里的结论可能已经过期。'
    : '关键文件都在、也没被改过，可以按文档继续。'

  return {
    level: drift ? 'drift' : 'clean',
    ageHours: age,
    missing,
    changed,
    git,
    summary: `${header} 写于 ${formatAge(age)}，之后${drift ? '有变化' : '没有变化'}`,
    details,
    advice,
  }
}
