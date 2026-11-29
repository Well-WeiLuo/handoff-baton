/**
 * 索引维护：行格式、三态、resolution、清理。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  STATUS_CLOSED,
  STATUS_OPEN,
  STATUS_PICKED,
  appendIndex,
  formatIndexLine,
  formatUpdated,
  indexTime,
  parseIndex,
  parseIndexLine,
  pruneIndex,
  resolveIndex,
  syncIndex,
  touchIndexEntry,
} from '../lib/protocol.js'

const mk = () => mkdtemp(join(tmpdir(), 'baton-index-'))

test('索引行可格式化也可解析', () => {
  const line = formatIndexLine({ title: '任务甲', path: 'a.md', status: STATUS_PICKED, updated: '2026-11-29T09:40' })
  assert.equal(line, '- [任务甲](a.md) — 已接手 · 2026-11-29T09:40')
  const parsed = parseIndexLine(line)
  assert.deepEqual(
    { title: parsed.title, path: parsed.path, status: parsed.status, updated: parsed.updated },
    { title: '任务甲', path: 'a.md', status: '已接手', updated: '2026-11-29T09:40' },
  )
  assert.equal(parseIndexLine('不是索引行'), null)
})

test('索引行：名称用 # 前缀，工作区为空也不会被误读', () => {
  const withNameOnly = formatIndexLine({
    title: '时之跃钩锁',
    path: 'a.md',
    status: STATUS_OPEN,
    updated: '2026-11-29T09:40',
    name: '钩锁',
  })
  assert.equal(withNameOnly, '- [时之跃钩锁](a.md) — 进行中 · 2026-11-29T09:40 · #钩锁')
  const parsed = parseIndexLine(withNameOnly)
  assert.equal(parsed.name, '钩锁')
  assert.equal(parsed.workspace, '')
  assert.equal(parsed.updated, '2026-11-29T09:40')

  const both = parseIndexLine(formatIndexLine({
    title: 't',
    path: 'a.md',
    updated: '2026-11-29T09:40',
    workspace: '时之跃',
    name: '钩锁',
  }))
  assert.equal(both.workspace, '时之跃')
  assert.equal(both.name, '钩锁')

  const workspaceOnly = parseIndexLine('- [t](a.md) — 进行中 · 2026-11-29T09:40 · 时之跃')
  assert.equal(workspaceOnly.workspace, '时之跃')
  assert.equal(workspaceOnly.name, '')
})

test('v1 旧行只有日期也能读，时间按当天零点', () => {
  const entry = parseIndexLine('- [旧](2025-01-01-x.md) — 进行中 · 2025-01-01')
  assert.equal(entry.path, '2025-01-01-x.md')
  assert.equal(entry.updated, '2025-01-01')
  assert.equal(indexTime(entry), Date.parse('2025-01-01T00:00'))
  assert.equal(indexTime({}), 0)
})

test('解析整份索引时忽略标题、说明与 BOM', () => {
  const text = '\uFEFF# 交接索引\n\n> 说明\n\n- [甲](a.md) — 进行中 · 2026-11-29T09:00\n- [乙](b.md) — 已关闭 · 2026-11-28T09:00\n'
  const entries = parseIndex(text)
  assert.equal(entries.length, 2)
  assert.equal(entries[0].title, '甲')
})

test('追加幂等：同一路径只留一行，且带更新时间', async () => {
  const dir = await mk()
  try {
    await appendIndex(dir, 'a.md', { title: '甲' })
    await appendIndex(dir, 'a.md', { title: '甲' })
    const text = await readFile(join(dir, 'INDEX.md'), 'utf8')
    const entries = parseIndex(text)
    assert.equal(entries.length, 1)
    assert.equal(entries[0].status, STATUS_OPEN)
    assert.match(entries[0].updated, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('touch 改状态并刷新时间，找不到时如实报告', async () => {
  const dir = await mk()
  try {
    await appendIndex(dir, 'a.md', { title: '甲', updated: '2026-11-01T10:00' })
    const ok = await touchIndexEntry(dir, 'a.md', { status: STATUS_PICKED })
    assert.equal(ok.updated, true)
    const [entry] = parseIndex(await readFile(join(dir, 'INDEX.md'), 'utf8'))
    assert.equal(entry.status, STATUS_PICKED)
    assert.notEqual(entry.updated, '2026-11-01T10:00')

    const miss = await touchIndexEntry(dir, 'nope.md', { status: STATUS_CLOSED })
    assert.equal(miss.updated, false)
    assert.match(miss.reason, /没有这一条/u)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('resolve：一份→unique，多份→ambiguous，全关→none', () => {
  const entries = parseIndex([
    '- [甲](a.md) — 进行中 · 2026-11-29T09:00',
    '- [乙](b.md) — 已接手 · 2026-11-29T10:00',
    '- [丙](c.md) — 已关闭 · 2026-11-28T10:00',
  ].join('\n'))

  const both = resolveIndex(entries)
  assert.equal(both.kind, 'ambiguous')
  assert.equal(both.candidates.length, 2)
  assert.equal(both.candidates[0].path, 'b.md', '按更新时间从新到旧')

  const unique = resolveIndex(entries.slice(0, 1))
  assert.equal(unique.kind, 'unique')
  assert.equal(unique.target.path, 'a.md')

  const none = resolveIndex(entries.slice(2))
  assert.equal(none.kind, 'none')
  assert.equal(none.candidates[0].path, 'c.md')
})

test('prune 默认只报告，apply 才挪进 archive', async () => {
  const dir = await mk()
  try {
    await writeFile(join(dir, 'old.md'), '# 旧\n', 'utf8')
    await writeFile(join(dir, 'new.md'), '# 新\n', 'utf8')
    await writeFile(join(dir, 'INDEX.md'), [
      '# 交接索引',
      '',
      '- [旧](old.md) — 已关闭 · 2020-01-01T00:00',
      '- [新](new.md) — 已关闭 · 2099-01-01T00:00',
    ].join('\n'), 'utf8')

    const dry = await pruneIndex(dir, { olderThanDays: 30 })
    assert.equal(dry.candidates.length, 1)
    assert.equal(dry.moved.length, 0)
    assert.ok(existsSync(join(dir, 'old.md')))

    const applied = await pruneIndex(dir, { olderThanDays: 30, apply: true })
    assert.equal(applied.moved.length, 1)
    assert.ok(!existsSync(join(dir, 'old.md')))
    assert.ok(existsSync(join(dir, 'archive', 'old.md')))
    const remaining = parseIndex(await readFile(join(dir, 'INDEX.md'), 'utf8'))
    assert.deepEqual(remaining.map((entry) => entry.path), ['new.md'])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('formatUpdated 形状固定到分钟', () => {
  assert.match(formatUpdated(new Date('2026-11-29T09:41:22+08:00')), /^2026-11-29T09:41$/u)
})

test('sync 报告三类漂移，apply 后对齐', async () => {
  const dir = await mk()
  try {
    await writeFile(join(dir, 'a.md'), '# 交接棒 · 甲\n', 'utf8')
    await writeFile(join(dir, 'b.md'), '# 交接棒 · 乙\n', 'utf8')
    await writeFile(join(dir, 'INDEX.md'), [
      '# 交接索引',
      '',
      '- [甲旧标题](a.md) — 进行中 · 2026-11-20T09:00',
      '- [幽灵](gone.md) — 已关闭 · 2026-11-01T09:00',
    ].join('\n'), 'utf8')

    const docs = [{ path: 'a.md', title: '甲' }, { path: 'b.md', title: '乙' }]
    const dry = await syncIndex(dir, docs)
    assert.deepEqual(dry.unregistered, ['b.md'])
    assert.deepEqual(dry.missingFiles, ['gone.md'])
    assert.deepEqual(dry.titleMismatch.map((item) => item.path), ['a.md'])
    assert.equal(dry.changed, 3)
    assert.equal(dry.applied, false)

    const fixed = await syncIndex(dir, docs, { apply: true })
    assert.equal(fixed.applied, true)
    const entries = parseIndex(await readFile(join(dir, 'INDEX.md'), 'utf8'))
    assert.deepEqual(entries.map((entry) => entry.path).sort(), ['a.md', 'b.md'])
    assert.equal(entries.find((entry) => entry.path === 'a.md').title, '甲')
    assert.equal((await syncIndex(dir, docs)).changed, 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('索引写入不留锁目录与临时文件', async () => {
  const dir = await mk()
  try {
    await appendIndex(dir, 'a.md', { title: '甲' })
    await touchIndexEntry(dir, 'a.md', { status: STATUS_PICKED })
    const names = readdirSync(dir)
    assert.ok(!names.includes('.index.lock'), '锁目录应已清理')
    assert.ok(!names.some((name) => name.endsWith('.tmp')), '不应留下临时文件')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
