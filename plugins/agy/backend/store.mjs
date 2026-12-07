import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { ToolError } from './mcp-stdio.mjs';
import { normalizeLoopbackEngineUrl } from './engine-bridge.mjs';
import { makeCardId, reviewLeitnerCard, summarizeFlashcards } from './flashcards.mjs';
import {
  buildFlashcardFromCausalLink,
  extractCausalCandidates,
  renderCausalMarkdown,
  renderCausalMermaid,
  summarizeCausalLinks,
  verifyAndNormalizeCausalLink,
} from './causal.mjs';

export const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
export const LANG_TAG_RE = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})?$/;
const OBSIDIAN_SEGMENT_RE = /^[A-Za-z0-9._-]+$/;
const NOTE_KINDS = new Set(['note', 'outline', 'quick', 'visual', 'quiz']);
const THEMES = new Set(['auto', 'dark', 'light']);
const SEARCH_SCOPES = new Set(['all', 'cues', 'notes', 'glossary', 'cards', 'causal']);

export function normalizeCourseProgress(course) {
  const chapters = Array.isArray(course?.chapters) ? course.chapters : [];
  const validIds = new Set(chapters.map((ch) => ch.id));
  const raw = course?.progress && typeof course.progress === 'object' ? course.progress : null;
  const completedChapterIds = raw && Array.isArray(raw.completedChapterIds)
    ? [...new Set(raw.completedChapterIds.filter((id) => typeof id === 'string' && validIds.has(id)))]
    : [];
  const lastMs = Number.isInteger(raw?.lastMs) && raw.lastMs >= 0 ? raw.lastMs : 0;
  const out = { lastMs, completedChapterIds };
  if (typeof raw?.lastCueId === 'string' && raw.lastCueId) {
    out.lastCueId = raw.lastCueId;
  }
  if (typeof raw?.updatedAt === 'string' && raw.updatedAt) {
    out.updatedAt = raw.updatedAt;
  }
  return out;
}

function buildSearchSnippet(text, needle, maxLen = 240) {
  const str = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (str.length <= maxLen) return str;
  const idx = str.toLowerCase().indexOf(needle);
  if (idx < 0) return `${str.slice(0, maxLen)}…`;
  const half = Math.floor((maxLen - needle.length) / 2);
  const start = Math.max(0, idx - Math.max(20, half));
  const end = Math.min(str.length, start + maxLen);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < str.length ? '…' : '';
  return `${prefix}${str.slice(start, end)}${suffix}`;
}

export function assertSafeId(value, fieldName = 'id') {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' || value.includes('..') || !SAFE_ID_RE.test(value)) {
    throw new ToolError('INVALID_INPUT', `非法标识符 ${fieldName}：${String(value ?? '')}`, 'ID 仅允许字母、数字、点、下划线和连字符，长度 1..80。');
  }
  return value;
}

export function resolveWithinDir(baseDir, ...segments) {
  const base = path.resolve(baseDir);
  const resolved = path.resolve(base, ...segments);
  if (resolved !== base && !resolved.startsWith(base + path.sep)) {
    throw new ToolError('PATH_OUTSIDE_SANDBOX', `路径越界：${resolved}`, '所有数据必须保存在插件数据目录内。');
  }
  return resolved;
}

export function expandHomePath(rawDir) {
  const value = String(rawDir ?? '').trim();
  if (!value) return '';
  if (value === '~') return os.homedir();
  if (value.startsWith('~/') || value.startsWith('~\\')) {
    return path.join(os.homedir(), value.slice(2));
  }
  return value;
}

