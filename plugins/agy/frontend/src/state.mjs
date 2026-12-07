/**
 * Pure zero-DOM state store & reducers for the LiveDub MCP App UI.
 */

export const TABS = ['cues', 'notes', 'causal', 'cards', 'glossary', 'live'];

export function createInitialState() {
  return {
    loading: true,
    cancelled: false,
    error: null,
    view: 'library',
    tab: 'cues',
    focusMs: 0,
    courses: [],
    courseSearch: '',
    activeCourseId: null,
    activeCourse: null,
    cuesPage: {
      total: 0,
      offset: 0,
      limit: 50,
      query: '',
      items: [],
    },
    selectedCueIds: [],
    notes: [],
    editingNoteId: null,
    glossary: {
      global: [],
      byCourse: {},
    },
    flashcards: [],
    flashcardsSummary: {
      total: 0,
      dueCount: 0,
      boxCounts: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    },
    flippedCardId: null,
    causalLinks: [],
    causalCandidates: [],
    causalSummary: {
      total: 0,
      verifiedCount: 0,
      crossChapterCount: 0,
    },
    causalFilter: 'all',
    settings: {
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
    },
    hostTheme: 'light',
    live: {
      engineOnline: false,
      activeSessions: 0,
      latestSeq: 0,
      providers: null,
    },
    liveEvents: [],
    livePolling: false,
    capabilities: {
      canMessage: false,
      canUpdateContext: false,
      canOpenLink: false,
      canCallTools: true,
      isGlobalSurface: true,
    },
    modals: {
      importOpen: false,
      settingsOpen: false,
      searchOpen: false,
    },
    librarySearch: {
      query: '',
      scope: 'all',
      loading: false,
      totalHits: 0,
      results: [],
      error: null,
    },
    toasts: [],
  };
}

export function deriveCapabilities(hostCapabilities) {
  const caps = hostCapabilities && typeof hostCapabilities === 'object' ? hostCapabilities : {};
  const canMessage = Boolean(caps.message);
  const canUpdateContext = Boolean(caps.updateModelContext);
  const canOpenLink = Boolean(caps.openLinks);
  const canCallTools = caps.serverTools === undefined ? true : Boolean(caps.serverTools);
  return {
    canMessage,
    canUpdateContext,
    canOpenLink,
    canCallTools,
    isGlobalSurface: !canMessage && !canUpdateContext,
  };
}

export function applyBootstrap(state, data) {
  if (!data || typeof data !== 'object') return state;
  const courses = Array.isArray(data.courses) ? data.courses : state.courses;
  const activeCourse = data.activeCourse ?? null;
  const activeCourseId = activeCourse ? activeCourse.id : null;
  const view = activeCourseId ? 'study' : 'library';
  return {
    ...state,
    loading: false,
    error: null,
    view,
    courses,
    activeCourseId,
    activeCourse,
    notes: Array.isArray(data.notes) ? sortNotes(data.notes) : [],
    glossary: data.glossary && typeof data.glossary === 'object'
      ? {
          global: Array.isArray(data.glossary.global) ? data.glossary.global : [],
          byCourse: data.glossary.byCourse && typeof data.glossary.byCourse === 'object' ? data.glossary.byCourse : {},
        }
      : state.glossary,
    flashcardsSummary: data.flashcardsSummary ?? state.flashcardsSummary,
    causalSummary: data.causalSummary ?? state.causalSummary,
    settings: data.settings ? { ...state.settings, ...data.settings } : state.settings,
    live: data.live ? { ...state.live, ...data.live } : state.live,
  };
}

export function applyToolResult(state, sc) {
  if (!sc || typeof sc !== 'object') return state;
  if (sc.ok === false && sc.error) {
    return {
      ...state,
      loading: false,
      error: sc.error.message || sc.error.code || '操作失败',
    };
  }
  let next = { ...state, loading: false, cancelled: false, error: null };
  if (typeof sc.tab === 'string' && TABS.includes(sc.tab)) {
    next.tab = sc.tab;
  }
  if (typeof sc.focusMs === 'number' && Number.isFinite(sc.focusMs)) {
    next.focusMs = Math.max(0, sc.focusMs);
  }
  if (Array.isArray(sc.coursesSummary)) {
    next.courses = sc.coursesSummary;
  }
  if ('activeCourseId' in sc) {
    next.activeCourseId = sc.activeCourseId ?? null;
    next.view = sc.activeCourseId ? 'study' : 'library';
  }
  if (sc.courseId && !('activeCourseId' in sc)) {
    next.activeCourseId = sc.courseId;
    next.view = 'study';
  }
  return next;
}

