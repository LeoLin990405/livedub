import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ToolError } from './mcp-stdio.mjs';
import { expandHomePath, isValidAssetsSubdir } from './store.mjs';

const OBSIDIAN_INDEX_FILE = 'livedub-notes-index.md';
const PREVIEW_CHAR_CAP = 16_384;

const KIND_LABELS = Object.freeze({
  note: '笔记',
  outline: '课程大纲',
  quick: '快速摘录',
  visual: '图文笔记',
  quiz: '自测题',
});

export function localDateString(date = new Date()) {
  const pad = (v) => String(v).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function formatTimestamp(ms) {
  const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return hours > 0 ? `${pad(hours)}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

function formatObsidianTimestamp(iso) {
  const d = iso ? new Date(iso) : null;
  if (!d || Number.isNaN(d.getTime())) return '—';
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function sanitizeTitle(title, fallback = 'course') {
  const cleaned = String(title ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+/, '')
    .trim()
    .slice(0, 80)
    .trim();
  if (cleaned) return cleaned;
  const fb = String(fallback ?? 'course')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .trim()
    .slice(0, 60);
  return fb || 'course';
}

export function buildCourseNotesMarkdown(course, notes, { forObsidian = false, date = new Date() } = {}) {
  const ordered = [...(notes ?? [])].sort((a, b) => (Number(a.tMs) || 0) - (Number(b.tMs) || 0));
  const title = String(course?.title ?? course?.id ?? 'livedub 笔记');
  const lines = [
    '---',
    `title: ${JSON.stringify(title)}`,
    `courseId: ${JSON.stringify(String(course?.id ?? ''))}`,
    ...(course?.url ? [`url: ${JSON.stringify(String(course.url))}`] : []),
    `date: ${localDateString(date)}`,
    `langFrom: ${JSON.stringify(String(course?.langFrom ?? 'en'))}`,
    `langTo: ${JSON.stringify(String(course?.langTo ?? 'zh'))}`,
    `notes: ${ordered.length}`,
    `generatedBy: ${JSON.stringify('livedub')}`,
    ...(forObsidian ? [`source: ${JSON.stringify('livedub')}`, 'tags: [livedub, video-notes]'] : []),
    '---',
    '',
    `# ${title}`,
    '',
  ];

  if (course?.url) lines.push(`> 来源：${course.url}`);
  if (course?.durationMs) lines.push(`> 时长：${formatTimestamp(course.durationMs)}`);
  if (course?.url || course?.durationMs) lines.push('');

  if (ordered.length === 0) {
    lines.push('（还没有笔记）', '');
  } else {
    for (const note of ordered) {
      const kindLabel = KIND_LABELS[note.kind] ?? note.kind ?? '笔记';
      const titleSuffix = note.title ? ` · ${note.title}` : '';
      lines.push(`## [${formatTimestamp(note.tMs)}](?t=${Math.round(Number(note.tMs) || 0)}) · ${kindLabel}${titleSuffix}`);
      lines.push('');
      lines.push(String(note.body ?? '').trim() || '（空笔记）');
      lines.push('');
      for (const quote of Array.isArray(note.quotes) ? note.quotes : []) {
        if (quote?.src) lines.push(`> 原文：${String(quote.src).trim()}`);
        if (quote?.dst) lines.push(`> 译文：${String(quote.dst).trim()}`);
      }
      if (Array.isArray(note.quotes) && note.quotes.length > 0) lines.push('');
      if (Array.isArray(note.tags) && note.tags.length > 0) {
        lines.push(`标签：${note.tags.join('、')}`);
        lines.push('');
      }
    }
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

export async function exportMarkdown(store, courseId, date = new Date()) {
  const course = store.getCourse(courseId);
  const notes = store.readCourseNotes(courseId);
  const markdown = buildCourseNotesMarkdown(course, notes, { forObsidian: false, date });
  const filename = `${sanitizeTitle(course.title, course.id)}-${localDateString(date)}.md`;
  const targetPath = store.exportPath(filename);

  await store.withFileLock(targetPath, () => {
    store.atomicWriteText(targetPath, markdown);
  });

  const preview = markdown.length > PREVIEW_CHAR_CAP ? `${markdown.slice(0, PREVIEW_CHAR_CAP)}\n…(预览已截断)` : markdown;
  return {
    ok: true,
    action: 'export_markdown',
    courseId,
    path: targetPath,
    uri: pathToFileURL(targetPath).href,
    bytes: Buffer.byteLength(markdown, 'utf8'),
    preview,
  };
}

export function resolveObsidianConfig(settings) {
  const obs = settings?.obsidian ?? {};
  const enabled = obs.enabled === true;
  const dir = expandHomePath(obs.dir ?? '');
  const assetsSubdir = String(obs.assetsSubdir || 'livedub-assets').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  const hasTraversal = String(obs.dir ?? '').split(/[\\/]/).includes('..');
  const validDir = Boolean(dir) && !hasTraversal && path.isAbsolute(dir);
  const validSubdir = isValidAssetsSubdir(assetsSubdir);
  return {
    enabled,
    configured: Boolean(enabled && validDir && validSubdir),
    dir: validDir ? path.resolve(dir) : '',
    assetsSubdir,
  };
}

function buildObsidianIndexMarkdown(store, date = new Date()) {
  const summaries = store.listCoursesSummary().filter((c) => c.noteCount > 0);
  const lines = [
    '# livedub 笔记索引',
    '',
    `> 最后同步：${formatObsidianTimestamp(date.toISOString())} · 由 livedub 自动生成（笔记只在本机）`,
    '',
    '## 课程',
    '',
  ];
  if (summaries.length === 0) {
    lines.push('（还没有课程笔记）');
  } else {
    for (const c of summaries) {
      const safe = sanitizeTitle(c.title, c.id);
      const filename = `${safe}-${localDateString(date)}.md`;
      lines.push(`- [${safe}](<${filename}>) · ${c.noteCount} 条笔记`);
      lines.push(`  - 来源：${c.url ? String(c.url) : '（本地文件）'}`);
      lines.push(`  - 最后更新：${formatObsidianTimestamp(c.updatedAt)}`);
    }
  }
  lines.push('', '---', '由 `livedub` 插件导出；每篇课程笔记含 front matter（source: livedub）。', '');
  return lines.join('\n');
}

export async function exportObsidian(store, courseId, { settings = null, date = new Date() } = {}) {
  const currentSettings = settings ?? store.getSettings();
  const cfg = resolveObsidianConfig(currentSettings);
  if (!cfg.configured) {
    throw new ToolError(
      'OBSIDIAN_NOT_CONFIGURED',
      'Obsidian 未启用或目录未配置',
      '请在面板设置中开启 Obsidian 并填写合法的绝对路径（如 ~/Obsidian/Courses）。',
    );
  }

  const course = store.getCourse(courseId);
  const notes = store.readCourseNotes(courseId);
  const markdown = buildCourseNotesMarkdown(course, notes, { forObsidian: true, date });
  const filename = `${sanitizeTitle(course.title, course.id)}-${localDateString(date)}.md`;
  const noteFile = path.resolve(cfg.dir, filename);
  const indexFile = path.resolve(cfg.dir, OBSIDIAN_INDEX_FILE);

  if (!noteFile.startsWith(cfg.dir + path.sep) || !indexFile.startsWith(cfg.dir + path.sep)) {
    throw new ToolError('PATH_OUTSIDE_SANDBOX', 'Obsidian 导出路径越界');
  }

  try {
    fs.mkdirSync(cfg.dir, { recursive: true });
    fs.mkdirSync(path.join(cfg.dir, cfg.assetsSubdir), { recursive: true });
  } catch (err) {
    throw new ToolError('IO_ERROR', `创建 Obsidian 目录失败：${err?.message ?? err}`);
  }

  await store.withFileLock(indexFile, () => {
    store.atomicWriteText(noteFile, markdown);
    store.atomicWriteText(indexFile, buildObsidianIndexMarkdown(store, date));
  });

  return {
    ok: true,
    action: 'export_obsidian',
    courseId,
    path: noteFile,
    indexPath: indexFile,
    bytes: Buffer.byteLength(markdown, 'utf8'),
  };
}

function escapeAnkiTsvCell(value) {
  return String(value ?? '')
    .replace(/\r?\n|\r/g, ' ; ')
    .replace(/\t+/g, ' ')
    .trim();
}

function sanitizeAnkiTagToken(raw, fallback = 'course') {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return cleaned || fallback;
}

function capUtf8Preview(text, maxBytes = PREVIEW_CHAR_CAP) {
  const str = String(text ?? '');
  if (Buffer.byteLength(str, 'utf8') <= maxBytes) return str;
  const suffix = '\n…(预览已截断)';
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, 'utf8'));
  let lo = 0;
  let hi = Math.min(str.length, budget);
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (Buffer.byteLength(str.slice(0, mid), 'utf8') <= budget) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return `${str.slice(0, lo)}${suffix}`;
}

