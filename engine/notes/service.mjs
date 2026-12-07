/**
 * Notes & Obsidian 同步子系统（从 engine/server.mjs 拆出）。
 *
 * 共享契约（扩展 / macOS App / CLI / 工作台共用）：
 *   VideoRef = { id, title, url?, durationMs? }
 *   Note = { id, video, tMs, body(Markdown<=200KB), quotes?, tags?, imageUrl?, kind?, source, createdAt, updatedAt }
 * 存储：data/notes/<videoSlug>.json；assets: data/notes/assets/；quick: data/notes/quick-YYYY-MM-DD.md；
 * 导出：data/exports/<slug>-<date>.md。只落本地 data/ 或配置的 Obsidian vault 目录，不写密钥；文件名/ID 仅 [A-Za-z0-9._-]。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { PROJECT_ROOT, readJsonIfExists } from '../config.mjs';

export const NOTES_MAX_BODY_BYTES = 200 * 1024;
export const NOTES_MAX_JSON_BYTES = 1024 * 1024;
export const NOTES_ASSET_MAX_BYTES = 4 * 1024 * 1024;
export const NOTES_LIST_LIMIT_DEFAULT = 200;
export const NOTES_LIST_LIMIT_MAX = 500;
export const NOTE_KINDS = Object.freeze(['note', 'outline', 'quick', 'marker', 'visual']);
export const NOTE_SOURCES = Object.freeze(['studio', 'extension', 'macos', 'cli']);
export const SAFE_RESOURCE_NAME_RE = /^[A-Za-z0-9._-]+$/;
export const NOTE_ID_RE = /^[A-Za-z0-9._-]{1,120}$/;
export const NOTE_ASSET_FILE_RE = /^[A-Za-z0-9._-]+\.png$/;
export const NOTES_KIND_LABELS = Object.freeze({
  note: '笔记',
  outline: '课程大纲',
  quick: '快速摘录',
  marker: '标记',
  visual: '图文笔记',
});

export const OBSIDIAN_INDEX_FILE = 'livedub-notes-index.md';
export const OBSIDIAN_DEFAULTS = Object.freeze({
  enabled: false,
  dir: '',
  assetsSubdir: 'livedub-assets',
  autoExport: true,
});
const OBSIDIAN_ASSET_NAME_RE = /^[A-Za-z0-9._-]+\.png$/;
const OBSIDIAN_SUBDIR_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
export const OBSIDIAN_DEBOUNCE_MS = 1000;

export function toProjectRelative(file) {
  if (!file) return null;
  const abs = path.resolve(file);
  const root = path.resolve(PROJECT_ROOT);
  if (abs === root) return '.';
  if (abs.startsWith(root + path.sep)) return path.relative(root, abs).split(path.sep).join('/');
  return abs;
}

export function notesPaths(state) {
  const notesDir = path.join(state.dataDir, 'notes');
  return { notesDir, assetsDir: path.join(notesDir, 'assets'), exportsDir: path.join(state.dataDir, 'exports') };
}

export function ensureDirSync(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

/** 原子写（temp + rename），只写本地 data/ 或配置的 vault 目录 */
export function atomicWriteFileSync(file, data) {
  ensureDirSync(path.dirname(file));
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** video.id -> 安全文件名 slug（保留可读前缀 + sha1 防碰撞/大小写冲突） */
export function notesSlugForVideoId(videoId) {
  const raw = String(videoId ?? '');
  const base = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 80) || 'video';
  return `${base}-${crypto.createHash('sha1').update(raw).digest('hex').slice(0, 10)}`;
}

export function notesFileFor(state, videoId) {
  return path.join(notesPaths(state).notesDir, `${notesSlugForVideoId(videoId)}.json`);
}

export function localDateString(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** 时间戳：HH:MM:SS */
export function formatNoteTimestamp(ms) {
  const total = Math.max(0, Math.round(Number(ms) || 0));
  const hours = Math.floor(total / 3_600_000);
  const minutes = Math.floor((total % 3_600_000) / 60_000);
  const seconds = Math.floor((total % 60_000) / 1000);
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

// ---- 校验/规范化 ----

function noteError(code, message, field) {
  return { ok: false, status: 400, error: { code, message, ...(field ? { field } : {}) } };
}

export function normalizeVideoRef(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return noteError('invalid_video', 'video 必须是对象', 'video');
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || id.length > 200) return noteError('invalid_video', 'video.id 必须是 1-200 字符的字符串', 'video.id');
  const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : id;
  const url = typeof raw.url === 'string' ? raw.url.trim().slice(0, 2000) : '';
  let durationMs;
  if (raw.durationMs != null) {
    const value = Number(raw.durationMs);
    if (!Number.isFinite(value) || value < 0) return noteError('invalid_video', 'video.durationMs 必须是非负数字', 'video.durationMs');
    durationMs = Math.round(value);
  }
  return {
    ok: true,
    video: { id, title: title.slice(0, 300), ...(url ? { url } : {}), ...(durationMs != null ? { durationMs } : {}) },
  };
}

export function normalizeNoteTMs(raw, fallback = 0) {
  if (raw == null) return { ok: true, value: fallback };
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) return noteError('invalid_tms', 'tMs 必须是非负毫秒数', 'tMs');
  return { ok: true, value: Math.round(value) };
}

export function normalizeNoteBody(raw, { allowEmpty = true } = {}) {
  if (typeof raw !== 'string') return noteError('invalid_body', 'body 必须是 Markdown 字符串', 'body');
  if (!allowEmpty && raw.trim().length === 0) return noteError('invalid_body', 'body 不能为空', 'body');
  if (Buffer.byteLength(raw, 'utf8') > NOTES_MAX_BODY_BYTES) {
    return noteError('body_too_large', `body 超过 ${Math.round(NOTES_MAX_BODY_BYTES / 1024)}KB 上限`, 'body');
  }
  return { ok: true, value: raw };
}

