/**
 * 本地消息工厂：形状、不可变性、与宿主的等价性。
 *
 * 防的是 0.5.0 的事故：`/baton` 排不进对话、压力提醒从不触发，
 * 根因是动态 import 宿主的 `createUserMessage` 拿不到。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createUserMessage } from '../lib/message.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

test('消息形状与宿主一致：role user + 随机 id + content/source', () => {
  const message = createUserMessage({
    content: [{ type: 'text', text: 'hi' }],
    source: { kind: 'baton-command', form: 'notice', summary: '/baton' },
  })
  assert.equal(message.role, 'user')
  assert.match(message.id, UUID)
  assert.deepEqual(message.content, [{ type: 'text', text: 'hi' }])
  assert.equal(message.source.kind, 'baton-command')
})

test('每条消息的 id 都不同', () => {
  const a = createUserMessage({ content: [] })
  const b = createUserMessage({ content: [] })
  assert.notEqual(a.id, b.id)
})

test('消息不可变：顶层与嵌套都被冻结', () => {
  const message = createUserMessage({ content: [{ type: 'text', text: 'x' }], source: { kind: 'k' } })
  assert.equal(Object.isFrozen(message), true)
  assert.equal(Object.isFrozen(message.content), true)
  assert.equal(Object.isFrozen(message.content[0]), true)
  assert.equal(Object.isFrozen(message.source), true)
  assert.throws(() => {
    message.role = 'assistant'
  }, TypeError)
})

test('深拷贝：造完再改入参不影响消息', () => {
  const content = [{ type: 'text', text: 'x' }]
  const source = { kind: 'k' }
  const message = createUserMessage({ content, source })
  content[0].text = 'y'
  source.kind = 'changed'
  assert.equal(message.content[0].text, 'x')
  assert.equal(message.source.kind, 'k')
})

test('插件不再动态 import 宿主模块', () => {
  const source = readFileSync(join(ROOT, 'index.js'), 'utf8')
  assert.ok(!source.includes("import('@deepseek-ai/dsh-llm')"), 'index.js 仍在动态 import 宿主模块')
  assert.ok(!source.includes('loadCreateUserMessage'), 'index.js 仍保留降级分支')
})
