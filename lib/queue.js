/**
 * 指令排队：把一句话塞进当前会话（followup 唤醒一轮）。
 *
 * 单独成模块是为了能单测——`/baton` 的 now / pick 只有这条路，
 * 0.5.0 就是它静默失效，而单测看不见。
 */
import { createUserMessage } from './message.js'

/** 指令消息的来源标记；source 是宿主可扩展的联合，允许插件自定义 kind。 */
export function commandSource() {
  return { kind: 'baton-command', form: 'notice', summary: '/baton' }
}

/**
 * 把一句话排进当前会话。
 * @param agent - 当前会话的 agent（新建对话页面里可能不存在）。
 * @param text - 要排入的消息正文。
 * @returns 成功为 null；失败为原因：`no-agent`（没有会话）或 `no-transport`（没有排队入口）。
 */
export function enqueueCommand(agent, text) {
  if (agent === undefined || agent === null) return 'no-agent'
  const message = createUserMessage({
    content: [{ type: 'text', text }],
    source: commandSource(),
  })
  if (typeof agent.followup === 'function') {
    agent.followup(message)
    return null
  }
  if (typeof agent.send === 'function') {
    agent.send(message, 'next-turn', true)
    return null
  }
  if (agent.inbox && typeof agent.inbox.append === 'function') {
    agent.inbox.append('next-turn', message)
    return null
  }
  return 'no-transport'
}

/** 排队失败时给用户的话：原因不同，下一步也不同。 */
export function queueFailureText(reason, text) {
  const why =
    reason === 'no-agent'
      ? '这条对话还没有可排队的会话（新建对话页面就是这种状态）。把下面这句作为第一条消息发送即可'
      : '当前宿主没有提供排队入口。把下面这句作为下一条消息发送即可'
  return { kind: 'error', text: `${why}：\n${text}` }
}
