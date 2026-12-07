import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeToolResult, runStdioMcpServer, ToolError } from './mcp-stdio.mjs';
import { assertSafeId, normalizeCourseProgress, PluginStore } from './store.mjs';
import { CAUSAL_RELATIONS } from './causal.mjs';
import { importCourse } from './importer.mjs';
import { exportAnkiTsv, exportMarkdown, exportObsidian } from './notes-export.mjs';
import { pollLiveEvents, probeLiveStatus } from './engine-bridge.mjs';
import {
  listDynamicResources,
  readDynamicResource,
  RESOURCE_TEMPLATES,
  STATIC_RESOURCES,
  UI_RESOURCE_URI,
} from './resources.mjs';
import { findChapterForMs, getPromptResult, PROMPT_DEFINITIONS } from './prompts.mjs';

const BACKEND_DIR = path.dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = path.resolve(BACKEND_DIR, '..');
const MAX_HTML_BYTES = 10 * 1024 * 1024;

const PLACEHOLDER_STUDY_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>LiveDub 学习工作区</title>
</head>
<body>
  <main style="font-family:system-ui,sans-serif;padding:16px">
    <h1>LiveDub Study Workspace</h1>
    <p>前端单文件界面尚未构建，请运行 frontend build 生成 ui/study.html。</p>
  </main>
