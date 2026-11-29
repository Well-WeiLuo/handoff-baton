/**
 * 压力提醒的判定逻辑：纯函数，不依赖宿主。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  createPressureState,
  contextTokens,
  hydrateWindow,
  observePressure,
  pickNudge,
} from '../lib/nudge.js'

const WINDOW = 800000

function fed(events, state = createPressureState()) {
  for (const [type, data] of events) observePressure(state, type, data)
  return state
}

test('上下文用量 = 未缓存 + 缓存读 + 缓存写 + 输出', () => {
  assert.equal(contextTokens({ inputTokens: 10, cacheReadTokens: 90, cacheWriteTokens: 5, outputTokens: 2 }), 107)
  assert.equal(contextTokens({}), 0)
  assert.equal(contextTokens(undefined), 0)
})

test('窗口从 request/context 事件读，用量从 assistant/message 读', () => {
  const state = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 4000, cacheReadTokens: 396000, outputTokens: 2000 } }],
  ])
  assert.equal(state.window, WINDOW)
  assert.equal(state.tokens, 402000)
})

test('不认识的会话事件被忽略', () => {
  const state = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['tool/result', { usage: { inputTokens: 999999 } }],
    ['compaction/summary', { text: 'x' }],
  ])
  assert.equal(state.tokens, 0)
  assert.equal(state.compactionSeen, false)
})

test('过半提醒一次，重复调用不再提醒', () => {
  const state = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 500000 } }],
  ])
  const first = pickNudge(state)
  assert.equal(first.kind, 'warn')
  assert.ok(first.text.startsWith('⟦baton⟧'))
  assert.match(first.text, /63%/)
  assert.equal(pickNudge(state), null)
})

test('直接越过交接线只提醒交接，不重复提醒过半', () => {
  const state = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 700000 } }],
  ])
  const first = pickNudge(state)
  assert.equal(first.kind, 'handoff')
  assert.equal(pickNudge(state), null)
})

test('压缩后优先提醒，且只一次', () => {
  const state = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 100000 } }],
    ['compaction/end', {}],
  ])
  const first = pickNudge(state)
  assert.equal(first.kind, 'compaction')
  assert.equal(pickNudge(state), null)
})

test('没有窗口或用量时不吭声', () => {
  assert.equal(pickNudge(createPressureState()), null)
  const onlyWindow = fed([['request/context', { contextWindow: WINDOW }]])
  assert.equal(pickNudge(onlyWindow), null)
  const onlyUsage = fed([['assistant/message', { usage: { inputTokens: 700000 } }]])
  assert.equal(pickNudge(onlyUsage), null)
})

test('中途加载：补了窗口后，只有 usage 也能判档', () => {
  const state = fed([
    ['assistant/message', { usage: { inputTokens: 500000 } }],
  ])
  assert.equal(pickNudge(state), null)
  hydrateWindow(state, WINDOW)
  assert.equal(state.window, WINDOW)
  const n = pickNudge(state)
  assert.equal(n?.kind, 'warn')
})

test('补窗口不覆盖已有窗口', () => {
  const state = fed([['request/context', { contextWindow: WINDOW }]])
  hydrateWindow(state, 1000)
  assert.equal(state.window, WINDOW)
})

test('阈值可配，非法值回落默认', () => {
  const state = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 300000 } }],
  ])
  assert.equal(pickNudge(state, { warnRatio: 0.3 }).kind, 'warn')
  assert.equal(pickNudge(createPressureState(), { warnRatio: -1 }), null)
})

test('minTokens 之下一条都不提醒，之上照常', () => {
  const small = fed([
    ['request/context', { contextWindow: 32000 }],
    ['assistant/message', { usage: { inputTokens: 20000 } }],
  ])
  assert.equal(pickNudge({ ...small }, { minTokens: 0 }).kind, 'warn')
  assert.equal(pickNudge({ ...small }, { minTokens: 120000 }), null)
  assert.equal(pickNudge({ ...small }, { minTokens: 19000 }).kind, 'warn')
})

test('minTokens 不会推迟交接线，只是整体静音', () => {
  const nearLine = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 700000 } }],
  ])
  assert.equal(pickNudge({ ...nearLine }, { minTokens: 800000 }), null)
  assert.equal(pickNudge({ ...nearLine }, { minTokens: 700000 }).kind, 'handoff')
})

test('过半只在轮首说，轮中不插话', () => {
  const warn = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 500000 } }],
  ])
  assert.equal(pickNudge({ ...warn }, { atTurnStart: false }), null)
  assert.equal(pickNudge(warn).kind, 'warn')
})

test('交接线与压缩后可以轮中插话', () => {
  const near = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 700000 } }],
  ])
  assert.equal(pickNudge({ ...near }, { atTurnStart: false }).kind, 'handoff')

  const compacted = fed([
    ['request/context', { contextWindow: WINDOW }],
    ['assistant/message', { usage: { inputTokens: 100000 } }],
    ['compaction/end', {}],
  ])
  assert.equal(pickNudge({ ...compacted }, { atTurnStart: false }).kind, 'compaction')
})
