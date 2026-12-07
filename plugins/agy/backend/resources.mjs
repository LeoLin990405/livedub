import { RpcError, ToolError } from './mcp-stdio.mjs';
import { summarizeFlashcards } from './flashcards.mjs';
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
]);

/**
 * Lists static UI resources plus dynamic summary/notes resources for up to 50 recent courses.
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
 * Resolves and reads either ui://livedub/study.html or livedub://course/<id>/(summary|notes).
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

  const match = /^livedub:\/\/course\/([^/]+)\/(summary|notes)$/.exec(uri);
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
    const text = kind === 'summary'
      ? renderCourseSummaryMarkdown(store, courseId)
      : renderCourseNotesMarkdown(store, courseId);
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