</body>
</html>
`;

function resolveDataDir(argv = process.argv.slice(2), env = process.env) {
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if ((arg === '--data-dir' || arg === '--data_dir') && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (arg.startsWith('--data-dir=')) {
      return path.resolve(arg.slice('--data-dir='.length));
    }
    if (arg.startsWith('--data_dir=')) {
      return path.resolve(arg.slice('--data_dir='.length));
    }
  }
  if (env.LIVEDUB_PLUGIN_DATA && env.LIVEDUB_PLUGIN_DATA.trim()) {
    return path.resolve(env.LIVEDUB_PLUGIN_DATA.trim());
  }
  return path.join(PLUGIN_ROOT, '.data');
}

function readStudyHtml(env = process.env) {
  const override = env.LIVEDUB_STUDY_HTML?.trim();
  if (override) {
    try {
      const stat = fs.statSync(override);
      if (stat.isFile()) {
        const html = fs.readFileSync(override, 'utf8');
        if (html.trim() && Buffer.byteLength(html, 'utf8') < MAX_HTML_BYTES) return html;
      }
    } catch {
      /* fall through to bundled ui/study.html */
    }
  }
  const bundledPath = path.join(PLUGIN_ROOT, 'ui', 'study.html');
  try {
    if (fs.existsSync(bundledPath)) {
      const html = fs.readFileSync(bundledPath, 'utf8');
      if (html.trim() && Buffer.byteLength(html, 'utf8') < MAX_HTML_BYTES) return html;
    }
  } catch {
    /* fall through to placeholder */
  }
  return PLACEHOLDER_STUDY_HTML;
}

const DATA_DIR = resolveDataDir();
const store = new PluginStore(DATA_DIR);
store.ensureBaseLayout();

const SAFE_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$';
const LANG_PATTERN = '^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})?$';
const MODEL_APP_META = Object.freeze({ ui: { visibility: ['model', 'app'] } });
const APP_ONLY_META = Object.freeze({ ui: { visibility: ['app'] } });

function isCardDue(card, nowMs = Date.now()) {
  const dueMs = Date.parse(card?.nextReviewAt ?? '');
  return !Number.isFinite(dueMs) || dueMs <= nowMs;
}

function compareDueAsc(a, b) {
  const aMs = Date.parse(a?.nextReviewAt ?? '');
  const bMs = Date.parse(b?.nextReviewAt ?? '');
  const normA = Number.isFinite(aMs) ? aMs : 0;
  const normB = Number.isFinite(bMs) ? bMs : 0;
  if (normA !== normB) return normA - normB;
  return String(a?.id ?? '').localeCompare(String(b?.id ?? ''));
}

function formatActiveCourse(full) {
  const progress = normalizeCourseProgress(full);
  return {
    id: full.id,
    title: full.title,
    source: full.source,
    sourceType: full.sourceType,
    ...(full.url ? { url: full.url } : {}),
    langFrom: full.langFrom ?? 'en',
    langTo: full.langTo ?? 'zh',
    durationMs: full.durationMs ?? 0,
    cueCount: Array.isArray(full.cues) ? full.cues.length : 0,
    chapters: Array.isArray(full.chapters) ? full.chapters : [],
    completedChapterCount: progress.completedChapterIds.length,
    progress,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
  };
}

function maybeAutoExportObsidian(courseId) {
  const settings = store.getSettings();
  if (!settings.obsidian?.enabled || !settings.obsidian?.autoExport) return Promise.resolve(null);
  return exportObsidian(store, courseId, { settings }).then(
    () => null,
    (err) => String(err?.message ?? err),
  );
}

const TOOLS = [
  // ------------------------------------------------------------------ Model + App (8)
  {
    name: 'open_study_pane',
    description: 'Opens or updates the LiveDub study workspace UI in Antigravity side pane or global course library.',
    _meta: {
      ui: {
        resourceUri: UI_RESOURCE_URI,
        visibility: ['model', 'app'],
      },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'LiveDub 学习' },
          { type: 'global', title: 'LiveDub 课程库' },
        ],
      },
    },
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        tMs: { type: 'integer', minimum: 0 },
        tab: { type: 'string', enum: ['cues', 'notes', 'causal', 'cards', 'glossary', 'live'] },
      },
    },
    handler: async (args) => {
      const summaries = store.listCoursesSummary();
      let activeCourseId = null;
      if (args.courseId !== undefined) {
        assertSafeId(args.courseId, 'courseId');
        store.getCourse(args.courseId);
        activeCourseId = args.courseId;
      } else {
        activeCourseId = summaries[0]?.id ?? null;
      }

      const tab = args.tab ?? 'cues';
      if (!['cues', 'notes', 'causal', 'cards', 'glossary', 'live'].includes(tab)) {
        throw new ToolError('INVALID_INPUT', `非法 tab：${tab}`);
      }
      const focusMs = args.tMs !== undefined ? args.tMs : 0;
      if (!Number.isInteger(focusMs) || focusMs < 0) {
        throw new ToolError('INVALID_INPUT', 'tMs 必须是非负整数');
      }

      const glossaryDoc = store.readGlossaryDoc();
      const byCourseCount = Object.values(glossaryDoc.byCourse).reduce(
        (sum, arr) => sum + (Array.isArray(arr) ? arr.length : 0),
        0,
      );
      const stats = {
        courseCount: summaries.length,
        totalNotes: summaries.reduce((sum, c) => sum + c.noteCount, 0),
        totalGlossaryTerms: glossaryDoc.global.length + byCourseCount,
        dueCards: summaries.reduce((sum, c) => sum + c.dueCardCount, 0),
        totalCausalLinks: summaries.reduce((sum, c) => sum + (c.causalLinkCount || 0), 0),
      };

      const payload = {
        ok: true,
        view: activeCourseId ? 'study' : 'library',
        activeCourseId,
        focusMs,
        tab,
        coursesSummary: summaries.slice(0, 50).map((c) => ({
          id: c.id,
          title: c.title,
          sourceType: c.sourceType,
          cueCount: c.cueCount,
          chapterCount: c.chapterCount,
          noteCount: c.noteCount,
          dueCardCount: c.dueCardCount,
          causalLinkCount: c.causalLinkCount || 0,
          updatedAt: c.updatedAt,
        })),
        stats,
      };
      return makeToolResult(payload);
    },
  },

  {
    name: 'import_course',
    description: 'Imports a course lecture from HTTP(S) URL, local SRT/VTT/JSONL/text file, inline content, or live engine session, and auto-segments chapters.',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['source'],
      properties: {
        source: { type: 'string', minLength: 1, maxLength: 2048 },
        title: { type: 'string', maxLength: 200 },
        format: { type: 'string', enum: ['auto', 'url', 'srt', 'vtt', 'jsonl', 'text', 'live'], default: 'auto' },
        content: { type: 'string', maxLength: 5_242_880 },
        lastSec: { type: 'number', minimum: 1, maximum: 3600 },
        langFrom: { type: 'string', pattern: LANG_PATTERN },
        langTo: { type: 'string', pattern: LANG_PATTERN },
      },
    },
    handler: async (args) => {
      const result = await importCourse(store, args);
      return makeToolResult(result);
    },
  },

  {
    name: 'get_lecture_context',
    description: 'Returns a compact bilingual cue window around a timestamp or cue ID, plus matching chapter, nearby notes, and glossary hits.',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['courseId'],
      properties: {
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        tMs: { type: 'integer', minimum: 0 },
        windowSec: { type: 'number', minimum: 1, maximum: 300, default: 30 },
        cueId: { type: 'string', pattern: SAFE_ID_PATTERN },
      },
    },
    handler: async (args) => {
      const course = store.getCourse(args.courseId);
      const cuesList = Array.isArray(course.cues) ? course.cues : [];

      let anchorMs = 0;
      if (args.cueId !== undefined) {
        assertSafeId(args.cueId, 'cueId');
        const found = cuesList.find((c) => c.id === args.cueId);
        if (!found) {
          throw new ToolError('INVALID_INPUT', `课程 ${course.id} 中找不到字幕 ${args.cueId}`);
        }
        anchorMs = found.t0Ms;
      } else if (args.tMs !== undefined) {
        if (!Number.isInteger(args.tMs) || args.tMs < 0) {
          throw new ToolError('INVALID_INPUT', 'tMs 必须是非负整数');
        }
        anchorMs = args.tMs;
      }

      const rawWin = args.windowSec !== undefined ? Number(args.windowSec) : 30;
      if (!Number.isFinite(rawWin) || rawWin < 1 || rawWin > 300) {
        throw new ToolError('INVALID_INPUT', 'windowSec 必须在 1..300 之间');
      }

      const isZeroDefault = args.cueId === undefined && (args.tMs === undefined || args.tMs === 0);
      const winStart = isZeroDefault ? 0 : Math.max(0, Math.round(anchorMs - (rawWin * 1000) / 2));
      const winEnd = isZeroDefault ? Math.round(rawWin * 1000) : Math.round(anchorMs + (rawWin * 1000) / 2);

      const windowCues = cuesList.filter((c) => c.t1Ms >= winStart && c.t0Ms <= winEnd);
      const chapter = findChapterForMs(course.chapters, anchorMs);

      const allNotes = store.readCourseNotes(course.id);
      const relevantNotes = allNotes
        .filter((n) => n.tMs >= winStart - 15_000 && n.tMs <= winEnd + 15_000)
        .slice(0, 10);

      const combinedText = windowCues.map((c) => `${c.src ?? ''}\n${c.dst ?? ''}`).join('\n').toLowerCase();
      const { merged } = store.listGlossary(course.id);
      const glossaryHits = merged
        .filter((term) => combinedText.includes(term.src.toLowerCase()))
        .map((term) => ({ src: term.src, dst: term.dst, scope: term.scope }));

      return makeToolResult({
        ok: true,
        courseId: course.id,
        title: course.title,
        anchorMs,
        window: { startMs: winStart, endMs: winEnd },
        chapter,
        cues: windowCues,
        notes: relevantNotes,
        glossaryHits,
        truncated: false,
      });
    },
  },

  {
    name: 'manage_study_notes',
    description: 'Lists, searches, creates, updates, deletes, and exports study notes (Markdown / Obsidian).',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'search', 'create', 'update', 'delete', 'export_markdown', 'export_obsidian'],
        },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        noteId: { type: 'string', pattern: SAFE_ID_PATTERN },
        query: { type: 'string', maxLength: 200 },
        note: {
          type: 'object',
          additionalProperties: false,
          properties: {
            tMs: { type: 'integer', minimum: 0 },
            title: { type: 'string', maxLength: 200 },
            body: { type: 'string', maxLength: 204_800 },
            quotes: {
              type: 'array',
              maxItems: 20,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['t0Ms', 't1Ms', 'src', 'dst'],
                properties: {
                  t0Ms: { type: 'integer', minimum: 0 },
                  t1Ms: { type: 'integer', minimum: 0 },
                  src: { type: 'string', maxLength: 1000 },
                  dst: { type: 'string', maxLength: 1000 },
                },
              },
            },
            tags: {
              type: 'array',
              maxItems: 20,
              items: { type: 'string', minLength: 1, maxLength: 48 },
            },
            kind: { type: 'string', enum: ['note', 'outline', 'quick', 'visual', 'quiz'] },
          },
        },
      },
    },
    handler: async (args) => {
      const action = args.action;
      if (action === 'list') {
        const notes = store.listNotes({ courseId: args.courseId, limit: 50 }).map((n) => ({
          ...n,
          body: typeof n.body === 'string' && n.body.length > 300 ? `${n.body.slice(0, 300)}…` : n.body,
        }));
        return makeToolResult({ ok: true, action: 'list', courseId: args.courseId ?? null, notes });
      }
      if (action === 'search') {
        const notes = store.searchNotes({ query: args.query, courseId: args.courseId, limit: 30 }).map((n) => ({
          ...n,
          body: typeof n.body === 'string' && n.body.length > 300 ? `${n.body.slice(0, 300)}…` : n.body,
        }));
        return makeToolResult({ ok: true, action: 'search', query: args.query, courseId: args.courseId ?? null, notes });
      }
      if (!args.courseId) {
        throw new ToolError('INVALID_INPUT', `${action} 操作必须提供 courseId`);
      }
      if (action === 'create') {
        const note = await store.createNote(args.courseId, args.note);
        const obsidianWarning = await maybeAutoExportObsidian(args.courseId);
        return makeToolResult({
          ok: true,
          action: 'create',
          courseId: args.courseId,
          note,
          ...(obsidianWarning ? { obsidianWarning } : {}),
        });
      }
      if (action === 'update') {
        if (!args.noteId || !args.note) {
          throw new ToolError('INVALID_INPUT', 'update 操作必须提供 noteId 与 note');
        }
        const note = await store.updateNote(args.courseId, args.noteId, args.note);
        const obsidianWarning = await maybeAutoExportObsidian(args.courseId);
        return makeToolResult({
          ok: true,
          action: 'update',
          courseId: args.courseId,
          note,
          ...(obsidianWarning ? { obsidianWarning } : {}),
        });
      }
      if (action === 'delete') {
        if (!args.noteId) throw new ToolError('INVALID_INPUT', 'delete 操作必须提供 noteId');
        const res = await store.deleteNote(args.courseId, args.noteId);
        return makeToolResult({ ok: true, action: 'delete', courseId: args.courseId, ...res });
      }
      if (action === 'export_markdown') {
        const res = await exportMarkdown(store, args.courseId);
        return makeToolResult(res);
      }
      if (action === 'export_obsidian') {
        const res = await exportObsidian(store, args.courseId);
        return makeToolResult(res);
      }
      throw new ToolError('INVALID_INPUT', `不支持的笔记操作：${String(action)}`);
    },
  },

  {
    name: 'manage_glossary',
    description: 'Lists, upserts, or removes global and course-scoped bilingual terminology entries.',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'upsert', 'remove'] },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        terms: {
          type: 'array',
          maxItems: 100,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['src', 'dst'],
            properties: {
              src: { type: 'string', minLength: 1, maxLength: 120 },
              dst: { type: 'string', minLength: 1, maxLength: 120 },
              note: { type: 'string', maxLength: 240 },
            },
          },
        },
        removeSrc: {
          type: 'array',
          maxItems: 100,
          items: { type: 'string', minLength: 1, maxLength: 120 },
        },
      },
    },
    handler: async (args) => {
      const action = args.action;
      if (action === 'list') {
        const res = store.listGlossary(args.courseId ?? null);
        return makeToolResult({ ok: true, action: 'list', courseId: args.courseId ?? null, ...res });
      }
      if (action === 'upsert') {
        const res = await store.upsertGlossary({ courseId: args.courseId ?? null, terms: args.terms });
        return makeToolResult({ ok: true, action: 'upsert', courseId: args.courseId ?? null, ...res });
      }
      if (action === 'remove') {
        const res = await store.removeGlossary({ courseId: args.courseId ?? null, removeSrc: args.removeSrc });
        return makeToolResult({ ok: true, action: 'remove', courseId: args.courseId ?? null, ...res });
      }
      throw new ToolError('INVALID_INPUT', `不支持的术语操作：${String(action)}`);
    },
  },

  {
    name: 'manage_flashcards',
    description: 'Lists, aggregates due cards across courses, creates/updates, reviews (Leitner box 1..5), deletes, or exports flashcards (Anki TSV).',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        action: { type: 'string', enum: ['list', 'due', 'upsert', 'review', 'delete', 'export_anki_tsv'] },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        card: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', pattern: SAFE_ID_PATTERN },
            front: { type: 'string', minLength: 1, maxLength: 2000 },
            back: { type: 'string', minLength: 1, maxLength: 8000 },
            cueId: { type: 'string', maxLength: 80 },
            tMs: { type: 'integer', minimum: 0 },
          },
        },
        cardId: { type: 'string', pattern: SAFE_ID_PATTERN },
        rating: { type: 'string', enum: ['again', 'good', 'easy'] },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 },
      },
    },
    handler: async (args) => {
      const action = args.action;
      const limit = args.limit !== undefined ? args.limit : 30;
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
        throw new ToolError('INVALID_INPUT', 'limit 必须在 1..100 之间');
      }

      if (action === 'due') {
        const nowMs = Date.now();
        let allDue = [];
        if (args.courseId !== undefined) {
          const course = store.getCourse(args.courseId);
          allDue = store
            .readCourseFlashcards(course.id)
            .filter((c) => isCardDue(c, nowMs))
            .map((c) => ({ ...c, courseId: course.id, courseTitle: course.title }));
        } else {
          for (const summary of store.listCoursesSummary()) {
            const cards = store.readCourseFlashcards(summary.id);
            for (const c of cards) {
              if (isCardDue(c, nowMs)) {
                allDue.push({ ...c, courseId: summary.id, courseTitle: summary.title });
              }
            }
          }
        }
        allDue.sort(compareDueAsc);
        return makeToolResult({
          ok: true,
          action: 'due',
          courseId: args.courseId ?? null,
          totalDue: allDue.length,
          cards: allDue.slice(0, limit),
        });
      }

      if (!args.courseId) {
        throw new ToolError('INVALID_INPUT', `${action} 操作必须提供 courseId`);
      }

      if (action === 'export_anki_tsv') {
        const res = await exportAnkiTsv(store, args.courseId);
        return makeToolResult(res);
      }

      const res = await store.manageFlashcards({
        action,
        courseId: args.courseId,
        card: args.card,
        cardId: args.cardId,
        rating: args.rating,
      });
      if (action === 'list') {
        return makeToolResult({
          ok: true,
          action: 'list',
          courseId: res.courseId,
          total: res.cards.length,
          dueCount: res.dueCount,
          cards: res.cards.slice(0, limit),
        });
      }
      return makeToolResult({ ...res, action });
    },
  },

  {
    name: 'get_live_status',
    description: 'Probes the optional local LiveDub HTTP engine for live-dub session health and recent transcript/translation events.',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        lastSec: { type: 'number', minimum: 1, maximum: 600, default: 60 },
      },
    },
    handler: async (args) => {
      const settings = store.getSettings();
      const lastSec = args.lastSec !== undefined ? Number(args.lastSec) : 60;
      if (!Number.isFinite(lastSec) || lastSec < 1 || lastSec > 600) {
        throw new ToolError('INVALID_INPUT', 'lastSec 必须在 1..600 之间');
      }
      const status = await probeLiveStatus(settings.engineUrl, { lastSec });
      return makeToolResult(status);
    },
  },

  {
    name: 'search_study_library',
    description: 'Searches across courses, cues (src/dst/ocr), notes, flashcards, and glossary entries with a compact <= 64 KiB result.',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 200 },
        scope: { type: 'string', enum: ['all', 'cues', 'notes', 'glossary', 'cards', 'causal'], default: 'all' },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
    },
    handler: async (args) => {
      const res = store.searchLibrary({
        query: args.query,
        scope: args.scope ?? 'all',
        courseId: args.courseId ?? null,
        limit: args.limit ?? 20,
      });
      return makeToolResult(res);
    },
  },

  {
    name: 'manage_causal_graph',
    description: 'Extracts deterministic causal candidates, verifies/upserts causal edges grounded in cue quotes, lists/deletes links, converts causal edges to flashcards, or exports Mermaid Markdown.',
    _meta: MODEL_APP_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'courseId'],
      properties: {
        action: { type: 'string', enum: ['list', 'candidates', 'upsert', 'delete', 'to_flashcard', 'export_mermaid'] },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        chapterId: { type: 'string', pattern: SAFE_ID_PATTERN },
        linkId: { type: 'string', pattern: SAFE_ID_PATTERN },
        strict: { type: 'boolean', default: false },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
        link: {
          type: 'object',
          additionalProperties: false,
          required: ['relation', 'cause', 'effect'],
          properties: {
            id: { type: 'string', pattern: SAFE_ID_PATTERN },
            relation: { type: 'string', enum: Object.keys(CAUSAL_RELATIONS) },
            cause: {
              type: 'object',
              additionalProperties: false,
              required: ['cueId'],
              properties: {
                cueId: { type: 'string', maxLength: 80 },
                quote: { type: 'string', maxLength: 400 },
                label: { type: 'string', maxLength: 120 },
              },
            },
            effect: {
              type: 'object',
              additionalProperties: false,
              required: ['cueId'],
              properties: {
                cueId: { type: 'string', maxLength: 80 },
                quote: { type: 'string', maxLength: 400 },
                label: { type: 'string', maxLength: 120 },
              },
            },
            evidence: { type: 'string', maxLength: 120 },
            explanation: { type: 'string', maxLength: 600 },
            source: { type: 'string', maxLength: 40 },
          },
        },
        links: {
          type: 'array',
          minItems: 1,
          maxItems: 30,
          items: { type: 'object' },
        },
      },
    },
    handler: async (args) => {
      const res = await store.manageCausalGraph(args);
      return makeToolResult(res);
    },
  },

  // ------------------------------------------------------------------ App-Only (9)
  {
    name: 'app_get_bootstrap',
    description: 'Hydrates full workspace metadata, chapters, notes, glossary, flashcard summary, settings, and live status for the UI.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
      },
    },
    handler: async (args) => {
      const courses = store.listCoursesSummary();
      let activeCourse = null;
      let activeCourseId = null;

      if (args.courseId !== undefined) {
        const full = store.getCourse(args.courseId);
        activeCourseId = full.id;
        activeCourse = formatActiveCourse(full);
      } else if (courses.length > 0) {
        const full = store.getCourse(courses[0].id);
        activeCourseId = full.id;
        activeCourse = formatActiveCourse(full);
      }

      const notes = activeCourseId
        ? [...store.readCourseNotes(activeCourseId)].sort((a, b) => (a.tMs ?? 0) - (b.tMs ?? 0))
        : [];
      const glossaryDoc = store.readGlossaryDoc();
      const glossary = {
        global: glossaryDoc.global,
        byCourse: activeCourseId ? { [activeCourseId]: glossaryDoc.byCourse[activeCourseId] ?? [] } : {},
      };
      const cardsSummary = activeCourseId
        ? (await store.manageFlashcards({ action: 'list', courseId: activeCourseId })).cards
        : [];
      const flashcardsSummary = activeCourseId
        ? (() => {
            const boxCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
            const nowMs = Date.now();
            let dueCount = 0;
            for (const c of cardsSummary) {
              const b = Number.isInteger(c.box) && c.box >= 1 && c.box <= 5 ? c.box : 1;
              boxCounts[b] += 1;
              if (!c.nextReviewAt || Date.parse(c.nextReviewAt) <= nowMs) dueCount += 1;
            }
            return { total: cardsSummary.length, dueCount, boxCounts };
          })()
        : { total: 0, dueCount: 0, boxCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 } };

      const settings = store.getSettings();
      const liveProbe = await pollLiveEvents(settings.engineUrl, { sinceSeq: 0, timeoutMs: 600 });
      const causalLinks = activeCourseId ? store.readCourseCausalLinks(activeCourseId) : [];
      const causalSummary = {
        total: causalLinks.length,
        verifiedCount: causalLinks.filter((l) => l.verified !== false).length,
        crossChapterCount: causalLinks.filter((l) => Boolean(l.crossChapter)).length,
      };

      return makeToolResult({
        ok: true,
        courses,
        activeCourse,
        notes,
        glossary,
        flashcardsSummary,
        causalSummary,
        settings,
        live: {
          engineOnline: liveProbe.online,
          activeSessions: liveProbe.activeSessions,
          latestSeq: liveProbe.latestSeq,
        },
      });
    },
  },

  {
    name: 'app_list_cues',
    description: 'Paginates and searches cues for a course without exceeding host payload limits.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['courseId'],
      properties: {
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        offset: { type: 'integer', minimum: 0, default: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
        query: { type: 'string', maxLength: 200 },
      },
    },
    handler: async (args) => {
      const course = store.getCourse(args.courseId);
      const offset = args.offset !== undefined ? args.offset : 0;
      const limit = args.limit !== undefined ? args.limit : 50;
      if (!Number.isInteger(offset) || offset < 0) {
        throw new ToolError('INVALID_INPUT', 'offset 必须是非负整数');
      }
      if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
        throw new ToolError('INVALID_INPUT', 'limit 必须在 1..200 之间');
      }
      let cues = Array.isArray(course.cues) ? course.cues : [];
      const needle = typeof args.query === 'string' ? args.query.trim().toLowerCase() : '';
      if (needle) {
        cues = cues.filter(
          (c) =>
            String(c.src ?? '').toLowerCase().includes(needle) ||
            String(c.dst ?? '').toLowerCase().includes(needle) ||
            String(c.ocr ?? '').toLowerCase().includes(needle),
        );
      }
      return makeToolResult({
        ok: true,
        courseId: course.id,
        total: cues.length,
        offset,
        limit,
        items: cues.slice(offset, offset + limit),
      });
    },
  },

  {
    name: 'app_save_note',
    description: 'Eagerly creates or updates a study note from the UI.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['courseId', 'note'],
      properties: {
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        note: {
          type: 'object',
          required: ['body'],
          properties: {
            id: { type: 'string', pattern: SAFE_ID_PATTERN },
            tMs: { type: 'integer', minimum: 0 },
            title: { type: 'string', maxLength: 200 },
            body: { type: 'string', minLength: 1, maxLength: 204_800 },
            quotes: { type: 'array', maxItems: 20 },
            tags: { type: 'array', maxItems: 20 },
            kind: { type: 'string', enum: ['note', 'outline', 'quick', 'visual', 'quiz'] },
          },
        },
      },
    },
    handler: async (args) => {
      const { note, created } = await store.upsertNote(args.courseId, args.note);
      const obsidianWarning = await maybeAutoExportObsidian(args.courseId);
      return makeToolResult({
        ok: true,
        note,
        created,
        ...(obsidianWarning ? { obsidianWarning } : {}),
      });
    },
  },

  {
    name: 'app_delete_note',
    description: 'Deletes a study note from the UI.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['courseId', 'noteId'],
      properties: {
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        noteId: { type: 'string', pattern: SAFE_ID_PATTERN },
      },
    },
    handler: async (args) => {
      const res = await store.deleteNote(args.courseId, args.noteId);
      return makeToolResult({ ok: true, ...res });
    },
  },

  {
    name: 'app_save_settings',
    description: 'Validates and persists plugin UI and Obsidian settings atomically.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['patch'],
      properties: {
        patch: { type: 'object' },
      },
    },
    handler: async (args) => {
      const settings = await store.saveSettings(args.patch);
      return makeToolResult({ ok: true, settings });
    },
  },

  {
    name: 'app_manage_flashcards',
    description: 'Lists, creates/updates, reviews (Leitner box 1..5), deletes, or exports flashcards (Anki TSV) for a course.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'courseId'],
      properties: {
        action: { type: 'string', enum: ['list', 'upsert', 'review', 'delete', 'export_anki_tsv'] },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        card: {
          type: 'object',
          properties: {
            id: { type: 'string', pattern: SAFE_ID_PATTERN },
            front: { type: 'string', minLength: 1, maxLength: 2000 },
            back: { type: 'string', minLength: 1, maxLength: 8000 },
            cueId: { type: 'string', maxLength: 80 },
            tMs: { type: 'integer', minimum: 0 },
          },
        },
        cardId: { type: 'string', pattern: SAFE_ID_PATTERN },
        rating: { type: 'string', enum: ['again', 'good', 'easy'] },
      },
    },
    handler: async (args) => {
      if (args.action === 'export_anki_tsv') {
        if (!args.courseId) {
          throw new ToolError('INVALID_INPUT', 'export_anki_tsv 操作必须提供 courseId');
        }
        const res = await exportAnkiTsv(store, args.courseId);
        return makeToolResult(res);
      }
      const res = await store.manageFlashcards(args);
      return makeToolResult(res);
    },
  },

  {
    name: 'app_poll_live',
    description: 'Polls the optional local LiveDub engine for incremental live transcript/translation events.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sinceSeq: { type: 'integer', minimum: 0, default: 0 },
      },
    },
    handler: async (args) => {
      const settings = store.getSettings();
      const sinceSeq = args.sinceSeq !== undefined ? args.sinceSeq : 0;
      if (!Number.isInteger(sinceSeq) || sinceSeq < 0) {
        throw new ToolError('INVALID_INPUT', 'sinceSeq 必须是非负整数');
      }
      const res = await pollLiveEvents(settings.engineUrl, { sinceSeq });
      return makeToolResult(res);
    },
  },

  {
    name: 'app_manage_course',
    description: 'Renames, deletes (cascading notes/flashcards/course glossary), updates chapters, or persists study mastery progress.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'courseId'],
      properties: {
        action: { type: 'string', enum: ['rename', 'delete', 'update_chapter', 'set_progress'] },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        title: { type: 'string', minLength: 1, maxLength: 200 },
        chapterId: { type: 'string', pattern: SAFE_ID_PATTERN },
        summary: { type: 'string', maxLength: 2000 },
        completedChapterIds: {
          type: 'array',
          maxItems: 500,
          items: { type: 'string', pattern: SAFE_ID_PATTERN },
        },
        lastCueId: { type: 'string', pattern: SAFE_ID_PATTERN },
        lastMs: { type: 'integer', minimum: 0 },
      },
    },
    handler: async (args) => {
      const action = args.action;
      if (action === 'rename') {
        const res = await store.renameCourse(args.courseId, args.title);
        return makeToolResult(res);
      }
      if (action === 'delete') {
        const res = await store.deleteCourse(args.courseId);
        return makeToolResult(res);
      }
      if (action === 'update_chapter') {
        const res = await store.updateChapter(args.courseId, {
          chapterId: args.chapterId,
          title: args.title,
          summary: args.summary,
        });
        return makeToolResult(res);
      }
      if (action === 'set_progress') {
        const res = await store.setCourseProgress(args.courseId, {
          lastMs: args.lastMs,
          lastCueId: args.lastCueId,
          completedChapterIds: args.completedChapterIds,
        });
        return makeToolResult(res);
      }
      throw new ToolError('INVALID_INPUT', `不支持的课程操作：${String(action)}`);
    },
  },

  {
    name: 'app_manage_causal',
    description: 'Lists, scans rule candidates, upserts, deletes, converts causal links to flashcards, or exports Mermaid Markdown from the UI.',
    _meta: APP_ONLY_META,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'courseId'],
      properties: {
        action: { type: 'string', enum: ['list', 'candidates', 'upsert', 'delete', 'to_flashcard', 'export_mermaid'] },
        courseId: { type: 'string', pattern: SAFE_ID_PATTERN },
        chapterId: { type: 'string', pattern: SAFE_ID_PATTERN },
        linkId: { type: 'string', pattern: SAFE_ID_PATTERN },
        strict: { type: 'boolean', default: false },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 25 },
        link: { type: 'object' },
        links: { type: 'array', minItems: 1, maxItems: 30, items: { type: 'object' } },
      },
    },
    handler: async (args) => {
      const res = await store.manageCausalGraph(args);
      return makeToolResult(res);
    },
  },
];

runStdioMcpServer({
  serverInfo: { name: 'livedub', version: '0.8.0' },
  tools: TOOLS,
  resources: STATIC_RESOURCES,
  listResources: () => listDynamicResources(store),
  resourceTemplates: RESOURCE_TEMPLATES,
  onReadResource: (uri) => readDynamicResource(store, uri, { readStudyHtml }),
  prompts: PROMPT_DEFINITIONS,
  onGetPrompt: (name, args) => getPromptResult(store, name, args),
});
