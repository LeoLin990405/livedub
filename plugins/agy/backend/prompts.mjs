import { RpcError, ToolError } from './mcp-stdio.mjs';
import { formatTimestamp } from './notes-export.mjs';
import { extractCausalCandidates } from './causal.mjs';
import { assertSafeId } from './store.mjs';

export const PROMPT_DEFINITIONS = Object.freeze([
  {
    name: 'feynman_explain',
    description: 'Explain a lecture segment using the Feynman technique with core intuition, pitfalls, and analogies.',
    arguments: [
      { name: 'courseId', description: 'Course ID to ground the explanation in.', required: true },
      { name: 'tMs', description: 'Timestamp in milliseconds (optional, defaults to 0).', required: false },
    ],
  },
  {
    name: 'code_along_exercise',
    description: 'Design a 3-step runnable coding exercise (contract, TODO scaffold + test, hint ladder) from lecture context.',
    arguments: [
      { name: 'courseId', description: 'Course ID to extract lecture concepts from.', required: true },
      { name: 'tMs', description: 'Timestamp in milliseconds (optional, defaults to 0).', required: false },
      { name: 'language', description: 'Preferred programming language (optional, e.g. python, javascript).', required: false },
    ],
  },
  {
    name: 'recall_quiz_3q',
    description: 'Generate 3 active-recall check questions from a lecture segment without revealing answers upfront.',
    arguments: [
      { name: 'courseId', description: 'Course ID to quiz against.', required: true },
      { name: 'tMs', description: 'Timestamp in milliseconds (optional, defaults to 0).', required: false },
    ],
  },
  {
    name: 'chapter_synthesis',
    description: 'Synthesize a course chapter into structured key takeaways, terminology, and follow-up review actions.',
    arguments: [
      { name: 'courseId', description: 'Course ID to synthesize.', required: true },
      { name: 'chapterId', description: 'Target chapter ID (optional, defaults to first chapter).', required: false },
    ],
  },
  {
    name: 'extract_causal_graph',
    description: 'Extract and verify internal causal chains (motivations, derivations, explanations, contrasts, cross-chapter prerequisites) grounded in cue quotes.',
    arguments: [
      { name: 'courseId', description: 'Course ID to analyze for internal causal links.', required: true },
      { name: 'chapterId', description: 'Optional chapter ID to focus extraction on (defaults to whole course).', required: false },
    ],
  },
]);

const PROMPT_MAP = new Map(PROMPT_DEFINITIONS.map((p) => [p.name, p]));

export function findChapterForMs(chapters, tMs) {
  if (!Array.isArray(chapters) || chapters.length === 0) return null;
  for (const ch of chapters) {
    if (ch.startMs <= tMs && tMs <= ch.endMs) return ch;
  }
  let preceding = null;
  for (const ch of chapters) {
    if (ch.startMs <= tMs) preceding = ch;
  }
  return preceding ?? chapters[0];
}

function parseOptionalTMs(raw) {
  if (raw === undefined || raw === null || raw === '') return 0;
  const num = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(num) || num < 0) {
    throw new RpcError(-32602, `Invalid tMs: ${String(raw)} (expected non-negative integer)`);
  }
  return num;
}

function extractWindowContext(store, course, tMs, windowSec = 60) {
  const cuesList = Array.isArray(course.cues) ? course.cues : [];
  const winStart = tMs === 0 ? 0 : Math.max(0, Math.round(tMs - (windowSec * 1000) / 2));
  const winEnd = tMs === 0 ? Math.round(windowSec * 1000) : Math.round(tMs + (windowSec * 1000) / 2);

  let cues = cuesList.filter((c) => c.t1Ms >= winStart && c.t0Ms <= winEnd);
  if (cues.length === 0 && cuesList.length > 0) {
    cues = cuesList.slice(0, 12);
  }
  cues = cues.slice(0, 24);

  const chapter = findChapterForMs(course.chapters, tMs);
  const combinedText = cues.map((c) => `${c.src ?? ''}\n${c.dst ?? ''}`).join('\n').toLowerCase();
  const { merged } = store.listGlossary(course.id);
  const glossaryHits = merged.filter((term) => combinedText.includes(term.src.toLowerCase()));

  return { winStart, winEnd, chapter, cues, glossaryHits };
}

