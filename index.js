/**
 * 交接棒 · DSH 插件入口
 *
 * 注册一个技能（skills/baton/SKILL.md）和两个工具：
 *   - baton_check   按 token 数判断上下文压力
 *   - baton_handoff 写交接文档 + 归档 + 出接棒码
 *
 * 不写会话历史、不改 DSH 存储，失败不影响对话。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'

import {
  DEFAULT_WINDOW,
  ENTRY_MARKER,
  HANDOFF_RATIO,
  WARN_RATIO,
  entryId,
  entryLabel,
  makeCodes,
  parseIndex,
  renderDocument,
  resolveIndex,
  verifyDocument,
  writeHandoff,
} from './lib/protocol.js'
import { normalizeKey, resolveRowPath, samePath } from './lib/paths.js'
import { formatEntryList, sectionDigest } from './lib/format.js'
import { selectEntries } from './lib/select.js'
import {
  agentsSnippet,
  bootstrapDir,
  diagnoseCatalog,
  registeredPaths,
  resolveCatalog,
  scanHandoffs,
} from './lib/catalog.js'
import {
  DEFAULT_HANDOFF_RATIO,
  DEFAULT_WARN_RATIO,
  createPressureState,
  hydrateWindow,
  observePressure,
  pickNudge,
} from './lib/nudge.js'
import {
  COMMAND_NAME,
  COMMAND_USAGE,
  listText,
  parseBatonCommand,
  pickPrompt,
  statusText,
  writePrompt,
} from './lib/command.js'
import {
  DEFAULT_CLOSED_DAYS,
  DEFAULT_MAX_CLOSED,
  DEFAULT_STALE_DAYS,
  inspectIndex,
} from './lib/maintenance.js'
import { createUserMessage } from './lib/message.js'
import { enqueueCommand, queueFailureText } from './lib/queue.js'

const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url))
const SKILL_PATH = join(PACKAGE_ROOT, 'skills', 'baton', 'SKILL.md')
const SKILL_ROOT = join(PACKAGE_ROOT, 'skills', 'baton')

export const name = 'handoff-baton'
export const inject = ['tools', 'skills']

export const Config = Schema.object({
  registerSkill: Schema.boolean().default(true),
  registerTools: Schema.boolean().default(true),
  // 目录位置（空 = 自动查找 $DSH_HOME/baton）+ 文档存放目录（空 = 与索引同目录）
  catalogDir: Schema.string().default(''),
  docsDir: Schema.string().default(''),
  // 兼容旧配置名，等同 docsDir；新配置不要再写这一项
  defaultDir: Schema.string(),
  nudge: Schema.boolean().default(true),
  minTokens: Schema.number().default(0),
  staleDays: Schema.number().default(DEFAULT_STALE_DAYS),
  closedDays: Schema.number().default(DEFAULT_CLOSED_DAYS),
  maxClosed: Schema.number().default(DEFAULT_MAX_CLOSED),
  registerCommand: Schema.boolean().default(true),
  warnRatio: Schema.number().default(DEFAULT_WARN_RATIO),
  handoffRatio: Schema.number().default(DEFAULT_HANDOFF_RATIO),
})

/** 配置里的目录：绝对路径照用，相对路径按工作区解析。 */
function configPath(value, workspace) {
  const raw = typeof value === 'string' ? value.trim() : ''
  if (raw === '') return undefined
  return isAbsolute(raw) || /^[A-Za-z]:[\\/]/u.test(raw) ? raw : resolve(workspace, raw)
}

/** 文档目录：docsDir > 旧 defaultDir > 索引目录。 */
function docsDirFor(config, workspace, catalogRoot) {
  return configPath(config.docsDir, workspace) ?? configPath(config.defaultDir, workspace) ?? catalogRoot
}

function readSkillDefinition(path) {
  const match = readFileSync(path, 'utf8').match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n([\s\S]*)$/u)
  if (!match) throw new Error(`SKILL.md 缺少 frontmatter：${path}`)
  const nameMatch = match[1].match(/^name:\s*(.+)$/mu)
  const descriptionMatch = match[1].match(/^description:\s*(.+)$/mu)
  if (!nameMatch || !descriptionMatch) throw new Error(`SKILL.md frontmatter 缺少 name/description：${path}`)
  return {
    name: nameMatch[1].trim(),
    description: descriptionMatch[1].trim(),
    content: match[2].trim(),
  }
}

