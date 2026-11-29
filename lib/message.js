/**
 * 本地消息工厂：等价于宿主 `@deepseek-ai/dsh-llm` 的 `createUserMessage`。
 *
 * 为什么自己造：插件原来用 `import('@deepseek-ai/dsh-llm')` 去取宿主的工厂，
 * 在那个宿主里动态 import 没接上，`createUserMessage` 拿到 undefined，
 * `/baton` 的排队与压力提醒就一起静默失效（0.5.0 的实测事故）。
 * 消息的实质只有「role + 一个随机 id + 深冻结」，本地复刻既零依赖，
 * 也不会随宿主版本或加载方式变化。
 *
 * 形状与宿主一致：`{ ...input, role: 'user', id }`，先深拷贝再深冻结。
 */
import { randomUUID } from 'node:crypto'

/** 逐层冻结：宿主发布后的消息不可被下游改写，这里对齐同一语义。 */
function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value
  for (const key of Object.keys(value)) deepFreeze(value[key])
  return Object.freeze(value)
}

/**
 * 造一条不可变的 user 消息。
 * @param input - 消息内容与来源（content / source）。
 * @returns 带新 id、`role: 'user'`、已深冻结的消息。
 */
export function createUserMessage(input = {}) {
  return deepFreeze(structuredClone({ ...input, role: 'user', id: randomUUID() }))
}