export function isValidAssetsSubdir(subdir) {
  const normalized = String(subdir ?? '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
  if (!normalized) return false;
  return normalized.split('/').every((seg) => OBSIDIAN_SEGMENT_RE.test(seg) && seg !== '.' && seg !== '..');
}

export function defaultSettings(nowIso = new Date().toISOString()) {
  return {
    version: 1,
    updatedAt: nowIso,
    theme: 'auto',
    langFrom: 'en',
    langTo: 'zh',
    engineUrl: 'http://127.0.0.1:8787',
    obsidian: {
      enabled: false,
      dir: '',
      assetsSubdir: 'livedub-assets',
      autoExport: false,
    },
  };
}

function validateAndMergeSettings(current, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new ToolError('INVALID_INPUT', 'settings patch 必须是对象');
  }
  const allowedTop = new Set(['theme', 'langFrom', 'langTo', 'engineUrl', 'obsidian']);
  for (const key of Object.keys(patch)) {
    if (!allowedTop.has(key)) {
      throw new ToolError('INVALID_INPUT', `未知设置项：${key}`);
    }
  }

  const next = structuredClone(current);
  if (patch.theme !== undefined) {
    if (typeof patch.theme !== 'string' || !THEMES.has(patch.theme)) {
      throw new ToolError('INVALID_INPUT', `theme 非法：${String(patch.theme)}`, '允许值：auto / dark / light。');
    }
    next.theme = patch.theme;
  }

  if (patch.langFrom !== undefined) {
    if (typeof patch.langFrom !== 'string' || !LANG_TAG_RE.test(patch.langFrom)) {
      throw new ToolError('INVALID_INPUT', `langFrom 非法：${String(patch.langFrom)}`);
    }
    next.langFrom = patch.langFrom;
  }

  if (patch.langTo !== undefined) {
    if (typeof patch.langTo !== 'string' || !LANG_TAG_RE.test(patch.langTo)) {
      throw new ToolError('INVALID_INPUT', `langTo 非法：${String(patch.langTo)}`);
    }
    next.langTo = patch.langTo;
  }

  if (patch.engineUrl !== undefined) {
    if (typeof patch.engineUrl !== 'string' || !patch.engineUrl.trim()) {
      throw new ToolError('INVALID_INPUT', 'engineUrl 不能为空');
    }
    const normalized = normalizeLoopbackEngineUrl(patch.engineUrl);
    if (!normalized) {
      throw new ToolError('INVALID_INPUT', `engineUrl 仅允许本机回环地址（127.0.0.1 / localhost / [::1]）：${patch.engineUrl}`);
    }
    next.engineUrl = normalized;
  }

  if (patch.obsidian !== undefined) {
    if (!patch.obsidian || typeof patch.obsidian !== 'object' || Array.isArray(patch.obsidian)) {
      throw new ToolError('INVALID_INPUT', 'obsidian 配置必须是对象');
    }
    const allowedObs = new Set(['enabled', 'dir', 'assetsSubdir', 'autoExport']);
    for (const key of Object.keys(patch.obsidian)) {
      if (!allowedObs.has(key)) {
        throw new ToolError('INVALID_INPUT', `未知 obsidian 设置项：${key}`);
      }
    }
    const obs = { ...next.obsidian };
    if (patch.obsidian.enabled !== undefined) {
      if (typeof patch.obsidian.enabled !== 'boolean') {
        throw new ToolError('INVALID_INPUT', 'obsidian.enabled 必须是布尔值');
      }
      obs.enabled = patch.obsidian.enabled;
    }
    if (patch.obsidian.dir !== undefined) {
      if (typeof patch.obsidian.dir !== 'string') {
        throw new ToolError('INVALID_INPUT', 'obsidian.dir 必须是字符串');
      }
      const rawDir = patch.obsidian.dir.trim();
      if (rawDir === '') {
        obs.dir = '';
      } else {
        if (rawDir.split(/[\\/]/).includes('..')) {
          throw new ToolError('INVALID_INPUT', 'obsidian.dir 不能包含 .. 路径段');
        }
        const expanded = expandHomePath(rawDir);
        if (!path.isAbsolute(expanded)) {
          throw new ToolError('INVALID_INPUT', `obsidian.dir 必须是绝对路径（支持 ~/）：${rawDir}`);
        }
        obs.dir = path.resolve(expanded);
      }
    }
    if (patch.obsidian.assetsSubdir !== undefined) {
      if (typeof patch.obsidian.assetsSubdir !== 'string' || !isValidAssetsSubdir(patch.obsidian.assetsSubdir)) {
        throw new ToolError('INVALID_INPUT', `obsidian.assetsSubdir 非法：${String(patch.obsidian.assetsSubdir)}`);
      }
      obs.assetsSubdir = patch.obsidian.assetsSubdir.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
    }
    if (patch.obsidian.autoExport !== undefined) {
      if (typeof patch.obsidian.autoExport !== 'boolean') {
        throw new ToolError('INVALID_INPUT', 'obsidian.autoExport 必须是布尔值');
      }
      obs.autoExport = patch.obsidian.autoExport;
    }
    next.obsidian = obs;
  }

  next.updatedAt = new Date().toISOString();
  return next;
}

function validateNoteFields(note, { requireBody = true } = {}) {
  if (!note || typeof note !== 'object' || Array.isArray(note)) {
    throw new ToolError('INVALID_INPUT', 'note 必须是对象');
  }
  const out = {};

  if (note.tMs !== undefined) {
    if (!Number.isInteger(note.tMs) || note.tMs < 0) {
      throw new ToolError('INVALID_INPUT', 'note.tMs 必须是非负整数');
    }
    out.tMs = note.tMs;
  } else if (requireBody) {
    out.tMs = 0;
  }

  if (note.title !== undefined) {
    if (typeof note.title !== 'string' || note.title.length > 200) {
      throw new ToolError('INVALID_INPUT', 'note.title 必须是 <= 200 字符的字符串');
    }
    out.title = note.title.trim();
  } else if (requireBody) {
    out.title = '';
  }

  if (note.body !== undefined) {
    if (typeof note.body !== 'string') {
      throw new ToolError('INVALID_INPUT', 'note.body 必须是字符串');
    }
    const bytes = Buffer.byteLength(note.body, 'utf8');
    if (bytes < 1 || bytes > 204_800) {
      throw new ToolError('INVALID_INPUT', 'note.body 长度必须在 1..204800 字节之间');
    }
    out.body = note.body;
  } else if (requireBody) {
    throw new ToolError('INVALID_INPUT', '创建笔记需要提供非空 note.body');
  }

  if (note.quotes !== undefined) {
    if (!Array.isArray(note.quotes) || note.quotes.length > 20) {
      throw new ToolError('INVALID_INPUT', 'note.quotes 必须是最多 20 项的数组');
    }
    out.quotes = note.quotes.map((q) => {
      if (!q || typeof q !== 'object' || typeof q.src !== 'string' || typeof q.dst !== 'string') {
        throw new ToolError('INVALID_INPUT', 'quote 项格式无效');
      }
      const t0Ms = Number.isInteger(q.t0Ms) && q.t0Ms >= 0 ? q.t0Ms : 0;
      const t1Ms = Number.isInteger(q.t1Ms) && q.t1Ms >= t0Ms ? q.t1Ms : t0Ms;
      return {
        t0Ms,
        t1Ms,
        src: q.src.slice(0, 1000),
        dst: q.dst.slice(0, 1000),
      };
    });
  } else if (requireBody) {
    out.quotes = [];
  }

  if (note.tags !== undefined) {
    if (!Array.isArray(note.tags) || note.tags.length > 20) {
      throw new ToolError('INVALID_INPUT', 'note.tags 必须是最多 20 项的数组');
    }
    out.tags = note.tags.map((tag) => {
      if (typeof tag !== 'string') throw new ToolError('INVALID_INPUT', 'tag 必须是字符串');
      const trimmed = tag.trim();
      if (!trimmed || trimmed.length > 48) {
        throw new ToolError('INVALID_INPUT', 'tag 必须非空且 <= 48 字符');
      }
      return trimmed;
    });
  } else if (requireBody) {
    out.tags = [];
  }

  if (note.kind !== undefined) {
    if (typeof note.kind !== 'string' || !NOTE_KINDS.has(note.kind)) {
      throw new ToolError('INVALID_INPUT', `非法 note.kind：${String(note.kind)}`);
    }
    out.kind = note.kind;
  } else if (requireBody) {
    out.kind = 'note';
  }

  return out;
}

