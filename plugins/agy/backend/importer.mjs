import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ToolError } from './mcp-stdio.mjs';
import { collectPage, cleanCueText, PageParseError, parseSessionJsonl } from './shared-imports.mjs';
import { LANG_TAG_RE } from './store.mjs';
import { probeLiveStatus } from './engine-bridge.mjs';

const MAX_LOCAL_FILE_BYTES = 5 * 1024 * 1024;
const LOCAL_CUE_CAP = 10_000;
const CHAPTER_GAP_MS = 2500;
const CHAPTER_MIN_DUR_MS = 60_000;
const CHAPTER_MIN_CUES = 8;
const CHAPTER_MAX_DUR_MS = 300_000;
const CJK_RE = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/;

function formatMmSs(ms) {
  const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

function parseClock(token) {
  const text = String(token ?? '').trim().replace(',', '.');
  const match = /^(?:(\d+):)?(\d{1,3}):(\d{2})(?:\.(\d{1,3}))?$/.exec(text);
  if (!match) return null;
  const hours = match[1] ? Number(match[1]) : 0;
  const minutes = Number(match[2]);
  const seconds = Number(match[3]);
  if (minutes > 59 || seconds > 59) return null;
  const frac = (match[4] ?? '0').padEnd(3, '0').slice(0, 3);
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + Number(frac);
}

function joinCjkLines(lines) {
  return lines.reduce((acc, part) => {
    if (!acc) return part;
    return /[A-Za-z0-9]$/.test(acc) && /^[A-Za-z0-9]/.test(part) ? `${acc} ${part}` : `${acc}${part}`;
  }, '');
}

function splitBilingualLines(rawLines) {
  const cleaned = rawLines.map((l) => cleanCueText(l)).filter(Boolean);
  if (cleaned.length === 0) return null;
  if (cleaned.length === 1) return { src: cleaned[0], dst: '' };
  if (cleaned.length === 2) return { src: cleaned[0], dst: cleaned[1] };
  const firstCjkIdx = cleaned.findIndex((line) => CJK_RE.test(line));
  if (firstCjkIdx > 0) {
    return {
      src: cleaned.slice(0, firstCjkIdx).join(' '),
      dst: joinCjkLines(cleaned.slice(firstCjkIdx)),
    };
  }
  return { src: cleaned.join(' '), dst: '' };
}

export function parseLocalVttOrSrt(raw) {
  const normalized = String(raw ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cues = [];
  let truncated = false;

  for (const block of normalized.split(/\n{2,}/)) {
    const lines = block
      .split('\n')
      .map((line) => line.trim())
      .filter(
        (line) =>
          line &&
          !/^WEBVTT\b/i.test(line) &&
          !/^NOTE\b/i.test(line) &&
          !/^STYLE\b/i.test(line) &&
          !/^REGION\b/i.test(line) &&
          !/^(Kind|Language):/i.test(line),
      );
    const timingIndex = lines.findIndex((line) => line.includes('-->'));
    if (timingIndex < 0) continue;
    const match = /^(\S+)\s+-->\s+(\S+)/.exec(lines[timingIndex]);
    if (!match) continue;
    const t0Ms = parseClock(match[1]);
    const rawT1 = parseClock(match[2]);
    if (t0Ms == null || rawT1 == null) continue;
    const t1Ms = rawT1 > t0Ms ? rawT1 : t0Ms + 1;

    const textLines = lines.slice(timingIndex + 1);
    const split = splitBilingualLines(textLines);
    if (!split) continue;

    if (cues.length >= LOCAL_CUE_CAP) {
      truncated = true;
      break;
    }
    cues.push({ t0Ms, t1Ms, src: split.src, dst: split.dst });
  }

  return { cues, truncated };
}

function parseJsonlContent(raw) {
  const session = parseSessionJsonl(raw);
  if (session.segments && session.segments.size > 0) {
    const cues = [...session.segments.values()]
      .sort((a, b) => a.t0Ms - b.t0Ms)
      .slice(0, LOCAL_CUE_CAP)
      .map((seg) => ({
        t0Ms: Math.max(0, Math.round(Number(seg.t0Ms) || 0)),
        t1Ms: Math.max(Math.round(Number(seg.t0Ms) || 0) + 1, Math.round(Number(seg.t1Ms) || 0)),
        src: cleanCueText(seg.text ?? ''),
        dst: cleanCueText(seg.translation ?? ''),
      }))
      .filter((c) => c.src || c.dst);
    return {
      cues,
      meta: session.meta ?? null,
      truncated: session.segments.size > LOCAL_CUE_CAP,
    };
  }

  const cues = [];
  let truncated = false;
  for (const line of String(raw ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('//')) continue;
    let obj;
    try {
      obj = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!obj || typeof obj !== 'object') continue;
    const src = cleanCueText(obj.src ?? obj.text ?? '');
    const dst = cleanCueText(obj.dst ?? obj.translation ?? '');
    if (!src && !dst) continue;
    const t0Ms = Math.max(0, Math.round(Number(obj.t0Ms ?? obj.startMs ?? 0) || 0));
    const rawT1 = Math.round(Number(obj.t1Ms ?? obj.endMs ?? t0Ms + 3000) || t0Ms + 3000);
    const t1Ms = rawT1 >= t0Ms ? rawT1 : t0Ms;
    const ocr = typeof obj.ocr === 'string' && obj.ocr.trim() ? obj.ocr.trim().slice(0, 2000) : undefined;
    if (cues.length >= LOCAL_CUE_CAP) {
      truncated = true;
      break;
    }
    cues.push({ t0Ms, t1Ms, src, dst, ...(ocr ? { ocr } : {}) });
  }
  return { cues, meta: null, truncated };
}

function parsePlainText(raw) {
  const lines = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n+/)
    .map((line) => cleanCueText(line))
    .filter(Boolean);
  const truncated = lines.length > LOCAL_CUE_CAP;
  const cues = lines.slice(0, LOCAL_CUE_CAP).map((src, idx) => ({
    t0Ms: idx * 8000,
    t1Ms: (idx + 1) * 8000,
    src,
    dst: '',
  }));
  return { cues, truncated };
}

export function segmentChapters(cues) {
  if (!Array.isArray(cues) || cues.length === 0) return [];
  const chapters = [];
  let startIdx = 0;

  const pushChapter = (fromIdx, toIdx) => {
    const startMs = cues[fromIdx].t0Ms;
    const endMs = Math.max(startMs, cues[toIdx].t1Ms);
    const num = chapters.length + 1;
    chapters.push({
      id: `ch-${num}`,
      title: `第 ${num} 节 (${formatMmSs(startMs)} - ${formatMmSs(endMs)})`,
      startMs,
      endMs,
    });
  };

  for (let i = 1; i < cues.length; i += 1) {
    const prev = cues[i - 1];
    const curr = cues[i];
    const chStart = cues[startIdx].t0Ms;
    const chDuration = prev.t1Ms - chStart;
    const chCues = i - startIdx;
    const gap = curr.t0Ms - prev.t1Ms;

    const splitOnGap = gap > CHAPTER_GAP_MS && (chDuration >= CHAPTER_MIN_DUR_MS || chCues >= CHAPTER_MIN_CUES);
    const splitOnMaxDur = curr.t1Ms - chStart > CHAPTER_MAX_DUR_MS;

    if (splitOnGap || splitOnMaxDur) {
      pushChapter(startIdx, i - 1);
      startIdx = i;
    }
  }
  pushChapter(startIdx, cues.length - 1);
  return chapters;
}

function formatDefaultLiveTitle(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  const y = date.getFullYear();
  const m = pad(date.getMonth() + 1);
  const d = pad(date.getDate());
  const hh = pad(date.getHours());
  const mm = pad(date.getMinutes());
  return `LiveDub 实时课程 ${y}-${m}-${d} ${hh}:${mm}`;
}

function findNearestVisualText(seg, visuals) {
  if (!Array.isArray(visuals) || visuals.length === 0) return '';
  const sameSession = seg.sessionId ? visuals.filter((v) => v.sessionId === seg.sessionId) : [];
  const pool = sameSession.length > 0 ? sameSession : visuals;
  let best = null;
  let bestDist = Infinity;
  for (const vis of pool) {
    let dist;
    if (seg.ts > 0 && vis.ts > 0) {
      dist = Math.abs(vis.ts - seg.ts);
    } else if (vis.tMs != null) {
      dist = Math.abs(vis.tMs - seg.t0Ms);
    } else {
      dist = Math.abs((vis.seq ?? 0) - (seg.seq ?? 0));
    }
    if (dist < bestDist) {
      bestDist = dist;
      best = vis;
    }
  }
  return best?.text ?? '';
}

function parseLiveEventsToCues(events) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const segments = new Map();
  const translations = new Map();
  const visuals = [];

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev || typeof ev !== 'object') continue;
    if (ev.type === 'segment') {
      const id = ev.id != null ? String(ev.id) : `seg-idx-${i}`;
      const t0Ms = Math.max(0, Math.round(Number(ev.t0Ms) || 0));
      const rawT1 = Math.round(Number(ev.t1Ms) || t0Ms + 1);
      const t1Ms = rawT1 >= t0Ms ? rawT1 : t0Ms;
      segments.set(id, {
        id,
        t0Ms,
        t1Ms,
        text: cleanCueText(ev.text ?? ''),
        ts: Number.isFinite(Number(ev.ts)) ? Number(ev.ts) : 0,
        seq: Number.isFinite(Number(ev.seq)) ? Number(ev.seq) : i,
        sessionId: String(ev.sessionId ?? ''),
      });
    } else if (ev.type === 'translation' && ev.final === true && ev.id != null) {
      const txt = cleanCueText(ev.text ?? '');
      if (txt) translations.set(String(ev.id), txt);
    } else if (ev.type === 'visual-context' || ev.type === 'visual_context') {
      const text = typeof ev.text === 'string' ? ev.text.trim().slice(0, 2000) : '';
      if (!text) continue;
      const rawTMs = ev.tMs ?? ev.t0Ms ?? ev.atMs;
      visuals.push({
        text,
        ts: Number.isFinite(Number(ev.ts)) ? Number(ev.ts) : 0,
        tMs: Number.isFinite(Number(rawTMs)) ? Number(rawTMs) : null,
        seq: Number.isFinite(Number(ev.seq)) ? Number(ev.seq) : i,
        sessionId: String(ev.sessionId ?? ''),
      });
    }
  }

  const cues = [];
  for (const seg of segments.values()) {
    const src = seg.text;
    const dst = translations.get(seg.id) ?? '';
    if (!src && !dst) continue;
    const ocr = findNearestVisualText(seg, visuals);
    cues.push({
      t0Ms: seg.t0Ms,
      t1Ms: seg.t1Ms,
      src,
      dst,
      ...(ocr ? { ocr } : {}),
    });
  }
  cues.sort((a, b) => a.t0Ms - b.t0Ms);
  return cues.slice(0, LOCAL_CUE_CAP);
}