function sessionWorkspace(exec) {
  const cwd = exec?.agent?.session?.header?.cwd
  return resolve(typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd())
}

function renderJson(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

/** git HEAD 短哈希；不是 git 仓库（或沙箱里拿不到）就写 none，不影响交接。 */
function gitHead(cwd) {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 2000,
    }).trim() || 'none'
  } catch {
    return 'none'
  }
}

/** 每个会话/agent 一份压力档案：提醒与 /baton status 共用。 */
const pressureStates = new WeakMap()

function pressureStateFor(key) {
  if (key === null || (typeof key !== 'object' && typeof key !== 'function')) return createPressureState()
  let state = pressureStates.get(key)
  if (state === undefined) {
    state = createPressureState()
    pressureStates.set(key, state)
  }
  return state
}

/**
 * 压力提醒钩子。
 *
 * 判定全在插件进程里（0 token），只有真跨线时才往上下文塞一行；
 * 每档每会话只说一次，越线即说（过半那档等轮首）。钩子挂了也只影响提醒，不影响工具和技能。
 */
async function installNudge(ctx, config) {
  // 会话中途加载 / 续接时 request/context 已经过去，主动从 session 补窗口
  const hydrateState = (state, session) => {
    if (!state || state.window > 0) return
    try {
      const route = typeof session?.requestContext === 'function' ? session.requestContext() : null
      hydrateWindow(state, route?.contextWindow)
    } catch {
      // 补窗口是尽力而为；失败仍保留原来的静默降级
    }
  }

  ctx.on('session/event', (session, event) => {
    try {
      const state = pressureStateFor(session)
      hydrateState(state, session)
      observePressure(state, event?.type, event?.data)
    } catch {
      // 会话事件是尽力而为的旁路，永不影响主流程
    }
  })

  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (!decision || decision.kind === 'reject') return decision
      if (!Array.isArray(decision.messages) || decision.messages.length === 0) return decision
      const session = payload?.agent?.session ?? payload?.agent
      const state = pressureStateFor(session)
      hydrateState(state, session)
      const nudge = pickNudge(state, {
        warnRatio: config.warnRatio,
        handoffRatio: config.handoffRatio,
        minTokens: config.minTokens,
        marker: ENTRY_MARKER,
        // 越线即说：交接线与压缩后可以在轮中插；过半那档仍只在轮首，避免打断工具循环
        atTurnStart: payload?.step === 1,
      })
      if (nudge === null) return decision
      const message = createUserMessage({
        content: [{ type: 'text', text: nudge.text }],
        source: { kind: 'baton-nudge', form: 'notice', summary: nudge.summary },
      })
      return { ...decision, messages: [...decision.messages, message] }
    } catch (error) {
      ctx.logger?.warn?.('交接棒压力提醒注入失败：%o', error)
      return decision
    }
  })
}

/**
 * `/baton` 指令：用户直接打一句话触发交接。
 *
 * 写交接和接手都要模型来写正文，所以这两条只把一句话排进对话（followup 唤醒一轮），
 * 真正的动作仍由模型按技能执行；status / list 直接回答，不花模型调用。
 */
