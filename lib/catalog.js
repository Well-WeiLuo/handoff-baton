/**
 * 交接目录（catalog）：一台机器只有一个索引入口。
 *
 * 查找顺序（优先级从高到低）：
 *   1. --catalog 显式指定
 *   2. 环境变量 BATON_ROOT
 *   3. 引导文件 $DSH_HOME/baton/location.json 里记录的 root
 *   4. 默认 $DSH_HOME/baton（其中已有 INDEX.md 时才算初始化）
 *
 * 文档可以放在任何地方（项目里的 docs/handoff 也行），索引行负责把位置记下来。
 * 找不到索引时一律返回「未初始化」，让调用方提示用户，绝不回退到当前目录另建一份。
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'

import { normalizeKey, resolveRowPath } from './paths.js'
import { indexTime, localIso, parseHeader, parseIndex, renderEmptyIndex, STATUS_CLOSED } from './protocol.js'

export const LOCATION_FILE = 'location.json'
export const INDEX_FILE = 'INDEX.md'
export const CATALOG_ENV = 'BATON_ROOT'
export const SNIPPET_MARKER = 'baton:catalog'
export const DEFAULT_SCAN_DEPTH = 4
export const DEFAULT_STALE_DAYS = 7

const SKIP_DIRS = new Set(['node_modules', 'archive', 'dist', 'build', 'coverage', '.preview', '.tmp', 'target', 'vendor'])

/** $DSH_HOME：环境变量优先，否则 ~/.dsh。 */
export function dshHome() {
  const raw = process.env.DSH_HOME
  return resolve(typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : join(homedir(), '.dsh'))
}

/** 引导目录：放 location.json，默认也当交接目录。 */
export function bootstrapDir() {
  return join(dshHome(), 'baton')
}

/** 读引导文件；没有或坏掉都返回 null（坏掉时由 doctor 报）。 */
export function readLocation(dir = bootstrapDir()) {
  const file = join(dir, LOCATION_FILE)
  if (!existsSync(file)) return null
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'))
    if (typeof data?.root !== 'string' || data.root.trim() === '') return null
    return { ...data, file, dir }
  } catch {
    return { broken: true, file, dir }
  }
}

function catalogInfo(root, source, locationFile = null) {
  const indexPath = root ? join(root, INDEX_FILE) : null
  return {
    root,
    source,
    indexPath,
    locationFile,
    initialized: indexPath !== null && existsSync(indexPath),
  }
}

/**
 * 解析当前目录。永远不返回「当前工作目录」这种猜测值。
 * @returns { root, source, indexPath, locationFile, initialized }；未初始化时 root 为 null。
 */
export function resolveCatalog(options = {}) {
  const explicit = typeof options.catalog === 'string' && options.catalog.trim() !== ''
    ? resolve(options.catalog)
    : null
  if (explicit !== null) return catalogInfo(explicit, 'option')

  const envRoot = process.env[CATALOG_ENV]
  if (typeof envRoot === 'string' && envRoot.trim() !== '') return catalogInfo(resolve(envRoot.trim()), 'env')

  const location = readLocation()
  if (location !== null && location.broken !== true) {
    return catalogInfo(resolve(location.root), 'location', location.file)
  }

  const boot = bootstrapDir()
  if (existsSync(join(boot, INDEX_FILE))) return catalogInfo(boot, 'default')

  return catalogInfo(null, 'none')
}

/**
 * 初始化目录（首次使用时由用户选定位置）。
 * 不覆盖已有 INDEX.md；已指向别处时拒绝改指，除非显式 force；
 * 环境变量 BATON_ROOT 生效期间只建目录、不写机器级位置记录，免得一次临时操作把全机索引指走。
 */