function formatCuesBlock(cues) {
  if (!cues || cues.length === 0) return '（当前时间段暂无字幕文本）';
  return cues
    .map((c) => {
      const ts = formatTimestamp(c.t0Ms ?? 0);
      const src = String(c.src ?? '').trim();
      const dst = String(c.dst ?? '').trim();
      return dst ? `- [${ts}] EN: ${src} | ZH: ${dst}` : `- [${ts}] ${src}`;
    })
    .join('\n');
}

function formatGlossaryBlock(glossaryHits) {
  if (!glossaryHits || glossaryHits.length === 0) return '（无命中术语）';
  return glossaryHits.map((g) => `${g.src}=${g.dst}`).join('，');
}

/**
 * Resolves and renders an MCP prompt grounded in persisted course data.
 */
export function getPromptResult(store, name, args = {}) {
  const meta = PROMPT_MAP.get(name);
  if (!meta) {
    throw new RpcError(-32602, `Unknown prompt: ${name}`);
  }

  const courseId = typeof args?.courseId === 'string' ? args.courseId.trim() : '';
  if (!courseId) {
    throw new RpcError(-32602, `Prompt "${name}" requires argument: courseId`);
  }

  let course;
  try {
    assertSafeId(courseId, 'courseId');
    course = store.getCourse(courseId);
  } catch (err) {
    if (err instanceof ToolError) {
      throw new RpcError(-32602, err.message, { code: err.code });
    }
    throw err;
  }

  if (name === 'chapter_synthesis') {
    const chapters = Array.isArray(course.chapters) ? course.chapters : [];
    const reqChapterId = typeof args?.chapterId === 'string' ? args.chapterId.trim() : '';
    let chapter = null;
    if (reqChapterId) {
      chapter = chapters.find((ch) => ch.id === reqChapterId) ?? null;
      if (!chapter) {
        throw new RpcError(-32602, `Chapter not found in course ${course.id}: ${reqChapterId}`);
      }
    } else {
      chapter = chapters[0] ?? null;
    }

    const cuesList = Array.isArray(course.cues) ? course.cues : [];
    const cues = chapter
      ? cuesList.filter((c) => c.t1Ms >= chapter.startMs && c.t0Ms <= chapter.endMs).slice(0, 40)
      : cuesList.slice(0, 30);

    const allNotes = store.readCourseNotes(course.id);
    const chapterNotes = chapter
      ? allNotes.filter((n) => n.tMs >= chapter.startMs && n.tMs <= chapter.endMs)
      : allNotes.slice(0, 10);

    const combinedText = cues.map((c) => `${c.src ?? ''}\n${c.dst ?? ''}`).join('\n').toLowerCase();
    const { merged } = store.listGlossary(course.id);
    const glossaryHits = merged.filter((term) => combinedText.includes(term.src.toLowerCase()));

    const chapterHeading = chapter
      ? `${chapter.title || chapter.id} (${formatTimestamp(chapter.startMs)} - ${formatTimestamp(chapter.endMs)})`
      : '全课概览';
    const notesBlock = chapterNotes.length > 0
      ? chapterNotes.map((n) => `- [${formatTimestamp(n.tMs)}] ${n.title ? `${n.title}: ` : ''}${String(n.body ?? '').slice(0, 200)}`).join('\n')
      : '（本章节暂无已记录笔记）';

    const text = [
      `请为以下课程章节进行结构化总结，输出：1) 核心概念与因果链条；2) 关键双语术语表；3) 与已有笔记的互补/纠偏；4) 建议生成的 2-3 张间隔重复闪卡（front/back）。`,
      '',
      `课程：${course.title} (${course.id})`,
      `章节：${chapterHeading}`,
      `命中术语：${formatGlossaryBlock(glossaryHits)}`,
      '',
      '已有笔记：',
      notesBlock,
      '',
      '章节字幕内容：',
      formatCuesBlock(cues),
    ].join('\n');

    return {
      description: meta.description,
      messages: [{ role: 'user', content: { type: 'text', text } }],
    };
  }

  if (name === 'extract_causal_graph') {
    const chapters = Array.isArray(course.chapters) ? course.chapters : [];
    const reqChapterId = typeof args?.chapterId === 'string' ? args.chapterId.trim() : '';
    let chapter = null;
    if (reqChapterId) {
      chapter = chapters.find((ch) => ch.id === reqChapterId) ?? null;
      if (!chapter) {
        throw new RpcError(-32602, `Chapter not found in course ${course.id}: ${reqChapterId}`);
      }
    }
    const cuesList = Array.isArray(course.cues) ? course.cues : [];
    const cues = chapter
      ? cuesList.filter((c) => c.t1Ms >= chapter.startMs && c.t0Ms <= chapter.endMs).slice(0, 45)
      : cuesList.slice(0, 45);
    const { merged } = store.listGlossary(course.id);
    const candidates = extractCausalCandidates(course, {
      chapterId: chapter?.id ?? null,
      glossaryTerms: merged,
      limit: 12,
    });
    const candLines = candidates.length > 0
      ? candidates.map((c, idx) => `${idx + 1}. [${c.relationLabel}] (${c.cause.cueId} -> ${c.effect.cueId}) 证据=${c.evidence}: "${c.cause.label}" -> "${c.effect.label}"`)
      : ['（规则未发现明显显式候选，请直接根据下方带 cueId 的字幕提炼核心因果链）'];
    const cueLines = cues.map((c) => {
      const ts = formatTimestamp(c.t0Ms ?? 0);
      const src = String(c.src ?? '').trim();
      const dst = String(c.dst ?? '').trim();
      const ocr = String(c.ocr ?? '').trim();
      return `- ${c.id} [${ts}] ${src}${dst ? ` | ${dst}` : ''}${ocr ? ` (OCR: ${ocr})` : ''}`;
    });

    const text = [
      `请基于以下真实课程字幕（包含唯一 cueId）与规则候选锚点，提炼课程内部的结构化因果链（motivates / derives / explains / contrasts / prerequisite / visual_prompts_speech）。`,
      '要求：每条边必须提供真实的 cause.cueId、effect.cueId 以及对应的原句片段（cause.quote / effect.quote 必须是该句原文或译文/OCR 的真实子串，绝不编造）。确认后请调用 manage_causal_graph({ action: "upsert", courseId, links, strict: true }) 落盘。',
      '',
      `课程：${course.title} (${course.id})`,
      ...(chapter ? [`聚焦章节：${chapter.title || chapter.id}`] : ['范围：全课（含跨章节关联）']),
      '',
      '规则候选锚点：',
      ...candLines,
      '',
      '带 cueId 的双语字幕：',
      ...(cueLines.length > 0 ? cueLines : ['（暂无字幕）']),
    ].join('\n');

    return {
      description: meta.description,
      messages: [{ role: 'user', content: { type: 'text', text } }],
    };
  }

  const tMs = parseOptionalTMs(args?.tMs);
  const ctx = extractWindowContext(store, course, tMs, 60);
  const headerLines = [
    `课程：${course.title} (${course.id})`,
    `时间窗口：${formatTimestamp(ctx.winStart)} - ${formatTimestamp(ctx.winEnd)}（锚点 ${formatTimestamp(tMs)}）`,
    ...(ctx.chapter ? [`所在章节：${ctx.chapter.title || ctx.chapter.id}`] : []),
    `相关术语：${formatGlossaryBlock(ctx.glossaryHits)}`,
    '',
    '双语字幕片段：',
    formatCuesBlock(ctx.cues),
  ];

  let instruction = '';
  if (name === 'feynman_explain') {
    instruction = '请用费曼学习法精讲上述课程片段：1) 一句话核心直觉；2) 贴近工程/日常的类比；3) 最容易混淆或出错的点；4) 结合双语术语做关键推导拆解。';
  } else if (name === 'code_along_exercise') {
    const lang = typeof args?.language === 'string' && args.language.trim()
      ? args.language.trim().slice(0, 40)
      : '最适合本讲内容的编程语言';
    instruction = `请基于上述课程片段的核心概念，用 ${lang} 设计一个 3 步渐进式可运行代码练习：步骤 1 明确输入/输出契约；步骤 2 给出最小 TODO 脚手架与可运行验证测试；步骤 3 提供阶梯提示（先不要直接给出完整答案）。`;
  } else if (name === 'recall_quiz_3q') {
    instruction = '请根据上述课程片段出 3 道主动回忆检测题（包含概念理解、边界辨析与应用判断）。先只给出题目，不要直接公布答案，等我作答后再逐题批改并指出薄弱点。';
  }

  return {
    description: meta.description,
    messages: [
      {
        role: 'user',
        content: {
          type: 'text',
          text: `${instruction}\n\n${headerLines.join('\n')}`,
        },
      },
    ],
  };
}