export function normalizeNoteQuotes(raw) {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return noteError('invalid_quotes', 'quotes 必须是数组', 'quotes');
  if (raw.length > 50) return noteError('invalid_quotes', 'quotes 最多 50 条', 'quotes');
  const out = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const quote = {};
    for (const key of ['t0Ms', 't1Ms']) {
      if (item[key] == null) continue;
      const value = Number(item[key]);
      if (!Number.isFinite(value) || value < 0) return noteError('invalid_quotes', `quotes.${key} 必须是非负数字`, 'quotes');
      quote[key] = Math.round(value);
    }
    for (const key of ['src', 'dst']) {
      if (typeof item[key] !== 'string' || !item[key].trim()) continue;
      quote[key] = item[key].slice(0, 2000);
    }
    if (Object.keys(quote).length > 0) out.push(quote);
  }
  return { ok: true, value: out };
}

export function normalizeNoteTags(raw) {
  if (raw == null) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return noteError('invalid_tags', 'tags 必须是数组', 'tags');
  if (raw.length > 20) return noteError('invalid_tags', 'tags 最多 20 个', 'tags');
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== 'string') return noteError('invalid_tags', 'tags 每项必须是字符串', 'tags');
    const tag = item.trim();
    if (!tag) continue;
    if (tag.length > 40) return noteError('invalid_tags', '单个 tag 不能超过 40 字符', 'tags');
    if (seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return { ok: true, value: out };
}

export function normalizeNoteImageUrl(raw) {
  if (raw == null || raw === '') return { ok: true, value: undefined };
  if (typeof raw !== 'string') return noteError('invalid_image', 'imageUrl 必须是字符串', 'imageUrl');
  const value = raw.trim();
  if (value.length > 500) return noteError('invalid_image', 'imageUrl 过长', 'imageUrl');
  if (!/^\/api\/notes\/assets\/[A-Za-z0-9._-]+\.png$/.test(value)) {
    return noteError('invalid_image', 'imageUrl 必须指向 /api/notes/assets/<file>.png', 'imageUrl');
  }
  return { ok: true, value };
}

export function normalizeNoteKind(raw, fallback = 'note') {
  if (raw == null || raw === '') return { ok: true, value: fallback };
  if (!NOTE_KINDS.includes(raw)) return noteError('invalid_kind', `kind 必须是 ${NOTE_KINDS.join(' / ')}`, 'kind');
  return { ok: true, value: raw };
}

export function normalizeNoteSource(raw, fallback = 'studio') {
  if (raw == null || raw === '') return { ok: true, value: fallback };
  if (!NOTE_SOURCES.includes(raw)) return noteError('invalid_source', `source 必须是 ${NOTE_SOURCES.join(' / ')}`, 'source');
  return { ok: true, value: raw };
}

/** POST /api/notes 的完整校验 */
export function normalizeNoteCreate(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return noteError('invalid_body', '请求体必须是 JSON 对象');
  const allowed = new Set(['video', 'tMs', 'body', 'quotes', 'tags', 'imageUrl', 'kind', 'source']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) return noteError('unknown_field', `不支持的字段：${key}`, key);
  }
  const videoResult = normalizeVideoRef(input.video);
  if (!videoResult.ok) return videoResult;
  const tMsResult = normalizeNoteTMs(input.tMs, 0);
  if (!tMsResult.ok) return tMsResult;
  const bodyResult = normalizeNoteBody(input.body ?? '');
  if (!bodyResult.ok) return bodyResult;
  const quotesResult = normalizeNoteQuotes(input.quotes);
  if (!quotesResult.ok) return quotesResult;
  const tagsResult = normalizeNoteTags(input.tags);
  if (!tagsResult.ok) return tagsResult;
  const imageResult = normalizeNoteImageUrl(input.imageUrl);
  if (!imageResult.ok) return imageResult;
  const kindResult = normalizeNoteKind(input.kind, 'note');
  if (!kindResult.ok) return kindResult;
  const sourceResult = normalizeNoteSource(input.source, 'studio');
  if (!sourceResult.ok) return sourceResult;
  return {
    ok: true,
    value: {
      video: videoResult.video,
      tMs: tMsResult.value,
      body: bodyResult.value,
      quotes: quotesResult.value,
      tags: tagsResult.value,
      imageUrl: imageResult.value,
      kind: kindResult.value,
      source: sourceResult.value,
    },
  };
}

/** PUT /api/notes/:id 的部分更新校验（白名单，不允许改 video/id/source/createdAt） */
export function normalizeNotePatch(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return noteError('invalid_body', '请求体必须是 JSON 对象');
  const allowed = new Set(['body', 'tMs', 'tags', 'quotes', 'imageUrl', 'kind']);
  const patch = {};
  for (const [key, raw] of Object.entries(input)) {
    if (!allowed.has(key)) return noteError('unknown_field', `不支持的字段：${key}`, key);
    if (key === 'body') {
      const result = normalizeNoteBody(raw);
      if (!result.ok) return result;
      patch.body = result.value;
    } else if (key === 'tMs') {
      const result = normalizeNoteTMs(raw);
      if (!result.ok) return result;
      patch.tMs = result.value;
    } else if (key === 'tags') {
      const result = normalizeNoteTags(raw);
      if (!result.ok) return result;
      patch.tags = result.value;
    } else if (key === 'quotes') {
      const result = normalizeNoteQuotes(raw);
      if (!result.ok) return result;
      patch.quotes = result.value;
    } else if (key === 'imageUrl') {
      const result = normalizeNoteImageUrl(raw);
      if (!result.ok) return result;
      patch.imageUrl = result.value;
    } else if (key === 'kind') {
      const result = normalizeNoteKind(raw);
      if (!result.ok) return result;
      patch.kind = result.value;
    }
  }
  if (Object.keys(patch).length === 0) return noteError('empty_patch', '没有可更新的字段（body/tMs/tags/quotes/imageUrl/kind）');
  return { ok: true, value: patch };
}

// ---- 存储 ----

export function readNotesStore(file) {
  const data = readJsonIfExists(file);
  if (!data || typeof data !== 'object') return { version: 1, video: null, notes: [] };
  const notes = Array.isArray(data.notes)
    ? data.notes.filter((note) => note && typeof note === 'object' && typeof note.id === 'string' && NOTE_ID_RE.test(note.id))
    : [];
  return { version: 1, video: data.video && typeof data.video === 'object' ? data.video : null, notes };
}

export function saveNotesStore(state, file, store) {
  atomicWriteFileSync(file, `${JSON.stringify(store, null, 2)}\n`);
  state.notesStatsCache = null;
}