export class PluginStore {
  constructor(dataDir) {
    this.dataDir = path.resolve(dataDir);
    this.locks = new Map();
  }

  ensureDir(dirPath) {
    fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  }

  ensureBaseLayout() {
    this.ensureDir(this.dataDir);
    for (const sub of ['courses', 'notes', 'flashcards', 'causal', 'exports']) {
      this.ensureDir(resolveWithinDir(this.dataDir, sub));
    }
  }

  coursePath(courseId) {
    assertSafeId(courseId, 'courseId');
    return resolveWithinDir(this.dataDir, 'courses', `${courseId}.json`);
  }

  notesPath(courseId) {
    assertSafeId(courseId, 'courseId');
    return resolveWithinDir(this.dataDir, 'notes', `${courseId}.json`);
  }

  flashcardsPath(courseId) {
    assertSafeId(courseId, 'courseId');
    return resolveWithinDir(this.dataDir, 'flashcards', `${courseId}.json`);
  }

  causalPath(courseId) {
    assertSafeId(courseId, 'courseId');
    return resolveWithinDir(this.dataDir, 'causal', `${courseId}.json`);
  }

  glossaryPath() {
    return resolveWithinDir(this.dataDir, 'glossary.json');
  }

  settingsPath() {
    return resolveWithinDir(this.dataDir, 'settings.json');
  }

  exportPath(filename) {
    return resolveWithinDir(this.dataDir, 'exports', filename);
  }

  withFileLock(filePath, fn) {
    const key = path.resolve(filePath);
    const prev = this.locks.get(key) ?? Promise.resolve();
    const next = prev.then(() => fn());
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    this.locks.set(key, settled);
    return next.finally(() => {
      if (this.locks.get(key) === settled) {
        this.locks.delete(key);
      }
    });
  }

