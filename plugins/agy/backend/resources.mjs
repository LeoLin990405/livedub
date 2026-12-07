import { RpcError, ToolError } from './mcp-stdio.mjs';
import { summarizeFlashcards } from './flashcards.mjs';
import { renderCausalMarkdown } from './causal.mjs';
import { buildCourseNotesMarkdown, formatTimestamp } from './notes-export.mjs';
import { assertSafeId } from './store.mjs';

export const UI_RESOURCE_URI = 'ui://livedub/study.html';
const MAX_DYNAMIC_COURSES = 50;

export const STATIC_RESOURCES = Object.freeze([
  {
    uri: UI_RESOURCE_URI,
    name: 'LiveDub Study Workspace',
    description: 'Bilingual lecture reader, timeline notes, glossary, spaced-repetition flashcards, and live dub observer.',
    mimeType: 'text/html;profile=mcp-app',
    _meta: {
      ui: {
        prefersBorder: false,
      },
    },
  },
]);

export const RESOURCE_TEMPLATES = Object.freeze([
  {
    uriTemplate: 'livedub://course/{courseId}/summary',
    name: 'Course Summary (Markdown)',
    description: 'Course metadata, chapter timeline, and study stats (notes, flashcards, glossary) rendered as Markdown.',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'livedub://course/{courseId}/notes',
    name: 'Course Notes (Markdown)',
    description: 'Timestamped study notes and bilingual quotes for a course rendered as Markdown.',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'livedub://course/{courseId}/flashcards',
    name: 'Course Flashcards (Markdown)',
    description: 'Leitner spaced-repetition flashcard deck (box summary and front/back cards) for a course rendered as Markdown.',
    mimeType: 'text/markdown',
  },
  {
    uriTemplate: 'livedub://course/{courseId}/causal',
    name: 'Course Causal Graph (Markdown)',
    description: 'Verified internal causal graph (Mermaid flowchart + timestamped bilingual evidence) for a course.',
    mimeType: 'text/markdown',
  },
]);

/**
 * Lists static UI resources plus dynamic summary/notes/flashcards/causal resources for up to 50 recent courses.
 */
export function listDynamicResources(store) {
  const resources = [...STATIC_RESOURCES];
  const courses = store.listCoursesSummary().slice(0, MAX_DYNAMIC_COURSES);
  for (const course of courses) {
    const label = course.title || course.id;
    resources.push(
      {
        uri: `livedub://course/${course.id}/summary`,
        name: `${label} — Summary`,
        description: `Course metadata, chapter timeline, and stats for ${label}.`,
        mimeType: 'text/markdown',
      },
      {
        uri: `livedub://course/${course.id}/notes`,
        name: `${label} — Notes`,
        description: `Study notes and bilingual quotes for ${label}.`,
        mimeType: 'text/markdown',
      },
      {
        uri: `livedub://course/${course.id}/flashcards`,
        name: `${label} — Flashcards`,
        description: `Leitner flashcard deck for ${label}.`,
        mimeType: 'text/markdown',
      },
      {
        uri: `livedub://course/${course.id}/causal`,
        name: `${label} — Causal Graph`,
        description: `Verified course causal graph and Mermaid diagram for ${label}.`,
        mimeType: 'text/markdown',
      },
    );
  }
  return resources;
}

/**
 * Renders a Markdown summary containing course metadata, stats, and chapter timeline.
 */
export function renderCourseSummaryMarkdown(store, courseId) {
  const course = store.getCourse(courseId);
  const notes = store.readCourseNotes(course.id);
  const cards = store.readCourseFlashcards(course.id);
  const cardStats = summarizeFlashcards(cards);
  const causalLinks = store.readCourseCausalLinks(course.id);
  const glossary = store.listGlossary(course.id);
  const chapters = Array.isArray(course.chapters) ? course.chapters : [];
  const cues = Array.isArray(course.cues) ? course.cues : [];

  const lines = [
    `# ${course.title || course.id}`,
    '',
    '## 课程信息',
    '',
    `- **Course ID**: \`${course.id}\``,
    `- **Source Type**: ${course.sourceType ?? 'unknown'}`,
    ...(course.url ? [`- **URL**: ${course.url}`] : course.source ? [`- **Source**: ${course.source}`] : []),
    `- **Languages**: ${course.langFrom ?? 'en'} → ${course.langTo ?? 'zh'}`,
    `- **Duration**: ${formatTimestamp(course.durationMs ?? 0)}`,
    `- **Updated At**: ${course.updatedAt ?? '—'}`,
    '',
    '## 学习统计',
    '',
    `- **字幕条数 (Cues)**: ${cues.length}`,
    `- **章节数 (Chapters)**: ${chapters.length}`,
    `- **笔记数 (Notes)**: ${notes.length}`,
    `- **闪卡 (Flashcards)**: ${cardStats.total}（待复习 ${cardStats.dueCount}）`,
    `- **因果边 (Causal Links)**: ${causalLinks.length}`,
    `- **课程术语 (Course Glossary)**: ${glossary.courseTerms.length}（全局 ${glossary.global.length}）`,
    '',
    '## 章节时间轴',
    '',
  ];

  if (chapters.length === 0) {
    lines.push('（暂无章节分段）', '');
  } else {
    for (const ch of chapters) {
      const range = `${formatTimestamp(ch.startMs)} - ${formatTimestamp(ch.endMs)}`;
      const summary = ch.summary ? ` — ${ch.summary}` : '';
      lines.push(`- **${ch.title || ch.id}** (\`${ch.id}\`, ${range})${summary}`);
    }
    lines.push('');
  }

  lines.push(
    '## 相关资源',
    '',
    `- 课程笔记：\`livedub://course/${course.id}/notes\``,
    `- 课程闪卡：\`livedub://course/${course.id}/flashcards\``,
    `- 课程因果图：\`livedub://course/${course.id}/causal\``,
    '',
  );

  return lines.join('\n');
}

