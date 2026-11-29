/**
 * 全局目录（catalog）：位置解析、路径语义、体检、扫描、CLI 端到端。
 *
 * 这一组防的是最初那个事故：索引按 cwd 各写一份、裸标记在别的目录里找不到。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  appendIndex,
  formatIndexLine,
  parseIndex,
  parseIndexLine,
  pruneIndex,
  renderDocument,
} from '../lib/protocol.js'
import { resolveRowPath, toIndexPath } from '../lib/paths.js'
import {
  SNIPPET_MARKER,
  agentsSnippet,
  diagnoseCatalog,
  findAgentsRule,
  initCatalog,
  readLocation,
  registeredPaths,
  resolveCatalog,
  scanHandoffs,
} from '../lib/catalog.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const CLI = join(ROOT, 'bin', 'baton.mjs')
const mk = () => mkdtemp(join(tmpdir(), 'baton-catalog-'))

const sample = {
  title: '目录测试',
  name: '目录',
  goal: '验证全局索引能路由到分散的文档',
  status: ['目录层写完'],
  files: ['lib/catalog.js — 目录解析 — 新增'],
  next: ['跑测试'],
}

async function withEnv(patch, run) {
  const saved = {}
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key]
    if (patch[key] === undefined) delete process.env[key]
    else process.env[key] = patch[key]
  }
  try {
    return await run()
  } finally {
    for (const key of Object.keys(patch)) {
      if (saved[key] === undefined) delete process.env[key]
      else process.env[key] = saved[key]
    }
  }
}

function runCli(args, env = {}, cwd = ROOT) {
  return execFileSync(process.execPath, [CLI, ...args], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    cwd,
  })
}

test('索引行：第三列工作区可往返，旧行仍能读', () => {
  const line = formatIndexLine({
    title: '任务甲',
    path: '../项目/a.md',
    status: '已接手',
    updated: '2026-11-29T09:40',
    workspace: '时之跃',
  })
  assert.equal(line, '- [任务甲](../项目/a.md) — 已接手 · 2026-11-29T09:40 · 时之跃')
  const parsed = parseIndexLine(line)
  assert.equal(parsed.path, '../项目/a.md')
  assert.equal(parsed.updated, '2026-11-29T09:40')
  assert.equal(parsed.workspace, '时之跃')

  const old = parseIndexLine('- [旧](a.md) — 已关闭 · 2026-11-01T09:00')
  assert.equal(old.workspace, '')
  assert.equal(old.updated, '2026-11-01T09:00')

  const v1 = parseIndexLine('- [更旧](b.md) — 进行中 · 2025-01-01')
  assert.equal(v1.updated, '2025-01-01')
  assert.equal(v1.workspace, '')
})

test('路径语义：同目录、子目录、目录树外', () => {
  const root = process.platform === 'win32' ? 'E:\\DSH\\baton' : '/tmp/baton'
  assert.equal(resolveRowPath(root, 'a.md'), resolve(root, 'a.md'))
  const outside = process.platform === 'win32' ? 'E:\\其他\\x.md' : '/其他/x.md'
  assert.equal(resolveRowPath(root, outside), resolve(outside))
  assert.equal(toIndexPath(root, resolve(root, 'docs', 'a.md')), 'docs/a.md')
  assert.equal(toIndexPath(root, resolve(outside)), resolve(outside).replace(/\\/gu, '/'))
})

test('目录解析优先级：显式 > 环境变量 > location.json > 默认，且不回退当前目录', async () => {
  const base = await mk()
  try {
    const home = join(base, 'dsh')
    const explicit = join(base, 'explicit')
    const fromEnv = join(base, 'env')
    const chosen = join(base, 'chosen')
    await mkdir(home, { recursive: true })
    await mkdir(explicit, { recursive: true })
    await mkdir(fromEnv, { recursive: true })
    await writeFile(join(explicit, 'INDEX.md'), '# 交接索引\n', 'utf8')
    await writeFile(join(fromEnv, 'INDEX.md'), '# 交接索引\n', 'utf8')

    await withEnv({ DSH_HOME: home, BATON_ROOT: undefined }, () => {
      const none = resolveCatalog()
      assert.equal(none.root, null)
      assert.equal(none.source, 'none')

      return (async () => {
        const init = await initCatalog({ dir: chosen })
        assert.equal(init.root, chosen)
        assert.ok(existsSync(init.indexPath))

        const located = resolveCatalog()
        assert.equal(located.root, chosen)
        assert.equal(located.source, 'location')

        const envWin = resolveCatalog()
        assert.equal(envWin.root, chosen, '没有环境变量时用 location')

        process.env.BATON_ROOT = fromEnv
        assert.equal(resolveCatalog().source, 'env')
        assert.equal(resolveCatalog().root, fromEnv)
        process.env.BATON_ROOT = undefined
        delete process.env.BATON_ROOT

        const opt = resolveCatalog({ catalog: explicit })
        assert.equal(opt.source, 'option')
        assert.equal(opt.root, explicit)
        assert.equal(opt.initialized, true)
      })()
    })

    // 默认位置：$DSH_HOME/baton 里有 INDEX.md 时才认
    const boot = join(home, 'baton')
    await mkdir(boot, { recursive: true })
    await rm(join(boot, 'location.json'), { force: true })
    await writeFile(join(boot, 'INDEX.md'), '# 交接索引\n', 'utf8')
    await withEnv({ DSH_HOME: home, BATON_ROOT: undefined }, () => {
      const def = resolveCatalog()
      assert.equal(def.root, boot)
      assert.equal(def.source, 'default')
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('init 记录 location.json，重复 init 不覆盖已有索引', async () => {
  const base = await mk()
  try {
    const home = join(base, 'dsh')
    const chosen = join(base, '目录 带空格')
    await withEnv({ DSH_HOME: home, BATON_ROOT: undefined }, async () => {
      await initCatalog({ dir: chosen })
      const location = readLocation()
      assert.equal(location.root, chosen)
      await writeFile(join(chosen, 'INDEX.md'), '# 交接索引\n\n- [甲](a.md) — 进行中 · 2026-11-29T09:00\n', 'utf8')
      const again = await initCatalog({ dir: chosen })
      assert.equal(again.createdIndex, false)
      assert.match(await readFile(join(chosen, 'INDEX.md'), 'utf8'), /甲/u)
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('init 不会悄悄改指已存在的目录；BATON_ROOT 生效时不写位置记录', async () => {
  const base = await mk()
  try {
    const home = join(base, 'dsh')
    const first = join(base, 'first')
    const second = join(base, 'second')
    const third = join(base, 'third')

    await withEnv({ DSH_HOME: home, BATON_ROOT: undefined }, async () => {
      await initCatalog({ dir: first })
      await assert.rejects(() => initCatalog({ dir: second }), /已经指向/u)
      assert.equal(readLocation().root, first, '拒绝之后位置不能变')
      const forced = await initCatalog({ dir: second, force: true })
      assert.equal(forced.repointed, true)
      assert.equal(readLocation().root, second)
    })

    await withEnv({ DSH_HOME: home, BATON_ROOT: third }, async () => {
      const result = await initCatalog({ dir: third })
      assert.equal(result.locationPath, null, '环境变量生效时不该写机器级位置')
      assert.equal(readLocation().root, second, '机器级位置不能被一次临时操作改掉')
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('体检：索引缺失、路由失效、AGENTS.md 规则块', async () => {
  const base = await mk()
  try {
    const home = join(base, 'dsh')
    const cat = join(base, 'cat')
    await withEnv({ DSH_HOME: home, BATON_ROOT: undefined }, async () => {
      const uninit = resolveCatalog()
      const failed = diagnoseCatalog(uninit)
      assert.equal(failed.ok, false)
      assert.equal(failed.checks[0].level, 'fail')

      await initCatalog({ dir: cat })
      await writeFile(join(cat, 'a.md'), renderDocument(sample), 'utf8')
      await appendIndex(cat, join(cat, 'a.md'), { title: '甲' })
      await appendIndex(cat, join(base, 'missing.md'), { title: '幽灵' })
      const info = resolveCatalog()
      const dirty = diagnoseCatalog(info)
      assert.equal(dirty.ok, false)
      assert.ok(dirty.checks.some((c) => c.id === 'routes' && c.level === 'fail'))
      assert.ok(dirty.checks.some((c) => c.id === 'agents' && c.level === 'warn'))

      // 摘掉幽灵行 + 补 AGENTS.md，应当全绿
      await writeFile(join(cat, 'INDEX.md'), formatIndexLine({ title: '甲', path: 'a.md', status: '进行中', updated: '2026-11-29T09:00' }) + '\n', 'utf8')
      await writeFile(join(home, 'AGENTS.md'), `${agentsSnippet(join(cat, 'INDEX.md'))}\n`, 'utf8')
      const clean = diagnoseCatalog(resolveCatalog())
      assert.equal(clean.ok, true, JSON.stringify(clean.checks))
      assert.equal(clean.missing.length, 0)
      assert.ok(findAgentsRule([join(home, 'AGENTS.md')]))
      assert.ok(agentsSnippet(join(cat, 'INDEX.md')).includes(SNIPPET_MARKER))
    })
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('scan 只找带 baton:v1 头的文档，跳过隐藏目录与 node_modules', async () => {
  const base = await mk()
  try {
    const project = join(base, 'proj')
    await mkdir(join(project, 'docs', 'handoff'), { recursive: true })
    await mkdir(join(project, 'node_modules', 'pkg'), { recursive: true })
    await mkdir(join(project, '.git'), { recursive: true })
    await writeFile(join(project, 'docs', 'handoff', 'x.md'), renderDocument(sample), 'utf8')
    await writeFile(join(project, 'notes.md'), '# 普通笔记\n', 'utf8')
    // 协议文档里嵌了示例，头不在文件开头，不算交接
    await writeFile(join(project, 'PROTOCOL.md'), `# 协议\n\n\`\`\`\n${renderDocument(sample)}\`\`\`\n`, 'utf8')
    await writeFile(join(project, 'node_modules', 'pkg', 'y.md'), renderDocument(sample), 'utf8')
    await writeFile(join(project, '.git', 'z.md'), renderDocument(sample), 'utf8')

    const found = scanHandoffs([project], { maxDepth: 4 })
    assert.equal(found.length, 1)
    assert.equal(found[0].title, sample.title)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('registeredPaths 认得目录树外的绝对路径行', async () => {
  const base = await mk()
  try {
    const cat = join(base, 'cat')
    const outside = join(base, 'proj', 'docs', 'x.md')
    await mkdir(dirname(outside), { recursive: true })
    await writeFile(outside, renderDocument(sample), 'utf8')
    await mkdir(cat, { recursive: true })
    await writeFile(join(cat, 'INDEX.md'), `${formatIndexLine({ title: '外', path: toIndexPath(cat, outside), status: '进行中', updated: '2026-11-29T09:00' })}\n`, 'utf8')
    const info = { root: cat, initialized: true, indexPath: join(cat, 'INDEX.md') }
    const paths = registeredPaths(info)
    assert.ok(paths.size === 1)
    assert.ok([...paths][0].includes('proj/docs/x.md'))
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('prune 不搬别人项目里的文档，只摘索引行', async () => {
  const base = await mk()
  try {
    const cat = join(base, 'cat')
    const outside = join(base, 'proj', 'x.md')
    await mkdir(dirname(outside), { recursive: true })
    await mkdir(cat, { recursive: true })
    await writeFile(outside, renderDocument(sample), 'utf8')
    await writeFile(join(cat, 'INDEX.md'), `${formatIndexLine({ title: '外', path: toIndexPath(cat, outside), status: '已关闭', updated: '2020-01-01T00:00' })}\n`, 'utf8')
    const applied = await pruneIndex(cat, { olderThanDays: 30, apply: true })
    assert.equal(applied.moved.length, 0)
    assert.equal(applied.keptInPlace.length, 1)
    assert.ok(existsSync(outside), '项目里的文件不能被挪走')
    assert.equal(parseIndex(await readFile(join(cat, 'INDEX.md'), 'utf8')).length, 0)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('CLI 端到端：init → write → resolve → doctor → scan/adopt', async () => {
  const base = await mk()
  try {
    const cat = join(base, 'catalog')
    const project = join(base, 'proj')
    await mkdir(join(project, 'docs'), { recursive: true })

    const inited = JSON.parse(runCli(['init', '--dir', cat, '--json'], { DSH_HOME: join(base, 'dsh'), BATON_ROOT: '' }))
    assert.equal(inited.root, cat)

    const cli = (args) => JSON.parse(runCli(args, { BATON_ROOT: cat }, base))

    const payloadFile = join(base, 'payload.json')
    await writeFile(payloadFile, JSON.stringify(sample), 'utf8')
    const written = cli(['write', '--json', payloadFile, '--catalog', cat])
    assert.ok(written.file.startsWith(cat))
    const indexText = await readFile(join(cat, 'INDEX.md'), 'utf8')
    assert.match(indexText, /进行中/u)
    assert.match(indexText, /#目录/u, '写入时要把名称带进索引行')

    const listed = runCli(['list', '--catalog', cat], { BATON_ROOT: cat }, base)
    assert.match(listed, /目录 — 目录测试/u, '列表里名称要在标题前面')

    const resolved = cli(['resolve', '--catalog', cat, '--json'])
    assert.equal(resolved.kind, 'unique')
    assert.equal(resolved.target.exists, true)

    const doctor = cli(['doctor', '--catalog', cat, '--json'])
    assert.equal(doctor.ok, true, JSON.stringify(doctor.checks))

    // 项目里另放一份没登记的交接，scan 应该报出来，--adopt 后进索引
    await writeFile(join(project, 'docs', 'solo.md'), renderDocument({ ...sample, title: '分散的那份' }), 'utf8')
    const scanned = cli(['scan', '--catalog', cat, '--roots', project, '--json'])
    assert.equal(scanned.unregistered.length, 1)
    const adopted = cli(['scan', '--catalog', cat, '--roots', project, '--adopt', '--json'])
    assert.equal(adopted.adopted, 1)

    const ambiguous = (() => {
      try {
        return runCli(['resolve', '--catalog', cat, '--json'], { BATON_ROOT: cat }, base)
      } catch (error) {
        return String(error.stdout ?? '')
      }
    })()
    assert.match(ambiguous, /ambiguous/u)

    runCli(['touch', 'solo.md', '--status', '已关闭', '--catalog', cat], { BATON_ROOT: cat }, base)
    const unique = cli(['resolve', '--catalog', cat, '--json'])
    assert.equal(unique.kind, 'unique')

    // 分散写：文档放项目里，索引行应记绝对路径并带工作区列
    const scattered = cli(['write', '--json', payloadFile, '--catalog', cat, '--dir', join(project, 'docs')])
    const indexAfter = await readFile(join(cat, 'INDEX.md'), 'utf8')
    assert.ok(indexAfter.includes(scattered.file.replace(/\\/gu, '/')), '目录树外的文档要记绝对路径')
    const parked = parseIndex(indexAfter).find((entry) => entry.path.replace(/\\/gu, '/').endsWith('目录测试.md'))
    assert.ok(parked !== undefined)
    assert.match(parked.workspace, /proj|DSH_开发|baton-catalog/u)
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})

test('CLI 未初始化时明确报错，不偷偷在当前目录建索引', async () => {
  const base = await mk()
  try {
    let message = ''
    try {
      runCli(['resolve', '--json'], { DSH_HOME: join(base, 'empty'), BATON_ROOT: '' })
    } catch (error) {
      message = `${error.stderr ?? ''}${error.stdout ?? ''}`
    }
    assert.match(message, /先运行 baton init/u)
    assert.ok(!existsSync(join(ROOT, 'INDEX.md')), '不应在包里落盘索引')
  } finally {
    await rm(base, { recursive: true, force: true })
  }
})