/** 同一文件的写操作串行化（并发写不丢数据） */
export function withNotesFileQueue(state, file, task) {
  const previous = state.noteQueues.get(file) ?? Promise.resolve();
  const run = previous.then(task, task);
  const chained = run.then(
    () => undefined,
    () => undefined,
  );
  const tracked = chained.finally(() => {
    if (state.noteQueues.get(file) === tracked) state.noteQueues.delete(file);
  });
  state.noteQueues.set(file, tracked);
  return run;
}

export function listNotesStoreFiles(state) {
  const { notesDir } = notesPaths(state);
  let names = [];
  try {
    names = fs.readdirSync(notesDir).filter((name) => name.endsWith('.json') && SAFE_RESOURCE_NAME_RE.test(name) && !name.includes('..'));
  } catch {
    names = [];
  }
  return names.map((name) => path.join(notesDir, name));
}

export function readAllNoteEntries(state) {
  const entries = [];
  for (const file of listNotesStoreFiles(state)) {
    const store = readNotesStore(file);
    for (const note of store.notes) {
      const video = note.video && typeof note.video === 'object' ? note.video : store.video;
      if (!video || typeof video.id !== 'string') continue;
      entries.push({ file, store, note: { ...note, video } });
    }
  }
  return entries;
}

export function findNoteEntry(state, id) {
  if (!NOTE_ID_RE.test(String(id ?? '')) || String(id).includes('..')) return null;
  for (const file of listNotesStoreFiles(state)) {
    const store = readNotesStore(file);
    const index = store.notes.findIndex((note) => note.id === id);
    if (index >= 0) return { file, store, note: store.notes[index], index };
  }
  return null;
}

export function getNotesStats(state) {
  const now = Date.now();
  if (state.notesStatsCache && now - state.notesStatsCache.at < 3000) return state.notesStatsCache.value;
  const { notesDir, exportsDir } = notesPaths(state);
  let videos = 0;
  let count = 0;
  for (const file of listNotesStoreFiles(state)) {
    const store = readNotesStore(file);
    if (store.notes.length === 0) continue;
    videos += 1;
    count += store.notes.length;
  }
  const value = {
    count,
    videos,
    notesDir: toProjectRelative(notesDir),
    exportsDir: toProjectRelative(exportsDir),
    assetsDir: toProjectRelative(path.join(notesDir, 'assets')),
  };
  state.notesStatsCache = { at: now, value };
  return value;
}

export function buildNotesListPayload(state, { videoId = '', q = '', limit = NOTES_LIST_LIMIT_DEFAULT } = {}) {
  const entries = readAllNoteEntries(state);
  const videosMap = new Map();
  for (const { note } of entries) {
    const video = note.video;
    const summary = videosMap.get(video.id) ?? { video, count: 0, updatedAt: null };
    summary.count += 1;
    if (!summary.updatedAt || String(note.updatedAt ?? '') > summary.updatedAt) summary.updatedAt = note.updatedAt ?? null;
    summary.video = { ...video, ...(video.title ? { title: video.title } : {}) };
    videosMap.set(video.id, summary);
  }
  const videos = [...videosMap.values()].sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
  let notes = entries.map((entry) => entry.note);
  if (videoId) notes = notes.filter((note) => note.video?.id === String(videoId));
  const needle = String(q ?? '').trim().toLowerCase();
  if (needle) {
    notes = notes.filter((note) => {
      const haystack = [
        note.body ?? '',
        ...(Array.isArray(note.quotes) ? note.quotes.flatMap((quote) => [quote?.src ?? '', quote?.dst ?? '']) : []),
        ...(Array.isArray(note.tags) ? note.tags : []),
      ].join('\n');
      return haystack.toLowerCase().includes(needle);
    });
  }
  notes.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
  const parsedLimit = Number(limit);
  const capped = Math.min(NOTES_LIST_LIMIT_MAX, Math.max(1, Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.floor(parsedLimit) : NOTES_LIST_LIMIT_DEFAULT));
  return { videos, notes: notes.slice(0, capped), total: notes.length };
}

// ---- Markdown 导出 / quick 追加 ----

export function buildQuoteMarkdown(quotes = []) {
  const lines = [];
  for (const quote of Array.isArray(quotes) ? quotes : []) {
    if (quote?.src) lines.push(`> 原文：${String(quote.src).trim()}`);
    if (quote?.dst) lines.push(`> 译文：${String(quote.dst).trim()}`);
    if ((!quote?.src && !quote?.dst) && (quote?.t0Ms != null || quote?.t1Ms != null)) {
      lines.push(`> 时间：${formatNoteTimestamp(quote.t0Ms ?? quote.t1Ms ?? 0)}`);
    }
  }
  return lines;
}

export function buildNoteMarkdown(note) {
  const lines = [];
  const kindLabel = NOTES_KIND_LABELS[note.kind] ?? note.kind ?? '笔记';
  lines.push(`## [${formatNoteTimestamp(note.tMs)}](?t=${Math.round(Number(note.tMs) || 0)}) · ${kindLabel}`);
  lines.push('');
  const body = String(note.body ?? '').trim();
  lines.push(body || '（空笔记）');
  lines.push('');
  for (const quoteLine of buildQuoteMarkdown(note.quotes)) lines.push(quoteLine);
  if (Array.isArray(note.tags) && note.tags.length > 0) lines.push(`标签：${note.tags.join('、')}`);
  if (note.imageUrl) lines.push(`![截图](${note.imageUrl})`);
  lines.push('');
  return lines.join('\n');
}

export function buildVideoHeader(video, noteCount, { forExport = false, forObsidian = false } = {}) {
  const date = localDateString();
  const lines = [
    '---',
    `title: ${JSON.stringify(String(video?.title ?? video?.id ?? 'livedub 笔记'))}`,
    `videoId: ${JSON.stringify(String(video?.id ?? ''))}`,
    ...(video?.url ? [`url: ${JSON.stringify(String(video.url))}`] : []),
    `date: ${date}`,
    `langFrom: ${JSON.stringify('en')}`,
    `langTo: ${JSON.stringify('zh')}`,
    `notes: ${noteCount}`,
    `generatedBy: ${JSON.stringify('livedub')}`,
    ...(forObsidian ? [`source: ${JSON.stringify('livedub')}`, 'tags: [livedub, video-notes]'] : []),
    '---',
    '',
    `# ${String(video?.title ?? video?.id ?? 'livedub 笔记')}`,
    '',
  ];
  if (video?.url) lines.push(`> 视频：${video.url}`);
  if (video?.durationMs) lines.push(`> 时长：${formatNoteTimestamp(video.durationMs)}`);
  if (video?.url || video?.durationMs) lines.push('');
  if (noteCount === 0) {
    lines.push('（还没有笔记）');
    lines.push('');
  }
  return lines;
}

