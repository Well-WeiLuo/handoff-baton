/**
 * 选择器与新命令：find / show / set / rm / close / reopen。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { formatIndexLine, parseIndex, renderDocument } from '../lib/protocol.js'
import { parseWhen, selectEntries } from '../lib/select.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'bin', 'baton.mjs')
const mk = () => mkdtemp(join(tmpdir(), 'baton-select-'))

function runCli(args, env = {}, cwd = ROOT) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd,
  })
}

const sample = (overrides = {}) => ({
  title: '时之跃：钩锁与滑墙手感',
  goal: '验证选择器',
  status: ['目录层写完'],
  files: ['lib/select.js — 选择器 — 新增'],
  next: ['跑测试'],
  ...overrides,
})

test('选择器优先级：路径 > 名称 > id 前缀 > 标题 > 路径包含', () => {
  const entries = parseIndex([
    formatIndexLine({ title: '钩锁笔记', path: 'a.md', status: '进行中', updated: '2026-11-29T09:00' }),
    formatIndexLine({ title: '别的', path: 'b.md', status: '已关闭', updated: '2026-11-29T10:00', name: '钩锁' }),
    formatIndexLine({ title: '第三个', path: 'c-2026.md', status: '进行中', updated: '2026-11-29T11:00' }),
  ].join('\n'))
  const root = resolve('.')

  assert.equal(selectEntries(entries, root, { term: 'b.md' }).level, 'path', '相对路径按索引目录解析后命中')
  assert.equal(selectEntries(entries, root, { term: 'b' }).level, 'id', 'id 前缀')
  assert.equal(selectEntries(entries, root, { term: '钩锁' }).level, 'name')
  assert.equal(selectEntries(entries, root, { term: '钩锁' }).matches[0].entry.path, 'b.md')
  assert.equal(selectEntries(entries, root, { term: '钩锁笔记' }).level, 'title')
  assert.equal(selectEntries(entries, root, { term: 'c-2026' }).level, 'id')
  assert.equal(selectEntries(entries, root, { term: '不存在' }).level, 'none')

  const closed = selectEntries(entries, root, { term: '', status: '已关闭' })
  assert.equal(closed.matches.length, 1)
  assert.equal(closed.matches[0].entry.path, 'b.md')
})

test('相对时间解析', () => {
  const now = Date.parse('2026-11-29T12:00:00+08:00')
  assert.equal(parseWhen('7d', now), now - 7 * 86400000)
  assert.equal(parseWhen('12h', now), now - 12 * 3600000)
  assert.equal(parseWhen('2026-11-20', now), Date.parse('2026-11-20'))
  assert.equal(parseWhen('乱写', now), null)
  assert.equal(parseWhen('', now), null)
})

async function seedCatalog(base) {
  const catalog = join(base, 'cat')
  await mkdir(catalog, { recursive: true })
  await mkdir(join(catalog, 'archive'), { recursive: true })
  const live = join(catalog, 'live.md')
  const done = join(catalog, 'done.md')
  await writeFile(live, renderDocument(sample({ name: '钩锁', id: 'live' })), 'utf8')
  await writeFile(done, renderDocument(sample({ title: '旧的收尾', id: 'done' })), 'utf8')
  await writeFile(join(catalog, 'INDEX.md'), [
    '# 交接索引',
    '',
    formatIndexLine({ title: '时之跃：钩锁与滑墙手感', path: 'live.md', status: '进行中', updated: '2026-11-29T09:00', name: '钩锁' }),
    formatIndexLine({ title: '旧的收尾', path: 'done.md', status: '已关闭', updated: '2026-11-20T09:00' }),
  ].join('\n'), 'utf8')
  return { catalog, live, done }
}

test('show：一条时给详情，多条时报候选', async () => {
  const base = await mk()
  try {
    const { catalog } = await seedCatalog(base)
    const text = runCli(['show', '钩锁', '--catalog', catalog])
    assert.match(text, /名称：钩锁/u)
    assert.match(text, /七节：/u)
    assert.match(text, /接棒码：⟦baton⟧/u)

    let message = ''
    try {
      runCli(['show', '--catalog', catalog])
    } catch (error) {
      message = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
    assert.match(message, /命中 2 条/u)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('set：改名同时改文档头与索引行', async () => {
  const base = await mk()
  try {
    const { catalog, live } = await seedCatalog(base)
    runCli(['set', '钩锁', '--name', '新名字', '--title', '新标题', '--catalog', catalog])
    const doc = await readFile(live, 'utf8')
    assert.match(doc, /^name: 新名字$/mu)
    assert.match(doc, /^# 交接棒 · 新标题$/mu)
    assert.match(doc, /^> 名称：新名字$/mu)
    const index = await readFile(join(catalog, 'INDEX.md'), 'utf8')
    assert.match(index, /\[新标题\]\(live\.md\)/u)
    assert.match(index, /#新名字/u)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('rm：默认只摘索引，文件保留', async () => {
  const base = await mk()
  try {
    const { catalog, done } = await seedCatalog(base)
    const out = runCli(['rm', '旧的收尾', '--catalog', catalog])
    assert.match(out, /已从索引摘掉 1 条/u)
    assert.ok(existsSync(done), '默认不动文件')
    const index = await readFile(join(catalog, 'INDEX.md'), 'utf8')
    assert.ok(!index.includes('done.md'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('rm --doc archive 搬进 archive/；未关闭或没有 --yes 会被拦', async () => {
  const base = await mk()
  try {
    const { catalog, done, live } = await seedCatalog(base)

    let message = ''
    try {
      runCli(['rm', '钩锁', '--catalog', catalog])
    } catch (error) {
      message = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
    assert.match(message, /还在用|--force/u)

    message = ''
    try {
      runCli(['rm', '旧的收尾', '--doc', 'delete', '--catalog', catalog])
    } catch (error) {
      message = `${error.stdout ?? ''}${error.stderr ?? ''}`
    }
    assert.match(message, /--yes/u)

    runCli(['rm', '旧的收尾', '--doc', 'archive', '--catalog', catalog])
    assert.ok(!existsSync(done))
    assert.ok(existsSync(join(catalog, 'archive', 'done.md')))
    assert.ok(existsSync(live))

    runCli(['rm', '钩锁', '--force', '--doc', 'delete', '--yes', '--catalog', catalog])
    assert.ok(!existsSync(live), '--force --doc delete --yes 才允许删')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('close / reopen 走选择器', async () => {
  const base = await mk()
  try {
    const { catalog } = await seedCatalog(base)
    runCli(['close', '钩锁', '--catalog', catalog])
    let entries = parseIndex(await readFile(join(catalog, 'INDEX.md'), 'utf8'))
    assert.equal(entries.find((entry) => entry.path === 'live.md').status, '已关闭')
    runCli(['reopen', '钩锁', '--catalog', catalog])
    entries = parseIndex(await readFile(join(catalog, 'INDEX.md'), 'utf8'))
    assert.equal(entries.find((entry) => entry.path === 'live.md').status, '进行中')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('find 按状态与时间过滤', async () => {
  const base = await mk()
  try {
    const { catalog } = await seedCatalog(base)
    const text = runCli(['find', '--status', '已关闭', '--catalog', catalog])
    assert.match(text, /旧的收尾/u)
    assert.ok(!text.includes('钩锁'))
    const none = runCli(['find', '--since', '2026-11-25', '--status', '已关闭', '--catalog', catalog])
    assert.match(none, /没有匹配的交接/u)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
