/**
 * 列表排版：状态分组、组内时间倒序、列宽对齐。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { formatEntryList, shortStamp } from '../lib/format.js'
import { parseIndex } from '../lib/protocol.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const mk = () => mkdtemp(join(tmpdir(), 'baton-format-'))

const entries = parseIndex([
  '- [甲](a.md) — 进行中 · 2026-11-29T09:00 · 项目A',
  '- [乙](b.md) — 已关闭 · 2026-11-27T08:00 · 项目B',
  '- [丙](c.md) — 进行中 · 2026-11-29T15:30 · 项目A',
  '- [丁](d.md) — 已接手 · 2026-11-28T12:00',
].join('\n'))

test('按状态分组，组内按更新时间倒序', () => {
  const text = formatEntryList(entries, { root: ROOT, now: new Date('2026-11-29T16:00:00+08:00') })
  const lines = text.split('\n')
  assert.match(lines[0], /4 条，在用 3/u)
  assert.equal(lines[2], '进行中（2）')
  // 同组里 15:30 的丙要排在 09:00 的甲前面
  assert.ok(text.indexOf('丙') < text.indexOf('甲'))
  assert.ok(text.indexOf('进行中（2）') < text.indexOf('已接手（1）'))
  assert.ok(text.indexOf('已接手（1）') < text.indexOf('已关闭（1）'))
  assert.match(text, /11-29 15:30/u)
  assert.match(text, /项目A/u)
})

test('默认不吐完整路径，--paths 才展开', () => {
  const short = formatEntryList(entries, { root: ROOT })
  assert.ok(!short.includes('.md'), '默认不该出现完整路径')
  const long = formatEntryList(entries, { root: ROOT, showPaths: true })
  assert.match(long, /a\.md/u)
})

test('文件缺失会标出来', async () => {
  const dir = await mk()
  try {
    await mkdir(join(dir, 'sub'), { recursive: true })
    await writeFile(join(dir, 'sub', 'here.md'), '# x\n', 'utf8')
    const list = parseIndex([
      '- [在](sub/here.md) — 进行中 · 2026-11-29T09:00',
      '- [丢](sub/gone.md) — 进行中 · 2026-11-29T10:00',
    ].join('\n'))
    const text = formatEntryList(list, { root: dir })
    assert.match(text, /丢（文件缺失）/u)
    assert.ok(!text.includes('在（文件缺失）'))
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('空索引与跨年时间', () => {
  assert.equal(formatEntryList([], { root: ROOT }), '索引还是空的。')
  assert.equal(shortStamp('2025-01-02T03:04', new Date('2026-11-29T00:00:00+08:00')), '2025-01-02 03:04')
  assert.equal(shortStamp('2026-11-29T09:41', new Date('2026-11-29T00:00:00+08:00')), '11-29 09:41')
  assert.equal(shortStamp(''), '时间未知')
})