export function buildVideoNotesMarkdown(state, videoId, { forObsidian = false, videoHint = null } = {}) {
  const id = String(videoId ?? '');
  const notes = readAllNoteEntries(state)
    .map((entry) => entry.note)
    .filter((note) => note.video?.id === id)
    .sort((a, b) => (Number(a.tMs) || 0) - (Number(b.tMs) || 0));
  const video = notes[0]?.video ?? (videoHint && typeof videoHint === 'object' ? videoHint : { id, title: id });
  const lines = buildVideoHeader(video, notes.length, { forExport: true, forObsidian });
  for (const note of notes) lines.push(buildNoteMarkdown(note));
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

export function buildQuickBlock({ video, tMs, text, quotes, tags, source }) {
  const lines = [`### ${formatNoteTimestamp(tMs)} · ${String(video.title ?? video.id)}`, ''];
  lines.push(`- 视频：${video.url ? `[${String(video.url)}](${String(video.url)})` : '`' + String(video.id) + '`'}`);
  lines.push(`- 时间戳：[${formatNoteTimestamp(tMs)}](?t=${Math.round(tMs)})（tMs=${Math.round(tMs)}）`);
  lines.push(`- 来源：${source}`);
  if (Array.isArray(tags) && tags.length > 0) lines.push(`- 标签：${tags.join('、')}`);
  lines.push('');
  lines.push(String(text ?? '').trim() || '（空摘录）');
  for (const quoteLine of buildQuoteMarkdown(quotes)) lines.push(quoteLine);
  lines.push('', '');
  return lines.join('\n');
}

function defaultSendJson(res, status, payload, { head = false } = {}) {
  if (res.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  });
  res.end(head ? undefined : body);
}

function sendApiErrorPayload(res, status, error, sendJson) {
  return sendJson(res, status, { ok: false, error: error.code, message: error.message, ...(error.field ? { field: error.field } : {}) });
}

function sendMarkdownPayload(res, filename, markdown, { head = false } = {}) {
  const body = Buffer.from(String(markdown ?? ''), 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/markdown; charset=utf-8',
    'Content-Length': body.length,
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Cache-Control': 'no-store',
  });
  res.end(head ? undefined : body);
}

function readLimitedStream(req, { limit, drainMultiplier, tooLargeMessage, errorMessage }) {
  return new Promise((resolve) => {
    let size = 0;
    let settled = false;
    let tooLarge = false;
    const chunks = [];
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      // 超限后继续把剩余 body 读完再回 413，避免客户端收到 socket reset（本地大笔记/攻击请求都更可控）
      if (tooLarge) {
        if (size > limit * drainMultiplier) {
          finish({ ok: false, status: 413, error: { code: 'body_too_large', message: tooLargeMessage } });
          try {
            req.destroy();
          } catch {
            /* ignore */
          }
        }
        return;
      }
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      if (tooLarge) {
        return finish({ ok: false, status: 413, error: { code: 'body_too_large', message: tooLargeMessage } });
      }
      finish({ ok: true, buffer: Buffer.concat(chunks) });
    });
    req.on('error', () => finish({ ok: false, status: 400, error: { code: 'bad_request', message: errorMessage } }));
  });
}

export async function readJsonBodyForNotes(req, limit = NOTES_MAX_JSON_BYTES) {
  const res = await readLimitedStream(req, {
    limit,
    drainMultiplier: 8,
    tooLargeMessage: `请求体超过 ${Math.round(limit / 1024)}KB 上限`,
    errorMessage: '读取请求体失败',
  });
  if (!res.ok) return res;
  const raw = res.buffer.toString('utf8');
  if (!raw.trim()) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false, status: 400, error: { code: 'invalid_json', message: '请求体不是合法 JSON' } };
  }
}

export function readRawBodyForNotes(req, limit = NOTES_ASSET_MAX_BYTES) {
  return readLimitedStream(req, {
    limit,
    drainMultiplier: 4,
    tooLargeMessage: `截图超过 ${Math.round(limit / 1024 / 1024)}MB 上限`,
    errorMessage: '读取截图失败',
  });
}

// ---------------------------------------------------- Obsidian 目录同步（v0.6）
// 配置：state.config.notes.obsidian = { enabled, dir, assetsSubdir, autoExport }
// 只写配置指定目录（及 assetsSubdir）；原子写；不写密钥；不跟随 ..

export function expandHomePath(rawDir) {
  const value = String(rawDir ?? '').trim();
  if (!value) return '';
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2));
  return value;
}

