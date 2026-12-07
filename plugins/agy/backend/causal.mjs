import crypto from 'node:crypto';
import { ToolError } from './mcp-stdio.mjs';
import { formatTimestamp } from './notes-export.mjs';

export const CAUSAL_RELATIONS = Object.freeze({
  motivates: Object.freeze({ label: '动机引出', verb: '引出' }),
  derives: Object.freeze({ label: '推导得出', verb: '推导出' }),
  explains: Object.freeze({ label: '机理解释', verb: '解释' }),
  contrasts: Object.freeze({ label: '对比替代', verb: '对比替代' }),
  prerequisite: Object.freeze({ label: '前置依赖', verb: '支撑理解' }),
  visual_prompts_speech: Object.freeze({ label: '画面引出', verb: '引出讲解' }),
});

export const DIRECTIONAL_RELATIONS = new Set(['motivates', 'derives', 'prerequisite']);

const CAUSAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

const STOPWORDS = new Set([
  'this', 'that', 'with', 'from', 'have', 'what', 'when', 'where', 'which', 'there', 'their', 'about',
  'into', 'your', 'they', 'them', 'then', 'than', 'will', 'just', 'like', 'some', 'more', 'also', 'been',
  'were', 'would', 'could', 'should', 'because', 'therefore', 'thus', 'hence', 'leads', 'causes', 'means',
  'unlike', 'instead', 'compared', 'since', 'only', 'very', 'much', 'many', 'such', 'each', 'other',
  'here', 'lecture', 'slide', 'today', 'first', 'second', 'next', 'video', 'course', 'concept',
  '这个', '我们', '一个', '可以', '就是', '如果', '因为', '所以', '因此', '导致', '从而', '然后',
  '这里', '那个', '没有', '什么', '怎么', '以及', '或者', '不是', '已经', '进行', '通过', '当前',
  '课程', '今天', '大家', '同学', '比较', '主要', '其实', '比如', '例如', '下面',
]);

const CONNECTIVE_RULES = [
  {
    relation: 'derives',
    intraSplit: /\b(?:therefore|thus|hence|consequently)\b|因此|所以|从而|由此可见/i,
    backwardSplit: /\b(?:because|since)\b|因为|由于/i,
    forwardRe: /\b(?:therefore|thus|hence|consequently|leads to|results in|causes)\b|因此|所以|导致|从而|由此可见|使得/i,
    backwardRe: /\b(?:because|since)\b|因为|由于/i,
    score: 5,
  },
  {
    relation: 'motivates',
    forwardRe: /\b(?:in order to|to solve|to avoid|to address|to overcome|motivates?)\b|为了解决|为了避免|为了克服|从而解决|引出/i,
    score: 4,
  },
  {
    relation: 'contrasts',
    forwardRe: /\b(?:instead of|unlike|compared to|in contrast to|whereas|rather than)\b|相比之下|不同于|而不是|替代了|相较于/i,
    score: 4,
  },
  {
    relation: 'explains',
    forwardRe: /\b(?:means|is called|defined as|stands for|refers to|that is|for example)\b|是指|叫做|称为|定义为|意思是|举个例子|解释了/i,
    score: 3,
  },
];

