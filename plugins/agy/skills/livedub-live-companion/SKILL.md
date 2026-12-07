---
name: livedub-live-companion
description: >-
  Real-time companion workflow while watching YouTube, Bilibili, or Zoom via
  the LiveDub Chrome extension or macOS app: probe get_live_status, answer
  questions on recent live transcripts, lock terminology with manage_glossary,
  capture quick notes with manage_study_notes, save live sessions into
  permanent courses with import_course (format: "live"), and guide offline fallback.
---

# LiveDub 直播同传伴学工作流（Live Companion Skill）

当用户正在通过 Chrome 扩展或 macOS 客户端观看 YouTube、Bilibili、Zoom 等外语直播/会议，并希望基于刚刚听到的实时字幕提问、锁定专业术语或随手记笔记时，按本流程执行。

## 1. 探测实时同传引擎

1. 调用 `get_live_status({ lastSec: 60 })`（若用户问“过去几分钟讲了什么”，可调大 `lastSec` 至 `180`–`600`）。
2. 如需在侧边栏同步展示实时观察窗，可调用 `open_study_pane({ tab: "live" })`。

## 2. 在线伴学模式（`engineOnline: true`）

### A. 实时字幕即时答疑
- 直接基于 `recentEvents` 中的最新 `segment`（原文）与 `translation`（译文）片段回答用户问题，不打断直播观看节奏。
- 明确标注引用片段的时间或最近句段；若音频识别有明显同音误识，结合上下文与当前术语表给出纠正后的完整语义。

### B. 实时锁定专业术语（Glossary Lock）
1. 先调用 `manage_glossary({ action: "list", courseId? })` 检查已有译法。
2. 当讲者反复提到新术语、缩写或专有名词时，调用 `manage_glossary({ action: "upsert", courseId?, terms: [{ src, dst, note }] })` 立即固化译法（全局或绑定到当前课程）。

### C. 快速笔记捕捉与直播转存为课程（Quick Note & Live-to-Course Capture）
- 用户说“记一下刚才那段”或确认关键结论后，若有对应 `courseId`，调用：
  `manage_study_notes({ action: "create", courseId, note: { tMs, title, body, tags: ["live"], kind: "quick" } })`。
- 用户说“把刚才这段直播保存成课程”或直播告一段落希望沉淀复盘时，直接调用：
  `import_course({ source: "live", format: "live", title?, lastSec?: 3600 })`
  服务端会从实时事件环配对 `segment` + 终稿 `translation`（及最近画面 OCR）并自动切分章节，保存为长期课程。
  - 若返回 `ENGINE_OFFLINE` 或 `PARSE_FAILED`（当前尚未积累已定稿的双语片段），按第 3 节引导离线导入；
  - 保存成功后，调用 `open_study_pane({ courseId, tab: "cues" })` 切换过去，即可结合 `livedub://course/{courseId}/summary`、`livedub://course/{courseId}/notes`、`livedub://course/{courseId}/flashcards` 开展精读与复习，也可在直播结束后补充导入完整 `.jsonl` 会话文件。

## 3. 离线回退指引（`engineOnline: false`）

当 `get_live_status` 返回 `engineOnline: false` 时，**不要报错中断**，向用户清晰说明：
1. 本地 LiveDub 实时引擎（默认 `http://127.0.0.1:8787`）当前未运行；若需开启实时同传，请在项目目录运行 `npm start`，并确认 Chrome 扩展或 macOS 端已连接。
2. **离线学习完全不受影响**：
   - 已有录播链接、`.srt` / `.vtt` 字幕或历史 `.jsonl` 会话，可立即调用 `import_course` 导入并切换到 `livedub-study` 精读；
   - 已有课程可继续使用 `livedub-code-along` 做代码练习，或使用 `livedub-recall-review` 通过 `manage_flashcards` 复习到期闪卡。