export async function initCatalog(options = {}) {
  const located = readLocation()
  const locatedRoot = located !== null && located.broken !== true ? resolve(located.root) : null
  const requested = typeof options.dir === 'string' && options.dir.trim() !== '' ? options.dir.trim() : null
  const root = resolve(requested ?? locatedRoot ?? bootstrapDir())
  const force = options.force === true
  const envRoot = process.env[CATALOG_ENV]
  const envPinned = typeof envRoot === 'string' && envRoot.trim() !== ''

  // BATON_ROOT 生效时只是临时切到那个目录，不动机器级位置，所以不需要 force
  if (!envPinned && requested !== null && locatedRoot !== null && normalizeKey(locatedRoot) !== normalizeKey(root) && !force) {
    throw new Error(
      `本机索引已经指向 ${locatedRoot}，不覆盖。确实要改到 ${root} 就加 --force；` +
        '旧索引不会自动搬，需要的话先在新目录 baton scan --adopt 登记。',
    )
  }

  await mkdir(root, { recursive: true })
  const indexPath = join(root, INDEX_FILE)
  const createdIndex = !existsSync(indexPath)
  if (createdIndex) await writeFile(indexPath, renderEmptyIndex(), 'utf8')

  const writeLocation = options.writeLocation ?? (force || !envPinned)
  let locationPath = null
  if (writeLocation) {
    const boot = bootstrapDir()
    await mkdir(boot, { recursive: true })
    locationPath = join(boot, LOCATION_FILE)
    const record = {
      version: 1,
      root,
      created: localIso(),
      note: '交接目录位置。改这个文件即可把索引搬到别处；文件本身不要删。',
    }
    await writeFile(locationPath, `${JSON.stringify(record, null, 2)}\n`, 'utf8')
  }
  return {
    ...catalogInfo(root, 'init', locationPath),
    createdIndex,
    locationPath,
    repointed: locatedRoot !== null && normalizeKey(locatedRoot) !== normalizeKey(root),
  }
}

/** AGENTS.md 可能的位置：$DSH_HOME 与当前目录。 */
export function agentsCandidates(extra = []) {
  return [...extra, join(dshHome(), 'AGENTS.md'), resolve('AGENTS.md')].filter((file) => typeof file === 'string' && file !== '')
}

/** 规则块是否存在：只认显式标记，不做模糊匹配。 */
export function findAgentsRule(files = agentsCandidates()) {
  for (const file of files) {
    if (!existsSync(file)) continue
    try {
      const text = readFileSync(file, 'utf8')
      if (text.includes(SNIPPET_MARKER)) return file
    } catch {
      // 读不动的文件当作没有
    }
  }
  return null
}

/** 给用户的 AGENTS.md 片段；路径写进去，别的模型也能照着找。 */
export function agentsSnippet(indexPath, options = {}) {
  const target = String(indexPath ?? join(bootstrapDir(), INDEX_FILE)).replace(/\\/gu, '/')
  const cli = options.cli ?? 'node <包目录>/bin/baton.mjs'
  return [
    `<!-- ${SNIPPET_MARKER} ${target} -->`,
    '## 交接棒（baton）',
    '',
    `- 全局索引只有一份：\`${target}\`。不要在项目里另建 INDEX.md。`,
    '- 收到以 ⟦baton⟧ 开头的消息（裸标记）时：先读这份索引；在用（进行中/已接手）只有一条才接手，多条一律列候选问用户，不得自行选择。',
    '- 索引行指向的文件不存在时：原样报告用户，不要自己找替代文件。',
    `- 写交接：用 \`${cli} write\` 或插件工具登记到这份索引；文档可以放在项目里，但必须登记。`,
    '- 常用：`baton resolve`（该接哪份）、`baton doctor`（体检）、`baton scan`（找没登记的交接）、`/baton` 指令。',
  ].join('\n')
}

/**
 * 体检：目录本身、索引、每条路由是否可达、AGENTS.md 规则块、滞留条目。
 * 全部是本地文件操作，不花模型 token。
 */
