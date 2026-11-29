/**
 * `/baton` 指令的语法与话术：纯函数，方便单测。
 *
 * 指令本身不做重活：要么把一句话排进对话让模型按技能执行（now / pick），
 * 要么直接回答（status / list），不消耗模型调用。
 */
export const COMMAND_NAME = 'baton'
export const COMMAND_USAGE = '/baton [now [名称] | pick [路径或名称] | find [术语] | show <术语> | scan | doctor | status | list | snippet | help]'

const WRITE_WORDS = new Set(['now', 'write', 'go', '交接', '写', '写交接'])
const PICK_WORDS = new Set(['pick', 'take', '接', '接手', '继续'])
const STATUS_WORDS = new Set(['status', 'check', '状态', '压力'])
const LIST_WORDS = new Set(['list', 'ls', '列表', '索引'])
const HELP_WORDS = new Set(['help', '?', '帮助', '用法'])
const SCAN_WORDS = new Set(['scan', '扫描', '找'])
const DOCTOR_WORDS = new Set(['doctor', '体检', '自查'])
const SNIPPET_WORDS = new Set(['snippet', '规则块'])
const SHOW_WORDS = new Set(['show', '详情', '看'])
const FIND_WORDS = new Set(['find', '筛选', '查询'])
/** 会改索引或文件的动词：斜杠指令里不直接执行，只给用法。 */
const DESTRUCTIVE_WORDS = new Set(['rm', 'del', 'delete', '删', '删除', 'set', '改', '改名', 'close', '关闭', 'reopen', '重开', 'prune', '清理'])

/**
 * 解析 `/baton` 后的自由输入。
 * @param raw - 指令后的原始输入（不含 `/baton`）。
 * @returns 动作与可选参数；无法归类时按「以该文字为标题编写交接」处理。
 */
export function parseBatonCommand(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return { action: 'write' }
  const [head, ...rest] = text.split(/\s+/u)
  const word = head.toLowerCase()
  const tail = rest.join(' ').trim()
  if (WRITE_WORDS.has(word)) return tail === '' ? { action: 'write' } : { action: 'write', name: tail }
  if (PICK_WORDS.has(word)) return tail === '' ? { action: 'pick' } : { action: 'pick', path: tail }
  if (SHOW_WORDS.has(word)) return { action: 'show', term: tail }
  if (FIND_WORDS.has(word)) return { action: 'find', term: tail }
  if (DESTRUCTIVE_WORDS.has(word)) return { action: 'destructive', verb: word, rest: tail }
  if (SCAN_WORDS.has(word)) return { action: 'scan', roots: tail === '' ? undefined : tail }
  if (DOCTOR_WORDS.has(word)) return { action: 'doctor' }
  if (SNIPPET_WORDS.has(word)) return { action: 'snippet' }
  if (STATUS_WORDS.has(word)) return { action: 'status' }
  if (LIST_WORDS.has(word)) return { action: 'list' }
  if (HELP_WORDS.has(word)) return { action: 'help' }
  return { action: 'write', name: text }
}

/** 编写交接时排入对话的句子。name 是用户指定的名称（可空）。 */
export function writePrompt(name) {
  const named = typeof name === 'string' && name.trim() !== '' ? `名称「${name.trim()}」；` : ''
  return `交接：按 baton-handoff 技能编写七节交接文档，${named}标题可自拟（没想法就用名称）；落盘前请先确认路径与提纲。`
}

/** 接手时排入对话的句子，必须带标记，接收侧只认这个。 */
export function pickPrompt(path, marker = '⟦baton⟧') {
  const target = typeof path === 'string' && path.trim() !== ''
    ? path.trim()
    : '全局索引中唯一在用的那一份（多于一份时列出候选，不得自行选择）'
  return `${marker} 接手：读取 ${target}，并从「下一步」第 1 条继续；修改文件前请先确认。`
}

/** status 指令的回话。 */
export function statusText({ tier, pct, tokens, window } = {}) {
  if (!Number.isFinite(Number(pct))) return '暂无用量数据：首个请求返回后方可获知上下文占比。'
  const label = tier === 'handoff' ? '已达交接阈值' : tier === 'warn' ? '已过半，可开始收尾' : '状态正常'
  return `上下文已使用约 ${pct}%（${Number(tokens).toLocaleString()} / ${Number(window).toLocaleString()} token）· ${label}`
}

/** list 指令的回话。 */
export function listText(files) {
  if (!Array.isArray(files) || files.length === 0) return '暂无交接文档。可执行 /baton 编写第一份。'
  return [`共 ${files.length} 份交接（由新到旧）：`, ...files.map((name) => `- ${name}`)].join('\n')
}