async function installCommands(ctx, config) {
  const commands = typeof ctx.get === 'function' ? ctx.get('commands') : undefined
  if (!commands || typeof commands.register !== 'function') return

  const workspaceOf = (agent) => {
    const cwd = agent?.session?.header?.cwd
    return resolve(typeof cwd === 'string' && cwd.trim() !== '' ? cwd : process.cwd())
  }

  const catalogOf = (agent) => resolveCatalog({ catalog: configPath(config.catalogDir, workspaceOf(agent)) })

  const entriesOf = (agent) => {
    const info = catalogOf(agent)
    if (!info.initialized) return []
    try {
      return parseIndex(readFileSync(info.indexPath, 'utf8'))
    } catch {
      return []
    }
  }

  const listDocs = (agent) => {
    const info = catalogOf(agent)
    return entriesOf(agent).map((entry) => {
      const abs = resolveRowPath(info.root, entry.path)
      const missing = abs === null || !existsSync(abs) ? '（文件缺失）' : ''
      const workspace = entry.workspace === '' ? '' : ` · ${entry.workspace}`
      return `${entryLabel(entry)} — ${entry.status} · ${entry.updated}${workspace} — ${entry.path}${missing}`
    })
  }

  const driftHint = (entries, absPath, root) => {
    const entry = entries.find((item) => samePath(resolveRowPath(root, item.path), absPath))
    const stamp = Date.parse(String(entry?.updated ?? ''))
    if (!Number.isFinite(stamp)) return ''
    const hours = (Date.now() - stamp) / 3600000
    if (hours < 12) return ''
    const age = hours >= 48 ? `${Math.round(hours / 24)} 天` : `${Math.round(hours)} 小时`
    return `\n- 这份交接写于 ${age}前，接手前先做一次漂移检查：核对「关键文件」是否还在、文档写完后有没有被改动`
  }

  const handler = async (invocation) => {
    try {
      const parsed = parseBatonCommand(invocation?.rawInput)
      if (parsed.action === 'help') {
        return {
          kind: 'success',
          text: [
            COMMAND_USAGE,
            '- 空参数或 now [名称]：编写交接',
            '- pick [路径或名称]：接手；未给时先查询索引，多份将列出候选',
            '- 名称：/baton 钩锁 给交接起个短名（≤ 24 字），列表里排第一',
            '- scan [目录]：扫描未登记的交接文档（默认扫当前目录与已登记文档所在目录）',
            '- find [术语]：按名称/标题/id/路径筛选',
            '- show <术语>：看一条的详情与七节摘要',
            '- 改名/删索引：baton set / baton rm（CLI，会先校验；或直接跟我说，我确认后做）',
            '- doctor：体检目录、索引、路由与 AGENTS.md 规则块',
            '- snippet：打印要贴进 AGENTS.md 的规则块',
            '- status：查看上下文用量与索引概况',
            '- list：按状态分组列出已有交接（组内按时间倒序）',
          ].join('\n'),
        }
      }
      if (parsed.action === 'status') {
        const state = pressureStateFor(invocation?.agent?.session ?? invocation?.agent)
        const pct = state.window > 0 ? Math.round((state.tokens / state.window) * 1000) / 10 : Number.NaN
        const ratio = Number.isFinite(pct) ? pct / 100 : 0
        const tier = ratio >= config.handoffRatio ? 'handoff' : ratio >= config.warnRatio ? 'warn' : 'ok'
        const lines = [statusText({ tier, pct, tokens: state.tokens, window: state.window })]
        const info = catalogOf(invocation?.agent)
        if (!info.initialized) {
          lines.push(`还没有交接目录：先运行 baton init 选择位置（默认 ${join(bootstrapDir(), 'INDEX.md')}）`)
          return { kind: 'success', text: lines.join('\n') }
        }
        try {
          const entries = entriesOf(invocation?.agent)
          const report = inspectIndex(entries, {
            staleDays: config.staleDays,
            closedDays: config.closedDays,
            maxClosed: config.maxClosed,
          })
          lines.push(`目录：${info.root}`)
          lines.push(`索引：${report.summary}`)
          const missing = entries.filter((entry) => {
            const abs = resolveRowPath(info.root, entry.path)
            return abs === null || !existsSync(abs)
          })
          if (missing.length > 0) {
            lines.push(`· ${missing.length} 条索引指向的文件不存在：${missing.slice(0, 3).map((e) => e.path).join('、')}（报告用户，不要自己找替代）`)
          }
          for (const hint of report.hints) lines.push(`· ${hint}`)
        } catch {
          // 索引读不动就只报压力，不影响指令
        }
        return { kind: 'success', text: lines.join('\n') }
      }
      if (parsed.action === 'list') {
        const info = catalogOf(invocation?.agent)
        if (!info.initialized) {
          return { kind: 'error', text: `还没有交接目录（找不到 ${join(bootstrapDir(), 'INDEX.md')}）。先运行 baton init 选择位置。` }
        }
        return { kind: 'success', text: formatEntryList(entriesOf(invocation?.agent), { root: info.root }) }
      }
      if (parsed.action === 'snippet') {
        const info = catalogOf(invocation?.agent)
        const target = info.initialized ? info.indexPath : join(bootstrapDir(), 'INDEX.md')
        return { kind: 'success', text: `把下面这段贴进 AGENTS.md（用户级），别的会话才找得到这里：\n\n${agentsSnippet(target)}` }
      }
      if (parsed.action === 'doctor') {
        const info = catalogOf(invocation?.agent)
        const report = diagnoseCatalog(info, { staleDays: config.staleDays })
        const lines = report.checks.map((check) => `${check.level === 'ok' ? '✓' : check.level === 'warn' ? '!' : '✗'} ${check.message}`)
        return { kind: report.ok ? 'success' : 'error', text: lines.join('\n') }
      }
      if (parsed.action === 'find' || parsed.action === 'show') {
        const info = catalogOf(invocation?.agent)
        if (!info.initialized) {
          return { kind: 'error', text: `还没有交接目录（找不到 ${join(bootstrapDir(), 'INDEX.md')}）。先运行 baton init 选择位置。` }
        }
        const term = String(parsed.term ?? '').trim()
        const selected = selectEntries(entriesOf(invocation?.agent), info.root, { term })
        if (selected.matches.length === 0) {
          return { kind: 'error', text: `没有匹配的交接：${term || '（无术语）'}` }
        }
        if (parsed.action === 'find') {
          return { kind: 'success', text: formatEntryList(selected.matches.map((item) => item.entry), { root: info.root }) }
        }
        if (selected.matches.length > 1) {
          const lines = selected.matches.map((item, index) => `  ${index + 1}. ${entryLabel(item.entry)} — ${item.entry.status} · ${item.entry.updated} — ${item.resolvedPath ?? item.entry.path}`)
          return { kind: 'error', text: `命中 ${selected.matches.length} 条，用更精确的术语（支持 id 前缀）：\n${lines.join('\n')}` }
        }
        const match = selected.matches[0]
        const abs = match.resolvedPath ?? match.entry.path
        if (abs === null || !existsSync(abs)) return { kind: 'error', text: `文件缺失：${abs}` }
        const lines = []
        if (match.entry.name !== '') lines.push(`名称：${match.entry.name}`)
        lines.push(`标题：${match.entry.title}`)
        lines.push(`状态：${match.entry.status} · ${match.entry.updated}`)
        if (match.entry.workspace !== '') lines.push(`工作区：${match.entry.workspace}`)
        lines.push(`id：${entryId(match.entry)}`)
        lines.push(`文件：${abs}`)
        lines.push(`接棒码：${makeCodes(abs).short}`)
        try {
          lines.push(`七节：${sectionDigest(readFileSync(abs, 'utf8'))}`)
        } catch {
          // 读不动就只报文件
        }
        return { kind: 'success', text: lines.join('\n') }
      }
      if (parsed.action === 'destructive') {
        return {
          kind: 'error',
          text: [
            `「${parsed.verb}」会改索引或文件，斜杠指令里我不直接执行，免得一句话删错东西。`,
            '你可以用 CLI（会先校验再动手）：',
            '- 删索引：baton rm <术语>；归档：baton rm <术语> --doc archive；删文件：baton rm <术语> --doc delete --yes',
            '- 改名改标题：baton set <术语> --name 新名字 --title 新标题',
            '- 改状态：baton close <术语> / baton reopen <术语>',
            '或者直接跟我说「把 xxx 删掉」，我确认后再做。',
          ].join('\n'),
        }
      }
      if (parsed.action === 'scan') {
        const info = catalogOf(invocation?.agent)
        if (!info.initialized) {
          return { kind: 'error', text: `还没有交接目录（找不到 ${join(bootstrapDir(), 'INDEX.md')}）。先运行 baton init 选择位置。` }
        }
        const roots = [workspaceOf(invocation?.agent)]
        for (const extra of String(parsed.roots ?? '').split(/[;；]/u)) {
          if (extra.trim() !== '') roots.push(extra.trim())
        }
        for (const entry of entriesOf(invocation?.agent)) {
          const abs = resolveRowPath(info.root, entry.path)
          if (abs !== null && existsSync(abs)) roots.push(dirname(abs))
        }
        const found = scanHandoffs(roots, {})
        const registered = registeredPaths(info)
        const unregistered = found.filter((doc) => !registered.has(normalizeKey(doc.path)))
        if (unregistered.length === 0) {
          return { kind: 'success', text: `扫描 ${roots.length} 个根目录，找到 ${found.length} 份交接文档，都已登记。` }
        }
        const lines = unregistered.map((doc) => `  ${doc.path}${doc.name === '' ? '' : ` — #${doc.name}`} — ${doc.title}`)
        return {
          kind: 'success',
          text: [
            `扫描 ${roots.length} 个根目录，找到 ${found.length} 份交接文档，其中 ${unregistered.length} 份没登记：`,
            ...lines,
            '要登记：baton scan --adopt（CLI），或 baton adopt <文件>。',
          ].join('\n'),
        }
      }
      if (parsed.action === 'pick') {
        const info = catalogOf(invocation?.agent)
        if (!info.initialized) {
          return {
            kind: 'error',
            text: `还没有交接目录（找不到 ${join(bootstrapDir(), 'INDEX.md')}）。先运行 baton init 选择位置，或直接给我一个带路径的接棒口令。`,
          }
        }
        const entries = entriesOf(invocation?.agent)
        const targetPath = (entry) => resolveRowPath(info.root, entry.path)
        if (typeof parsed.path === 'string' && parsed.path !== '') {
          const abs = resolveRowPath(info.root, parsed.path) ?? resolve(parsed.path)
          if (!existsSync(abs)) {
            // 路径不存在时按「名称」再找一次：/baton pick 钩锁
            const wanted = parsed.path.trim().toLowerCase()
            const byName = entries.filter((entry) => entry.name !== '' && entry.name.toLowerCase() === wanted)
            if (byName.length === 1) {
              const target = byName[0]
              const targetAbs = resolveRowPath(info.root, target.path)
              if (targetAbs !== null && existsSync(targetAbs)) {
                const text = pickPrompt(targetAbs, ENTRY_MARKER) + driftHint(entries, targetAbs, info.root)
                const failure = enqueueCommand(invocation?.agent, text)
                if (failure !== null) return queueFailureText(failure, text)
                return { kind: 'success', text: `已排入队列：接手「${target.name}」（${targetAbs}）。` }
              }
            }
            if (byName.length > 1) {
              const lines = byName.map((entry, index) => `  ${index + 1}. ${entryLabel(entry)} — ${entry.status} · ${entry.updated} — ${resolveRowPath(info.root, entry.path)}`)
              return { kind: 'error', text: `名称「${parsed.path.trim()}」命中 ${byName.length} 份，无法代为选择：\n${lines.join('\n')}` }
            }
            return { kind: 'error', text: `未找到 ${parsed.path}（也没有这个名称）。已有交接：\n${listText(listDocs(invocation?.agent))}` }
          }
          const text = pickPrompt(abs, ENTRY_MARKER) + driftHint(entries, abs, info.root)
          const failure = enqueueCommand(invocation?.agent, text)
          if (failure !== null) return queueFailureText(failure, text)
          return { kind: 'success', text: `已排入队列：接手 ${abs}。` }
        }
        const resolved = resolveIndex(entries)
        if (resolved.kind === 'unique') {
          const { target } = resolved
          const abs = targetPath(target)
          if (abs === null || !existsSync(abs)) {
            return {
              kind: 'error',
              text: `唯一的在用交接指向的文件不存在：${target.path}\n按规矩这一条要报告给你，不自己找替代。运行 baton doctor 看全貌。`,
            }
          }
          const text = pickPrompt(abs, ENTRY_MARKER) + driftHint(entries, abs, info.root)
          const failure = enqueueCommand(invocation?.agent, text)
          if (failure !== null) return queueFailureText(failure, text)
          return { kind: 'success', text: `已排入队列：接手 ${abs}（${target.title} · ${target.status}）。` }
        }
        if (resolved.kind === 'ambiguous') {
          const lines = resolved.candidates
            .map((entry, index) => `  ${index + 1}. ${entryLabel(entry)} — ${entry.status} · ${entry.updated} — ${targetPath(entry) ?? entry.path}`)
          return {
            kind: 'error',
            text: `存在 ${resolved.candidates.length} 份进行中的交接，请先选定一份后执行 /baton pick <名称>：\n${lines.join('\n')}`,
          }
        }
        return { kind: 'error', text: `当前没有进行中的交接。已有交接：\n${listText(listDocs(invocation?.agent))}` }
      }
      const text = writePrompt(parsed.name)
      const failure = enqueueCommand(invocation?.agent, text)
      if (failure !== null) return queueFailureText(failure, text)
      return {
        kind: 'success',
        text: '已排入队列：下一轮开始编写交接，落盘前会先与你确认。',
      }
    } catch (error) {
      return { kind: 'error', text: `baton 指令执行失败：${error instanceof Error ? error.message : String(error)}` }
    }
  }

  const dispose = commands.register({
    definitionId: 'dsh-handoff-baton',
    name: COMMAND_NAME,
    description: '交接棒：编写交接文档，或接手已有交接',
    input: { hint: 'now | pick [路径或名称] | status | list' },
    handler,
  })
  if (typeof ctx.effect === 'function') ctx.effect(() => dispose)
}

function createTools(config) {
  const tools = []

  tools.push(
    defineTool({
      name: 'baton_check',
      description:
        '按当前上下文的 token 用量判定压力档位（ok / warn / handoff）。已知用量时优先调用，再决定继续、收尾或交接。',
      parameters: {
        tokens: { type: 'number', required: true, description: '当前请求体的 token 数（DSH 可通过 context_pressure 的 pressureTokens 获取）' },
        window: { type: 'number', description: `上下文窗口上限；默认 ${DEFAULT_WINDOW}` },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            tokens: { type: 'number', required: true },
            window: { type: 'number', required: true },
            pct: { type: 'number', required: true },
            tier: { type: 'string', required: true },
            advice: { type: 'string', required: true },
          },
        },
        render: (_args, value) => renderJson(value),
      },
      isConcurrencySafe: () => true,
      async execute(args) {
        const tokens = Number(args.tokens)
        const window = Number(args.window) > 0 ? Number(args.window) : DEFAULT_WINDOW
        if (!Number.isFinite(tokens) || tokens <= 0) throw new Error('tokens 必须为正数')
        const ratio = tokens / window
        const tier = ratio >= HANDOFF_RATIO ? 'handoff' : ratio >= WARN_RATIO ? 'warn' : 'ok'
        const advice =
          tier === 'handoff'
            ? '已达交接阈值：建议编写交接文档并开启新会话'
            : tier === 'warn'
              ? '已过半：建议收尾，并完善「下一步」'
              : '正常：可继续'
        return { tokens, window, pct: Math.round(ratio * 1000) / 10, tier, advice }
      },
    }),
  )

  tools.push(
    defineTool({
      name: 'baton_handoff',
      description:
        '按 baton:v1 协议编写交接文档（七个章节），归档至索引，并返回带 ⟦baton⟧ 标记的接棒口令（裸标记 / 短码 / 长码）。应在用户确认交接后调用。',
      parameters: {
        title: { type: 'string', required: true, description: '交接标题，用于文件名与文档标题' },
        name: { type: 'string', description: '交接名称（用户自定义副标题，≤24 字，可留空）；列表里显示在标题前面，/baton pick 可按名称指定' },
        goal: { type: 'string', description: '目标，一句话' },
        status: { type: 'array', items: { type: 'string' }, description: '现状，每行一条' },
        files: { type: 'array', items: { type: 'string' }, description: '关键文件：路径 — 作用 — 当前状态' },
        blockers: { type: 'array', items: { type: 'string' }, description: '阻塞项与风险' },
        next: { type: 'array', items: { type: 'string' }, description: '后续步骤，按顺序，3–5 条' },
        constraints: { type: 'array', items: { type: 'string' }, description: '约束与硬性规则' },
        evidence: { type: 'array', items: { type: 'string' }, description: '证据：执行的命令、测试结果' },
        dir: { type: 'string', description: '文档存放目录；默认与全局索引同目录（填项目里的相对路径即可分散放置）' },
        catalog: { type: 'string', description: '交接目录（索引位置）；默认自动查找 $DSH_HOME/baton' },
        archive: { type: 'boolean', description: '是否写入索引；默认 true' },
        dryRun: { type: 'boolean', description: '仅生成预览，不写盘；供用户确认后再落盘' },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            file: { type: 'string' },
            dir: { type: 'string' },
            catalog: { type: 'string' },
            indexPath: { type: 'string' },
            short: { type: 'string' },
            bare: { type: 'string' },
            long: { type: 'string' },
            hints: { type: 'array', items: { type: 'string' } },
            warnings: { type: 'array', items: { type: 'string' } },
            dryRun: { type: 'boolean' },
            preview: { type: 'string', required: true },
          },
        },
        render: (_args, value) => renderJson(value),
      },
      isConcurrencySafe: () => false,
      async execute(args, exec) {
        const workspace = sessionWorkspace(exec)
        const info = resolveCatalog({ catalog: configPath(args.catalog ?? config.catalogDir, workspace) })
        if (!info.initialized) {
          throw new Error(`还没有交接目录：先运行 baton init 选择位置（默认 ${join(bootstrapDir(), 'INDEX.md')}），或设置 BATON_ROOT`)
        }
        const dir = configPath(args.dir, workspace) ?? docsDirFor(config, workspace, info.root)
        const document = {
          title: args.title,
          name: args.name ?? '',
          goal: args.goal ?? '',
          status: args.status ?? [],
          files: args.files ?? [],
          blockers: args.blockers ?? [],
          next: args.next ?? [],
          constraints: args.constraints ?? [],
          evidence: args.evidence ?? [],
          workspace,
          git: gitHead(workspace),
          model: process.env.DSH_MODEL ?? 'unknown',
          session: 'none',
        }
        const preview = renderDocument(document)
        const check = verifyDocument(preview)
        if (!check.ok) throw new Error(`交接文档未通过校验：${check.problems.join('; ')}`)
        if (args.dryRun === true) {
          return { preview, dryRun: true, warnings: check.warnings }
        }
        const result = await writeHandoff(document, {
          dir,
          catalog: info.root,
          archive: args.archive !== false,
          workspace,
          cwd: workspace,
        })
        let hints = []
        try {
          const report = inspectIndex(parseIndex(readFileSync(info.indexPath, 'utf8')), {
            staleDays: config.staleDays,
            closedDays: config.closedDays,
            maxClosed: config.maxClosed,
          })
          hints = report.hints
        } catch {
          // 体检失败不影响交接本身
        }
        return {
          file: result.file,
          dir: result.dir,
          catalog: result.catalog,
          indexPath: result.indexPath ?? undefined,
          short: result.short,
          bare: result.bare,
          long: result.long,
          preview,
          warnings: check.warnings,
          hints,
        }
      },
    }),
  )

  return tools
}

export async function apply(ctx, config) {
  if (config.registerSkill) {
    if (!existsSync(SKILL_PATH)) throw new Error(`缺少技能文件：${SKILL_PATH}`)
    const definition = readSkillDefinition(SKILL_PATH)
    ctx.skills.register({
      ...definition,
      source: 'bundled',
      provider: 'dsh-handoff-baton',
      resourceBase: { kind: 'directory', path: SKILL_ROOT },
    })
  }
  if (config.registerTools) {
    for (const tool of createTools(config)) ctx.tools.register(tool)
  }
  if (config.nudge) await installNudge(ctx, config)
  if (config.registerCommand) await installCommands(ctx, config)
}

export const internals = { readSkillDefinition, createTools, installNudge, installCommands }