  atomicWriteText(targetPath, text) {
    const dir = path.dirname(targetPath);
    this.ensureDir(dir);
    const tmpPath = `${targetPath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.writeFileSync(tmpPath, String(text ?? ''), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmpPath, targetPath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        /* ignore cleanup */
      }
      throw new ToolError('IO_ERROR', `写入文件失败：${err?.message ?? err}`);
    }
  }

  atomicWriteJson(targetPath, data) {
    this.atomicWriteText(targetPath, `${JSON.stringify(data, null, 2)}\n`);
  }

  readJson(filePath, fallback = null) {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      if (err && err.code === 'ENOENT') return fallback;
      throw new ToolError('IO_ERROR', `读取文件失败：${err?.message ?? err}`);
    }
  }

  // ------------------------------------------------------------------ Courses

  getCourse(courseId) {
    const file = this.coursePath(courseId);
    const data = this.readJson(file, null);
    if (!data) {
      throw new ToolError(
        'COURSE_NOT_FOUND',
        `课程不存在：${courseId}`,
        '先调用 import_course 导入课程或 open_study_pane 查看已有课程。',
      );
    }
    return data;
  }

  async saveCourse(course) {
    const file = this.coursePath(course.id);
    return this.withFileLock(file, () => {
      const existing = this.readJson(file, null);
      const saved = {
        ...course,
        version: 1,
        createdAt: existing?.createdAt ?? course.createdAt ?? new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      this.atomicWriteJson(file, saved);
      return saved;
    });
  }

  listAllCourseIds() {
    const dir = resolveWithinDir(this.dataDir, 'courses');
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -5))
      .filter((id) => SAFE_ID_RE.test(id));
  }

  listCoursesSummary() {
    const ids = this.listAllCourseIds();
    const out = [];
    for (const id of ids) {
      const course = this.readJson(this.coursePath(id), null);
      if (!course) continue;
      const notesDoc = this.readJson(this.notesPath(id), { notes: [] });
      const cardsDoc = this.readJson(this.flashcardsPath(id), { cards: [] });
      const cardsSummary = summarizeFlashcards(cardsDoc?.cards ?? []);
      const causalDoc = this.readJson(this.causalPath(id), { links: [] });
      const causalLinkCount = Array.isArray(causalDoc?.links) ? causalDoc.links.length : 0;
      const progress = normalizeCourseProgress(course);
      out.push({
        id: course.id,
        title: course.title,
        source: course.source,
        sourceType: course.sourceType,
        url: course.url,
        langFrom: course.langFrom ?? 'en',
        langTo: course.langTo ?? 'zh',
        durationMs: course.durationMs ?? 0,
        cueCount: Array.isArray(course.cues) ? course.cues.length : 0,
        chapterCount: Array.isArray(course.chapters) ? course.chapters.length : 0,
        completedChapterCount: progress.completedChapterIds.length,
        progress,
        noteCount: Array.isArray(notesDoc?.notes) ? notesDoc.notes.length : 0,
        dueCardCount: cardsSummary.dueCount,
        causalLinkCount,
        createdAt: course.createdAt,
        updatedAt: course.updatedAt,
      });
    }
    out.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    return out;
  }

  async renameCourse(courseId, rawTitle) {
    const title = typeof rawTitle === 'string' ? rawTitle.trim() : '';
    if (!title || title.length > 200) {
      throw new ToolError('INVALID_INPUT', 'title 必须为 1..200 字符的非空字符串');
    }
    const file = this.coursePath(courseId);
    return this.withFileLock(file, () => {
      const course = this.getCourse(courseId);
      const updated = {
        ...course,
        title,
        updatedAt: new Date().toISOString(),
      };
      this.atomicWriteJson(file, updated);
      return { ok: true, action: 'rename', courseId: course.id, title };
    });
  }

  async updateChapter(courseId, { chapterId, title, summary }) {
    assertSafeId(chapterId, 'chapterId');
    let nextTitle;
    if (title !== undefined) {
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 200) {
        throw new ToolError('INVALID_INPUT', '章节 title 必须为 1..200 字符的非空字符串');
      }
      nextTitle = title.trim();
    }
    let nextSummary;
    if (summary !== undefined) {
      if (typeof summary !== 'string' || summary.length > 2000) {
        throw new ToolError('INVALID_INPUT', '章节 summary 必须为 <= 2000 字符的字符串');
      }
      nextSummary = summary.trim();
    }
    const file = this.coursePath(courseId);
    return this.withFileLock(file, () => {
      const course = this.getCourse(courseId);
      const chapters = Array.isArray(course.chapters) ? [...course.chapters] : [];
      const idx = chapters.findIndex((ch) => ch.id === chapterId);
      if (idx < 0) {
        throw new ToolError('INVALID_INPUT', `课程 ${course.id} 中找不到章节：${chapterId}`);
      }
      const updatedChapter = {
        ...chapters[idx],
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        ...(nextSummary !== undefined ? { summary: nextSummary } : {}),
      };
      chapters[idx] = updatedChapter;
      this.atomicWriteJson(file, {
        ...course,
        chapters,
        updatedAt: new Date().toISOString(),
      });
      return { ok: true, action: 'update_chapter', courseId: course.id, chapter: updatedChapter };
    });
  }

  async setCourseProgress(courseId, { lastMs, lastCueId, completedChapterIds }) {
    if (lastMs !== undefined && (!Number.isInteger(lastMs) || lastMs < 0)) {
      throw new ToolError('INVALID_INPUT', 'lastMs 必须是非负整数');
    }
    if (lastCueId !== undefined) {
      assertSafeId(lastCueId, 'lastCueId');
    }
    if (completedChapterIds !== undefined && !Array.isArray(completedChapterIds)) {
      throw new ToolError('INVALID_INPUT', 'completedChapterIds 必须是数组');
    }
    const file = this.coursePath(courseId);
    return this.withFileLock(file, () => {
      const course = this.getCourse(courseId);
      const chapters = Array.isArray(course.chapters) ? course.chapters : [];
      const validIds = new Set(chapters.map((ch) => ch.id));
      const prev = normalizeCourseProgress(course);

      let nextCompleted = prev.completedChapterIds;
      if (completedChapterIds !== undefined) {
        nextCompleted = [];
        const seen = new Set();
        for (const rawId of completedChapterIds) {
          if (typeof rawId !== 'string') {
            throw new ToolError('INVALID_INPUT', 'completedChapterIds 项必须是字符串');
          }
          if (validIds.has(rawId) && !seen.has(rawId)) {
            seen.add(rawId);
            nextCompleted.push(rawId);
          }
        }
      }

      const nowIso = new Date().toISOString();
      const nextLastCueId = lastCueId !== undefined ? lastCueId : prev.lastCueId;
      const progress = {
        lastMs: lastMs !== undefined ? lastMs : prev.lastMs,
        ...(nextLastCueId ? { lastCueId: nextLastCueId } : {}),
        completedChapterIds: nextCompleted,
        updatedAt: nowIso,
      };

      this.atomicWriteJson(file, {
        ...course,
        progress,
        updatedAt: nowIso,
      });
      return { ok: true, action: 'set_progress', courseId: course.id, progress };
    });
  }

  async deleteCourse(courseId) {
    this.getCourse(courseId);
    const files = [this.coursePath(courseId), this.notesPath(courseId), this.flashcardsPath(courseId), this.causalPath(courseId)];
    await Promise.all(
      files.map((filePath) =>
        this.withFileLock(filePath, () => {
          try {
            fs.rmSync(filePath, { force: true });
          } catch (err) {
            throw new ToolError('IO_ERROR', `删除文件失败：${err?.message ?? err}`);
          }
        }),
      ),
    );
    const glossaryFile = this.glossaryPath();
    await this.withFileLock(glossaryFile, () => {
      const doc = this.readGlossaryDoc();
      if (Object.prototype.hasOwnProperty.call(doc.byCourse, courseId)) {
        delete doc.byCourse[courseId];
        doc.updatedAt = new Date().toISOString();
        this.atomicWriteJson(glossaryFile, doc);
      }
    });
    return { ok: true, action: 'delete', deleted: true, courseId };
  }

  searchLibrary({ query, scope = 'all', courseId = null, limit = 20 } = {}) {
    const trimmedQuery = typeof query === 'string' ? query.trim() : '';
    if (!trimmedQuery || trimmedQuery.length > 200) {
      throw new ToolError('INVALID_INPUT', 'query 必须为 1..200 字符的非空字符串');
    }
    const targetScope = scope ?? 'all';
    if (!SEARCH_SCOPES.has(targetScope)) {
      throw new ToolError('INVALID_INPUT', `非法 scope：${String(targetScope)}`);
    }
    const maxResults = limit ?? 20;
    if (!Number.isInteger(maxResults) || maxResults < 1 || maxResults > 50) {
      throw new ToolError('INVALID_INPUT', 'limit 必须在 1..50 之间');
    }

    let targetCourses;
    if (courseId !== undefined && courseId !== null && courseId !== '') {
      targetCourses = [this.getCourse(courseId)];
    } else {
      targetCourses = this.listCoursesSummary()
        .map((summary) => this.readJson(this.coursePath(summary.id), null))
        .filter(Boolean);
    }

    const needle = trimmedQuery.toLowerCase();
    const hits = [];
    const want = (type) => targetScope === 'all' || targetScope === type;

    for (const course of targetCourses) {
      const cId = course.id;
      const cTitle = course.title || cId;

      if (want('cues')) {
        for (const cue of Array.isArray(course.cues) ? course.cues : []) {
          const fields = [
            ['src', cue.src],
            ['dst', cue.dst],
            ['ocr', cue.ocr],
          ];
          const matched = fields.find(([, val]) => typeof val === 'string' && val.toLowerCase().includes(needle));
          if (matched) {
            hits.push({
              type: 'cue',
              courseId: cId,
              courseTitle: cTitle,
              id: cue.id,
              tMs: cue.t0Ms ?? 0,
              snippet: buildSearchSnippet(matched[1], needle),
              matchField: matched[0],
            });
          }
        }
      }

      if (want('notes')) {
        for (const note of this.readCourseNotes(cId)) {
          let matchField = null;
          let matchText = '';
          if (typeof note.title === 'string' && note.title.toLowerCase().includes(needle)) {
            matchField = 'title';
            matchText = note.title;
          } else if (typeof note.body === 'string' && note.body.toLowerCase().includes(needle)) {
            matchField = 'body';
            matchText = note.body;
          } else if (Array.isArray(note.tags) && note.tags.some((t) => String(t).toLowerCase().includes(needle))) {
            matchField = 'tags';
            matchText = note.tags.join(', ');
          } else if (Array.isArray(note.quotes)) {
            const q = note.quotes.find(
              (item) =>
                String(item?.src ?? '').toLowerCase().includes(needle) ||
                String(item?.dst ?? '').toLowerCase().includes(needle),
            );
            if (q) {
              matchField = 'quotes';
              matchText = String(q.src ?? '').toLowerCase().includes(needle) ? q.src : q.dst;
            }
          }
          if (matchField) {
            hits.push({
              type: 'note',
              courseId: cId,
              courseTitle: cTitle,
              id: note.id,
              tMs: note.tMs ?? 0,
              ...(note.title ? { title: note.title } : {}),
              snippet: buildSearchSnippet(matchText, needle),
              matchField,
            });
          }
        }
      }

      if (want('cards')) {
        for (const card of this.readCourseFlashcards(cId)) {
          let matchField = null;
          let matchText = '';
          if (typeof card.front === 'string' && card.front.toLowerCase().includes(needle)) {
            matchField = 'front';
            matchText = card.front;
          } else if (typeof card.back === 'string' && card.back.toLowerCase().includes(needle)) {
            matchField = 'back';
            matchText = card.back;
          }
          if (matchField) {
            hits.push({
              type: 'card',
              courseId: cId,
              courseTitle: cTitle,
              id: card.id,
              ...(Number.isInteger(card.tMs) ? { tMs: card.tMs } : {}),
              snippet: buildSearchSnippet(matchText, needle),
              matchField,
            });
          }
        }
      }

      if (want('causal')) {
        for (const link of this.readCourseCausalLinks(cId)) {
          const fields = [
            ['cause.label', link.cause?.label],
            ['effect.label', link.effect?.label],
            ['cause.quote', link.cause?.quote],
            ['effect.quote', link.effect?.quote],
            ['evidence', link.evidence],
            ['explanation', link.explanation],
          ];
          const matched = fields.find(([, val]) => typeof val === 'string' && val.toLowerCase().includes(needle));
          if (matched) {
            hits.push({
              type: 'causal',
              courseId: cId,
              courseTitle: cTitle,
              id: link.id,
              tMs: link.cause?.tMs ?? 0,
              title: `${link.cause?.label || ''} → ${link.effect?.label || ''}`,
              snippet: buildSearchSnippet(matched[1], needle),
              matchField: matched[0],
            });
          }
        }
      }
    }

    if (want('glossary')) {
      const glossaryDoc = this.readGlossaryDoc();
      const matchGlossaryList = (entries, gCourseId, gCourseTitle) => {
        for (const term of Array.isArray(entries) ? entries : []) {
          let matchField = null;
          if (String(term.src ?? '').toLowerCase().includes(needle)) matchField = 'src';
          else if (String(term.dst ?? '').toLowerCase().includes(needle)) matchField = 'dst';
          else if (String(term.note ?? '').toLowerCase().includes(needle)) matchField = 'note';
          if (matchField) {
            const rawSnippet = `${term.src} = ${term.dst}${term.note ? ` (${term.note})` : ''}`;
            hits.push({
              type: 'glossary',
              courseId: gCourseId,
              courseTitle: gCourseTitle,
              snippet: buildSearchSnippet(rawSnippet, needle),
              matchField,
            });
          }
        }
      };

      for (const course of targetCourses) {
        matchGlossaryList(glossaryDoc.byCourse[course.id], course.id, course.title || course.id);
      }
      if (!courseId) {
        matchGlossaryList(glossaryDoc.global, null, '全局术语表');
      }
    }

    return {
      ok: true,
      query: trimmedQuery,
      scope: targetScope,
      totalHits: hits.length,
      results: hits.slice(0, maxResults),
      truncated: false,
    };
  }

  // ------------------------------------------------------------------ Notes

  readCourseNotes(courseId) {
    const doc = this.readJson(this.notesPath(courseId), null);
    return Array.isArray(doc?.notes) ? doc.notes : [];
  }

  listNotes({ courseId, limit = 50 } = {}) {
    let notes = [];
    if (courseId !== undefined && courseId !== null && courseId !== '') {
      this.getCourse(courseId);
      notes = this.readCourseNotes(courseId);
    } else {
      for (const id of this.listAllCourseIds()) {
        notes.push(...this.readCourseNotes(id));
      }
    }
    notes.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')));
    return notes.slice(0, limit);
  }

  searchNotes({ query, courseId, limit = 30 } = {}) {
    if (typeof query !== 'string' || !query.trim()) {
      throw new ToolError('INVALID_INPUT', 'search 操作必须提供非空 query');
    }
    const needle = query.trim().toLowerCase();
    const candidates = this.listNotes({ courseId, limit: 1000 });
    const matched = candidates.filter((note) => {
      const parts = [
        note.title ?? '',
        note.body ?? '',
        ...(Array.isArray(note.tags) ? note.tags : []),
        ...(Array.isArray(note.quotes) ? note.quotes.flatMap((q) => [q.src ?? '', q.dst ?? '']) : []),
      ];
      return parts.join('\n').toLowerCase().includes(needle);
    });
    return matched.slice(0, limit);
  }

  async createNote(courseId, noteInput) {
    this.getCourse(courseId);
    const clean = validateNoteFields(noteInput, { requireBody: true });
    const file = this.notesPath(courseId);
    return this.withFileLock(file, () => {
      const existing = this.readJson(file, { version: 1, courseId, updatedAt: '', notes: [] });
      const nowIso = new Date().toISOString();
      const note = {
        id: `note-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
        courseId,
        ...clean,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      const notes = Array.isArray(existing.notes) ? [...existing.notes, note] : [note];
      this.atomicWriteJson(file, {
        version: 1,
        courseId,
        updatedAt: nowIso,
        notes,
      });
      return note;
    });
  }

  async updateNote(courseId, noteId, notePatch) {
    this.getCourse(courseId);
    assertSafeId(noteId, 'noteId');
    const clean = validateNoteFields(notePatch, { requireBody: false });
    const file = this.notesPath(courseId);
    return this.withFileLock(file, () => {
      const existing = this.readJson(file, null);
      const notes = Array.isArray(existing?.notes) ? [...existing.notes] : [];
      const idx = notes.findIndex((n) => n.id === noteId);
      if (idx < 0) {
        throw new ToolError('NOTE_NOT_FOUND', `笔记不存在：${noteId}`);
      }
      const nowIso = new Date().toISOString();
      const updated = {
        ...notes[idx],
        ...clean,
        id: noteId,
        courseId,
        updatedAt: nowIso,
      };
      notes[idx] = updated;
      this.atomicWriteJson(file, {
        version: 1,
        courseId,
        updatedAt: nowIso,
        notes,
      });
      return updated;
    });
  }

  async upsertNote(courseId, noteInput) {
    this.getCourse(courseId);
    if (noteInput?.id !== undefined) {
      assertSafeId(noteInput.id, 'note.id');
    }
    const clean = validateNoteFields(noteInput, { requireBody: true });
    const file = this.notesPath(courseId);
    return this.withFileLock(file, () => {
      const existing = this.readJson(file, { version: 1, courseId, updatedAt: '', notes: [] });
      const notes = Array.isArray(existing?.notes) ? [...existing.notes] : [];
      const nowIso = new Date().toISOString();
      if (noteInput?.id) {
        const idx = notes.findIndex((n) => n.id === noteInput.id);
        if (idx >= 0) {
          const updated = { ...notes[idx], ...clean, id: noteInput.id, courseId, updatedAt: nowIso };
          notes[idx] = updated;
          this.atomicWriteJson(file, { version: 1, courseId, updatedAt: nowIso, notes });
          return { note: updated, created: false };
        }
      }
      const id = noteInput?.id || `note-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`;
      const createdNote = {
        id,
        courseId,
        ...clean,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      notes.push(createdNote);
      this.atomicWriteJson(file, { version: 1, courseId, updatedAt: nowIso, notes });
      return { note: createdNote, created: true };
    });
  }

  async deleteNote(courseId, noteId) {
    this.getCourse(courseId);
    assertSafeId(noteId, 'noteId');
    const file = this.notesPath(courseId);
    return this.withFileLock(file, () => {
      const existing = this.readJson(file, null);
      const notes = Array.isArray(existing?.notes) ? [...existing.notes] : [];
      const idx = notes.findIndex((n) => n.id === noteId);
      if (idx < 0) {
        throw new ToolError('NOTE_NOT_FOUND', `笔记不存在：${noteId}`);
      }
      notes.splice(idx, 1);
      this.atomicWriteJson(file, {
        version: 1,
        courseId,
        updatedAt: new Date().toISOString(),
        notes,
      });
      return { deleted: true, noteId };
    });
  }

  // ------------------------------------------------------------------ Glossary

  readGlossaryDoc() {
    const doc = this.readJson(this.glossaryPath(), null);
    return {
      version: 1,
      updatedAt: doc?.updatedAt ?? new Date().toISOString(),
      global: Array.isArray(doc?.global) ? doc.global : [],
      byCourse: doc?.byCourse && typeof doc.byCourse === 'object' ? doc.byCourse : {},
    };
  }

  listGlossary(courseId = null) {
    if (courseId) assertSafeId(courseId, 'courseId');
    const doc = this.readGlossaryDoc();
    const global = doc.global;
    const courseTerms = courseId && Array.isArray(doc.byCourse[courseId]) ? doc.byCourse[courseId] : [];
    const mergedMap = new Map();
    for (const item of global) mergedMap.set(item.src.toLowerCase(), { ...item, scope: 'global' });
    for (const item of courseTerms) mergedMap.set(item.src.toLowerCase(), { ...item, scope: 'course' });
    return {
      global,
      courseTerms,
      merged: [...mergedMap.values()],
    };
  }

  async upsertGlossary({ courseId = null, terms }) {
    if (courseId) assertSafeId(courseId, 'courseId');
    if (!Array.isArray(terms) || terms.length === 0 || terms.length > 100) {
      throw new ToolError('INVALID_INPUT', 'upsert 必须提供 1..100 条术语');
    }
    const normalizedTerms = terms.map((item) => {
      if (!item || typeof item !== 'object') throw new ToolError('INVALID_INPUT', '术语项必须是对象');
      const src = typeof item.src === 'string' ? item.src.trim() : '';
      const dst = typeof item.dst === 'string' ? item.dst.trim() : '';
      const note = typeof item.note === 'string' ? item.note.trim() : '';
      if (!src || src.length > 120 || !dst || dst.length > 120 || note.length > 240) {
        throw new ToolError('INVALID_INPUT', '术语 src/dst 必须为 1..120 字符，note <= 240 字符');
      }
      return note ? { src, dst, note } : { src, dst };
    });

    const file = this.glossaryPath();
    return this.withFileLock(file, () => {
      const doc = this.readGlossaryDoc();
      const bucket = courseId ? [...(doc.byCourse[courseId] ?? [])] : [...doc.global];
      const cap = courseId ? 500 : 1000;
      let added = 0;
      let updated = 0;

      for (const term of normalizedTerms) {
        const key = term.src.toLowerCase();
        const idx = bucket.findIndex((existing) => existing.src.toLowerCase() === key);
        if (idx >= 0) {
          bucket[idx] = term;
          updated += 1;
        } else {
          if (bucket.length >= cap) {
            throw new ToolError('INVALID_INPUT', `术语数量已达到上限（${cap}）`);
          }
          bucket.push(term);
          added += 1;
        }
      }

      if (courseId) {
        doc.byCourse[courseId] = bucket;
      } else {
        doc.global = bucket;
      }
      doc.updatedAt = new Date().toISOString();
      this.atomicWriteJson(file, doc);

      return {
        added,
        updated,
        totalInScope: bucket.length,
      };
    });
  }

  async removeGlossary({ courseId = null, removeSrc }) {
    if (courseId) assertSafeId(courseId, 'courseId');
    if (!Array.isArray(removeSrc) || removeSrc.length === 0 || removeSrc.length > 100) {
      throw new ToolError('INVALID_INPUT', 'remove 必须提供 1..100 个待删除术语');
    }
    const keys = new Set(removeSrc.map((s) => String(s ?? '').trim().toLowerCase()).filter(Boolean));
    const file = this.glossaryPath();
    return this.withFileLock(file, () => {
      const doc = this.readGlossaryDoc();
      const bucket = courseId ? [...(doc.byCourse[courseId] ?? [])] : [...doc.global];
      const next = bucket.filter((item) => !keys.has(item.src.toLowerCase()));
      const removed = bucket.length - next.length;
      if (courseId) {
        doc.byCourse[courseId] = next;
      } else {
        doc.global = next;
      }
      doc.updatedAt = new Date().toISOString();
      this.atomicWriteJson(file, doc);
      return {
        removed,
        totalInScope: next.length,
      };
    });
  }

  // ------------------------------------------------------------------ Flashcards

  readCourseFlashcards(courseId) {
    assertSafeId(courseId, 'courseId');
    const doc = this.readJson(this.flashcardsPath(courseId), null);
    return Array.isArray(doc?.cards) ? doc.cards : [];
  }

  async manageFlashcards({ action, courseId, card, cardId, rating }) {
    this.getCourse(courseId);
    const file = this.flashcardsPath(courseId);

    if (action === 'list') {
      const cards = [...this.readCourseFlashcards(courseId)].sort((a, b) =>
        String(a.nextReviewAt ?? '').localeCompare(String(b.nextReviewAt ?? '')),
      );
      const summary = summarizeFlashcards(cards);
      return { ok: true, courseId, cards, dueCount: summary.dueCount };
    }

    return this.withFileLock(file, () => {
      const doc = this.readJson(file, { version: 1, courseId, updatedAt: '', cards: [] });
      const cards = Array.isArray(doc?.cards) ? [...doc.cards] : [];
      const now = new Date();
      const nowIso = now.toISOString();

      if (action === 'upsert') {
        if (!card || typeof card !== 'object') {
          throw new ToolError('INVALID_INPUT', 'upsert 需要提供 card 对象');
        }
        const front = typeof card.front === 'string' ? card.front.trim() : '';
        const back = typeof card.back === 'string' ? card.back.trim() : '';
        if (!front || front.length > 2000 || !back || back.length > 8000) {
          throw new ToolError('INVALID_INPUT', 'card.front (1..2000) 与 card.back (1..8000) 不能为空且不能超长');
        }
        const cueId = card.cueId !== undefined ? String(card.cueId).slice(0, 80) : undefined;
        const tMs = card.tMs !== undefined ? (Number.isInteger(card.tMs) && card.tMs >= 0 ? card.tMs : (() => { throw new ToolError('INVALID_INPUT', 'card.tMs 必须是非负整数'); })()) : undefined;

        if (card.id !== undefined) {
          assertSafeId(card.id, 'card.id');
          const idx = cards.findIndex((c) => c.id === card.id);
          if (idx >= 0) {
            const updated = {
              ...cards[idx],
              front,
              back,
              ...(cueId !== undefined ? { cueId } : {}),
              ...(tMs !== undefined ? { tMs } : {}),
              updatedAt: nowIso,
            };
            cards[idx] = updated;
            this.atomicWriteJson(file, { version: 1, courseId, updatedAt: nowIso, cards });
            return { ok: true, card: updated, created: false };
          }
        }

        const newCard = {
          id: card.id ?? makeCardId(now.getTime()),
          front,
          back,
          ...(cueId !== undefined ? { cueId } : {}),
          ...(tMs !== undefined ? { tMs } : {}),
          box: 1,
          nextReviewAt: nowIso,
          updatedAt: nowIso,
        };
        cards.push(newCard);
        this.atomicWriteJson(file, { version: 1, courseId, updatedAt: nowIso, cards });
        return { ok: true, card: newCard, created: true };
      }

      if (action === 'review') {
        assertSafeId(cardId, 'cardId');
        const idx = cards.findIndex((c) => c.id === cardId);
        if (idx < 0) {
          throw new ToolError('CARD_NOT_FOUND', `闪卡不存在：${cardId}`);
        }
        const updated = reviewLeitnerCard(cards[idx], rating, now);
        cards[idx] = updated;
        this.atomicWriteJson(file, { version: 1, courseId, updatedAt: nowIso, cards });
        return { ok: true, card: updated };
      }

      if (action === 'delete') {
        assertSafeId(cardId, 'cardId');
        const idx = cards.findIndex((c) => c.id === cardId);
        if (idx < 0) {
          throw new ToolError('CARD_NOT_FOUND', `闪卡不存在：${cardId}`);
        }
        cards.splice(idx, 1);
        this.atomicWriteJson(file, { version: 1, courseId, updatedAt: nowIso, cards });
        return { ok: true, deleted: true, cardId };
      }

      throw new ToolError('INVALID_INPUT', `不支持的闪卡操作：${action}`);
    });
  }

  // ------------------------------------------------------------------ Causal Graph

  readCourseCausalLinks(courseId) {
    assertSafeId(courseId, 'courseId');
    const doc = this.readJson(this.causalPath(courseId), null);
    return Array.isArray(doc?.links) ? doc.links : [];
  }

  async manageCausalGraph({ action, courseId, link, links, linkId, chapterId, strict = false, limit = 25 }) {
    const course = this.getCourse(courseId);
    const file = this.causalPath(courseId);

    if (action === 'list') {
      if (chapterId !== undefined) assertSafeId(chapterId, 'chapterId');
      const allLinks = [...this.readCourseCausalLinks(courseId)].sort(
        (a, b) => (a.cause?.tMs ?? 0) - (b.cause?.tMs ?? 0) || (a.effect?.tMs ?? 0) - (b.effect?.tMs ?? 0),
      );
      const filtered = chapterId
        ? allLinks.filter((item) => item.cause?.chapterId === chapterId || item.effect?.chapterId === chapterId)
        : allLinks;
      return {
        ok: true,
        action: 'list',
        courseId: course.id,
        links: filtered,
        summary: summarizeCausalLinks(allLinks),
      };
    }

    if (action === 'candidates') {
      if (chapterId !== undefined) assertSafeId(chapterId, 'chapterId');
      const glossary = this.listGlossary(course.id);
      const candidates = extractCausalCandidates(course, {
        chapterId: chapterId ?? null,
        glossaryTerms: glossary.merged,
        limit: limit ?? 25,
      });
      return {
        ok: true,
        action: 'candidates',
        courseId: course.id,
        count: candidates.length,
        candidates,
      };
    }

    if (action === 'export_mermaid') {
      const allLinks = [...this.readCourseCausalLinks(courseId)].sort(
        (a, b) => (a.cause?.tMs ?? 0) - (b.cause?.tMs ?? 0),
      );
      const mermaid = renderCausalMermaid(course, allLinks);
      const md = renderCausalMarkdown(course, allLinks);
      const outFile = this.exportPath(`${course.id}-causal.md`);
      this.atomicWriteText(outFile, md);
      return {
        ok: true,
        action: 'export_mermaid',
        courseId: course.id,
        path: outFile,
        uri: pathToFileURL(outFile).href,
        linkCount: allLinks.length,
        mermaid,
      };
    }

    if (action === 'to_flashcard') {
      assertSafeId(linkId, 'linkId');
      const allLinks = this.readCourseCausalLinks(courseId);
      const target = allLinks.find((item) => item.id === linkId);
      if (!target) {
        throw new ToolError('CAUSAL_LINK_NOT_FOUND', `因果边不存在：${linkId}`);
      }
      const cardInput = buildFlashcardFromCausalLink(target);
      const cardRes = await this.manageFlashcards({
        action: 'upsert',
        courseId: course.id,
        card: cardInput,
      });
      return {
        ok: true,
        action: 'to_flashcard',
        courseId: course.id,
        link: target,
        card: cardRes.card,
        created: cardRes.created,
      };
    }

    return this.withFileLock(file, () => {
      const doc = this.readJson(file, { version: 1, courseId: course.id, updatedAt: '', links: [] });
      const stored = Array.isArray(doc?.links) ? [...doc.links] : [];
      const nowIso = new Date().toISOString();

      if (action === 'upsert') {
        const inputs = Array.isArray(links) ? links : link ? [link] : [];
        if (inputs.length === 0 || inputs.length > 30) {
          throw new ToolError('INVALID_INPUT', 'upsert 需要提供 link 或 1..30 条 links 数组');
        }
        const savedItems = [];
        let createdCount = 0;
        let updatedCount = 0;

        for (const raw of inputs) {
          let matchIdx = -1;
          if (raw?.id) {
            matchIdx = stored.findIndex((item) => item.id === raw.id);
          }
          if (matchIdx < 0 && raw?.relation && raw?.cause?.cueId && raw?.effect?.cueId) {
            matchIdx = stored.findIndex(
              (item) =>
                item.relation === raw.relation &&
                item.cause?.cueId === raw.cause.cueId &&
                item.effect?.cueId === raw.effect.cueId,
            );
          }
          const existing = matchIdx >= 0 ? stored[matchIdx] : null;
          const normalized = verifyAndNormalizeCausalLink(course, raw, { existing, strict: Boolean(strict) });
          if (matchIdx >= 0) {
            stored[matchIdx] = normalized;
            updatedCount += 1;
          } else {
            stored.push(normalized);
            createdCount += 1;
          }
          savedItems.push(normalized);
        }

        stored.sort((a, b) => (a.cause?.tMs ?? 0) - (b.cause?.tMs ?? 0) || (a.effect?.tMs ?? 0) - (b.effect?.tMs ?? 0));
        this.atomicWriteJson(file, {
          version: 1,
          courseId: course.id,
          updatedAt: nowIso,
          links: stored,
        });

        return {
          ok: true,
          action: 'upsert',
          courseId: course.id,
          ...(savedItems.length === 1 ? { link: savedItems[0] } : {}),
          links: savedItems,
          createdCount,
          updatedCount,
          summary: summarizeCausalLinks(stored),
        };
      }

      if (action === 'delete') {
        assertSafeId(linkId, 'linkId');
        const idx = stored.findIndex((item) => item.id === linkId);
        if (idx < 0) {
          throw new ToolError('CAUSAL_LINK_NOT_FOUND', `因果边不存在：${linkId}`);
        }
        stored.splice(idx, 1);
        this.atomicWriteJson(file, {
          version: 1,
          courseId: course.id,
          updatedAt: nowIso,
          links: stored,
        });
        return {
          ok: true,
          action: 'delete',
          courseId: course.id,
          deleted: true,
          linkId,
          summary: summarizeCausalLinks(stored),
        };
      }

      throw new ToolError('INVALID_INPUT', `不支持的因果图操作：${action}`);
    });
  }

  // ------------------------------------------------------------------ Settings

  getSettings() {
    const raw = this.readJson(this.settingsPath(), null);
    const defaults = defaultSettings();
    if (!raw || typeof raw !== 'object') return defaults;
    return {
      ...defaults,
      ...raw,
      obsidian: {
        ...defaults.obsidian,
        ...(raw.obsidian && typeof raw.obsidian === 'object' ? raw.obsidian : {}),
      },
    };
  }

  async saveSettings(patch) {
    const file = this.settingsPath();
    return this.withFileLock(file, () => {
      const current = this.getSettings();
      const next = validateAndMergeSettings(current, patch);
      this.atomicWriteJson(file, next);
      return next;
    });
  }
}
