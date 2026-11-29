/**
 * 索引体检：滞留与可清理提示。纯函数，不花模型 token。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { DEFAULT_MAX_CLOSED, DEFAULT_STALE_DAYS, inspectIndex } from '../lib/maintenance.js'
import { parseIndex } from '../lib/protocol.js'

const NOW = Date.parse('2026-11-29T10:00:00+08:00')
const day = 24 * 60 * 60 * 1000
const iso = (offsetDays) => new Date(NOW - offsetDays * day).toISOString().slice(0, 16)

function index(lines) {
  return parseIndex(['# 交接索引', '', ...lines].join('\n'))
}

test('没有滞留也没有过期时不吭声', () => {
  const report = inspectIndex(index([
    `- [甲](a.md) — 进行中 · ${iso(1)}`,
    `- [乙](b.md) — 已关闭 · ${iso(2)}`,
  ]), { now: NOW })
  assert.equal(report.stale.length, 0)
  assert.deepEqual(report.hints, [])
  assert.equal(report.summary, '1 份在用，1 份已关闭')
})

test('滞留超过阈值就报，按最久排前', () => {
  const report = inspectIndex(index([
    `- [旧](old.md) — 已接手 · ${iso(12)}`,
    `- [更旧](older.md) — 进行中 · ${iso(20)}`,
    `- [新](new.md) — 进行中 · ${iso(2)}`,
  ]), { now: NOW })
  assert.equal(report.stale.length, 2)
  assert.equal(report.stale[0].entry.path, 'older.md')
  assert.equal(report.stale[0].days, 20)
  assert.match(report.hints[0], /2 份交接超过 7 天未更新/u)
  assert.match(report.hints[0], /baton touch/u)
})

test('已关闭条数超限提示清理，超龄再提示 apply', () => {
  const lines = []
  for (let i = 0; i < 22; i += 1) lines.push(`- [关${i}](c${i}.md) — 已关闭 · ${iso(i + 1)}`)
  lines.push(`- [老](old.md) — 已关闭 · ${iso(45)}`)
  const report = inspectIndex(index(lines), { now: NOW, maxClosed: DEFAULT_MAX_CLOSED })
  assert.equal(report.closed.overCount, true)
  assert.equal(report.closed.overAge.length, 1, '只有 45 天那条超过 30 天')
  assert.ok(report.hints.some((hint) => /baton prune/u.test(hint)))
  assert.ok(report.hints.some((hint) => /--apply/u.test(hint)))
})

test('阈值可配，且不认坏时间戳', () => {
  const entries = index([
    `- [甲](a.md) — 进行中 · ${iso(3)}`,
    '- [坏](bad.md) — 进行中 · 不是日期',
  ])
  assert.equal(inspectIndex(entries, { now: NOW, staleDays: 2 }).stale.length, 1)
  assert.equal(inspectIndex(entries, { now: NOW, staleDays: 30 }).stale.length, 0)
})

test('v1 只有日期的旧行也能算出天数', () => {
  const entries = index(['- [旧](old.md) — 进行中 · 2026-11-01'])
  const report = inspectIndex(entries, { now: NOW, staleDays: 7 })
  assert.equal(report.stale.length, 1)
  assert.ok(report.stale[0].days >= 27)
})

test('默认阈值符合约定', () => {
  assert.equal(DEFAULT_STALE_DAYS, 7)
  assert.equal(DEFAULT_MAX_CLOSED, 20)
})
