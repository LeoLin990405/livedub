---
name: livedub-study
description: >-
  Guide the user through active bilingual course study using LiveDub MCP tools:
  importing lectures (including live sessions), searching across the study
  library, opening the study pane, fetching focused bilingual context, running
  Feynman explanations, managing flashcards and glossary terms, reading course
  summary/notes/flashcards resources, exporting Markdown/Obsidian notes, and
  routing to specialized code-along, recall-review, or live-companion workflows.
---

# LiveDub 学习工作流（Study Skill）

当用户希望看懂外语课程、精读字幕片段、做笔记、管理术语、创建或复习闪卡、导出知识库时，按以下渐进式流程调用 `livedub` MCP 工具与资源。

## 1. 可用工具与资源速查（Model-Visible）

仅在需要时按需加载局部窗口，避免一次性把整门课字幕塞进上下文：

| 工具 | 何时调用 | 关键参数 |
|---|---|---|
| `open_study_pane` | 打开/刷新侧边研习面板或课程库 | `{ courseId?, tMs?, tab?: "cues"\|"notes"\|"causal"\|"cards"\|"glossary"\|"live" }`（无参 `{}` 打开最近课程或课程库） |
| `import_course` | 用户给出课程网页 URL、`.srt`/`.vtt`/`.jsonl` 路径、粘贴文稿或要求保存当前直播 | `{ source, title?, format?: "auto"\|"url"\|"srt"\|"vtt"\|"jsonl"\|"text"\|"live", content?, lastSec?, langFrom?, langTo? }` |
| `search_study_library` | 跨课程或单课检索字幕、笔记、因果链、术语表与闪卡关键词 | `{ query, scope?: "all"\|"cues"\|"notes"\|"causal"\|"glossary"\|"cards", courseId?, limit?: 20 }` |
| `get_lecture_context` | 用户询问某段概念、需要原文对照或附带时间点 | `{ courseId, tMs?, windowSec?: 30, cueId? }` |
| `manage_causal_graph` | 扫描规则因果候选、校验并写入课程内部因果边、生成因果闪卡或导出 Mermaid | `{ action: "list"\|"candidates"\|"upsert"\|"delete"\|"to_flashcard"\|"export_mermaid", courseId, chapterId?, link?, links?, linkId?, strict? }` |
| `manage_study_notes` | 总结落盘、检索旧笔记、导出 Markdown 或同步到 Obsidian | `{ action: "list"\|"search"\|"create"\|"update"\|"delete"\|"export_markdown"\|"export_obsidian", courseId?, noteId?, query?, note? }` |
| `manage_glossary` | 统一双语专业术语译法（全局或课程级） | `{ action: "list"\|"upsert"\|"remove", courseId?, terms?, removeSrc? }` |
| `manage_flashcards` | 查看待复习闪卡、新建/更新闪卡或提交复习评分 | `{ action: "list"\|"due"\|"upsert"\|"review"\|"delete", courseId?, card?, cardId?, rating?: "again"\|"good"\|"easy", limit? }` |
| `get_live_status` | 用户询问当前直播同传状态或刚听到的实时内容 | `{ lastSec?: 60 }` |

### 只读 MCP 资源（Resources）

- `livedub://course/{courseId}/summary`：获取课程元信息、章节时间轴与笔记/闪卡统计（Markdown）。
- `livedub://course/{courseId}/notes`：读取该课程已保存的全部笔记汇总（Markdown）。
- `livedub://course/{courseId}/flashcards`：读取该课程已保存的闪卡组与 Leitner 盒分布统计（Markdown）。
- `livedub://course/{courseId}/causal`：读取该课程的内部因果关系图谱（Mermaid 流程图 + 原文时间戳证据清单）。

> 注：所有模型工具响应均被严格限制在 `<= 64 KiB`。若返回 `truncated: true`，请缩小 `windowSec`、使用 `livedub://course/{courseId}/summary` 概览章节，或引导用户在侧边面板分页查看完整字幕。

## 2. 核心教学场景

