/**
 * `/baton` 指令的语法与话术：纯函数，不依赖宿主。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  COMMAND_USAGE,
  listText,
  parseBatonCommand,
  pickPrompt,
  statusText,
  writePrompt,
} from '../lib/command.js'

test('空输入就是写交接', () => {
  assert.deepEqual(parseBatonCommand(''), { action: 'write' })
  assert.deepEqual(parseBatonCommand('   '), { action: 'write' })
})

test('now / 交接 都是写，带尾巴就当标题', () => {
  assert.deepEqual(parseBatonCommand('now'), { action: 'write' })
  assert.deepEqual(parseBatonCommand('交接 音频管线'), { action: 'write', title: '音频管线' })
  assert.deepEqual(parseBatonCommand('音频 管线'), { action: 'write', title: '音频 管线' })
})

test('pick 可带路径', () => {
  assert.deepEqual(parseBatonCommand('pick'), { action: 'pick' })
  assert.deepEqual(parseBatonCommand('接手 handoff/a.md'), { action: 'pick', path: 'handoff/a.md' })
})

test('status / list / help 各自独立', () => {
  assert.deepEqual(parseBatonCommand('status'), { action: 'status' })
  assert.deepEqual(parseBatonCommand('状态'), { action: 'status' })
  assert.deepEqual(parseBatonCommand('ls'), { action: 'list' })
  assert.deepEqual(parseBatonCommand('help'), { action: 'help' })
  assert.equal(COMMAND_USAGE.startsWith('/baton '), true)
})

test('写交接的提示词不带标记，接手带标记', () => {
  const write = writePrompt()
  assert.ok(!write.startsWith('⟦baton⟧'))
  assert.match(write, /baton-handoff/)
  assert.match(writePrompt('标题'), /标题为「标题」/)

  const pick = pickPrompt()
  assert.ok(pick.startsWith('⟦baton⟧'))
  assert.match(pick, /进行中的那一份/)
  assert.match(pick, /列出候选/)
  assert.match(pickPrompt('handoff/x.md'), /handoff\/x\.md/)
})

test('status 有读数与没读数两种回话', () => {
  assert.match(statusText(), /暂无用量数据/)
  const text = statusText({ tier: 'warn', pct: 63, tokens: 500000, window: 800000 })
  assert.match(text, /63%/)
  assert.match(text, /过半/)
})

test('list 空目录与多份都给话说', () => {
  assert.match(listText([]), /暂无交接文档/)
  const text = listText(['b.md', 'a.md'])
  assert.match(text, /共 2 份/)
  assert.match(text, /- b\.md/)
})