export function selectCourse(state, courseId) {
  if (!courseId || courseId === state.activeCourseId) return state;
  return {
    ...state,
    activeCourseId: courseId,
    view: 'study',
    selectedCueIds: [],
    editingNoteId: null,
    flippedCardId: null,
    causalLinks: [],
    causalCandidates: [],
    causalFilter: 'all',
    cuesPage: {
      total: 0,
      offset: 0,
      limit: state.cuesPage.limit || 50,
      query: '',
      items: [],
    },
  };
}

export function setTab(state, tab) {
  if (!TABS.includes(tab)) return state;
  return { ...state, tab };
}

export function setCuesData(state, payload) {
  if (!payload || typeof payload !== 'object') return state;
  return {
    ...state,
    cuesPage: {
      total: Number.isFinite(payload.total) ? payload.total : 0,
      offset: Number.isFinite(payload.offset) ? payload.offset : 0,
      limit: Number.isFinite(payload.limit) ? payload.limit : 50,
      query: typeof payload.query === 'string' ? payload.query : state.cuesPage.query,
      items: Array.isArray(payload.items) ? payload.items : [],
    },
  };
}

export function toggleCueSelection(state, cueId) {
  if (!cueId) return state;
  const exists = state.selectedCueIds.includes(cueId);
  const selectedCueIds = exists
    ? state.selectedCueIds.filter((id) => id !== cueId)
    : [...state.selectedCueIds, cueId];
  return { ...state, selectedCueIds };
}

export function clearCueSelection(state) {
  if (state.selectedCueIds.length === 0) return state;
  return { ...state, selectedCueIds: [] };
}

export function getSelectedCues(state) {
  if (!state.selectedCueIds.length) return [];
  const selectedSet = new Set(state.selectedCueIds);
  return state.cuesPage.items
    .filter((cue) => selectedSet.has(cue.id))
    .slice()
    .sort((a, b) => (a.t0Ms ?? 0) - (b.t0Ms ?? 0));
}

function sortNotes(notes) {
  return notes.slice().sort((a, b) => (a.tMs ?? 0) - (b.tMs ?? 0));
}

export function upsertNoteInState(state, note) {
  if (!note || !note.id) return state;
  const exists = state.notes.some((n) => n.id === note.id);
  const nextNotes = exists
    ? state.notes.map((n) => (n.id === note.id ? note : n))
    : [...state.notes, note];
  return {
    ...state,
    notes: sortNotes(nextNotes),
  };
}

export function removeNoteInState(state, noteId) {
  return {
    ...state,
    notes: state.notes.filter((n) => n.id !== noteId),
    editingNoteId: state.editingNoteId === noteId ? null : state.editingNoteId,
  };
}

function computeFlashcardsSummary(cards, nowMs = Date.now()) {
  const boxCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let dueCount = 0;
  for (const card of cards) {
    const box = Math.min(5, Math.max(1, Number(card.box) || 1));
    boxCounts[box] += 1;
    const dueTs = Date.parse(card.nextReviewAt || '');
    if (!Number.isFinite(dueTs) || dueTs <= nowMs) {
      dueCount += 1;
    }
  }
  return { total: cards.length, dueCount, boxCounts };
}

function sortFlashcards(cards) {
  return cards.slice().sort((a, b) => {
    const ta = Date.parse(a.nextReviewAt || '') || 0;
    const tb = Date.parse(b.nextReviewAt || '') || 0;
    return ta - tb;
  });
}

export function setFlashcardsInState(state, cards, nowMs = Date.now()) {
  const list = sortFlashcards(Array.isArray(cards) ? cards : []);
  return {
    ...state,
    flashcards: list,
    flashcardsSummary: computeFlashcardsSummary(list, nowMs),
  };
}

export function upsertCardInState(state, card, nowMs = Date.now()) {
  if (!card || !card.id) return state;
  const exists = state.flashcards.some((c) => c.id === card.id);
  const nextCards = exists
    ? state.flashcards.map((c) => (c.id === card.id ? card : c))
    : [...state.flashcards, card];
  return setFlashcardsInState(state, nextCards, nowMs);
}

export function removeCardInState(state, cardId, nowMs = Date.now()) {
  const nextCards = state.flashcards.filter((c) => c.id !== cardId);
  return {
    ...setFlashcardsInState(state, nextCards, nowMs),
    flippedCardId: state.flippedCardId === cardId ? null : state.flippedCardId,
  };
}

function summarizeCausalList(links = []) {
  return {
    total: links.length,
    verifiedCount: links.filter((l) => l && l.verified !== false).length,
    crossChapterCount: links.filter((l) => Boolean(l?.crossChapter)).length,
  };
}

