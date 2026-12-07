/**
 * Pure context formatting & study prompt builders for LiveDub MCP App.
 */

export function formatTimeMs(ms) {
  const safe = Math.max(0, Math.floor(Number(ms) || 0));
  const totalSec = Math.floor(safe / 1000);
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${String(hours).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function findMatchedGlossary(cues, glossary, courseId) {
  if (!Array.isArray(cues) || cues.length === 0 || !glossary) return [];
  const merged = new Map();
  for (const term of Array.isArray(glossary.global) ? glossary.global : []) {
    if (term?.src) merged.set(term.src.toLowerCase(), term);
  }
  const courseTerms = courseId && glossary.byCourse ? glossary.byCourse[courseId] : null;
  for (const term of Array.isArray(courseTerms) ? courseTerms : []) {
    if (term?.src) merged.set(term.src.toLowerCase(), term);
  }
  if (merged.size === 0) return [];

  const haystack = cues
    .map((c) => `${c.src || ''} ${c.dst || ''} ${c.ocr || ''}`)
    .join(' \n ')
    .toLowerCase();

  const hits = [];
  for (const term of merged.values()) {
    if (haystack.includes(term.src.toLowerCase())) {
      hits.push(term);
    }
  }
  return hits;
}

export function formatSelectedCuesContext(course, selectedCues, matchedGlossary = []) {
  const list = Array.isArray(selectedCues) ? selectedCues : [];
  const courseTitle = course?.title || '未命名课程';
  const courseId = course?.id || 'unknown';
  const startMs = list.length ? Math.min(...list.map((c) => c.t0Ms ?? 0)) : 0;
  const endMs = list.length ? Math.max(...list.map((c) => c.t1Ms ?? c.t0Ms ?? 0)) : 0;

  const lines = [
    '[LiveDub 课程上下文]',
    `课程: ${courseTitle} (${courseId})`,
    `时间段: ${formatTimeMs(startMs)} - ${formatTimeMs(endMs)}`,
    '字幕片段:',
  ];

  for (const cue of list) {
    const stamp = formatTimeMs(cue.t0Ms ?? 0);
    const src = (cue.src || '').trim();
    const dst = (cue.dst || '').trim();
    if (src && dst) {
      lines.push(`- [${stamp}] EN: ${src} | ZH: ${dst}`);
    } else {
      lines.push(`- [${stamp}] ${src || dst}`);
    }
  }

  if (Array.isArray(matchedGlossary) && matchedGlossary.length > 0) {
    const termsText = matchedGlossary.map((t) => `${t.src}=${t.dst}`).join(', ');
    lines.push(`相关术语: ${termsText}`);
  }

  return lines.join('\n');
}

/**
 * Build MCP model-context content blocks (`text` + optional `resource_link`) for selected cues.
 */
export function buildModelContextItems(course, selectedCues, matchedGlossary = []) {
  const text = formatSelectedCuesContext(course, selectedCues, matchedGlossary);
  const items = [{ type: 'text', text }];
  const courseId = typeof course?.id === 'string' ? course.id.trim() : '';
  if (courseId) {
    const title = (course?.title || courseId).trim();
    items.push({
      type: 'resource_link',
      uri: `livedub://course/${encodeURIComponent(courseId)}/summary`,
      name: `${title} Summary`,
      mimeType: 'text/markdown',
    });
  }
  return items;
}

export const STUDY_PRESETS = {
  feynman: {
    id: 'feynman',
    label: '费曼精讲这段',
    prefix: '请用费曼学习法精讲当前课程片段（附核心直觉、易错点与类比）：',
  },
  code: {
    id: 'code',
    label: '生成代码练习',
    prefix: '请基于当前课程片段的核心概念，设计 1 个循序渐进的可运行代码练习（含题目要求、脚手架提示与参考解法）：',
  },
  quiz: {
    id: 'quiz',
    label: '出 3 道检测题',
    prefix: '请根据当前课程片段出 3 道概念检测题（含选择题与简答题），先不要直接给答案，等我作答后再批改：',
  },
};

export function buildStudyPrompt(presetId, { course, cues, focusMs = 0, matchedGlossary = [] }) {
  const preset = STUDY_PRESETS[presetId];
  if (!preset) {
    throw new Error(`Unknown study preset: ${presetId}`);
  }
  const excerpt = Array.isArray(cues) && cues.length > 0
    ? formatSelectedCuesContext(course, cues, matchedGlossary)
    : `[LiveDub 课程上下文]\n课程: ${course?.title || '未命名课程'} (${course?.id || 'unknown'})\n时间点: ${formatTimeMs(focusMs)}`;
  return `${preset.prefix}\n\n${excerpt}`;
}

export function buildLiveSummaryPrompt(pairedItems = []) {
  const list = Array.isArray(pairedItems) ? pairedItems.filter(Boolean).slice(-30) : [];
  if (list.length === 0) {
    return '请帮我总结 LiveDub 实时同传刚才讲的核心内容与关键术语（当前面板尚未捕获到字幕片段，请先调用 get_live_status 获取最近直播事件后再总结）。';
  }
  const lines = [
    '请总结以下 LiveDub 实时同传刚才讲的核心内容、关键概念与易错点（如包含画面 OCR 请一并结合解释）：',
    '',
    '[LiveDub 实时同传片段]',
  ];
  for (const item of list) {
    const stamp = formatTimeMs(item.t0Ms ?? 0);
    const src = String(item.src || '').trim();
    const dst = String(item.dst || '').trim();
    const ocr = String(item.ocr || '').trim();
    const parts = [];
    if (src && dst) {
      parts.push(`- [${stamp}] EN: ${src} | ZH: ${dst}`);
    } else if (src || dst) {
      parts.push(`- [${stamp}] ${src || dst}`);
    }
    if (ocr) {
      parts.push(`  (OCR: ${ocr})`);
    }
    if (parts.length > 0) lines.push(...parts);
  }
  return lines.join('\n');
}