function collapseSpace(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function clipQuote(text, maxLen = 180) {
  const clean = collapseSpace(text);
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

function cueCombinedText(cue) {
  return [cue?.src ?? '', cue?.dst ?? '', cue?.ocr ?? ''].filter(Boolean).join('\n');
}

function defaultCueQuote(cue) {
  const candidate = collapseSpace(cue?.dst) || collapseSpace(cue?.src) || collapseSpace(cue?.ocr);
  return clipQuote(candidate, 180);
}

function findChapterForCue(chapters, tMs) {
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

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function includesTerm(text, term) {
  const hay = String(text ?? '');
  const needle = String(term ?? '').trim();
  if (!needle) return false;
  if (/[\u4e00-\u9fff]/.test(needle)) return hay.includes(needle);
  return new RegExp(`(?:^|[^A-Za-z0-9])${escapeRegExp(needle)}(?:$|[^A-Za-z0-9])`, 'i').test(hay);
}

function extractSignificantTerms(text, glossaryTerms = []) {
  const raw = String(text ?? '');
  const out = [];
  const seen = new Set();
  const add = (term) => {
    const clean = collapseSpace(term);
    if (clean.length < 2 || clean.length > 48) return;
    const key = clean.toLowerCase();
    if (STOPWORDS.has(key) || seen.has(key) || /^\d+$/.test(clean)) return;
    seen.add(key);
    out.push(clean);
  };

  for (const g of Array.isArray(glossaryTerms) ? glossaryTerms : []) {
    if (g?.src && includesTerm(raw, g.src)) add(g.src);
    if (g?.dst && includesTerm(raw, g.dst)) add(g.dst);
  }

  const words = raw.match(/[A-Za-z][A-Za-z0-9_+-]{2,}/g) ?? [];
  for (let i = 0; i < words.length; i += 1) {
    if (words[i].length >= 4) add(words[i]);
    if (i + 1 < words.length && words[i].length >= 4 && words[i + 1].length >= 4) {
      add(`${words[i]} ${words[i + 1]}`);
    }
  }

  for (const chunk of raw.match(/[\u4e00-\u9fff]{2,8}/g) ?? []) {
    add(chunk);
  }

  return out;
}

function sharedSignificantTerms(leftText, rightText, glossaryTerms = []) {
  const left = extractSignificantTerms(leftText, glossaryTerms);
  const found = [];
  const seen = new Set();
  for (const term of left) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    if (includesTerm(rightText, term)) found.push(term);
  }
  found.sort((a, b) => b.length - a.length);
  return found;
}

function sanitizeNodeLabel(text) {
  return collapseSpace(text).replace(/["<>]/g, "'").slice(0, 80);
}

function normalizeTextForQuoteCheck(text) {
  return collapseSpace(text).toLowerCase();
}

export function makeCausalLinkId(nowMs = Date.now()) {
  return `cl-${nowMs}-${crypto.randomBytes(2).toString('hex')}`;
}

/**
 * Extract deterministic causal candidates from course cues, chapters, glossary terms, and optional OCR.
 * Runs purely offline without external APIs or runtime dependencies.
 */
export function extractCausalCandidates(course, { chapterId = null, glossaryTerms = [], limit = 25 } = {}) {
  const cues = Array.isArray(course?.cues) ? course.cues : [];
  const chapters = Array.isArray(course?.chapters) ? course.chapters : [];
  const maxLimit = Math.max(1, Math.min(50, Math.round(Number(limit) || 25)));
  if (cues.length === 0) return [];

  let targetChapter = null;
  if (chapterId) {
    targetChapter = chapters.find((ch) => ch.id === chapterId) ?? null;
    if (!targetChapter) {
      throw new ToolError('INVALID_INPUT', `课程 ${course.id} 中找不到章节：${chapterId}`);
    }
  }

  const chapterByCueId = new Map();
  for (const cue of cues) {
    const ch = findChapterForCue(chapters, cue.t0Ms ?? 0);
    chapterByCueId.set(cue.id, ch?.id ?? null);
  }

  const inScope = (causeCue, effectCue) => {
    if (!targetChapter) return true;
    const cCh = chapterByCueId.get(causeCue.id);
    const eCh = chapterByCueId.get(effectCue.id);
    return cCh === targetChapter.id || eCh === targetChapter.id;
  };

  const candidates = [];
  const pushCandidate = (cand) => {
    if (!inScope(cand._causeCue, cand._effectCue)) return;
    const { _causeCue, _effectCue, ...rest } = cand;
    candidates.push(rest);
  };

  const buildNode = (cue, fallbackLabel) => {
    const tMs = Math.max(0, Math.round(Number(cue?.t0Ms ?? 0)));
    const chId = chapterByCueId.get(cue.id) ?? null;
    const quote = defaultCueQuote(cue);
    return {
      cueId: cue.id,
      ...(chId ? { chapterId: chId } : {}),
      tMs,
      quote,
      label: clipQuote(fallbackLabel || quote, 48),
    };
  };

  // Pass 1: Explicit causal/contrast/explanation connectives (intra-cue & neighboring cues)
  for (let i = 0; i < cues.length; i += 1) {
    const cur = cues[i];
    const curText = `${collapseSpace(cur.src)} ${collapseSpace(cur.dst)}`.trim();
    if (!curText) continue;

    // Intra-cue split (single cue states both cause & effect)
    const deriveForward = curText.match(/\b(?:therefore|thus|hence|leads to|results in|causes)\b|因此|所以|导致|从而/i);
    const deriveBackward = curText.match(/\b(?:because|since)\b|因为|由于/i);
    if (deriveForward && deriveForward.index > 3) {
      const left = curText.slice(0, deriveForward.index).trim();
      const right = curText.slice(deriveForward.index + deriveForward[0].length).trim();
      if (left.length >= 4 && right.length >= 4) {
        pushCandidate({
          _causeCue: cur,
          _effectCue: cur,
          relation: 'derives',
          relationLabel: CAUSAL_RELATIONS.derives.label,
          cause: buildNode(cur, left),
          effect: buildNode(cur, right),
          evidence: deriveForward[0],
          explanation: `同一语句中的显式因果连接词「${deriveForward[0]}」`,
          crossChapter: false,
          source: 'rule_connective',
          score: 5,
        });
      }
    } else if (deriveBackward && deriveBackward.index > 3) {
      const effectPart = curText.slice(0, deriveBackward.index).trim();
      const causePart = curText.slice(deriveBackward.index + deriveBackward[0].length).trim();
      if (effectPart.length >= 4 && causePart.length >= 4) {
        pushCandidate({
          _causeCue: cur,
          _effectCue: cur,
          relation: 'derives',
          relationLabel: CAUSAL_RELATIONS.derives.label,
          cause: buildNode(cur, causePart),
          effect: buildNode(cur, effectPart),
          evidence: deriveBackward[0],
          explanation: `同一语句中的显式因果归因「${deriveBackward[0]}」`,
          crossChapter: false,
          source: 'rule_connective',
          score: 5,
        });
      }
    }

    // Inter-cue window (i -> i+1 .. i+3)
    for (let j = i + 1; j < cues.length && j <= i + 3; j += 1) {
      const next = cues[j];
      const nextText = `${collapseSpace(next.src)} ${collapseSpace(next.dst)}`.trim();
      if (!nextText) continue;
      const crossChapter = Boolean(
        chapterByCueId.get(cur.id) &&
        chapterByCueId.get(next.id) &&
        chapterByCueId.get(cur.id) !== chapterByCueId.get(next.id),
      );
      const shared = sharedSignificantTerms(curText, nextText, glossaryTerms);

      for (const rule of CONNECTIVE_RULES) {
        const fwdMatch = nextText.match(rule.forwardRe) || (rule.relation !== 'derives' ? curText.match(rule.forwardRe) : null);
        const bwdMatch = rule.backwardRe ? nextText.match(rule.backwardRe) : null;
        if (fwdMatch) {
          const evidence = shared[0] ? `${fwdMatch[0]} · ${shared[0]}` : fwdMatch[0];
          pushCandidate({
            _causeCue: cur,
            _effectCue: next,
            relation: rule.relation,
            relationLabel: CAUSAL_RELATIONS[rule.relation].label,
            cause: buildNode(cur),
            effect: buildNode(next),
            evidence: evidence.slice(0, 80),
            explanation: `相邻讲解出现「${fwdMatch[0]}」连接${shared[0] ? `（共享概念：${shared[0]}）` : ''}`,
            crossChapter,
            source: 'rule_connective',
            score: rule.score + (shared.length > 0 ? 1 : 0) + (crossChapter ? 1 : 0),
          });
          break;
        }
        if (bwdMatch && shared.length > 0) {
          pushCandidate({
            _causeCue: next,
            _effectCue: cur,
            relation: rule.relation,
            relationLabel: CAUSAL_RELATIONS[rule.relation].label,
            cause: buildNode(next),
            effect: buildNode(cur),
            evidence: `${bwdMatch[0]} · ${shared[0]}`.slice(0, 80),
            explanation: `后句以「${bwdMatch[0]}」解释前句原因（共享概念：${shared[0]}）`,
            crossChapter,
            source: 'rule_connective',
            score: rule.score,
          });
          break;
        }
      }
    }
  }

  // Pass 2: Cross-chapter prerequisite progression via first-seen vs subsequent chapter terms
  if (chapters.length >= 2) {
    const firstByTerm = new Map();
    for (const cue of cues) {
      const chId = chapterByCueId.get(cue.id);
      if (!chId) continue;
      const text = cueCombinedText(cue);
      const terms = extractSignificantTerms(text, glossaryTerms);
      for (const term of terms) {
        const key = term.toLowerCase();
        const existingFirst = firstByTerm.get(key);
        if (!existingFirst) {
          firstByTerm.set(key, { term, cue, chId });
          continue;
        }
        if (existingFirst.chId !== chId && (cue.t0Ms ?? 0) > (existingFirst.cue.t0Ms ?? 0)) {
          pushCandidate({
            _causeCue: existingFirst.cue,
            _effectCue: cue,
            relation: 'prerequisite',
            relationLabel: CAUSAL_RELATIONS.prerequisite.label,
            cause: buildNode(existingFirst.cue, `${existingFirst.term}：${defaultCueQuote(existingFirst.cue)}`),
            effect: buildNode(cue),
            evidence: existingFirst.term.slice(0, 80),
            explanation: `概念「${existingFirst.term}」先在前面章节引入，后在后续章节复用展开`,
            crossChapter: true,
            source: 'rule_cross_chapter',
            score: 4,
          });
          // Only keep earliest cross-chapter bridge per term key to avoid spam
          firstByTerm.set(key, { ...existingFirst, matched: true });
        }
      }
    }
  }

  // Pass 3: Visual OCR -> Speech (within same cue or <= 30s speech cue)
  for (let i = 0; i < cues.length; i += 1) {
    const frameCue = cues[i];
    const ocr = collapseSpace(frameCue.ocr);
    if (!ocr) continue;
    for (let j = i; j < cues.length && j <= i + 4; j += 1) {
      const speechCue = cues[j];
      const gap = (speechCue.t0Ms ?? 0) - (frameCue.t0Ms ?? 0);
      if (gap < 0 || gap > 30_000) continue;
      const spoken = `${collapseSpace(speechCue.src)} ${collapseSpace(speechCue.dst)}`.trim();
      if (!spoken) continue;
      const shared = sharedSignificantTerms(ocr, spoken, glossaryTerms);
      if (shared.length === 0) continue;
      const crossChapter = Boolean(
        chapterByCueId.get(frameCue.id) &&
        chapterByCueId.get(speechCue.id) &&
        chapterByCueId.get(frameCue.id) !== chapterByCueId.get(speechCue.id),
      );
      pushCandidate({
        _causeCue: frameCue,
        _effectCue: speechCue,
        relation: 'visual_prompts_speech',
        relationLabel: CAUSAL_RELATIONS.visual_prompts_speech.label,
        cause: {
          cueId: frameCue.id,
          ...(chapterByCueId.get(frameCue.id) ? { chapterId: chapterByCueId.get(frameCue.id) } : {}),
          tMs: Math.max(0, Math.round(Number(frameCue.t0Ms ?? 0))),
          quote: clipQuote(ocr, 180),
          label: clipQuote(`画面：${ocr}`, 48),
        },
        effect: buildNode(speechCue),
        evidence: shared[0].slice(0, 80),
        explanation: `画面 OCR 出现「${shared[0]}」并随后在口播中展开讲解`,
        crossChapter,
        source: 'rule_ocr',
        score: 5,
      });
      break;
    }
  }

  // Deduplicate by (relation, cause.cueId, effect.cueId)
  const dedup = new Map();
  for (const cand of candidates) {
    const key = `${cand.relation}|${cand.cause.cueId}|${cand.effect.cueId}`;
    const prev = dedup.get(key);
    if (!prev || cand.score > prev.score) {
      dedup.set(key, cand);
    }
  }

  return [...dedup.values()]
    .sort((a, b) => (b.score - a.score) || (a.cause.tMs - b.cause.tMs))
    .slice(0, maxLimit);
}

/**
 * Validate, hydrate from authoritative course cues/chapters, and evidence-check a causal link.
 * Never allows fabricated cue IDs or silent hallucinated quotes to pass as verified.
 */
export function verifyAndNormalizeCausalLink(course, rawLink, { existing = null, strict = false } = {}) {
  if (!rawLink || typeof rawLink !== 'object' || Array.isArray(rawLink)) {
    throw new ToolError('INVALID_INPUT', '因果边必须是对象');
  }

  const relation = typeof rawLink.relation === 'string' ? rawLink.relation.trim() : '';
  if (!Object.prototype.hasOwnProperty.call(CAUSAL_RELATIONS, relation)) {
    throw new ToolError(
      'INVALID_INPUT',
      `非法因果关系类型：${String(rawLink.relation ?? '')}`,
      `允许值：${Object.keys(CAUSAL_RELATIONS).join(', ')}`,
    );
  }

  let id = existing?.id;
  if (rawLink.id !== undefined) {
    if (typeof rawLink.id !== 'string' || !CAUSAL_ID_RE.test(rawLink.id) || rawLink.id.includes('..')) {
      throw new ToolError('INVALID_INPUT', `非法因果边 id：${String(rawLink.id)}`);
    }
    id = rawLink.id;
  }
  if (!id) id = makeCausalLinkId();

  const cues = Array.isArray(course?.cues) ? course.cues : [];
  const chapters = Array.isArray(course?.chapters) ? course.chapters : [];
  const cueMap = new Map(cues.map((c) => [c.id, c]));

  const normalizeEndpoint = (rawEp, roleName, expectedRoleKey) => {
    if (!rawEp || typeof rawEp !== 'object' || Array.isArray(rawEp)) {
      throw new ToolError('INVALID_INPUT', `${roleName} 必须是对象，且包含 cueId`);
    }
    const cueId = typeof rawEp.cueId === 'string' ? rawEp.cueId.trim() : '';
    if (!cueId) {
      throw new ToolError('INVALID_INPUT', `${roleName}.cueId 不能为空`);
    }
    const cue = cueMap.get(cueId);
    if (!cue) {
      throw new ToolError('INVALID_INPUT', `${roleName}.cueId 在课程 ${course.id} 中不存在：${cueId}`);
    }
    const tMs = Math.max(0, Math.round(Number(cue.t0Ms ?? 0)));
    const ch = findChapterForCue(chapters, tMs);
    const haystack = normalizeTextForQuoteCheck(cueCombinedText(cue));
    let quote = typeof rawEp.quote === 'string' ? collapseSpace(rawEp.quote) : '';
    const issues = [];
    if (quote) {
      if (quote.length > 400) {
        throw new ToolError('INVALID_INPUT', `${roleName}.quote 不能超过 400 字符`);
      }
      if (!haystack.includes(normalizeTextForQuoteCheck(quote))) {
        issues.push(`${expectedRoleKey}_quote_mismatch`);
      }
    } else {
      quote = defaultCueQuote(cue);
    }

    const rawLabel = typeof rawEp.label === 'string' ? collapseSpace(rawEp.label) : '';
    const label = rawLabel ? rawLabel.slice(0, 120) : clipQuote(quote, 48);
    if (!label) {
      throw new ToolError('INVALID_INPUT', `${roleName}.label 不能为空`);
    }

    return {
      node: {
        cueId: cue.id,
        ...(ch?.id ? { chapterId: ch.id } : {}),
        tMs,
        quote,
        label,
      },
      issues,
    };
  };

  const causeRes = normalizeEndpoint(rawLink.cause, 'cause', 'cause');
  const effectRes = normalizeEndpoint(rawLink.effect, 'effect', 'effect');
  const verificationIssues = [...causeRes.issues, ...effectRes.issues];

  if (DIRECTIONAL_RELATIONS.has(relation) && effectRes.node.tMs < causeRes.node.tMs) {
    verificationIssues.push('inverted_timeline');
  }

  const verified = verificationIssues.length === 0;
  if (strict && !verified) {
    throw new ToolError(
      'INVALID_INPUT',
      `因果证据核验未通过（${verificationIssues.join(', ')}）`,
      'cause.quote / effect.quote 必须是对应字幕或 OCR 原文子串，且前因时间不能晚于后果。',
    );
  }

  const evidence = typeof rawLink.evidence === 'string' ? collapseSpace(rawLink.evidence).slice(0, 120) : '';
  const explanation = typeof rawLink.explanation === 'string' ? collapseSpace(rawLink.explanation).slice(0, 600) : '';
  const source = typeof rawLink.source === 'string' && rawLink.source.trim()
    ? collapseSpace(rawLink.source).slice(0, 40)
    : (existing?.source ?? 'agent');

  const nowIso = new Date().toISOString();
  const crossChapter = Boolean(
    causeRes.node.chapterId &&
    effectRes.node.chapterId &&
    causeRes.node.chapterId !== effectRes.node.chapterId,
  );

  return {
    id,
    relation,
    relationLabel: CAUSAL_RELATIONS[relation].label,
    cause: causeRes.node,
    effect: effectRes.node,
    ...(evidence ? { evidence } : {}),
    ...(explanation ? { explanation } : {}),
    source,
    crossChapter,
    verified,
    verificationIssues,
    createdAt: existing?.createdAt ?? nowIso,
    updatedAt: nowIso,
  };
}

export function summarizeCausalLinks(links = []) {
  const byRelation = {};
  for (const rel of Object.keys(CAUSAL_RELATIONS)) byRelation[rel] = 0;
  let verifiedCount = 0;
  let crossChapterCount = 0;
  const list = Array.isArray(links) ? links : [];
  for (const link of list) {
    if (!link) continue;
    if (Object.prototype.hasOwnProperty.call(byRelation, link.relation)) {
      byRelation[link.relation] += 1;
    }
    if (link.verified !== false) verifiedCount += 1;
    if (link.crossChapter) crossChapterCount += 1;
  }
  return {
    total: list.length,
    verifiedCount,
    crossChapterCount,
    byRelation,
  };
}

export function renderCausalMermaid(course, links = []) {
  const list = Array.isArray(links) ? links : [];
  if (list.length === 0) {
    return 'flowchart LR\n  empty["暂无已记录的课程因果边"]';
  }

  const chapters = Array.isArray(course?.chapters) ? course.chapters : [];
  const chapterById = new Map(chapters.map((ch) => [ch.id, ch]));
  const nodeMap = new Map();
  const nodeIdFor = (ep) => {
    const safeCue = String(ep.cueId).replace(/[^A-Za-z0-9_]/g, '_');
    const safeLabel = sanitizeNodeLabel(ep.label || ep.quote || ep.cueId);
    const id = `n_${safeCue}`;
    if (!nodeMap.has(id)) {
      nodeMap.set(id, {
        id,
        chapterId: ep.chapterId ?? null,
        tMs: ep.tMs ?? 0,
        text: `[${formatTimestamp(ep.tMs ?? 0)}] ${safeLabel}`,
      });
    }
    return id;
  };

  for (const link of list) {
    nodeIdFor(link.cause);
    nodeIdFor(link.effect);
  }

  const lines = ['flowchart LR'];
  if (chapters.length > 0) {
    const grouped = new Map();
    const ungrouped = [];
    for (const node of nodeMap.values()) {
      if (node.chapterId && chapterById.has(node.chapterId)) {
        if (!grouped.has(node.chapterId)) grouped.set(node.chapterId, []);
        grouped.get(node.chapterId).push(node);
      } else {
        ungrouped.push(node);
      }
    }
    for (const ch of chapters) {
      const nodes = grouped.get(ch.id);
      if (!nodes || nodes.length === 0) continue;
      const sgId = `sg_${String(ch.id).replace(/[^A-Za-z0-9_]/g, '_')}`;
      const chTitle = sanitizeNodeLabel(ch.title || ch.id);
      lines.push(`  subgraph ${sgId}["${chTitle}"]`);
      for (const n of nodes.sort((a, b) => a.tMs - b.tMs)) {
        lines.push(`    ${n.id}["${n.text}"]`);
      }
      lines.push('  end');
    }
    for (const n of ungrouped) {
      lines.push(`  ${n.id}["${n.text}"]`);
    }
  } else {
    for (const n of [...nodeMap.values()].sort((a, b) => a.tMs - b.tMs)) {
      lines.push(`  ${n.id}["${n.text}"]`);
    }
  }

  for (const link of list) {
    const fromId = nodeIdFor(link.cause);
    const toId = nodeIdFor(link.effect);
    const relLabel = CAUSAL_RELATIONS[link.relation]?.label ?? link.relation;
    const edgeText = sanitizeNodeLabel(link.evidence ? `${relLabel}: ${link.evidence}` : relLabel);
    lines.push(`  ${fromId} -->|"${edgeText}"| ${toId}`);
  }

  return lines.join('\n');
}

export function renderCausalMarkdown(course, links = []) {
  const list = [...(Array.isArray(links) ? links : [])].sort(
    (a, b) => (a.cause?.tMs ?? 0) - (b.cause?.tMs ?? 0) || (a.effect?.tMs ?? 0) - (b.effect?.tMs ?? 0),
  );
  const summary = summarizeCausalLinks(list);
  const chapters = Array.isArray(course?.chapters) ? course.chapters : [];
  const chapterById = new Map(chapters.map((ch) => [ch.id, ch]));
  const mermaid = renderCausalMermaid(course, list);

  const lines = [
    `# ${course?.title || course?.id || 'Course'} — 课程内部因果关系图谱`,
    '',
    '## 统计概览',
    '',
    `- **Course ID**: \`${course?.id}\``,
    `- **因果边总数**: ${summary.total}`,
    `- **原句证据已核验**: ${summary.verifiedCount}/${summary.total}`,
    `- **跨章节因果链**: ${summary.crossChapterCount}`,
    '',
    '## Mermaid 因果图',
    '',
    '```mermaid',
    mermaid,
    '```',
    '',
    '## 因果边与原文证据清单',
    '',
  ];

  if (list.length === 0) {
    lines.push('（暂无已保存的课程因果边）', '');
    return lines.join('\n');
  }

  list.forEach((link, idx) => {
    const relLabel = CAUSAL_RELATIONS[link.relation]?.label ?? link.relation;
    const status = link.verified ? '✓ 原句已核验' : `⚠ 待核验 (${(link.verificationIssues ?? []).join(', ')})`;
    const crossTag = link.crossChapter ? ' · 跨章节' : '';
    const causeCh = link.cause?.chapterId ? chapterById.get(link.cause.chapterId)?.title || link.cause.chapterId : '';
    const effectCh = link.effect?.chapterId ? chapterById.get(link.effect.chapterId)?.title || link.effect.chapterId : '';
    lines.push(`### ${idx + 1}. \`${link.id}\` [${relLabel}] (${status}${crossTag})`);
    lines.push('');
    lines.push(
      `- **因 [${formatTimestamp(link.cause?.tMs ?? 0)}]**${causeCh ? ` (${causeCh})` : ''}：**${link.cause?.label}**`,
    );
    lines.push(`  > ${link.cause?.quote}`);
    lines.push(
      `- **果 [${formatTimestamp(link.effect?.tMs ?? 0)}]**${effectCh ? ` (${effectCh})` : ''}：**${link.effect?.label}**`,
    );
    lines.push(`  > ${link.effect?.quote}`);
    if (link.evidence) lines.push(`- **关键词/连接证据**：${link.evidence}`);
    if (link.explanation) lines.push(`- **因果机制说明**：${link.explanation}`);
    lines.push('');
  });

  return lines.join('\n');
}

export function buildFlashcardFromCausalLink(link) {
  if (!link || !link.cause || !link.effect) {
    throw new ToolError('INVALID_INPUT', '无法从不完整的因果边生成闪卡');
  }
  const meta = CAUSAL_RELATIONS[link.relation] ?? { label: link.relation, verb: '引出' };
  const causeLabel = collapseSpace(link.cause.label || link.cause.quote);
  const effectLabel = collapseSpace(link.effect.label || link.effect.quote);
  const front = `【因果机制】为什么「${causeLabel}」会${meta.verb}「${effectLabel}」？`;

  const backLines = [
    `关系类型：${meta.label}${link.crossChapter ? '（跨章节）' : ''}`,
    ...(link.explanation ? [`核心机制：${link.explanation}`] : []),
    ...(link.evidence ? [`证据锚点：${link.evidence}`] : []),
    `前因 [${formatTimestamp(link.cause.tMs ?? 0)}]：${link.cause.quote}`,
    `后果 [${formatTimestamp(link.effect.tMs ?? 0)}]：${link.effect.quote}`,
  ];

  return {
    front: front.slice(0, 2000),
    back: backLines.join('\n').slice(0, 8000),
    cueId: link.effect.cueId,
    tMs: Math.max(0, Math.round(Number(link.effect.tMs ?? 0))),
  };
}