export function setCausalLinksInState(state, links = [], summary = null) {
  const list = (Array.isArray(links) ? links : [])
    .slice()
    .sort((a, b) => (a.cause?.tMs ?? 0) - (b.cause?.tMs ?? 0) || (a.effect?.tMs ?? 0) - (b.effect?.tMs ?? 0));
  return {
    ...state,
    causalLinks: list,
    causalSummary: summary && typeof summary === 'object' ? summary : summarizeCausalList(list),
  };
}

export function setCausalCandidatesInState(state, candidates = []) {
  return {
    ...state,
    causalCandidates: Array.isArray(candidates) ? candidates : [],
  };
}

export function upsertCausalLinkInState(state, link, summary = null) {
  if (!link || !link.id) return state;
  const exists = state.causalLinks.some((item) => item.id === link.id);
  const next = exists
    ? state.causalLinks.map((item) => (item.id === link.id ? link : item))
    : [...state.causalLinks, link];
  return setCausalLinksInState(state, next, summary);
}

export function removeCausalLinkInState(state, linkId, summary = null) {
  const next = state.causalLinks.filter((item) => item.id !== linkId);
  return setCausalLinksInState(state, next, summary);
}

export function getDueFlashcards(state, nowMs = Date.now()) {
  return state.flashcards.filter((card) => {
    const dueTs = Date.parse(card.nextReviewAt || '');
    return !Number.isFinite(dueTs) || dueTs <= nowMs;
  });
}

export function setGlossaryInState(state, glossaryPayload) {
  if (!glossaryPayload || typeof glossaryPayload !== 'object') return state;
  const globalTerms = Array.isArray(glossaryPayload.global)
    ? glossaryPayload.global
    : state.glossary.global;
  const byCourse = { ...state.glossary.byCourse };
  if (glossaryPayload.courseId && Array.isArray(glossaryPayload.courseTerms)) {
    byCourse[glossaryPayload.courseId] = glossaryPayload.courseTerms;
  } else if (glossaryPayload.byCourse && typeof glossaryPayload.byCourse === 'object') {
    Object.assign(byCourse, glossaryPayload.byCourse);
  }
  return {
    ...state,
    glossary: { global: globalTerms, byCourse },
  };
}

export function mergeLiveEvents(state, pollResult) {
  if (!pollResult || typeof pollResult !== 'object') return state;
  const online = Boolean(pollResult.online ?? pollResult.engineOnline);
  const incoming = Array.isArray(pollResult.events) ? pollResult.events : [];
  const bySeq = new Map();
  for (const ev of state.liveEvents) {
    if (ev && typeof ev.seq === 'number') bySeq.set(ev.seq, ev);
  }
  for (const ev of incoming) {
    if (ev && typeof ev.seq === 'number') bySeq.set(ev.seq, ev);
  }
  const merged = Array.from(bySeq.values())
    .sort((a, b) => a.seq - b.seq)
    .slice(-200);
  const latestSeq = Number.isFinite(pollResult.latestSeq)
    ? Math.max(state.live.latestSeq || 0, pollResult.latestSeq)
    : (merged.length ? merged[merged.length - 1].seq : (state.live.latestSeq || 0));

  return {
    ...state,
    live: {
      engineOnline: online,
      activeSessions: Number.isFinite(pollResult.activeSessions) ? pollResult.activeSessions : 0,
      latestSeq,
      providers: pollResult.providers ?? state.live.providers,
    },
    liveEvents: merged,
  };
}