export function buildAnkiFlashcardsTsv(course, cards = []) {
  const courseSlug = sanitizeAnkiTagToken(course?.id || course?.title, 'course');
  const lines = [
    '#separator:tab',
    '#html:false',
    '#columns:Front\tBack\tTags',
  ];
  for (const card of Array.isArray(cards) ? cards : []) {
    const front = escapeAnkiTsvCell(card?.front);
    const back = escapeAnkiTsvCell(card?.back);
    const box = Number.isInteger(card?.box) && card.box >= 1 && card.box <= 5 ? card.box : 1;
    lines.push(`${front}\t${back}\tlivedub ${courseSlug} box-${box}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function exportAnkiTsv(store, courseId, date = new Date()) {
  const course = store.getCourse(courseId);
  const cards = [...store.readCourseFlashcards(courseId)].sort((a, b) =>
    String(a?.nextReviewAt ?? '').localeCompare(String(b?.nextReviewAt ?? '')),
  );
  const tsv = buildAnkiFlashcardsTsv(course, cards);
  const filename = `${sanitizeTitle(course.title, course.id)}-flashcards-${localDateString(date)}.tsv`;
  const targetPath = store.exportPath(filename);

  if (typeof store.writeExportFile === 'function') {
    await store.writeExportFile(targetPath, tsv);
  } else {
    await store.withFileLock(targetPath, () => {
      store.atomicWriteText(targetPath, tsv);
    });
  }

  return {
    ok: true,
    action: 'export_anki_tsv',
    courseId,
    cardCount: cards.length,
    path: targetPath,
    uri: pathToFileURL(targetPath).href,
    bytes: Buffer.byteLength(tsv, 'utf8'),
    preview: capUtf8Preview(tsv, PREVIEW_CHAR_CAP),
  };
}