### A. 导入课程与定位章节
1. 用户给出 URL / 本地字幕文件 / 会话 `.jsonl` / 纯文本时，调用 `import_course`。
2. 导入成功后，调用 `open_study_pane({ courseId, tab: "cues" })` 为用户展开双语学习工作区，并简述章节数量、总时长与任何 `warnings`。
3. 如需快速概览章节骨架，可读取 `livedub://course/{courseId}/summary`。

### B. 费曼精讲（Feynman Explanation）
1. 先用 `get_lecture_context({ courseId, tMs, windowSec: 45 })` 获取当前字幕窗口、所属章节、已有笔记和命中术语（不要猜讲者原话）。
2. 按费曼四步输出：
   - **核心直觉**：用大白话一句话讲清“为什么需要它”；
   - **生活/工程类比**：给出具体可感知的类比；
   - **原课对照与易错点**：结合上下文中的 `src` / `dst` 与命中术语解释关键推导或常见误解；
   - **一句话复述检验**：留一个小问题请用户用自己的话复述。
3. 若讲者使用了特定专业词，调用 `manage_glossary({ action: "upsert", courseId, terms: [...] })` 固化译法。

### C. 笔记沉淀、闪卡与知识库导出
1. 精讲或答疑结束后，可将结构化总结写入课程笔记：
   - `manage_study_notes({ action: "create", courseId, note: { tMs, title, body, quotes, tags, kind: "note" } })`
2. 对核心概念或高频易错点，可用 `manage_flashcards({ action: "upsert", courseId, card: { front, back, cueId, tMs } })` 沉淀为间隔重复闪卡，后续交给 `livedub-recall-review` 复习。
3. 需要回顾全课已记内容或跨课程查找旧知识点时，可调用 `search_study_library({ query, scope: "all" })` 检索字幕、笔记、术语与闪卡，或读取 `livedub://course/{courseId}/notes`、`livedub://course/{courseId}/flashcards` 与 `manage_study_notes({ action: "search", courseId, query })`。
4. 用户要求导出或同步知识库时：
   - 通用本地文件：`manage_study_notes({ action: "export_markdown", courseId })`
   - Obsidian Vault：`manage_study_notes({ action: "export_obsidian", courseId })`（若返回 `OBSIDIAN_NOT_CONFIGURED`，提示用户在面板设置中开启 Obsidian 并填写 vault 绝对路径，如 `~/Obsidian/Courses`）。

### D. 课程内部因果关系图谱与证据闭环
1. 当用户希望梳理「这门课的前因后果 / 知识点如何一步步推导出结论 / 跨章节铺垫」时：
   - 先调用 `manage_causal_graph({ action: "candidates", courseId })` 获取离线规则锚点（显式连接词、跨章术语演进与画面 OCR 关联），再结合 `get_lecture_context` 核实上下文；
   - 提取 `motivates` / `derives` / `explains` / `contrasts` / `prerequisite` / `visual_prompts_speech` 关系边后，调用 `manage_causal_graph({ action: "upsert", courseId, links, strict: true })` 落盘，确保每条边的 `cause.cueId`、`effect.cueId` 与原文 `quote` 子串真实可查；
   - 可随时调用 `manage_causal_graph({ action: "to_flashcard", courseId, linkId })` 将关键因果链转为理解问答闪卡，或调用 `export_mermaid` 输出图谱、打开 `open_study_pane({ courseId, tab: "causal" })` 展示。

## 3. 专项工作流分流（Sibling Skills）

遇到以下明确意图时，按对应专项技能执行：
- **把课堂概念变成可运行代码练习**：转入 `livedub-code-along`（3 步脚手架 + 验证测试 + 提示阶梯 + 笔记/闪卡沉淀）。
- **每日闪卡复习 / 课后 3 题检测**：转入 `livedub-recall-review`（`manage_flashcards` 到期复习 + 主动回忆 + 错题入库）。
- **正在看 YouTube / Bilibili / Zoom 直播同传**：转入 `livedub-live-companion`（`get_live_status` 实时字幕问答 + 术语锁定 + 离线回退）。