export function pairLiveEvents(events = []) {
  if (!Array.isArray(events) || events.length === 0) return [];
  const ordered = events
    .filter((ev) => ev && typeof ev === 'object')
    .map((ev, idx) => ({ ev, idx }))
    .sort((a, b) => {
      const sa = Number(a.ev.seq);
      const sb = Number(b.ev.seq);
      if (Number.isFinite(sa) && Number.isFinite(sb) && sa !== sb) return sa - sb;
      return a.idx - b.idx;
    });

  const byId = new Map();
  const seqById = new Map();
  const visuals = [];

  for (const { ev, idx } of ordered) {
    const type = String(ev.type || '');
    const payload = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
    if (type === 'segment') {
      const id = String(ev.id ?? payload.id ?? `seg-${ev.seq ?? idx}`);
      const t0Ms = Math.max(0, Math.round(Number(ev.t0Ms ?? payload.t0Ms ?? 0) || 0));
      const rawT1 = Number(ev.t1Ms ?? payload.t1Ms ?? t0Ms);
      const t1Ms = Math.max(t0Ms, Math.round(Number.isFinite(rawT1) ? rawT1 : t0Ms));
      const src = String(ev.text ?? payload.text ?? ev.src ?? '').trim();
      const ts = Number(ev.ts ?? payload.ts ?? 0) || 0;
      byId.set(id, { id, t0Ms, t1Ms, src, dst: '', ts });
      seqById.set(id, Number.isFinite(Number(ev.seq)) ? Number(ev.seq) : idx);
    } else if (type === 'translation') {
      const rawFinal = ev.final !== undefined ? ev.final : payload.final;
      const isFinal = rawFinal === undefined ? true : Boolean(rawFinal);
      if (!isFinal) continue;
      const id = String(ev.id ?? payload.id ?? '').trim();
      if (!id) continue;
      const dst = String(ev.text ?? payload.text ?? ev.dst ?? '').trim();
      const ts = Number(ev.ts ?? payload.ts ?? 0) || 0;
      if (byId.has(id)) {
        const existing = byId.get(id);
        existing.dst = dst;
        if (!existing.ts && ts) existing.ts = ts;
      } else if (dst) {
        const t0Ms = Math.max(0, Math.round(Number(ev.t0Ms ?? payload.t0Ms ?? 0) || 0));
        const t1Ms = Math.max(t0Ms, Math.round(Number(ev.t1Ms ?? payload.t1Ms ?? t0Ms) || 0));
        byId.set(id, { id, t0Ms, t1Ms, src: '', dst, ts });
        seqById.set(id, Number.isFinite(Number(ev.seq)) ? Number(ev.seq) : idx);
      }
    } else if (type === 'visual-context' || type === 'visual_context') {
      const text = String(ev.text ?? ev.ocr ?? payload.text ?? payload.ocr ?? '').trim();
      if (!text) continue;
      visuals.push({
        text,
        ts: Number(ev.ts ?? payload.ts ?? 0) || 0,
        tMs: Number(ev.tMs ?? payload.tMs ?? NaN),
        seq: Number.isFinite(Number(ev.seq)) ? Number(ev.seq) : idx,
      });
    }
  }

  const items = Array.from(byId.values());
  if (visuals.length > 0) {
    for (const item of items) {
      let best = null;
      let bestDist = Infinity;
      const itemSeq = seqById.get(item.id) ?? 0;
      for (const v of visuals) {
        let dist = Infinity;
        if (item.ts > 0 && v.ts > 0) {
          dist = Math.abs(v.ts - item.ts);
          if (dist > 60_000) continue;
        } else if (Number.isFinite(v.tMs)) {
          dist = Math.abs(v.tMs - item.t0Ms);
          if (dist > 60_000) continue;
        } else {
          dist = Math.abs(v.seq - itemSeq);
        }
        if (dist < bestDist) {
          bestDist = dist;
          best = v;
        }
      }
      if (best) {
        item.ocr = best.text;
      }
    }
  }

  items.sort((a, b) => {
    if (a.t0Ms !== b.t0Ms) return a.t0Ms - b.t0Ms;
    return a.ts - b.ts;
  });
  return items;
}

export function resolveFlashcardShortcut(key, { isFlipped = false, hasActiveCard = false, isEditable = false } = {}) {
  if (isEditable || !hasActiveCard) return null;
  if (!isFlipped) {
    if (key === ' ' || key === 'Space' || key === 'Spacebar' || key === 'Enter') {
      return 'flip';
    }
    return null;
  }
  if (key === '1') return 'again';
  if (key === '2') return 'good';
  if (key === '3') return 'easy';
  return null;
}

export function setCourseProgressInState(state, progress, courseId = state.activeCourseId) {
  if (!courseId || !progress || typeof progress !== 'object') return state;
  const completedCount = Array.isArray(progress.completedChapterIds) ? progress.completedChapterIds.length : 0;
  const activeCourse = state.activeCourse && state.activeCourse.id === courseId
    ? { ...state.activeCourse, progress }
    : state.activeCourse;
  const courses = state.courses.map((c) =>
    c.id === courseId ? { ...c, progress, completedChapterCount: completedCount } : c,
  );
  return { ...state, activeCourse, courses };
}

export function renameCourseInState(state, courseId, title) {
  if (!courseId || !title) return state;
  const activeCourse = state.activeCourse && state.activeCourse.id === courseId
    ? { ...state.activeCourse, title }
    : state.activeCourse;
  const courses = state.courses.map((c) => (c.id === courseId ? { ...c, title } : c));
  return { ...state, activeCourse, courses };
}

let toastSeq = 0;

export function addToast(state, { title, detail = '', tone = 'info' }) {
  toastSeq += 1;
  const id = `toast-${toastSeq}`;
  const toasts = [...state.toasts, { id, title, detail, tone }].slice(-3);
  return { ...state, toasts };
}

export function dismissToast(state, id) {
  return {
    ...state,
    toasts: state.toasts.filter((t) => t.id !== id),
  };
}
