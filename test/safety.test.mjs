/**
 * 安全回归：路径越界、误覆盖、并发锁、同名歧义、同分钟覆盖、脱敏。
 *
 * 这一组对应外部审查的 P0/P1：每一条都要能独立失败，防止改回旧行为。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  appendIndex,
  formatIndexLine,
  sanitize,
  touchIndexEntry,
  pruneIndex,
} from '../lib/protocol.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'bin', 'baton.mjs')
const mk = () => mkdtemp(join(tmpdir(), 'baton-safety-'))

function runCli(args, env = {}, cwd = ROOT) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd,
  })
}

test('prune 不跨符号链接搬外部文件（junction 同理）', async () => {
  const base = await mk()
  try {
    const project = join(base, 'project')
    const catalog = join(base, 'catalog')
    await mkdir(project, { recursive: true })
    await mkdir(catalog, { recursive: true })
    await writeFile(join(project, 'old.md'), '# 旧交接\n', 'utf8')
    await symlink(project, join(catalog, 'projects'), process.platform === 'win32' ? 'junction' : 'dir')
    await writeFile(join(catalog, 'INDEX.md'), [
      '# 交接索引',
      '',
      formatIndexLine({ title: '外', path: 'projects/old.md', status: '已关闭', updated: '2020-01-01T00:00' }),
    ].join('\n'), 'utf8')

    const applied = await pruneIndex(catalog, { olderThanDays: 30, apply: true })
    assert.equal(applied.moved.length, 0, '链接指向的外部文件不能被搬走')
    assert.equal(applied.keptInPlace.length, 1)
    assert.ok(existsSync(join(project, 'old.md')), '外部项目文件必须原地保留')
    assert.ok(!existsSync(join(catalog, 'archive', 'old.md')))
  } finally {
    // Windows 下 rm 递归会卡在 junction 上，先单独摘掉链接再清目录
    await rm(join(base, 'catalog', 'projects'), { force: true }).catch(() => {})
    await rm(base, { recursive: true, force: true }).catch(() => {})
  }
})

test('prune 仍然会搬 catalog 内部自己的文档', async () => {
  const base = await mk()
  try {
    const catalog = join(base, 'catalog')
    await mkdir(catalog, { recursive: true })
    await writeFile(join(catalog, 'old.md'), '# 旧交接\n', 'utf8')
    await writeFile(join(catalog, 'INDEX.md'), `${formatIndexLine({ title: '旧', path: 'old.md', status: '已关闭', updated: '2020-01-01T00:00' })}\n`, 'utf8')
    const applied = await pruneIndex(catalog, { olderThanDays: 30, apply: true })
    assert.equal(applied.moved.length, 1)
    assert.ok(existsSync(join(catalog, 'archive', 'old.md')))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('touch 遇到同名文件：多条时列候选，不猜', async () => {
  const base = await mk()
  try {
    const catalog = join(base, 'catalog')
    await mkdir(join(catalog, 'project-a'), { recursive: true })
    await mkdir(join(catalog, 'project-b'), { recursive: true })
    await writeFile(join(catalog, 'project-a', 'README.md'), '# a\n', 'utf8')
    await writeFile(join(catalog, 'project-b', 'README.md'), '# b\n', 'utf8')
    await writeFile(join(catalog, 'INDEX.md'), [
      '# 交接索引',
      '',
      formatIndexLine({ title: 'a', path: 'project-a/README.md', status: '进行中', updated: '2026-11-29T09:00' }),
      formatIndexLine({ title: 'b', path: 'project-b/README.md', status: '进行中', updated: '2026-11-29T09:00' }),
    ].join('\n'), 'utf8')

    const ambiguous = await touchIndexEntry(catalog, 'README.md', { status: '已关闭' })
    assert.equal(ambiguous.updated, false)
    assert.equal(ambiguous.reason, 'ambiguous')
    assert.equal(ambiguous.candidates.length, 2)
    const untouched = await readFile(join(catalog, 'INDEX.md'), 'utf8')
    assert.equal((untouched.match(/进行中/gu) ?? []).length, 2, '歧义时一条都不能改')

    const exact = await touchIndexEntry(catalog, join(catalog, 'project-a', 'README.md'), { status: '已关闭' })
    assert.equal(exact.updated, true)
    const after = await readFile(join(catalog, 'INDEX.md'), 'utf8')
    assert.match(after, /\[a\]\(project-a\/README\.md\) — 已关闭/u)
    assert.match(after, /\[b\]\(project-b\/README\.md\) — 进行中/u)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('索引被占时如实失败，陈旧锁能自动破掉', async () => {
  const base = await mk()
  try {
    const catalog = join(base, 'catalog')
    await mkdir(join(catalog, '.index.lock'), { recursive: true })
    await writeFile(join(catalog, '.index.lock', 'owner.json'), JSON.stringify({ pid: 99999, at: Date.now() }), 'utf8')

    process.env.BATON_LOCK_WAIT_MS = '150'
    try {
      await assert.rejects(() => appendIndex(catalog, 'a.md', { title: '甲' }), /锁着/u)
    } finally {
      delete process.env.BATON_LOCK_WAIT_MS
    }
    assert.ok(existsSync(join(catalog, '.index.lock')), '失败不能悄悄把别人的锁删掉')

    await writeFile(join(catalog, '.index.lock', 'owner.json'), JSON.stringify({ pid: 99999, at: Date.now() - 60_000 }), 'utf8')
    await appendIndex(catalog, 'a.md', { title: '甲' })
    assert.ok(!existsSync(join(catalog, '.index.lock')), '陈旧锁应被破掉并清理')
    assert.match(await readFile(join(catalog, 'INDEX.md'), 'utf8'), /甲/u)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('update 拒绝覆盖非交接文件', async () => {
  const base = await mk()
  try {
    const catalog = join(base, 'catalog')
    await mkdir(catalog, { recursive: true })
    await writeFile(join(catalog, 'INDEX.md'), '# 交接索引\n', 'utf8')
    const plain = join(base, 'README.md')
    await writeFile(plain, '# 项目说明\n\n不要覆盖我。\n', 'utf8')
    const payload = join(base, 'payload.json')
    await writeFile(payload, JSON.stringify({
      title: '被误当成交接',
      goal: 'x',
      status: ['y'],
      next: ['z'],
    }), 'utf8')

    let message = ''
    try {
      runCli(['update', plain, '--json', payload, '--catalog', catalog])
    } catch (error) {
      message = `${error.stderr ?? ''}${error.stdout ?? ''}`
    }
    assert.match(message, /不是有效的 baton:v1 交接文档/u)
    assert.equal(await readFile(plain, 'utf8'), '# 项目说明\n\n不要覆盖我。\n')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('new 同一分钟同名不覆盖，自动加后缀', async () => {
  const base = await mk()
  try {
    const catalog = join(base, 'catalog')
    await mkdir(catalog, { recursive: true })
    await writeFile(join(catalog, 'INDEX.md'), '# 交接索引\n', 'utf8')
    const first = JSON.parse(runCli(['new', '--title', '重构任务', '--catalog', catalog]))
    const second = JSON.parse(runCli(['new', '--title', '重构任务', '--catalog', catalog]))
    assert.notEqual(first.file, second.file)
    assert.match(second.file, /-2\.md$/u)
    assert.ok(existsSync(first.file))
    assert.ok(existsSync(second.file))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('脱敏覆盖常见云与私钥形态', () => {
  const raw = [
    'sk_live_abcdefghijklmnop',
    'xoxb-123456789012-abcdefghij',
    'AIzaSyA1234567890abcdefghijklmnopqrstu',
    'npm_abcdefghijklmnopqrstuvwxyz0123456789',
    'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
  ].join('\n')
  const masked = sanitize(raw)
  for (const secret of ['sk_live_abcdefghijklmnop', 'xoxb-123456789012', 'AIzaSyA1234', 'npm_abcdefghijklmnop', 'eyJhbGciOiJIUzI1NiJ9', 'MIIEowIBAAKCAQEA']) {
    assert.ok(!masked.includes(secret), `未打码：${secret}`)
  }
  assert.match(masked, /\[PRIVATE KEY REDACTED\]/u)
  assert.match(masked, /sk_live_\*\*\*/u)
})
