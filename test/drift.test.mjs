/**
 * 漂移检查的判定与话术：解析、年龄门槛、结论汇总。
 */
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_STALE_HOURS,
  ageHours,
  parseKeyFiles,
  shouldCheck,
  summarizeDrift,
} from '../lib/drift.js'

const DOC = [
  '# 交接棒 · 音频管线',
  '',
  '## 1. 目标 / Goal',
  '',
  '把音频接进战斗场景',
  '',
  '## 2. 现状 / Status',
  '',
  '- 一半',
  '',
  '## 3. 关键文件 / Key files',
  '',
  '- `scripts/audio/audio_bus.gd` — 总线 — 可用',
  '- scripts/battle/battle_scene.gd - 挂载点 - 待接',
  '- 1. docs/AI交接.md',
  '- documents 说明（无路径分隔）',
  '- （无）',
  '',
  '## 4. 卡点与风险 / Blockers',
  '',
  '- 无',
].join('\n')

test('从关键文件章节取出路径，容忍反引号与不同分隔符', () => {
  assert.deepEqual(parseKeyFiles(DOC), [
    'scripts/audio/audio_bus.gd',
    'scripts/battle/battle_scene.gd',
    'docs/AI交接.md',
    'documents 说明（无路径分隔）',
  ])
})

test('没有关键文件章节时返回空数组', () => {
  assert.deepEqual(parseKeyFiles('# 交接棒 · x\n\n## 1. 目标 / Goal\n\n做点事'), [])
})

test('年龄换算与 12 小时门槛', () => {
  const now = Date.parse('2026-11-29T12:00:00+08:00')
  const created = '2026-11-29T02:00:00+08:00'
  assert.equal(ageHours(created, now), 10)
  assert.equal(shouldCheck(10), false)
  assert.equal(shouldCheck(12), true)
  assert.equal(shouldCheck(null), true)
  assert.equal(shouldCheck(1, 0), false, '阈值非法时回落默认 12 小时')
  assert.equal(DEFAULT_STALE_HOURS, 12)
})

test('新的文档跳过检查，--force 才查', () => {
  const skipped = summarizeDrift({ doc: 'a.md', ageHours: 2, files: [] })
  assert.equal(skipped.level, 'skipped')
  assert.match(skipped.summary, /跳过漂移检查/u)

  const forced = summarizeDrift({ doc: 'a.md', ageHours: 2, files: [], force: true })
  assert.notEqual(forced.level, 'skipped')
})

test('文件缺失或改动都算漂移，并给出证据', () => {
  const report = summarizeDrift({
    doc: 'a.md',
    ageHours: 72,
    files: [
      { path: 'a.gd', exists: true, changed: true },
      { path: 'b.gd', exists: false, changed: false },
      { path: 'c.gd', exists: true, changed: false },
    ],
    git: { from: 'abc1234', to: 'def5678', ahead: 14 },
  })
  assert.equal(report.level, 'drift')
  assert.equal(report.missing.length, 1)
  assert.equal(report.changed.length, 1)
  assert.match(report.details[0], /3 个/u)
  assert.match(report.details[0], /b\.gd/u)
  assert.match(report.details[1], /14 个提交/u)
  assert.match(report.advice, /复核/u)
})

test('一切没变就是 clean，且 git 未动只说一句', () => {
  const report = summarizeDrift({
    doc: 'a.md',
    ageHours: 30,
    files: [{ path: 'a.gd', exists: true, changed: false }],
    git: { from: 'abc1234', to: 'abc1234', ahead: 0 },
  })
  assert.equal(report.level, 'clean')
  assert.match(report.details[1], /没有新提交/u)
  assert.match(report.advice, /可以按文档继续/u)
})

test('不是 git 仓库时如实说明，不硬凑结论', () => {
  const report = summarizeDrift({ doc: 'a.md', ageHours: 30, files: [{ path: 'a.gd', exists: true }], git: null })
  assert.match(report.details[1], /不是 git 仓库/u)
  assert.equal(report.level, 'clean')
})
