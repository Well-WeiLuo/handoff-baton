/**
 * 索引行里的路径语义：纯函数，不碰文件系统。
 *
 * 约定：
 *   - 裸文件名（没有分隔符、没有盘符）→ 与 INDEX.md 同目录；
 *   - 相对路径（含 / 或 \）→ 相对 INDEX.md 所在目录；
 *   - 绝对路径 → 原样使用（文档放在别的盘/别的项目里时用它）。
 *
 * 写入时尽量存相对路径；跨出目录树才存绝对路径。
 */
import { isAbsolute, relative, resolve } from 'node:path'

const WINDOWS_ABSOLUTE = /^[A-Za-z]:[\\/]/u

/** 跨平台判断绝对路径（Windows 盘符 + POSIX 根）。 */
export function isAbsolutePath(input) {
  const raw = String(input ?? '').trim()
  if (raw === '') return false
  return isAbsolute(raw) || WINDOWS_ABSOLUTE.test(raw) || raw.startsWith('\\\\')
}

/** 把索引里的路径解析成绝对路径；空值返回 null。 */
export function resolveRowPath(root, rawPath) {
  const raw = String(rawPath ?? '').trim()
  if (raw === '') return null
  if (isAbsolutePath(raw)) return resolve(raw)
  return resolve(root, raw)
}

/** 把文件绝对路径压成索引里该写的形态：在目录树内用相对路径，否则用绝对路径。 */
export function toIndexPath(root, absFile) {
  const abs = resolve(absFile)
  if (!root) return abs.replace(/\\/gu, '/')
  const rel = relative(resolve(root), abs)
  if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) return rel.replace(/\\/gu, '/')
  return abs.replace(/\\/gu, '/')
}

/** 比较两条路径是否指向同一文件（Windows 不分大小写）。 */
export function normalizeKey(input) {
  const abs = resolve(String(input ?? ''))
  const text = abs.replace(/\\/gu, '/')
  return process.platform === 'win32' ? text.toLowerCase() : text
}

/** 两个路径是否同一文件；任一侧为 null 时返回 false。 */
export function samePath(a, b) {
  if (!a || !b) return false
  return normalizeKey(a) === normalizeKey(b)
}

/** 路径是否落在目录树内（含目录本身）。 */
export function isInside(root, absFile) {
  const rel = relative(resolve(root), resolve(absFile))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** 展示用：Windows 反斜杠统一成正斜杠。 */
export function displayPath(file) {
  return String(file ?? '').replace(/\\/gu, '/')
}