export function isSafeObsidianSubdir(subdir) {
  const normalized = String(subdir ?? '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized) return false;
  return normalized.split('/').every((segment) => OBSIDIAN_SUBDIR_SEGMENT_RE.test(segment) && segment !== '.' && segment !== '..');
}

export function resolveObsidianConfig(state) {
  const raw = state.config?.notes?.obsidian ?? {};
  const enabled = raw.enabled === true;
  const dirRaw = typeof raw.dir === 'string' ? raw.dir.trim() : '';
  const dir = expandHomePath(dirRaw);
  const assetsSubdirRaw = typeof raw.assetsSubdir === 'string' && raw.assetsSubdir.trim() ? raw.assetsSubdir.trim() : OBSIDIAN_DEFAULTS.assetsSubdir;
  const assetsSubdir = String(assetsSubdirRaw).replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  const autoExport = raw.autoExport !== false;
  const dirValid = Boolean(dir) && path.isAbsolute(dir);
  const subdirValid = isSafeObsidianSubdir(assetsSubdir);
  let reason = '';
  if (!enabled) reason = 'obsidian.enabled=false';
  else if (!dir) reason = 'notes.obsidian.dir 未配置';
  else if (!dirValid) reason = `notes.obsidian.dir 必须是绝对路径（支持 ~）：${dir}`;
  else if (!subdirValid) reason = `notes.obsidian.assetsSubdir 非法：${assetsSubdir}`;
  return {
    enabled,
    configured: Boolean(enabled && dirValid && subdirValid),
    dir,
    dirRaw,
    assetsSubdir,
    autoExport,
    reason,
  };
}

export function obsidianUnavailableError(cfg) {
  const error = new Error(
    `Obsidian 未启用/未正确配置（notes.obsidian：${cfg?.reason || '未配置'}）：在 config/livedub.config.json 设置 ` +
      '"notes": {"obsidian": {"enabled": true, "dir": "~/Obsidian/课程", "assetsSubdir": "livedub-assets", "autoExport": true}}，然后重启引擎。',
  );
  error.status = 409;
  error.code = 'obsidian_not_configured';
  return error;
}

export function obsidianWriteError(message, cause) {
  const error = new Error(`${message}${cause ? `：${cause?.message ?? cause}` : ''}`);
  error.status = 500;
  error.code = 'obsidian_write_failed';
  return error;
}

export function buildObsidianStatus(state) {
  const cfg = resolveObsidianConfig(state);
  let exists = false;
  try {
    exists = Boolean(cfg.dir) && fs.statSync(cfg.dir).isDirectory();
  } catch {
    exists = false;
  }
  return {
    ok: true,
    enabled: cfg.enabled,
    configured: cfg.configured,
    dir: cfg.dir || '',
    dirRaw: cfg.dirRaw,
    exists,
    autoExport: cfg.autoExport,
    assetsSubdir: cfg.assetsSubdir,
    indexPath: state.obsidianIndexPath ?? (cfg.dir ? path.join(cfg.dir, OBSIDIAN_INDEX_FILE) : null),
    lastSyncedAt: state.obsidianLastSyncedAt ?? null,
    lastPath: state.obsidianLastPath ?? null,
    lastError: state.obsidianLastError ?? null,
    reason: cfg.reason,
  };
}

export const getObsidianStatus = buildObsidianStatus;

function sanitizeVaultTitle(title, fallback) {
  const cleaned = String(title ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s-]+/, '')
    .trim()
    .slice(0, 80)
    .trim();
  if (cleaned) return cleaned;
  const fallbackTitle = String(fallback ?? 'video')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-')
    .trim()
    .slice(0, 60);
  return fallbackTitle || 'video';
}

/** 生成 Obsidian 文件名：<安全标题>-<YYYY-MM-DD>.md（同名覆盖） */
function obsidianFilename(video) {
  return `${sanitizeVaultTitle(video?.title, video?.id)}-${localDateString()}.md`;
}

function videoForNotesExport(state, videoId, videoHint = null) {
  const id = String(videoId ?? '');
  const notes = readAllNoteEntries(state)
    .map((entry) => entry.note)
    .filter((note) => note.video?.id === id);
  return notes[0]?.video ?? (videoHint && typeof videoHint === 'object' ? videoHint : { id, title: id });
}

function ensureObsidianDirs(cfg) {
  try {
    fs.mkdirSync(cfg.dir, { recursive: true });
    fs.mkdirSync(path.join(cfg.dir, cfg.assetsSubdir), { recursive: true });
  } catch (err) {
    throw obsidianWriteError(`创建 Obsidian 目录失败（${cfg.dir}）`, err);
  }
}

/** 复制正文引用的 data/notes/assets PNG 到 vault assetsSubdir，并把 Markdown 引用改为 vault 相对路径 */
function copyObsidianAssets(state, cfg, markdown) {
  const { assetsDir } = notesPaths(state);
  const destDir = path.join(cfg.dir, cfg.assetsSubdir);
  const names = [...new Set([...String(markdown).matchAll(/\/api\/notes\/assets\/([A-Za-z0-9._-]+\.png)/g)].map((match) => match[1]))];
  let assetsCopied = 0;
  let output = String(markdown);
  for (const name of names) {
    if (!OBSIDIAN_ASSET_NAME_RE.test(name) || name.includes('..')) continue;
    const source = path.resolve(assetsDir, name);
    if (!source.startsWith(path.resolve(assetsDir) + path.sep)) continue;
    let stat;
    try {
      stat = fs.statSync(source);
    } catch {
      continue;
    }
    if (!stat.isFile()) continue;
    try {
      fs.copyFileSync(source, path.join(destDir, name));
      assetsCopied += 1;
    } catch {
      continue;
    }
    output = output.split(`/api/notes/assets/${name}`).join(`${cfg.assetsSubdir}/${name}`);
  }
  return { markdown: output, assetsCopied };
}

