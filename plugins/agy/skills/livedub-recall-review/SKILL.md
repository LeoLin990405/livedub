---
name: livedub-recall-review
description: >-
  Run daily or post-lecture spaced-repetition review with LiveDub: fetch due
  flashcards via manage_flashcards({ action: "due" }) or inspect deck status via
  livedub://course/{courseId}/flashcards, enforce active recall before revealing
  answers, submit Leitner ratings (again/good/easy), run a 3-question recall
  check, and log weak spots via manage_study_notes({ kind: "quiz" }).
---

# LiveDub 主动回忆与间隔复习工作流（Recall Review Skill）

当用户要求“复习闪卡”“检验今天学的内容”“做课后 3 题检测”或开展每日间隔复习时，按以下严格主动回忆流程执行。

## 1. 拉取到期闪卡（Due Queue）

1. 调用 `manage_flashcards({ action: "due", courseId?, limit: 20 })`：
   - **每日全局复习**：省略 `courseId`，跨所有课程汇总 `nextReviewAt <= now` 的到期卡片；
   - **单课课后复习**：传入指定 `courseId`。
2. 若当前没有到期卡片，告知用户下次复习时间，并可选列出该课卡片（`manage_flashcards({ action: "list", courseId })` 或读取 `livedub://course/{courseId}/flashcards` 查看整套卡组与 Leitner 盒分布），或直接进入第 3 步「3 道检测题」。
3. 若需要定位面板，可调用 `open_study_pane({ courseId, tab: "cards" })`。

## 2. 主动回忆循环（先回忆，再揭晓，后评分）

逐张（或每次 1–3 张）进行卡片复习，遵守**严禁提前剧透 `back`** 原则：
1. **只展示 `front`**：附上所属课程名与时间点提示（若有 `tMs`），请用户先用自己的话作答。
2. **核对与纠正**：用户作答后，再对比 `back` 给出反馈；若涉及原课细节争议，调用 `get_lecture_context({ courseId, tMs, windowSec: 30 })` 核对讲者原话或读取 `livedub://course/{courseId}/notes`。
3. **提交 Leitner 评分**：根据回忆质量调用 `manage_flashcards({ action: "review", courseId, cardId, rating })`：
   - `"again"`：完全没想起或核心概念混淆 -> 重置为 Box 1（10 分钟后再测）；
   - `"good"`：思考后准确答出 -> 升 1 级（1 天 / 3 天 / 7 天 / 21 天）；
   - `"easy"`：脱口而出且能举例拓展 -> 升 2 级。

## 3. 3 道检测题（3-Question Recall Check）

完成闪卡或用户直接要求课后测验时：
1. 先调用 `get_lecture_context({ courseId, tMs, windowSec: 60 })`（必要时结合 `livedub://course/{courseId}/summary`）确保题目 100% 紧扣课程真实内容。
2. 一次给出 **3 道检测题**：
   - 2 道概念辨析选择题；
   - 1 道简答/迁移应用题。
3. **先不出标准答案**，等用户作答后再逐题批改并指出知识盲区。

## 4. 错题与薄弱点落盘

1. 对本次复习或 3 题测验中的错题、卡壳点，调用 `manage_study_notes({ action: "create", courseId, note: { tMs, title, body, tags: ["recall-review", "weak-spot"], kind: "quiz" } })` 存为测验复盘笔记。
2. 对高频易忘点，调用 `manage_flashcards({ action: "upsert", courseId, card: { front, back, tMs } })` 补充新闪卡。
3. 若用户需要把卡组导入 Anki 客户端离线复习，调用 `manage_flashcards({ action: "export_anki_tsv", courseId })` 导出兼容 Anki 的 UTF-8 TSV 文件（含 `#separator:tab` / `#html:false` / `#columns:Front\tBack\tTags` 头指令与 `livedub <courseSlug> box-<box>` 标签），并返回 `path` 与 `uri`。
4. 若用户在错题中发现某概念需要用代码跑通加深理解，可建议转入 `livedub-code-along`。
