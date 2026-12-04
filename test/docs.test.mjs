/**
 * 文档与实现一致性测试。
 *
 * 防的是"文案说的路径在包里不存在"这类问题——它不影响单测，却会让跨模型使用者直接卡住。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { parseHeader, renderDocument, workspaceLabel } from '../lib/protocol.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(ROOT, file), 'utf8')
const DOCS = ['README.md', 'docs/README.zh-CN.md', 'skills/baton/SKILL.md', 'skills/baton/references/PROTOCOL.md']

test('SKILL.md frontmatter 可被宿主解析且描述含触发词', () => {
  const text = read('skills/baton/SKILL.md')
  const match = text.match(/^---\s*\r?\n([\s\S]*?)\r?\n---\s*\r?\n/u)
  assert.ok(match, 'SKILL.md 缺少 frontmatter')
  assert.match(match[1], /^name:\s*baton-handoff\s*$/mu)
  const description = (match[1].match(/^description:\s*(.+)$/mu) ?? [])[1] ?? ''
  for (const word of ['交接', 'handoff', '换会话', '上下文']) {
    assert.ok(description.includes(word), `描述缺少触发词：${word}`)
  }
})

test('文档里提到的 CLI 路径都真实存在', () => {
  const mustMention = ['README.md', 'docs/README.zh-CN.md', 'skills/baton/SKILL.md']
  for (const doc of DOCS) {
    const text = read(doc)
    const refs = [...text.matchAll(/node\s+<?[^\s`]*?(bin\/baton\.mjs)/gu)].map((m) => m[1])
    if (mustMention.includes(doc)) assert.ok(refs.length > 0, `${doc} 没有提到 CLI 路径`)
    for (const ref of refs) assert.ok(existsSync(join(ROOT, ref)), `${doc} 引用了不存在的路径：${ref}`)
  }
})

test('文档不再指导只拷技能目录就跑 CLI', () => {
  for (const doc of DOCS) {
    const text = read(doc)
    assert.ok(!/技能目录>\/(?:bin|lib)/u.test(text), `${doc} 仍把 bin/lib 描述在技能目录下`)
  }
})

test('README 与 SKILL 的文件名约定一致', () => {
  const skill = read('skills/baton/SKILL.md')
  assert.ok(!/HANDOFF-<YYYYMMDD/u.test(skill), 'SKILL.md 的文件名约定与 makeId 不一致')
  assert.match(skill, /<YYYYMMDD-HHmm>-<slug>\.md/u)
})

test('SKILL.md 保留三条降级路径（CLI / 手写 / 无写权限）', () => {
  const skill = read('skills/baton/SKILL.md')
  assert.match(skill, /没有 CLI 时/u)
  assert.match(skill, /PROTOCOL\.md/u)
  assert.match(skill, /贴进对话/u)
})

test('CLI 帮助列出的命令与实现一致', () => {
  const src = read('bin/baton.mjs')
  const block = src.match(/const commands = \{([\s\S]*?)\n\}/u)
  assert.ok(block, '找不到 commands 表')
  const implemented = [...block[1].matchAll(/^\s{2}(\w+):/gmu)].map((m) => m[1]).sort()
  const helpAt = src.indexOf('交接棒 baton CLI')
  assert.ok(helpAt > 0, '找不到帮助文本')
  const helpBlock = src.slice(helpAt, src.indexOf('return', helpAt))
  const documented = [...helpBlock.matchAll(/^\s*'?\s{2}baton (\w+)/gmu)].map((m) => m[1]).sort()
  assert.deepEqual(documented, implemented)
})

test('头部 workspace 不写绝对路径', () => {
  const samples = ['E:\\DSH\\projects\\demo', '/home/user/demo', 'demo', '']
  for (const workspace of samples) {
    const text = renderDocument({ title: 'x', workspace })
    const header = parseHeader(text)
    assert.ok(header.workspace, 'workspace 字段缺失')
    assert.ok(!/[A-Za-z]:[\\/]/u.test(header.workspace), `写入了绝对路径：${header.workspace}`)
    assert.ok(!header.workspace.startsWith('/'), `写入了绝对路径：${header.workspace}`)
  }
})

test('workspaceLabel 的三种形态', () => {
  assert.equal(workspaceLabel('demo'), 'demo')
  assert.equal(workspaceLabel('E:\\DSH\\projects\\demo', 'E:\\DSH'), 'projects/demo')
  assert.equal(workspaceLabel('E:\\DSH', 'E:\\DSH'), 'DSH')
  assert.equal(workspaceLabel(''), '.')
})

test('接棒口令在每份对外文档里都写清楚了', () => {
  const docs = [...DOCS, 'docs/DETAIL.md']
  for (const doc of docs) {
    const text = read(doc)
    assert.ok(text.includes('⟦baton⟧'), `${doc} 没有写接棒标记`)
  }
  assert.match(read('skills/baton/SKILL.md'), /没有标记[\s\S]{0,40}当不存在|没这个标记/u)
})

test('合并多份交接有明确规矩，且协议里写了触发条件', () => {
  const skill = read('skills/baton/SKILL.md')
  assert.match(skill, /## 合并多份交接/u)
  assert.match(skill, /待你确认/u)
  assert.match(skill, /原两份/u)
  const protocol = read('skills/baton/references/PROTOCOL.md')
  assert.match(protocol, /### 合并请求/u)
  assert.match(protocol, /parseEntryMarkers/u)
  assert.match(protocol, /mergeIntent/u)
})

test('裸标记歧义有「先问不猜」的规矩', () => {
  const skill = read('skills/baton/SKILL.md')
  assert.match(skill, /候选/u)
  assert.match(skill, /不许自己挑|不猜/u)
  const protocol = read('skills/baton/references/PROTOCOL.md')
  assert.match(protocol, /不得静默选择/u)
})

test('对外文档写清了 /baton 指令', () => {
  for (const doc of ['README.md', 'docs/README.zh-CN.md', 'skills/baton/SKILL.md', 'docs/DETAIL.md']) {
    assert.ok(read(doc).includes('/baton'), `${doc} 没有提 /baton 指令`)
  }
})

test('locale 元信息齐全且正文存在', () => {
  for (const file of ['locale/zh.json', 'locale/en.json']) {
    const meta = JSON.parse(read(file)).meta
    assert.ok(meta.title && meta.title.trim() !== '', `${file} 缺 title`)
    assert.ok(meta.description && meta.description.trim() !== '', `${file} 缺 description`)
    assert.ok(existsSync(join(ROOT, meta.detail)), `${file} 指向不存在的正文：${meta.detail}`)
  }
  for (const doc of ['docs/DETAIL.md', 'docs/DETAIL.en.md', 'README.md', 'docs/README.zh-CN.md']) {
    assert.ok(read(doc).includes('⟦baton⟧'), `${doc} 缺少接棒标记说明`)
  }
})

test('package.json 的 files 与版本都能对上', () => {
  const pkg = JSON.parse(read('package.json'))
  for (const entry of pkg.files) {
    assert.ok(existsSync(join(ROOT, entry)), `files 里有不存在的条目：${entry}`)
  }
  assert.ok(read('CHANGELOG.md').includes(`## ${pkg.version}`), 'CHANGELOG 没有当前版本小节')
})
