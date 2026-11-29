/**
 * 指令排队：三条入口、两种失败，以及失败话术。
 *
 * 0.5.0 的事故就发生在这一层——单测以前完全没有覆盖。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import { enqueueCommand, queueFailureText } from '../lib/queue.js'

test('有 followup 时优先用它，消息是 user 角色', () => {
  const sent = []
  const agent = { followup: (message) => sent.push(message) }
  assert.equal(enqueueCommand(agent, 'hello'), null)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].role, 'user')
  assert.equal(sent[0].content[0].text, 'hello')
  assert.equal(sent[0].source.kind, 'baton-command')
})

test('没有 followup 时退到 send，并唤醒下一轮', () => {
  const calls = []
  const agent = { send: (...args) => calls.push(args) }
  assert.equal(enqueueCommand(agent, 'hello'), null)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1], 'next-turn')
  assert.equal(calls[0][2], true)
})

test('再退一步用 inbox.append', () => {
  const appended = []
  const agent = { inbox: { append: (target, message) => appended.push([target, message]) } }
  assert.equal(enqueueCommand(agent, 'hello'), null)
  assert.equal(appended[0][0], 'next-turn')
  assert.equal(appended[0][1].content[0].text, 'hello')
})

test('没有会话与没有入口是两种失败原因', () => {
  assert.equal(enqueueCommand(undefined, 'x'), 'no-agent')
  assert.equal(enqueueCommand(null, 'x'), 'no-agent')
  assert.equal(enqueueCommand({}, 'x'), 'no-transport')
})

test('失败话术区分两种原因，并且都把原文带上', () => {
  const noAgent = queueFailureText('no-agent', '⟦baton⟧ 读 a.md')
  const noTransport = queueFailureText('no-transport', '⟦baton⟧ 读 a.md')
  assert.equal(noAgent.kind, 'error')
  assert.match(noAgent.text, /第一条消息/u)
  assert.match(noTransport.text, /下一条消息/u)
  for (const result of [noAgent, noTransport]) {
    assert.ok(result.text.includes('⟦baton⟧ 读 a.md'), '话术里必须带原文，用户要复制它')
    assert.ok(!result.text.includes('宿主模块不可用'), '不要再出现笼统的旧话术')
  }
})