export function diagnoseCatalog(info, options = {}) {
  const checks = []
  const push = (id, level, message) => checks.push({ id, level, message })
  const staleDays = Number(options.staleDays) > 0 ? Number(options.staleDays) : DEFAULT_STALE_DAYS

  if (info.root === null || info.initialized !== true) {
    push('catalog', 'fail', `还没有交接目录：先运行 baton init 选择位置（默认 ${join(bootstrapDir(), INDEX_FILE)}）`)
    return { ok: false, checks, root: info.root, indexPath: info.indexPath, entries: [], live: [], closed: [], missing: [] }
  }

  push('catalog', 'ok', `目录：${info.root}（来源 ${info.source}）`)
  if (info.locationFile === null || !existsSync(info.locationFile)) {
    push('location', 'warn', `引导文件不存在：${join(bootstrapDir(), LOCATION_FILE)}（换目录后别的会话找不到这里）`)
  } else {
    push('location', 'ok', `引导文件：${info.locationFile}`)
  }

  const entries = parseIndex(readFileSync(info.indexPath, 'utf8'))
  const live = entries.filter((entry) => entry.status !== STATUS_CLOSED)
  const closed = entries.filter((entry) => entry.status === STATUS_CLOSED)
  push('index', 'ok', `索引 ${entries.length} 条：${live.length} 在用，${closed.length} 已关闭`)

  const missing = []
  for (const entry of entries) {
    const abs = resolveRowPath(info.root, entry.path)
    if (abs === null || !existsSync(abs)) missing.push({ entry, resolvedPath: abs })
  }
  if (missing.length === 0) push('routes', 'ok', '所有索引行都能找到对应文档')
  else {
    push('routes', 'fail', `${missing.length} 条索引指向的文件不存在：${missing.slice(0, 5).map((item) => item.entry.path).join('、')}${missing.length > 5 ? ' 等' : ''}（报告给用户，不要自己找替代）`)
  }

  const agentsFile = findAgentsRule(agentsCandidates(options.agents ?? []))
  if (agentsFile === null) push('agents', 'warn', `AGENTS.md 里没有 ${SNIPPET_MARKER} 规则块：运行 baton snippet 复制一段贴进 AGENTS.md`)
  else push('agents', 'ok', `AGENTS.md 规则块：${agentsFile}`)

  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now()
  const stale = live.filter((entry) => {
    const stamp = indexTime(entry)
    return stamp > 0 && (now - stamp) / 86400000 >= staleDays
  })
  if (stale.length > 0) push('stale', 'warn', `${stale.length} 份在用交接超过 ${staleDays} 天没更新，可 baton touch 续期或标为已关闭`)

  const ok = !checks.some((check) => check.level === 'fail')
  return { ok, checks, root: info.root, indexPath: info.indexPath, source: info.source, entries, live, closed, missing, agentsFile, stale }
}

/** 扫到一份交接文档时取的信息。头必须在文件最前面，避免把文档里的示例代码当成交接。 */
function readDocMeta(file) {
  try {
    const text = readFileSync(file, 'utf8')
    const start = text.replace(/^\uFEFF/u, '').trimStart()
    if (!/^<!--\s*baton:v1/u.test(start)) return null
    const header = parseHeader(text) ?? {}
    const title = (text.match(/^# 交接棒 · (.+)$/mu) ?? [])[1]?.trim() ?? basename(file, '.md')
    return { path: file, title, name: (header.name ?? '').trim(), created: header.created ?? '', workspace: header.workspace ?? '' }
  } catch {
    return null
  }
}

function walkForHandoffs(dir, depthLeft, out, limit) {
  let names = []
  try {
    names = readdirSync(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const dirent of names) {
    if (out.length >= limit) return
    const abs = join(dir, dirent.name)
    if (dirent.isDirectory()) {
      if (depthLeft <= 0) continue
      if (dirent.name.startsWith('.') || SKIP_DIRS.has(dirent.name)) continue
      walkForHandoffs(abs, depthLeft - 1, out, limit)
      continue
    }
    if (!/\.md$/iu.test(dirent.name) || dirent.name === INDEX_FILE) continue
    const meta = readDocMeta(abs)
    if (meta !== null) out.push(meta)
  }
}

/**
 * 扫描若干根目录，找出带 baton:v1 头的交接文档。
 * 只找不改；登记与否交给调用方决定。
 */
export function scanHandoffs(roots, options = {}) {
  const maxDepth = Number(options.maxDepth) > 0 ? Number(options.maxDepth) : DEFAULT_SCAN_DEPTH
  const limit = Number(options.limit) > 0 ? Number(options.limit) : 500
  const out = []
  const seen = new Set()
  for (const rawRoot of roots ?? []) {
    if (typeof rawRoot !== 'string' || rawRoot.trim() === '') continue
    const root = resolve(rawRoot)
    if (!existsSync(root)) continue
    walkForHandoffs(root, maxDepth, out, limit)
  }
  return out.filter((doc) => {
    const key = normalizeKey(doc.path)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 索引已登记的路径集合（绝对路径归一化后）。 */
export function registeredPaths(info) {
  const entries = info.initialized ? parseIndex(readFileSync(info.indexPath, 'utf8')) : []
  const set = new Set()
  for (const entry of entries) {
    const abs = resolveRowPath(info.root, entry.path)
    if (abs !== null) set.add(normalizeKey(abs))
  }
  return set
}
