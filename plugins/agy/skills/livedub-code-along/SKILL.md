---
name: livedub-code-along
description: >-
  Turn LiveDub lecture context into a 3-step runnable workspace coding exercise:
  ground the contract in real lecture cues, scaffold a minimal TODO exercise plus
  a verification test without spoiling the answer, guide with a progressive hint
  ladder, and persist takeaways and flashcards via manage_study_notes and
  manage_flashcards.
---

# LiveDub 代码跟练工作流（Code-Along Skill）

当用户希望基于正在学习的课程片段动手写代码（例如实现课堂里的算法、数据结构、公式或 API 模式）时，执行以下三步式跟练闭环。

## 1. 校准课堂上下文（严禁凭空编造）

1. 调用 `get_lecture_context({ courseId, tMs, cueId, windowSec: 45 })` 获取真实双语字幕、所属章节与 `glossaryHits`。
2. 若需要核对整章上下文，可辅助读取 `livedub://course/{courseId}/summary` 或 `livedub://course/{courseId}/notes`。
3. 必要时调用 `open_study_pane({ courseId, tMs, tab: "cues" })` 保持侧边学习面板同步定位。

## 2. 三步式工作区代码练习

### Step 1：明确题目契约（Contract）
结合课程片段中的精确术语与推导，向用户列出：
- **核心目标**：练习要验证哪一个课堂概念；
- **输入 / 输出契约**：函数签名、数据类型、边界条件与复杂度要求；
- **课堂对照**：引用 1–2 句关键 `src` / `dst` 说明该实现与讲者讲解的对应关系。

### Step 2：最小可运行脚手架 + 验证测试（TODO Scaffold + Test）
- 在用户当前工作区（或无工作区时在对话代码块中）创建一个**最小可运行练习**：
  - 仅包含骨架函数与清晰的 `TODO` 注释，**禁止在首轮直接给出完整参考答案**；
  - 附带一个独立可执行的最小自测（例如 `node --test` / `assert` / `pytest` 小脚本），让用户写完即可运行验证。
- 若课程涉及关键专业词，可同步用 `manage_glossary({ action: "upsert", courseId, terms: [...] })` 保持注释与术语表一致。

### Step 3：渐进式提示阶梯与复盘（Hint Ladder）
按用户要求或提交的报错逐步解锁，不要一次剧透：
1. **Hint 1（思路直觉）**：点出核心不变量或状态转移思路；
2. **Hint 2（伪代码结构）**：给出关键循环/分支骨架，仍留出关键表达式；
3. **Hint 3（边界与参考对比）**：用户完成后（或明确要求查看答案时），对照课程原话解析常见边界坑与最优解法。

## 3. 练习后沉淀（笔记 + 闪卡）

用户完成或掌握关键卡点后，将成果写回 LiveDub：
1. 调用 `manage_study_notes({ action: "create", courseId, note: { tMs, title, body, tags: ["code-along"], kind: "note" } })` 记录核心实现要点与踩坑总结。
2. 调用 `manage_flashcards({ action: "upsert", courseId, card: { front, back, cueId, tMs } })` 将关键不变量、时间复杂度或易错 API 存为闪卡。
3. 提醒用户后续可通过 `livedub-recall-review` 复习刚生成的闪卡，或回到 `livedub-study` 继续精读下一节。