function formatObsidianTimestamp(iso) {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '—';
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function buildObsidianIndexMarkdown(state) {
  const entries = readAllNoteEntries(state);
  const courses = new Map();
  for (const entry of entries) {
    const video = entry.note.video;
    const id = String(video.id);
    const current = courses.get(id) ?? { video, count: 0, updatedAt: '' };
    current.count += 1;
    if (String(entry.note.updatedAt ?? '') > current.updatedAt) current.updatedAt = String(entry.note.updatedAt ?? '');
    if (!current.video.title && video.title) current.video = { ...current.video, ...video };
    courses.set(id, current);
  }
  const list = [...courses.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const lines = [];
  lines.push('# livedub 笔记索引');
  lines.push('');
  lines.push(`> 最后同步：${formatObsidianTimestamp(new Date().toISOString())} · 由 livedub 自动生成（笔记只在本机）`);
  lines.push('');
  lines.push('## 课程');
  lines.push('');
  if (list.length === 0) lines.push('（还没有课程笔记）');
  for (const course of list) {
    const title = sanitizeVaultTitle(course.video.title, course.video.id);
    const filename = obsidianFilename(course.video);
    lines.push(`- [${title}](<${filename}>) · ${course.count} 条笔记`);
    lines.push(`  - 视频：${course.video.url ? String(course.video.url) : '（本地文件）'}`);
    lines.push(`  - 最后更新：${formatObsidianTimestamp(course.updatedAt)}`);
  }
  lines.push('');
  lines.push('---');
  lines.push('由 `livedub` 工作台导出；每篇课程笔记含 front matter（source: livedub）。');
  lines.push('');
  return lines.join('\n');
}

function buildObsidianMarkdown(state, videoId, videoHint = null) {
  return buildVideoNotesMarkdown(state, videoId, { forObsidian: true, videoHint });
}

/** 执行 Obsidian 导出（手动/自动共用；调用方负责串行化） */
export async function exportObsidianNotes(state, videoId, videoHint = null) {
  const cfg = resolveObsidianConfig(state);
  if (!cfg.configured) throw obsidianUnavailableError(cfg);
  ensureObsidianDirs(cfg);
  const video = videoForNotesExport(state, videoId, videoHint);
  let markdown = buildObsidianMarkdown(state, videoId, videoHint);
  const copied = copyObsidianAssets(state, cfg, markdown);
  markdown = copied.markdown;
  const filename = obsidianFilename(video);
  const file = path.join(cfg.dir, filename);
  const indexPath = path.join(cfg.dir, OBSIDIAN_INDEX_FILE);
  try {
    atomicWriteFileSync(file, markdown);
    atomicWriteFileSync(indexPath, buildObsidianIndexMarkdown(state));
  } catch (err) {
    state.obsidianLastError = String(err?.message ?? err);
    throw obsidianWriteError(`写入 Obsidian 目录失败（${cfg.dir}）`, err);
  }
  state.obsidianLastSyncedAt = new Date().toISOString();
  state.obsidianLastPath = file;
  state.obsidianIndexPath = indexPath;
  state.obsidianLastError = '';
  state.log(`Obsidian 同步 -> ${file}（${copied.assetsCopied} 个截图）`);
  return {
    ok: true,
    target: 'obsidian',
    path: file,
    indexPath,
    assetsCopied: copied.assetsCopied,
    bytes: Buffer.byteLength(markdown, 'utf8'),
  };
}

export const exportToObsidian = exportObsidianNotes;

/** 所有 Obsidian 导出串行（避免 index.md 并发覆盖） */
export function runObsidianExportSerialized(state, videoId, videoHint = null) {
  const run = state.obsidianQueue.then(() => exportObsidianNotes(state, videoId, videoHint));
  state.obsidianQueue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** notes CRUD/quick 成功后按 videoId debounce 自动导出；失败只记日志，不影响保存 */
export function scheduleObsidianAutoExport(state, videoId, videoHint = null) {
  const cfg = resolveObsidianConfig(state);
  if (!videoId || !cfg.enabled || !cfg.configured || !cfg.autoExport) return null;
  const existing = state.obsidianTimers.get(videoId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    state.obsidianTimers.delete(videoId);
    runObsidianExportSerialized(state, videoId, videoHint)
      .then((result) => {
        state.log(`Obsidian 自动同步 ${videoId} -> ${result.path}`);
      })
      .catch((err) => {
        state.obsidianLastError = String(err?.message ?? err);
        state.log(`Obsidian 自动同步失败（不影响笔记保存）：${err?.message ?? err}`);
      });
  }, Math.max(0, Number(state.obsidianDebounceMs) || 0));
  timer.unref?.();
  state.obsidianTimers.set(videoId, timer);
  return { scheduled: true, debounceMs: Math.max(0, Number(state.obsidianDebounceMs) || 0) };
}

export function clearObsidianTimers(state) {
  for (const timer of state.obsidianTimers.values()) clearTimeout(timer);
  state.obsidianTimers.clear();
}

// ---- 请求处理 ----

async function appendNoteRecord(state, file, { video, tMs, body, kind, source, quotes, tags, imageUrl }) {
  return withNotesFileQueue(state, file, () => {
    const store = readNotesStore(file);
    const now = new Date().toISOString();
    const note = {
      id: `n_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`,
      video,
      tMs,
      body,
      kind,
      source,
      ...(quotes.length > 0 ? { quotes } : {}),
      ...(tags.length > 0 ? { tags } : {}),
      ...(imageUrl ? { imageUrl } : {}),
      createdAt: now,
      updatedAt: now,
    };
    store.video = video;
    store.notes.push(note);
    saveNotesStore(state, file, store);
    return note;
  });
}

export async function handleNotesRequest(
  state,
  req,
  res,
  { method, pathname, url, sendJson: sendJsonHelper, toProjectRelative: toProjectRelativeHelper } = {},
) {
  const sendJson = typeof sendJsonHelper === 'function' ? sendJsonHelper : defaultSendJson;
  const toRelative = typeof toProjectRelativeHelper === 'function' ? toProjectRelativeHelper : toProjectRelative;
  const head = method === 'HEAD';

  if (pathname === '/api/notes') {
    if (method === 'GET' || method === 'HEAD') {
      const payload = buildNotesListPayload(state, {
        videoId: url.searchParams.get('videoId') ?? '',
        q: url.searchParams.get('q') ?? '',
        limit: url.searchParams.get('limit') ?? NOTES_LIST_LIMIT_DEFAULT,
      });
      return sendJson(res, 200, { ok: true, ...payload }, { head });
    }
    const parsed = await readJsonBodyForNotes(req);
    if (!parsed.ok) return sendJson(res, parsed.status, { ok: false, error: parsed.error.code, message: parsed.error.message });
    const normalized = normalizeNoteCreate(parsed.value);
    if (!normalized.ok) return sendApiErrorPayload(res, normalized.status, normalized.error, sendJson);
    const value = normalized.value;
    const file = notesFileFor(state, value.video.id);
    const result = await appendNoteRecord(state, file, value);
    state.log(`笔记创建 ${result.id}（${toRelative(file)}，${result.body.length} 字符）`);
    const obsidian = scheduleObsidianAutoExport(state, result.video?.id);
    return sendJson(res, 200, { ok: true, note: result, ...(obsidian ? { obsidian } : {}) });
  }

  if (pathname === '/api/notes/quick') {
    const parsed = await readJsonBodyForNotes(req);
    if (!parsed.ok) return sendJson(res, parsed.status, { ok: false, error: parsed.error.code, message: parsed.error.message });
    const input = parsed.value && typeof parsed.value === 'object' ? parsed.value : {};
    for (const key of Object.keys(input)) {
      if (!['video', 'tMs', 'text', 'quotes', 'source', 'tags', 'imageUrl'].includes(key)) {
        return sendApiErrorPayload(res, 400, { code: 'unknown_field', message: `不支持的字段：${key}`, field: key }, sendJson);
      }
    }
    const videoResult = normalizeVideoRef(input.video);
    if (!videoResult.ok) return sendApiErrorPayload(res, videoResult.status, videoResult.error, sendJson);
    const tMsResult = normalizeNoteTMs(input.tMs, 0);
    if (!tMsResult.ok) return sendApiErrorPayload(res, tMsResult.status, tMsResult.error, sendJson);
    if (typeof input.text !== 'string') return sendApiErrorPayload(res, 400, { code: 'invalid_text', message: 'text 必须是字符串', field: 'text' }, sendJson);
    if (Buffer.byteLength(input.text, 'utf8') > NOTES_MAX_BODY_BYTES) {
      return sendApiErrorPayload(res, 400, { code: 'text_too_large', message: 'text 超过 200KB 上限', field: 'text' }, sendJson);
    }
    const quotesResult = normalizeNoteQuotes(input.quotes);
    if (!quotesResult.ok) return sendApiErrorPayload(res, quotesResult.status, quotesResult.error, sendJson);
    const tagsResult = normalizeNoteTags(input.tags);
    if (!tagsResult.ok) return sendApiErrorPayload(res, tagsResult.status, tagsResult.error, sendJson);
    const sourceResult = normalizeNoteSource(input.source, 'extension');
    if (!sourceResult.ok) return sendApiErrorPayload(res, sourceResult.status, sourceResult.error, sendJson);
    const imageResult = normalizeNoteImageUrl(input.imageUrl);
    if (!imageResult.ok) return sendApiErrorPayload(res, imageResult.status, imageResult.error, sendJson);
    const { notesDir } = notesPaths(state);
    const date = localDateString();
    const file = path.join(notesDir, `quick-${date}.md`);
    const markdown = buildQuickBlock({
      video: videoResult.video,
      tMs: tMsResult.value,
      text: input.text,
      quotes: quotesResult.value,
      tags: tagsResult.value,
      source: sourceResult.value,
    });
    // 关键：quick 同时写入 per-video 笔记库（kind:'quick'），这样工作台笔记面板 /
    // GET /api/notes / 导出都能看到扩展、macOS、CLI 的快捷笔记；每日 markdown 照旧追加。
    const noteFile = notesFileFor(state, videoResult.video.id);
    const created = await appendNoteRecord(state, noteFile, {
      video: videoResult.video,
      tMs: tMsResult.value,
      body: input.text,
      kind: 'quick',
      source: sourceResult.value,
      quotes: quotesResult.value,
      tags: tagsResult.value,
      imageUrl: imageResult.value,
    });
    await withNotesFileQueue(state, file, () => {
      ensureDirSync(notesDir);
      let prefix = '';
      let existing = '';
      try {
        existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
      } catch {
        existing = '';
      }
      if (!existing) prefix = `# livedub 快速摘录 · ${date}\n\n`;
      else if (!existing.endsWith('\n')) prefix = '\n';
      fs.appendFileSync(file, `${prefix}${markdown}`);
    });
    state.log(`快速摘录 ${created.id}（${toRelative(noteFile)} + ${toRelative(file)}）`);
    const obsidian = scheduleObsidianAutoExport(state, created.video?.id);
    return sendJson(res, 200, { ok: true, path: toRelative(file), markdown, note: created, ...(obsidian ? { obsidian } : {}) });
  }

  if (pathname === '/api/notes/assets') {
    const contentType = String(req.headers['content-type'] ?? '').toLowerCase();
    if (!contentType.startsWith('image/png')) {
      return sendJson(res, 415, { ok: false, error: 'unsupported_media_type', message: '截图必须以 image/png 上传' });
    }
    const parsed = await readRawBodyForNotes(req);
    if (!parsed.ok) return sendJson(res, parsed.status, { ok: false, error: parsed.error.code, message: parsed.error.message });
    const buffer = parsed.buffer;
    if (buffer.length < 8 || buffer[0] !== 0x89 || buffer.toString('latin1', 1, 4) !== 'PNG') {
      return sendJson(res, 400, { ok: false, error: 'invalid_png', message: '文件不是合法 PNG' });
    }
    const { assetsDir } = notesPaths(state);
    const file = `img_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}.png`;
    try {
      ensureDirSync(assetsDir);
      atomicWriteFileSync(path.join(assetsDir, file), buffer);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: 'persist_failed', message: `保存截图失败：${err?.message ?? err}` });
    }
    state.log(`笔记截图已保存 data/notes/assets/${file}（${buffer.length} 字节）`);
    return sendJson(res, 200, { ok: true, url: `/api/notes/assets/${file}`, size: buffer.length });
  }

  if (pathname.startsWith('/api/notes/assets/')) {
    const raw = pathname.slice('/api/notes/assets/'.length);
    let name;
    try {
      name = decodeURIComponent(raw);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid_name', message: '文件名编码非法' });
    }
    if (!NOTE_ASSET_FILE_RE.test(name) || name.includes('..')) {
      return sendJson(res, 403, { ok: false, error: 'forbidden', message: '截图文件名非法' });
    }
    const file = path.join(notesPaths(state).assetsDir, name);
    let stat;
    try {
      stat = fs.statSync(file);
    } catch {
      return sendJson(res, 404, { ok: false, error: 'not_found', message: '截图不存在' });
    }
    if (!stat.isFile()) return sendJson(res, 404, { ok: false, error: 'not_found', message: '截图不存在' });
    res.writeHead(200, {
      'Content-Type': 'image/png',
      'Content-Length': stat.size,
      'Cache-Control': 'private, max-age=3600',
    });
    if (head) return res.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => res.destroy());
    return stream.pipe(res);
  }

  if (pathname === '/api/notes/obsidian/status') {
    if (method === 'GET' || method === 'HEAD') return sendJson(res, 200, buildObsidianStatus(state), { head });
    return sendJson(res, 405, { ok: false, error: 'method_not_allowed', message: 'Obsidian 状态只支持 GET' });
  }

  if (pathname === '/api/notes/export.md') {
    const videoId = String(url.searchParams.get('videoId') ?? '').trim();
    if (!videoId) return sendJson(res, 400, { ok: false, error: 'missing_video_id', message: '需要 ?videoId=' });
    if (videoId.length > 200) return sendJson(res, 400, { ok: false, error: 'invalid_video_id', message: 'videoId 过长' });
    const markdown = buildVideoNotesMarkdown(state, videoId);
    const filename = `${notesSlugForVideoId(videoId)}-${localDateString()}.md`;
    return sendMarkdownPayload(res, filename, markdown, { head });
  }

  if (pathname === '/api/notes/export') {
    const parsed = await readJsonBodyForNotes(req);
    if (!parsed.ok) return sendJson(res, parsed.status, { ok: false, error: parsed.error.code, message: parsed.error.message });
    const videoId = typeof parsed.value?.videoId === 'string' ? parsed.value.videoId.trim() : '';
    if (!videoId) return sendJson(res, 400, { ok: false, error: 'missing_video_id', message: '需要 videoId' });
    if (videoId.length > 200) return sendJson(res, 400, { ok: false, error: 'invalid_video_id', message: 'videoId 过长' });
    const target = parsed.value?.target === undefined ? 'default' : parsed.value.target;
    if (target !== 'default' && target !== 'obsidian') {
      return sendJson(res, 400, { ok: false, error: 'invalid_target', message: "target 只能是 'default' 或 'obsidian'" });
    }
    if (target === 'obsidian') {
      try {
        const result = await runObsidianExportSerialized(state, videoId);
        return sendJson(res, 200, result);
      } catch (err) {
        return sendJson(res, err?.status ?? 500, {
          ok: false,
          error: err?.code ?? 'obsidian_write_failed',
          message: String(err?.message ?? err),
        });
      }
    }
    const markdown = buildVideoNotesMarkdown(state, videoId);
    const { exportsDir } = notesPaths(state);
    const filename = `${notesSlugForVideoId(videoId)}-${localDateString()}.md`;
    const file = path.join(exportsDir, filename);
    try {
      ensureDirSync(exportsDir);
      atomicWriteFileSync(file, markdown);
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: 'persist_failed', message: `导出失败：${err?.message ?? err}` });
    }
    state.log(`笔记导出 -> ${toRelative(file)}（${markdown.length} 字符）`);
    return sendJson(res, 200, { ok: true, target: 'default', path: toRelative(file), bytes: Buffer.byteLength(markdown, 'utf8') });
  }

  // /api/notes/:id —— PUT / DELETE
  if (pathname.startsWith('/api/notes/')) {
    const rawId = pathname.slice('/api/notes/'.length);
    if (!rawId || rawId.includes('/')) {
      return sendJson(res, 404, { ok: false, error: 'not_found', message: '笔记路由不存在' });
    }
    let id;
    try {
      id = decodeURIComponent(rawId);
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid_id', message: '笔记 id 编码非法' });
    }
    if (!NOTE_ID_RE.test(id) || id.includes('..')) {
      return sendJson(res, 400, { ok: false, error: 'invalid_id', message: '笔记 id 非法（仅允许 A-Za-z0-9._-）' });
    }
    if (method === 'PUT') {
      const parsed = await readJsonBodyForNotes(req);
      if (!parsed.ok) return sendJson(res, parsed.status, { ok: false, error: parsed.error.code, message: parsed.error.message });
      const patchResult = normalizeNotePatch(parsed.value);
      if (!patchResult.ok) return sendApiErrorPayload(res, patchResult.status, patchResult.error, sendJson);
      const found = findNoteEntry(state, id);
      if (!found) return sendJson(res, 404, { ok: false, error: 'not_found', message: '笔记不存在' });
      const patch = patchResult.value;
      const updated = await withNotesFileQueue(state, found.file, () => {
        const store = readNotesStore(found.file);
        const note = store.notes.find((item) => item.id === id);
        if (!note) return null;
        if (patch.body !== undefined) note.body = patch.body;
        if (patch.tMs !== undefined) note.tMs = patch.tMs;
        if (patch.tags !== undefined) note.tags = patch.tags;
        if (patch.quotes !== undefined) note.quotes = patch.quotes;
        if (patch.imageUrl !== undefined) {
          if (patch.imageUrl) note.imageUrl = patch.imageUrl;
          else delete note.imageUrl;
        }
        if (patch.kind !== undefined) note.kind = patch.kind;
        note.updatedAt = new Date().toISOString();
        saveNotesStore(state, found.file, store);
        return note;
      });
      if (!updated) return sendJson(res, 404, { ok: false, error: 'not_found', message: '笔记不存在' });
      const obsidian = scheduleObsidianAutoExport(state, updated.video?.id);
      return sendJson(res, 200, { ok: true, note: updated, ...(obsidian ? { obsidian } : {}) });
    }
    if (method === 'DELETE') {
      const found = findNoteEntry(state, id);
      if (!found) return sendJson(res, 404, { ok: false, error: 'not_found', message: '笔记不存在' });
      await withNotesFileQueue(state, found.file, () => {
        const store = readNotesStore(found.file);
        const index = store.notes.findIndex((item) => item.id === id);
        if (index < 0) return;
        store.notes.splice(index, 1);
        if (store.notes.length === 0) {
          try {
            fs.unlinkSync(found.file);
          } catch {
            /* ignore */
          }
          state.notesStatsCache = null;
        } else {
          saveNotesStore(state, found.file, store);
        }
      });
      state.log(`笔记删除 ${id}`);
      const obsidian = scheduleObsidianAutoExport(state, found.note?.video?.id ?? found.store?.video?.id, found.note?.video ?? found.store?.video ?? null);
      return sendJson(res, 200, { ok: true, deleted: true, ...(obsidian ? { obsidian } : {}) });
    }
  }

  return sendJson(res, 404, { ok: false, error: 'not_found', message: '笔记路由不存在' });
}

/** /api/notes 系列允许的方法（用于全局 405/OPTIONS 判定） */
export function allowedNotesMethodsForPath(pathname) {
  if (pathname === '/api/notes') return ['GET', 'HEAD', 'POST'];
  if (pathname === '/api/notes/quick') return ['POST'];
  if (pathname === '/api/notes/assets') return ['POST'];
  if (pathname.startsWith('/api/notes/assets/')) return ['GET', 'HEAD'];
  if (pathname === '/api/notes/export') return ['POST'];
  if (pathname === '/api/notes/export.md') return ['GET', 'HEAD'];
  if (pathname === '/api/notes/obsidian/status') return ['GET', 'HEAD'];
  if (pathname.startsWith('/api/notes/')) return ['PUT', 'DELETE'];
  return ['GET', 'HEAD'];
}
