import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  SECTIONS,
  makeCodes,
  makeId,
  parseEntryMarker,
  parseHeader,
  renderDocument,
  sanitize,
  slugify,
  verifyDocument,
  writeHandoff,
} from '../lib/protocol.js'

const base = {
  title: '音频转写脚本',
  goal: '把 30 小时录音批量转成带时间戳的文本',
  status: ['已完成：切段', '未完成：并发'],
  files: ['src/transcribe.py — 主流程 — 可跑通'],
  blockers: ['8 路并发显存不足'],
  next: ['加 --workers 参数', '写重试逻辑'],
  constraints: ['Python 3.12', '不引入新依赖'],
  evidence: ['三分钟样本跑通'],
}

test('渲染出的文档自洽', () => {
  const text = renderDocument(base)
  const result = verifyDocument(text)
  assert.equal(result.ok, true, result.problems.join('; '))
  const header = parseHeader(text)
  assert.ok(header.id)
  assert.ok(header.created)
})

test('缺章节被拦', () => {
  const text = renderDocument(base).replace(`## 4. ${SECTIONS[3][1]}`, '## 4. 卡点')
  const result = verifyDocument(text)
  assert.equal(result.ok, false)
  assert.ok(result.problems.some((p) => p.includes('missing section')))
})

test('空章节被拦', () => {
  const text = renderDocument(base).replace(/(## 4\. [^\n]*\n\n)[\s\S]*?(\n\n## 5\.)/u, '$1$2')
  const result = verifyDocument(text)
  assert.equal(result.ok, false)
  assert.ok(result.problems.some((p) => p.includes('empty')))
})

test('缺头被拦', () => {
  const text = renderDocument(base).replace(/<!--[\s\S]*?-->/u, '')
  assert.equal(verifyDocument(text).ok, false)
})

test('密钥打码', () => {
  const text = sanitize('key sk-abcdef123456 and Bearer abcdefghijklmn and api_key: supersecret123')
  assert.ok(!text.includes('sk-abcdef123456'))
  assert.ok(!text.includes('supersecret123'))
  assert.ok(text.includes('sk-***'))
})

test('slug 保留中文并去危险字符', () => {
  assert.equal(slugify('音频 转写/脚本:v2'), '音频-转写-脚本-v2')
  assert.equal(slugify('???'), 'handoff')
})

test('id 形如 20261129-0045-slug', () => {
  const id = makeId(new Date('2026-11-29T00:45:00+08:00'), 'dark audio')
  assert.match(id, /^20261129-0045-dark-audio$/u)
})

test('更新时保留 id/created 并写入 updated', () => {
  const text = renderDocument({ ...base, id: '20261129-0045-demo', created: '2026-11-29T00:45:00+08:00', updated: '2026-11-29T10:20:00+08:00' })
  const header = parseHeader(text)
  assert.equal(header.id, '20261129-0045-demo')
  assert.equal(header.created, '2026-11-29T00:45:00+08:00')
  assert.equal(header.updated, '2026-11-29T10:20:00+08:00')
  assert.equal(verifyDocument(text).ok, true)
})

test('占位章节只告警，不拦；8KB 以上也告警', () => {
  const skeleton = verifyDocument(renderDocument({ title: '占位' }))
  assert.equal(skeleton.ok, true)
  assert.ok(skeleton.warnings.some((w) => w.includes('placeholder')))

  const fat = renderDocument({ ...base, status: Array.from({ length: 6 }, () => 'x'.repeat(1500)) })
  assert.equal(verifyDocument(fat).ok, true)
  assert.ok(verifyDocument(fat).warnings.some((w) => w.includes('8KB')))
})

test('接棒口令带标记与路径', () => {
  const codes = makeCodes('handoff/2026-11-29-0045-demo.md')
  assert.ok(codes.short.startsWith('⟦baton⟧'))
  assert.ok(codes.short.includes('handoff/2026-11-29-0045-demo.md'))
  assert.equal(codes.bare, '⟦baton⟧')
  assert.ok(codes.long.startsWith('⟦baton⟧'))
  assert.ok(codes.long.includes('关键文件'))
})

test('口令解析只认第一个非空行', () => {
  assert.deepEqual(parseEntryMarker('⟦baton⟧ handoff/a.md'), {
    active: true,
    marker: '⟦baton⟧',
    path: 'handoff/a.md',
  })
  assert.equal(parseEntryMarker('\n\n⟦baton⟧').active, true)
  assert.equal(parseEntryMarker('⟦baton⟧').path, undefined)
  assert.equal(parseEntryMarker('<<baton>> handoff/a.md').active, true)
  assert.equal(parseEntryMarker('[[baton]]').active, true)
  assert.equal(parseEntryMarker('帮我看下 handoff/a.md 这份交接').active, false)
  assert.equal(parseEntryMarker('⟦baton⟧ 多行\n第二行').path, '多行')
  assert.equal(parseEntryMarker('').active, false)
})

test('写盘 + 归档索引幂等', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'baton-test-'))
  try {
    const first = await writeHandoff(base, { dir })
    assert.ok(first.file.endsWith('.md'))
    assert.ok(first.long.length > 0)
    const second = await writeHandoff(base, { dir })
    const index = await readFile(join(dir, 'INDEX.md'), 'utf8')
    const rows = index.split(/\r?\n/u).filter((line) => line.startsWith('- ['))
    assert.equal(rows.length, 2)
    assert.ok(index.includes(first.file.split(/[\\/]/u).pop()))
    assert.ok(second.file.length > 0)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('重复归档同一路径只留一行', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'baton-idx-'))
  try {
    const { appendIndex } = await import('../lib/protocol.js')
    const file = join(dir, 'a.md')
    await appendIndex(dir, file, { title: 'A' })
    await appendIndex(dir, file, { title: 'A' })
    const index = await readFile(join(dir, 'INDEX.md'), 'utf8')
    const rows = index.split(/\r?\n/u).filter((line) => line.startsWith('- ['))
    assert.equal(rows.length, 1)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
