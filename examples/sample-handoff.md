<!-- baton:v1
id: 20261129-0056-示例-音频管线接线
created: 2026-11-29T00:56:09+08:00
workspace: demo
git: none
model: unknown
session: none
-->

# 交接棒 · 示例 · 音频管线接线

## 1. 目标 / Goal

把撞色龙的音效总线接进战斗场景，并确认移动端混音不掉帧

## 2. 现状 / Status

- AudioBus 单例已完成，48 个 SFX 已按通道分组
- 编辑器内播放正常，移动端偶发 3 帧卡顿
- 未做真机长时压力测试

## 3. 关键文件 / Key files

- scripts/audio/audio_bus.gd — 总线与通道池 — 可用，未做对象池回收
- scripts/battle/battle_scene.gd — 战斗场景挂载点 — 已接 1 个通道，其余待接
- docs/AI交接.md — 项目交接约定 — 已按本格式追加

## 4. 卡点与风险 / Blockers

- 真机只有一台安卓测试机，iOS 未验证
- 卡顿原因未定位，怀疑是首次加载解码

## 5. 下一步 / Next

- 在 audio_bus.gd 加对象池，复用 AudioStreamPlayer 避免频繁实例化
- 把剩下 7 个通道按优先级接进 battle_scene.gd
- 用安卓真机跑 10 分钟循环，抓帧率曲线
- 结论写进 docs/AI交接.md 最后一条

## 6. 约束 / Constraints

- Godot 4.x + GDScript，tab 缩进
- 文件路径一律正斜杠，中文命名优先
- 不许动 FileManager.gd 的存档格式

## 7. 证据 / Evidence

- 编辑器内 200 次并发播放无丢帧
- 安卓真机 30 秒采样最低 41fps，出现在首个音效播放时
