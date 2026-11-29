/**
 * 压力提醒：纯函数，不碰宿主 API，方便单测。
 *
 * 宿主把 `assistant/message` 的 usage 和 `request/context` 的 contextWindow 通过
 * `session/event` 送到插件；这里只做三件事：记数、判档、给一句话。
 * 插件的 pre-step 钩子负责把这句话塞进上下文——这层永远不写文件、不打断对话。
 */
export const DEFAULT_WARN_RATIO = 0.6
export const DEFAULT_HANDOFF_RATIO = 0.8
export const NUDGE_SOURCE_KIND = 'baton-nudge'

/** 会话中途加载 / 续接时，request/context 已经过去了，用当前路由补窗口。 */
export function hydrateWindow(state, contextWindow) {
  if (!state) return state
  if (Number(state.window) > 0) return state
  const win = Number(contextWindow)
  if (Number.isFinite(win) && win > 0) state.window = win
  return state
}

/** 一次请求真正占用的上下文：未命中缓存 + 命中缓存 + 写缓存，再加上本次输出。 */
export function contextTokens(usage) {
  if (!usage || typeof usage !== 'object') return 0
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0)
  return num(usage.inputTokens) + num(usage.cacheReadTokens) + num(usage.cacheWriteTokens) + num(usage.outputTokens)
}

/** 每个 agent 一份档案。 */
export function createPressureState() {
  return {
    window: 0,
    tokens: 0,
    warned: false,
    handoffAsked: false,
    compactionSeen: false,
    compactionNudged: false,
  }
}

/** 吃一个会话事件，更新档案；不认识的类型直接忽略。 */
export function observePressure(state, type, data) {
  if (!state || typeof type !== 'string') return state
  if (type === 'request/context') {
    const window = Number(data?.contextWindow)
    if (Number.isFinite(window) && window > 0) state.window = window
    return state
  }
  if (type === 'assistant/message') {
    const tokens = contextTokens(data?.usage)
    if (tokens > 0) state.tokens = tokens
    return state
  }
  if (type === 'compaction/end' || type === 'compaction/start') {
    state.compactionSeen = true
    return state
  }
  return state
}

function formatTokens(n) {
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 100000000) return `${Math.round(n / 10000000) / 10} 亿`
  if (n >= 10000) return `${Math.round(n / 1000) / 10} 万`
  return String(Math.round(n))
}

/**
 * 该不该提醒、提醒什么。返回 null 表示这次什么都不说。
 * 优先级：压缩后 > 到交接线 > 过半；每档每会话只说一次。
 * `atTurnStart`：传给 false 表示现在是轮中（工具循环里），过半那档只在轮首说。
 */
export function pickNudge(state, options = {}) {
  const warnRatio = Number(options.warnRatio) > 0 ? Number(options.warnRatio) : DEFAULT_WARN_RATIO
  const handoffRatio = Number(options.handoffRatio) > 0 ? Number(options.handoffRatio) : DEFAULT_HANDOFF_RATIO
  const minTokens = Number(options.minTokens) > 0 ? Number(options.minTokens) : 0
  const marker = options.marker ?? '⟦baton⟧'
  const atTurnStart = options.atTurnStart !== false
  if (!state) return null

  if (state.compactionSeen && !state.compactionNudged) {
    state.compactionNudged = true
    state.compactionSeen = false
    return {
      kind: 'compaction',
      summary: '上下文刚被压缩 · 建议交接',
      text: `${marker} 刚刚发生上下文压缩，早期细节已被摘要替换。如需保留精确内容，建议此时编写交接文档。`,
    }
  }

  const window = Number(state.window)
  const tokens = Number(state.tokens)
  if (!(window > 0) || !(tokens > 0)) return null
  // 小活儿不提醒：低于用户设定的已用量下限就一条都不说（只减少提醒，不推迟交接线）
  if (minTokens > 0 && tokens < minTokens) return null
  const ratio = tokens / window
  const pct = Math.round(ratio * 100)
  const scale = `${formatTokens(tokens)} / ${formatTokens(window)}`

  if (ratio >= handoffRatio && !state.handoffAsked) {
    state.handoffAsked = true
    state.warned = true
    return {
      kind: 'handoff',
      summary: `上下文 ${pct}% · 已达交接线`,
      text: `${marker} 上下文已使用约 ${pct}%（${scale}）：已达交接阈值，建议编写交接文档并开启新会话。`,
    }
  }

  if (ratio >= warnRatio && !state.warned) {
    // 过半只在轮首说：工具循环中途插话容易把正在跑的任务带偏；越线且轮中时留给下一轮
    if (!atTurnStart) return null
    state.warned = true
    return {
      kind: 'warn',
      summary: `上下文 ${pct}% · 建议收尾`,
      text: `${marker} 上下文已使用约 ${pct}%（${scale}）：已过半，建议开始收尾并完善「下一步」。`,
    }
  }

  return null
}