/**
 * Renders full course notes in Markdown using notes-export.mjs.
 */
export function renderCourseNotesMarkdown(store, courseId) {
  const course = store.getCourse(courseId);
  const notes = store.readCourseNotes(course.id);
  return buildCourseNotesMarkdown(course, notes, { forObsidian: false });
}

/**
 * Renders a course's Leitner flashcard deck (box summary + front/back cards) as Markdown.
 */
export function renderCourseFlashcardsMarkdown(store, courseId) {
  const course = store.getCourse(courseId);
  const cards = [...store.readCourseFlashcards(course.id)].sort((a, b) =>
    String(a.nextReviewAt ?? '').localeCompare(String(b.nextReviewAt ?? '')),
  );
  const summary = summarizeFlashcards(cards);

  const lines = [
    `# ${course.title || course.id} — Flashcards`,
    '',
    '## 记忆盒概览 (Leitner Box Summary)',
    '',
    `- **Course ID**: \`${course.id}\``,
    `- **Total Cards**: ${summary.total}`,
    `- **Due Now**: ${summary.dueCount}`,
    `- **Boxes**: Box 1: ${summary.boxCounts[1]} · Box 2: ${summary.boxCounts[2]} · Box 3: ${summary.boxCounts[3]} · Box 4: ${summary.boxCounts[4]} · Box 5: ${summary.boxCounts[5]}`,
    '',
    '## 闪卡列表',
    '',
  ];

  if (cards.length === 0) {
    lines.push('（暂无闪卡）', '');
  } else {
    cards.forEach((card, idx) => {
      const box = Number.isInteger(card.box) ? card.box : 1;
      const tsLabel = Number.isInteger(card.tMs) ? ` · ${formatTimestamp(card.tMs)}` : '';
      const dueLabel = card.nextReviewAt ? ` · Next: ${card.nextReviewAt}` : '';
      lines.push(`### ${idx + 1}. \`${card.id}\` (Box ${box}${tsLabel}${dueLabel})`);
      lines.push('');
      lines.push(`**Front**: ${String(card.front ?? '').trim()}`);
      lines.push('');
      lines.push(`**Back**: ${String(card.back ?? '').trim()}`);
      lines.push('');
    });
  }

  return lines.join('\n');
}

/**
 * Renders a course's verified internal causal graph (Mermaid + timestamped evidence) as Markdown.
 */
export function renderCourseCausalMarkdown(store, courseId) {
  const course = store.getCourse(courseId);
  const links = store.readCourseCausalLinks(course.id);
  return renderCausalMarkdown(course, links);
}

/**
 * Resolves and reads either ui://livedub/study.html or livedub://course/<id>/(summary|notes|flashcards|causal).
 */
export function readDynamicResource(store, uri, { readStudyHtml }) {
  if (uri === UI_RESOURCE_URI) {
    return {
      uri,
      mimeType: 'text/html;profile=mcp-app',
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
      text: readStudyHtml(),
    };
  }

  const match = /^livedub:\/\/course\/([^/]+)\/(summary|notes|flashcards|causal)$/.exec(uri);
  if (!match) {
    throw new RpcError(-32602, `Unknown resource URI: ${uri}`);
  }

  let courseId;
  try {
    courseId = decodeURIComponent(match[1]);
  } catch {
    throw new RpcError(-32602, `Invalid resource URI: ${uri}`);
  }

  const kind = match[2];
  try {
    assertSafeId(courseId, 'courseId');
    let text;
    if (kind === 'summary') text = renderCourseSummaryMarkdown(store, courseId);
    else if (kind === 'notes') text = renderCourseNotesMarkdown(store, courseId);
    else if (kind === 'flashcards') text = renderCourseFlashcardsMarkdown(store, courseId);
    else text = renderCourseCausalMarkdown(store, courseId);
    return {
      uri,
      mimeType: 'text/markdown',
      text,
    };
  } catch (err) {
    if (err instanceof ToolError) {
      throw new RpcError(-32602, err.message, { code: err.code });
    }
    throw err;
  }
}