function resolveFormat(source, format, content) {
  const fmt = format ?? 'auto';
  if (!['auto', 'url', 'srt', 'vtt', 'jsonl', 'text', 'live'].includes(fmt)) {
    throw new ToolError('INVALID_INPUT', `不支持的格式：${fmt}`);
  }
  if (fmt !== 'auto') return fmt;

  const trimmed = String(source ?? '').trim();
  if (content == null) {
    if (trimmed === 'live') return 'live';
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return 'url';
    if (/^(?:data|javascript|blob):/i.test(trimmed)) {
      throw new ToolError('INVALID_INPUT', '只支持 http(s) 地址或本地文件');
    }
  }

  const ext = path.extname(trimmed.split(/[?#]/, 1)[0]).toLowerCase();
  if (ext === '.srt') return 'srt';
  if (ext === '.vtt') return 'vtt';
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';
  if (ext === '.txt' || ext === '.md') return 'text';

  if (typeof content === 'string') {
    const sample = content.replace(/^\uFEFF/, '').trimStart();
    if (/^WEBVTT\b/i.test(sample)) return 'vtt';
    if (/-->/.test(sample.slice(0, 1000))) return 'srt';
    if (sample.startsWith('{')) return 'jsonl';
  }
  return 'text';
}

function mergeSecondaryTrack(primaryCues, secondaryCues) {
  if (!Array.isArray(secondaryCues) || secondaryCues.length === 0) {
    return primaryCues.map((c) => ({ t0Ms: c.t0Ms, t1Ms: c.t1Ms, src: c.text, dst: '' }));
  }
  const used = new Set();
  return primaryCues.map((c) => {
    let bestIdx = -1;
    let bestDiff = 501;
    for (let i = 0; i < secondaryCues.length; i += 1) {
      if (used.has(i)) continue;
      const diff = Math.abs(secondaryCues[i].t0Ms - c.t0Ms);
      if (diff <= 500 && diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    let dst = '';
    if (bestIdx >= 0) {
      used.add(bestIdx);
      dst = secondaryCues[bestIdx].text ?? '';
    }
    return { t0Ms: c.t0Ms, t1Ms: c.t1Ms, src: c.text, dst };
  });
}

function makeCourseId(title, source) {
  const hash = crypto.createHash('sha256').update(String(source)).digest('hex').slice(0, 6);
  const baseSlug = String(title || source || 'course')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
    .replace(/-+$/g, '');
  const slug = baseSlug && /^[a-z0-9]/.test(baseSlug) ? baseSlug : 'course';
  return `${slug}-${hash}`;
}

function readLocalSourceFile(source) {
  if (source.includes('\0')) {
    throw new ToolError('INVALID_INPUT', '文件路径包含非法空字节');
  }
  const resolved = path.resolve(source);
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch (err) {
    throw new ToolError('PARSE_FAILED', `无法读取文件：${resolved} (${err?.code ?? err?.message})`);
  }
  if (!stat.isFile()) {
    throw new ToolError('INVALID_INPUT', `目标不是普通文件：${resolved}`);
  }
  if (stat.size > MAX_LOCAL_FILE_BYTES) {
    throw new ToolError('INVALID_INPUT', `文件超过 5 MiB 上限：${resolved}`);
  }
  try {
    return fs.readFileSync(resolved, 'utf8');
  } catch (err) {
    throw new ToolError('IO_ERROR', `读取文件失败：${err?.message ?? err}`);
  }
}

export async function importCourse(store, args, options = {}) {
  const source = typeof args?.source === 'string' ? args.source.trim() : '';
  if (!source || source.length > 2048) {
    throw new ToolError('INVALID_INPUT', 'source 必须为 1..2048 字符的非空字符串');
  }
  if (args?.title !== undefined && (typeof args.title !== 'string' || args.title.length > 200)) {
    throw new ToolError('INVALID_INPUT', 'title 必须为 <= 200 字符的字符串');
  }
  if (args?.content !== undefined && (typeof args.content !== 'string' || Buffer.byteLength(args.content, 'utf8') > MAX_LOCAL_FILE_BYTES)) {
    throw new ToolError('INVALID_INPUT', 'content 必须为 <= 5 MiB 的字符串');
  }
  if (args?.lastSec !== undefined) {
    const ls = Number(args.lastSec);
    if (!Number.isFinite(ls) || ls < 1 || ls > 3600) {
      throw new ToolError('INVALID_INPUT', 'lastSec 必须在 1..3600 之间');
    }
  }

  const settings = store.getSettings();
  const langFrom = args?.langFrom ?? settings.langFrom ?? 'en';
  const langTo = args?.langTo ?? settings.langTo ?? 'zh';
  if (!LANG_TAG_RE.test(langFrom) || !LANG_TAG_RE.test(langTo)) {
    throw new ToolError('INVALID_INPUT', 'langFrom 或 langTo 语言标签格式无效');
  }

  const format = resolveFormat(source, args?.format, args?.content);
  const warnings = [];
  let rawCues = [];
  let inferredTitle = '';
  let sourceType = args?.content != null ? 'manual' : 'file';
  let urlField;
  let finalLangFrom = langFrom;
  let finalLangTo = langTo;

  if (format === 'url') {
    if (!/^https?:\/\//i.test(source)) {
      throw new ToolError('INVALID_INPUT', `只支持 http(s) 地址：${source}`);
    }
    sourceType = 'url';
    urlField = source;
    let page;
    try {
      page = await collectPage(source, options);
    } catch (err) {
      if (err instanceof PageParseError) {
        if (err.code === 'blocked_url') throw new ToolError('BLOCKED_URL', err.message);
        if (err.code === 'invalid_url') throw new ToolError('INVALID_INPUT', err.message);
        throw new ToolError('PARSE_FAILED', err.message);
      }
      throw new ToolError('PARSE_FAILED', err?.message ?? '抓取课程页面失败');
    }

    if (page.warning) warnings.push(page.warning);
    inferredTitle = page.title || '';
    const primary = page.subtitles?.[0]?.cues ?? [];
    const secondary = page.subtitles?.[1]?.cues ?? [];
    rawCues = mergeSecondaryTrack(primary, secondary);

    if (rawCues.length === 0) {
      if (Array.isArray(page.videos) && page.videos.length > 0) {
        warnings.push('页面没有带时间轴的字幕，已保留视频来源元数据。');
      } else {
        throw new ToolError('PARSE_FAILED', page.warning || '页面没有可导入的字幕或视频元数据。');
      }
    }
  } else if (format === 'live') {
    sourceType = 'live';
    const lastSec = args?.lastSec !== undefined ? Number(args.lastSec) : 3600;
    const status = await probeLiveStatus(settings.engineUrl, {
      lastSec,
      ...(options.fetch ? { fetchImpl: options.fetch } : {}),
    });
    if (!status.engineOnline) {
      throw new ToolError(
        'ENGINE_OFFLINE',
        'LiveDub 实时引擎未运行，无法保存直播字幕。',
        '先启动 LiveDub 引擎（npm start）并确认连接正常。',
      );
    }
    rawCues = parseLiveEventsToCues(status.recentEvents);
    if (rawCues.length === 0) {
      throw new ToolError('PARSE_FAILED', '当前实时会话尚无已识别的字幕片段可保存。');
    }
    inferredTitle = formatDefaultLiveTitle();
  } else {
    const rawText = args?.content != null ? args.content : readLocalSourceFile(source);
    if (format === 'srt' || format === 'vtt') {
      const parsed = parseLocalVttOrSrt(rawText);
      if (parsed.truncated) warnings.push(`本地字幕超过 ${LOCAL_CUE_CAP} 条，已截断保留前 ${LOCAL_CUE_CAP} 条。`);
      rawCues = parsed.cues;
      if (rawCues.length === 0) throw new ToolError('PARSE_FAILED', '未能从 SRT/VTT 中解析出有效字幕条目。');
    } else if (format === 'jsonl') {
      const parsed = parseJsonlContent(rawText);
      if (parsed.truncated) warnings.push(`会话记录超过 ${LOCAL_CUE_CAP} 条，已截断保留前 ${LOCAL_CUE_CAP} 条。`);
      rawCues = parsed.cues;
      if (parsed.meta) {
        if (parsed.meta.title) inferredTitle = String(parsed.meta.title).slice(0, 200);
        if (parsed.meta.video && /^https?:\/\//i.test(String(parsed.meta.video))) {
          urlField = String(parsed.meta.video);
        }
        if (parsed.meta.langFrom && LANG_TAG_RE.test(String(parsed.meta.langFrom))) finalLangFrom = String(parsed.meta.langFrom);
        if (parsed.meta.langTo && LANG_TAG_RE.test(String(parsed.meta.langTo))) finalLangTo = String(parsed.meta.langTo);
      }
      if (rawCues.length === 0) throw new ToolError('PARSE_FAILED', '未能从 JSONL 中解析出有效字幕条目。');
    } else if (format === 'text') {
      const parsed = parsePlainText(rawText);
      if (parsed.truncated) warnings.push(`文本段落超过 ${LOCAL_CUE_CAP} 条，已截断。`);
      rawCues = parsed.cues;
      if (rawCues.length === 0) throw new ToolError('PARSE_FAILED', '纯文本内容为空，无法导入。');
      warnings.push('纯文本导入无原始时间轴，已按每段 8 秒估算时间点。');
    }
  }

  rawCues.sort((a, b) => a.t0Ms - b.t0Ms);
  const cues = rawCues.map((c, idx) => ({
    id: `cue-${String(idx + 1).padStart(4, '0')}`,
    t0Ms: Math.max(0, Math.round(c.t0Ms)),
    t1Ms: Math.max(Math.max(0, Math.round(c.t0Ms)), Math.round(c.t1Ms)),
    src: String(c.src ?? ''),
    dst: String(c.dst ?? ''),
    ...(c.ocr ? { ocr: String(c.ocr).slice(0, 2000) } : {}),
  }));

  const chapters = segmentChapters(cues);
  const durationMs = cues.reduce((max, c) => Math.max(max, c.t1Ms), 0);
  const title = (args?.title?.trim() || inferredTitle || path.basename(source.split(/[?#]/, 1)[0]) || '未命名课程').slice(0, 200);
  const courseIdSeed = sourceType === 'live' && source === 'live'
    ? `live-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`
    : source;
  const courseId = makeCourseId(title, courseIdSeed);

  const courseRecord = {
    version: 1,
    id: courseId,
    title,
    source,
    sourceType,
    ...(urlField ? { url: urlField } : {}),
    langFrom: finalLangFrom,
    langTo: finalLangTo,
    durationMs,
    chapters,
    cues,
  };

  await store.saveCourse(courseRecord);

  return {
    ok: true,
    courseId,
    title,
    sourceType,
    cueCount: cues.length,
    chapterCount: chapters.length,
    durationMs,
    warnings,
  };
}
