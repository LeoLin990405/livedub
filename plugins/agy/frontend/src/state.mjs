/**
 * Pure zero-DOM state store & reducers for the LiveDub MCP App UI.
 */

export const TABS = ['cues', 'notes', 'cards', 'glossary', 'live'];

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
