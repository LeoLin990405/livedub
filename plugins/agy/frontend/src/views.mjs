import {
  TABS,
  getDueFlashcards,
  getSelectedCues,
  pairLiveEvents,
  resolveFlashcardShortcut,
} from './state.mjs';
import { STUDY_PRESETS, formatTimeMs } from './prompts.mjs';

const TAB_LABELS = {
  cues: '字幕',
  notes: '笔记',
  causal: '因果链',
  cards: '闪卡',
  glossary: '术语',
  live: '直播',
};

const ICON_DEFS = {
  search: [
    ['circle', { cx: 11, cy: 11, r: 7 }],
    ['path', { d: 'm20 20-3.8-3.8' }],
  ],
  sparkles: [
    ['path', { d: 'm12 3-1.8 4.6L5.5 9.5l4.7 1.9L12 16l1.8-4.6 4.7-1.9-4.7-1.9Z' }],
    ['path', { d: 'M5 18v3' }],
    ['path', { d: 'M3.5 19.5h3' }],
  ],
  scan: [
    ['path', { d: 'M4 8V6a2 2 0 0 1 2-2h2' }],
    ['path', { d: 'M16 4h2a2 2 0 0 1 2 2v2' }],
    ['path', { d: 'M4 16v2a2 2 0 0 0 2 2h2' }],
    ['path', { d: 'M16 20h2a2 2 0 0 0 2-2v-2' }],
    ['path', { d: 'M7 12h10' }],
  ],
  cards: [
    ['rect', { x: 4, y: 6, width: 13, height: 14, rx: 2 }],
    ['path', { d: 'M9 4h9a2 2 0 0 1 2 2v11' }],
  ],
  plus: [
    ['path', { d: 'M12 5v14' }],
    ['path', { d: 'M5 12h14' }],
  ],
  settings: [
    ['circle', { cx: 12, cy: 12, r: 3 }],
    ['path', { d: 'M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-1.8-.3 1.6 1.6 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.6 1.6 0 0 0-1-1.5 1.6 1.6 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0 .3-1.8 1.6 1.6 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.6 1.6 0 0 0 1.5-1 1.6 1.6 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1A1.6 1.6 0 0 0 10 3.1V3a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 1 1.5 1.6 1.6 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0-.3 1.8v.1a1.6 1.6 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.5 1Z' }],
  ],
  download: [
    ['path', { d: 'M12 4v11' }],
    ['path', { d: 'm7 11 5 5 5-5' }],
    ['path', { d: 'M5 20h14' }],
  ],
  arrowRight: [
    ['path', { d: 'M5 12h14' }],
    ['path', { d: 'm13 6 6 6-6 6' }],
  ],
  check: [
    ['path', { d: 'm5 12.5 4.2 4.2L19 7' }],
  ],
  close: [
    ['path', { d: 'M6 6l12 12' }],
    ['path', { d: 'M18 6 6 18' }],
  ],
  ocr: [
    ['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }],
    ['path', { d: 'M7 10h10' }],
    ['path', { d: 'M7 14h6' }],
  ],
  edit: [
    ['path', { d: 'M12 20h9' }],
    ['path', { d: 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z' }],
  ],
  trash: [
    ['path', { d: 'M3 6h18' }],
    ['path', { d: 'M8 6V4h8v2' }],
    ['path', { d: 'M6 6l1 14h10l1-14' }],
  ],
  book: [
    ['path', { d: 'M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5Z' }],
    ['path', { d: 'M4 5.5v16' }],
  ],
};

function icon(name, size = 14) {
  const shapes = ICON_DEFS[name];
  if (!shapes || typeof document.createElementNS !== 'function') {
    return h('span', { className: 'ui-icon', 'aria-hidden': 'true' });
  }
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.85');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  for (const [shapeTag, attrs] of shapes) {
    const child = document.createElementNS(svgNS, shapeTag);
    for (const [k, v] of Object.entries(attrs)) {
      child.setAttribute(k, String(v));
    }
    svg.appendChild(child);
  }
  return svg;
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, val] of Object.entries(attrs || {})) {
    if (val === undefined || val === null || val === false) continue;
    if (key === 'className') {
      el.className = val;
    } else if (key === 'dataset' && typeof val === 'object') {
      for (const [dk, dv] of Object.entries(val)) {
        if (dv !== undefined && dv !== null) el.dataset[dk] = String(dv);
      }
    } else if (key.startsWith('on') && typeof val === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), val);
    } else if (key === 'checked' || key === 'disabled' || key === 'selected' || key === 'hidden') {
      el[key] = Boolean(val);
    } else if (key === 'value') {
      el.value = String(val);
    } else {
      el.setAttribute(key, val === true ? '' : String(val));
    }
  }
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      el.appendChild(document.createTextNode(String(child)));
    } else {
      el.appendChild(child);
    }
  }
  return el;
}

function parseMMSS(str) {
  const trimmed = String(str || '').trim();
  if (!trimmed) return 0;
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const parts = trimmed.split(':').map((n) => Number(n));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return 0;
  if (parts.length === 2) return (parts[0] * 60 + parts[1]) * 1000;
  if (parts.length === 3) return (parts[0] * 3600 + parts[1] * 60 + parts[2]) * 1000;
  return 0;
}

export function mountAppView(rootEl, controller) {
  const drafts = {
    lastCourseId: null,
    lastSyncedQuery: '',
    cueQuery: '',
    renamingCourseId: null,
    renameTitle: '',
    confirmDeleteCourseId: null,
    liveCourseTitle: '',
    liveShowRaw: false,
    noteTitle: '',
    noteTime: '00:00',
    noteKind: 'note',
    noteTags: '',
    noteBody: '',
    noteLoadedId: null,
    cardFront: '',
    cardBack: '',
    termSrc: '',
    termDst: '',
    termNote: '',
    termScope: 'course',
    importSource: '',
    importTitle: '',
    importFormat: 'auto',
    importContent: '',
    libraryQuery: '',
  };

  function openSearchModal() {
    controller.setState((prev) => ({
      ...prev,
      modals: { ...prev.modals, searchOpen: true },
    }));
    requestAnimationFrame(() => {
      const input = document.getElementById('library-search-input');
      input?.focus();
      input?.select?.();
    });
  }

  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(target.isContentEditable);
  }

  const handleGlobalKeydown = (e) => {
    if (!rootEl.isConnected) return;
    const state = controller.getState();
    if (state.modals?.importOpen || state.modals?.settingsOpen) return;

    const isGlobalSearchCombo = (e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && String(e.key || '').toLowerCase() === 'f';
    if (isGlobalSearchCombo) {
      e.preventDefault();
      openSearchModal();
      return;
    }

    if (state.modals?.searchOpen) return;
    const isEditable = isEditableTarget(e.target);

    if (state.tab === 'cues' && state.activeCourse) {
      const isSlash = e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey;
      const isFindCombo = (e.metaKey || e.ctrlKey) && !e.altKey && String(e.key || '').toLowerCase() === 'k';
      if (isSlash || isFindCombo) {
        e.preventDefault();
        const input = document.getElementById('cue-search-input');
        input?.focus();
        input?.select?.();
        return;
      }
    }

    if (state.tab === 'cards' && state.activeCourse) {
      const dueCards = getDueFlashcards(state);
      const activeCard = dueCards[0] || null;
      const isFlipped = Boolean(activeCard && state.flippedCardId === activeCard.id);
      const action = resolveFlashcardShortcut(e.key, {
        isFlipped,
        hasActiveCard: Boolean(activeCard),
        isEditable,
      });
      if (!action) return;
      if (action === 'flip' && e.target?.tagName === 'BUTTON' && e.target.id !== 'flashcard-flip-btn') {
        return;
      }
      e.preventDefault();
      if (action === 'flip') {
        controller.setState((prev) => ({ ...prev, flippedCardId: activeCard.id }));
      } else {
        void controller.reviewCard(activeCard.id, action);
      }
    }
  };
  document.addEventListener('keydown', handleGlobalKeydown);

  function syncCourseUiDraft(state) {
    if (drafts.lastCourseId !== state.activeCourseId) {
      drafts.lastCourseId = state.activeCourseId;
      drafts.renamingCourseId = null;
      drafts.confirmDeleteCourseId = null;
      drafts.renameTitle = state.activeCourse?.title || '';
    }
    const serverQuery = state.cuesPage?.query || '';
    if (serverQuery !== drafts.lastSyncedQuery) {
      drafts.lastSyncedQuery = serverQuery;
      drafts.cueQuery = serverQuery;
    }
  }

  function syncNoteDraft(state) {
    const editingId = state.editingNoteId;
    if (editingId === drafts.noteLoadedId) return;
    drafts.noteLoadedId = editingId;
    if (!editingId) {
      drafts.noteTitle = '';
      drafts.noteTime = formatTimeMs(state.focusMs || 0);
      drafts.noteKind = 'note';
      drafts.noteTags = '';
      drafts.noteBody = '';
      return;
    }
    const found = state.notes.find((n) => n.id === editingId);
    if (found) {
      drafts.noteTitle = found.title || '';
      drafts.noteTime = formatTimeMs(found.tMs || 0);
      drafts.noteKind = found.kind || 'note';
      drafts.noteTags = Array.isArray(found.tags) ? found.tags.join(', ') : '';
      drafts.noteBody = found.body || '';
    }
  }

  function renderHeader(state) {
    const liveOnline = Boolean(state.live?.engineOnline);
    const liveLabel = liveOnline
      ? `直播在线 (${state.live.activeSessions || 0})`
      : '引擎离线';

    return h(
      'header',
      { className: 'topbar' },
      h(
        'div',
        { className: 'brand-group' },
        h('span', { className: 'brand-mark', 'aria-hidden': 'true' }, 'LD'),
        h('strong', { className: 'brand-title' }, 'LiveDub'),
        h('span', { className: 'brand-chip' }, 'MCP'),
      ),
      h(
        'div',
        { className: 'topbar-actions' },
        h(
          'button',
          {
            type: 'button',
            className: 'status-pill',
            dataset: { tone: liveOnline ? 'ok' : 'idle' },
            'aria-label': `实时同传状态：${liveLabel}`,
            title: liveLabel,
            onclick: () => controller.setTab('live'),
          },
          h('span', { className: 'status-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'status-label' }, liveLabel),
        ),
        h(
          'button',
          {
            type: 'button',
            id: 'open-library-search-btn',
            className: 'btn btn-soft',
            'aria-label': '跨库搜索',
            title: '跨库搜索 (⌘/Ctrl+Shift+F)',
            onclick: () => openSearchModal(),
          },
          icon('search', 14),
          h('span', {}, '搜索'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft',
            onclick: () =>
              controller.setState((prev) => ({
                ...prev,
                modals: { ...prev.modals, importOpen: true },
              })),
          },
          icon('plus', 14),
          h('span', {}, '导入课程'),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-icon',
            'aria-label': '打开设置',
            title: '设置',
            onclick: () =>
              controller.setState((prev) => ({
                ...prev,
                modals: { ...prev.modals, settingsOpen: true },
              })),
          },
          icon('settings', 15),
        ),
      ),
    );
  }

  function renderMobileCourseBar(state) {
    const courses = state.courses || [];
    return h(
      'div',
      { className: 'mobile-course-bar' },
      h('span', { className: 'mobile-course-icon', 'aria-hidden': 'true' }, icon('book', 14)),
      h(
        'select',
        {
          className: 'course-select mobile-course-select',
          'aria-label': '切换当前课程',
          onchange: (e) => {
            if (e.target.value) void controller.selectCourse(e.target.value);
          },
        },
        courses.length === 0
          ? h('option', { value: '' }, '暂无课程')
          : courses.map((c) =>
              h(
                'option',
                { value: c.id, selected: c.id === state.activeCourseId },
                `${c.title || c.id} (${c.cueCount ?? 0} 句)`,
              ),
            ),
      ),
    );
  }

  function renderLibraryRail(state) {
    const q = (state.courseSearch || '').trim().toLowerCase();
    const filtered = (state.courses || []).filter((c) => {
      if (!q) return true;
      return `${c.title || ''} ${c.id || ''} ${c.sourceType || ''}`.toLowerCase().includes(q);
    });

    return h(
      'aside',
      { className: 'library-rail', 'aria-label': '课程库' },
      h(
        'div',
        { className: 'rail-header' },
        h('h2', { className: 'rail-title' }, `课程库 (${state.courses.length})`),
      ),
      h('input', {
        type: 'search',
        className: 'input',
        id: 'rail-course-search',
        placeholder: '筛选课程...',
        'aria-label': '筛选课程',
        value: state.courseSearch || '',
        oninput: (e) => {
          const val = e.target.value;
          controller.setState((prev) => ({ ...prev, courseSearch: val }));
        },
      }),
      h(
        'div',
        { className: 'course-list' },
        filtered.length === 0
          ? h('p', { className: 'empty-desc', style: 'font-size:12px' }, '暂无匹配课程，点击右上角“+ 导入课程”。')
          : filtered.map((c) =>
              h(
                'button',
                {
                  type: 'button',
                  className: 'course-card',
                  'aria-current': c.id === state.activeCourseId ? 'true' : undefined,
                  onclick: () => void controller.selectCourse(c.id),
                },
                h('div', { className: 'course-card-title' }, c.title || c.id),
                h(
                  'div',
                  { className: 'course-card-meta tabular' },
                  h('span', {}, c.sourceType || 'manual'),
                  h('span', {}, `${c.cueCount ?? 0} 句`),
                  h('span', {}, `${c.noteCount ?? 0} 笔记`),
                  c.dueCardCount ? h('span', { className: 'due-hint' }, `${c.dueCardCount} 待复习`) : null,
                ),
              ),
            ),
      ),
    );
  }

  function renderTablist(state) {
    const dueCount = state.flashcards.length
      ? getDueFlashcards(state).length
      : (state.flashcardsSummary?.dueCount ?? 0);

    const badgeFor = (tab) => {
      if (tab === 'cues') return state.activeCourse?.cueCount ?? state.cuesPage.total ?? 0;
      if (tab === 'notes') return state.notes.length;
      if (tab === 'causal') return state.causalLinks.length || state.causalSummary?.total || 0;
      if (tab === 'cards') return dueCount;
      if (tab === 'glossary') {
        const courseTerms = state.activeCourseId ? (state.glossary.byCourse[state.activeCourseId] || []) : [];
        return (state.glossary.global?.length || 0) + courseTerms.length;
      }
      if (tab === 'live') return state.liveEvents.length;
      return null;
    };

    const handleTabKeydown = (e) => {
      const idx = TABS.indexOf(state.tab);
      if (idx === -1) return;
      let nextIdx = null;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % TABS.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + TABS.length) % TABS.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = TABS.length - 1;
      if (nextIdx === null) return;
      e.preventDefault();
      const nextTab = TABS[nextIdx];
      controller.setTab(nextTab);
      requestAnimationFrame(() => {
        document.getElementById(`tab-${nextTab}`)?.focus();
      });
    };

    return h(
      'div',
      {
        className: 'tabbar',
        role: 'tablist',
        'aria-label': '学习工作区视图',
        onkeydown: handleTabKeydown,
      },
      TABS.map((tab) => {
        const selected = state.tab === tab;
        const badge = badgeFor(tab);
        return h(
          'button',
          {
            type: 'button',
            className: 'tab-btn',
            id: `tab-${tab}`,
            role: 'tab',
            'aria-selected': selected ? 'true' : 'false',
            'aria-controls': `panel-${tab}`,
            tabindex: selected ? '0' : '-1',
            onclick: () => controller.setTab(tab),
          },
          h('span', {}, TAB_LABELS[tab]),
          badge !== null && badge > 0
            ? h('span', { className: 'tab-badge tabular' }, String(badge))
            : null,
        );
      }),
    );
  }

  function renderEmptyCourseState() {
    return h(
      'div',
      { className: 'empty-state' },
      h('h2', { className: 'empty-title' }, '欢迎使用 LiveDub 双语研习工作区'),
      h(
        'p',
        { className: 'empty-desc' },
        '导入公开课网页链接、SRT/VTT 字幕、LiveDub 录制 JSONL 或文本讲义，即可开始双语精读、笔记、术语管理与间隔重复闪卡。',
      ),
      h(
        'div',
        { className: 'toolbar-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-primary',
            onclick: () =>
              controller.setState((prev) => ({
                ...prev,
                modals: { ...prev.modals, importOpen: true },
              })),
          },
          '+ 导入第一门课程',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft',
            onclick: () => controller.setTab('live'),
          },
          '查看直播同传观察窗',
        ),
      ),
    );
  }

  function renderCourseHeader(state) {
    const course = state.activeCourse;
    if (!course) return null;

    const chapters = Array.isArray(course.chapters) ? course.chapters : [];
    const completedSet = new Set(course.progress?.completedChapterIds || []);
    const completedCount = chapters.filter((ch) => completedSet.has(ch.id)).length;
    const totalChapters = chapters.length;
    const pct = totalChapters > 0 ? Math.round((completedCount / totalChapters) * 100) : 0;

    const isRenaming = drafts.renamingCourseId === course.id;
    const isConfirmingDelete = drafts.confirmDeleteCourseId === course.id;

    return h(
      'div',
      { className: 'course-header' },
      h(
        'div',
        { className: 'course-header-top' },
        isRenaming
          ? h(
              'form',
              {
                className: 'toolbar-row',
                style: 'flex:1',
                onsubmit: (e) => {
                  e.preventDefault();
                  void controller.renameCourse(drafts.renameTitle, course.id).then((res) => {
                    if (res) {
                      drafts.renamingCourseId = null;
                      controller.setState((prev) => ({ ...prev }));
                    }
                  });
                },
              },
              h('input', {
                type: 'text',
                id: 'course-rename-input',
                className: 'input search-input',
                'aria-label': '重命名课程',
                value: drafts.renameTitle,
                oninput: (e) => { drafts.renameTitle = e.target.value; },
              }),
              h('button', { type: 'submit', className: 'btn btn-primary' }, '保存'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost',
                  onclick: () => {
                    drafts.renamingCourseId = null;
                    controller.setState((prev) => ({ ...prev }));
                  },
                },
                '取消',
              ),
            )
          : h(
              'div',
              { className: 'course-header-info' },
              h('h1', { className: 'course-header-title' }, course.title || course.id),
              h(
                'div',
                { className: 'course-card-meta tabular' },
                h('span', {}, course.sourceType || 'manual'),
                h('span', {}, `${course.cueCount ?? 0} 句`),
                totalChapters > 0
                  ? h('span', {}, `掌握进度 ${completedCount}/${totalChapters} 节 (${pct}%)`)
                  : null,
              ),
            ),
        !isRenaming
          ? h(
              'div',
              { className: 'toolbar-row' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-soft',
                  onclick: () => {
                    drafts.renamingCourseId = course.id;
                    drafts.renameTitle = course.title || '';
                    drafts.confirmDeleteCourseId = null;
                    controller.setState((prev) => ({ ...prev }));
                  },
                },
                icon('edit', 13),
                h('span', {}, '重命名'),
              ),
              isConfirmingDelete
                ? [
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-danger',
                        onclick: () => {
                          drafts.confirmDeleteCourseId = null;
                          void controller.deleteCourse(course.id);
                        },
                      },
                      '确认删除',
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-ghost',
                        onclick: () => {
                          drafts.confirmDeleteCourseId = null;
                          controller.setState((prev) => ({ ...prev }));
                        },
                      },
                      '取消',
                    ),
                  ]
                : h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-ghost',
                      style: 'color:var(--err)',
                      onclick: () => {
                        drafts.confirmDeleteCourseId = course.id;
                        controller.setState((prev) => ({ ...prev }));
                      },
                    },
                    icon('trash', 13),
                    h('span', {}, '删除课程'),
                  ),
            )
          : null,
      ),
      totalChapters > 0
        ? h(
            'div',
            { className: 'mastery-bar-wrap' },
            h(
              'div',
              {
                className: 'mastery-track',
                role: 'progressbar',
                'aria-label': '章节掌握进度',
                'aria-valuemin': '0',
                'aria-valuemax': String(totalChapters),
                'aria-valuenow': String(completedCount),
              },
              h('div', { className: 'mastery-fill', style: `width:${pct}%` }),
            ),
          )
        : null,
    );
  }

  function renderCuesTab(state) {
    if (!state.activeCourse) return renderEmptyCourseState();

    const chapters = state.activeCourse.chapters || [];
    const completedSet = new Set(state.activeCourse.progress?.completedChapterIds || []);
    const { items, total, offset, limit } = state.cuesPage;
    const selectedSet = new Set(state.selectedCueIds);

    const chapterStrip = chapters.length > 0
      ? h(
          'div',
          { className: 'chapter-strip', 'aria-label': '章节跳转与掌握标记' },
          chapters.map((ch) => {
            const isActive = state.focusMs >= ch.startMs && state.focusMs <= ch.endMs;
            const isDone = completedSet.has(ch.id);
            return h(
              'div',
              {
                className: 'chapter-pill',
                dataset: {
                  active: isActive ? 'true' : 'false',
                  completed: isDone ? 'true' : 'false',
                },
              },
              h(
                'button',
                {
                  type: 'button',
                  className: 'chapter-jump-btn',
                  onclick: () => void controller.jumpToCueTimestamp(ch.startMs),
                },
                h('span', { className: 'mono' }, formatTimeMs(ch.startMs)),
                h('span', {}, ch.title || ch.id),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'chapter-done-btn',
                  'aria-pressed': isDone ? 'true' : 'false',
                  'aria-label': `标记章节 ${ch.title || ch.id} ${isDone ? '未完成' : '已完成'}`,
                  title: isDone ? '已完成（点击取消）' : '标记为已完成',
                  onclick: () => void controller.toggleChapterCompleted(ch.id),
                },
                icon('check', 12),
              ),
            );
          }),
        )
      : null;

    const searchBar = h(
      'form',
      {
        className: 'toolbar-row',
        onsubmit: (e) => {
          e.preventDefault();
          const q = drafts.cueQuery.trim();
          drafts.lastSyncedQuery = q;
          void controller.loadCues(0, q);
        },
      },
      h('input', {
        type: 'search',
        id: 'cue-search-input',
        className: 'input search-input',
        placeholder: '搜索双语字幕 / OCR 文本... (按 / 或 Ctrl+K 聚焦)',
        'aria-label': '搜索双语字幕',
        value: drafts.cueQuery,
        oninput: (e) => {
          drafts.cueQuery = e.target.value;
        },
      }),
      h('button', { type: 'submit', className: 'btn btn-soft' }, icon('search', 13), h('span', {}, '搜索')),
      state.cuesPage.query
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost',
              onclick: () => {
                drafts.cueQuery = '';
                drafts.lastSyncedQuery = '';
                void controller.loadCues(0, '');
              },
            },
            '重置',
          )
        : null,
    );

    const cueRows = items.length === 0
      ? h(
          'div',
          { className: 'empty-state' },
          h('p', { className: 'empty-desc' }, '当前条件下没有字幕片段。'),
        )
      : h(
          'div',
          { className: 'cue-list' },
          items.map((cue) => {
            const isSelected = selectedSet.has(cue.id);
            const isFocused = state.focusMs > 0 && (cue.t0Ms ?? 0) <= state.focusMs && (cue.t1Ms ?? cue.t0Ms ?? 0) >= state.focusMs;
            return h(
              'div',
              {
                className: 'cue-row',
                dataset: {
                  selected: isSelected ? 'true' : 'false',
                  focused: isFocused ? 'true' : 'false',
                },
              },
              h(
                'label',
                { className: 'cue-check-wrap', 'aria-label': `选择字幕 ${formatTimeMs(cue.t0Ms)}` },
                h('input', {
                  type: 'checkbox',
                  className: 'cue-check',
                  checked: isSelected,
                  onchange: () => void controller.toggleCue(cue.id),
                }),
              ),
              h(
                'span',
                {
                  className: 'cue-time mono',
                  title: cue.id ? `${formatTimeMs(cue.t0Ms)} - ${formatTimeMs(cue.t1Ms)} (${cue.id})` : `${formatTimeMs(cue.t0Ms)} - ${formatTimeMs(cue.t1Ms)}`,
                  onclick: () => void controller.toggleCue(cue.id),
                },
                formatTimeMs(cue.t0Ms),
              ),
              h(
                'div',
                {
                  className: 'cue-body',
                  onclick: () => void controller.toggleCue(cue.id),
                },
                cue.dst ? h('div', { className: 'cue-dst' }, cue.dst) : null,
                cue.src ? h('div', { className: 'cue-src' }, cue.src) : null,
                cue.ocr
                  ? h(
                      'div',
                      { className: 'cue-ocr' },
                      h('span', { className: 'cue-ocr-badge' }, icon('ocr', 12), h('span', {}, 'OCR')),
                      h('span', { className: 'cue-ocr-text' }, cue.ocr),
                    )
                  : null,
              ),
            );
          }),
        );

    const startIdx = total === 0 ? 0 : offset + 1;
    const endIdx = Math.min(total, offset + items.length);
    const hasPrev = offset > 0;
    const hasNext = offset + limit < total;

    const pagination = h(
      'div',
      { className: 'pagination-bar' },
      h('span', { className: 'tabular', style: 'color:var(--text-2);font-size:12px' }, `显示 ${startIdx}–${endIdx} / 共 ${total} 条`),
      h(
        'div',
        { className: 'toolbar-row' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft',
            disabled: !hasPrev,
            onclick: () => void controller.loadCues(Math.max(0, offset - limit), state.cuesPage.query),
          },
          '上一页',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft',
            disabled: !hasNext,
            onclick: () => void controller.loadCues(offset + limit, state.cuesPage.query),
          },
          '下一页',
        ),
      ),
    );

    return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, chapterStrip, searchBar, cueRows, pagination);
  }

  function renderNotesTab(state) {
    if (!state.activeCourse) return renderEmptyCourseState();
    syncNoteDraft(state);

    const selectedCues = getSelectedCues(state);
    const actionsRow = h(
      'div',
      { className: 'toolbar-row' },
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft',
          onclick: () => {
            drafts.noteLoadedId = '__new__';
            drafts.noteTitle = '';
            drafts.noteTime = formatTimeMs(state.focusMs || 0);
            drafts.noteKind = 'note';
            drafts.noteTags = '';
            drafts.noteBody = '';
            controller.setState((prev) => ({ ...prev, editingNoteId: null }));
          },
        },
        '+ 新建笔记',
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary',
          onclick: () => void controller.exportAndOpenMarkdown(),
        },
        '导出并打开 Markdown',
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft',
          onclick: () => void controller.exportObsidian(),
        },
        '同步 Obsidian',
      ),
    );

    const editor = h(
      'form',
      {
        className: 'panel-card',
        onsubmit: (e) => {
          e.preventDefault();
          if (!drafts.noteBody.trim()) {
            controller.notify({ title: '笔记正文不能为空', tone: 'warn' });
            return;
          }
          const tags = drafts.noteTags
            .split(/[,，]/)
            .map((t) => t.trim())
            .filter(Boolean);
          const quotes = selectedCues.map((c) => ({
            t0Ms: c.t0Ms ?? 0,
            t1Ms: c.t1Ms ?? 0,
            src: c.src || '',
            dst: c.dst || '',
          }));
          void controller.saveNote({
            ...(state.editingNoteId ? { id: state.editingNoteId } : {}),
            tMs: parseMMSS(drafts.noteTime),
            title: drafts.noteTitle.trim(),
            kind: drafts.noteKind,
            tags,
            quotes,
            body: drafts.noteBody,
          });
        },
      },
      h(
        'div',
        { className: 'toolbar-row' },
        h('input', {
          type: 'text',
          id: 'note-title-input',
          className: 'input search-input',
          placeholder: '笔记标题（可选）',
          'aria-label': '笔记标题',
          value: drafts.noteTitle,
          oninput: (e) => { drafts.noteTitle = e.target.value; },
        }),
        h('input', {
          type: 'text',
          id: 'note-time-input',
          className: 'input mono',
          style: 'width:92px',
          placeholder: '00:00',
          'aria-label': '时间戳 MM:SS',
          value: drafts.noteTime,
          oninput: (e) => { drafts.noteTime = e.target.value; },
        }),
        h(
          'select',
          {
            className: 'select',
            'aria-label': '笔记类型',
            onchange: (e) => { drafts.noteKind = e.target.value; },
          },
          ['note', 'outline', 'quick', 'visual', 'quiz'].map((k) =>
            h('option', { value: k, selected: drafts.noteKind === k }, k),
          ),
        ),
      ),
      h('input', {
        type: 'text',
        id: 'note-tags-input',
        className: 'input',
        placeholder: '标签（逗号分隔，例如 core, optimization）',
        'aria-label': '笔记标签',
        value: drafts.noteTags,
        oninput: (e) => { drafts.noteTags = e.target.value; },
      }),
      h('textarea', {
        id: 'note-body-input',
        className: 'textarea',
        placeholder: '输入 Markdown 笔记内容...',
        'aria-label': '笔记正文',
        value: drafts.noteBody,
        oninput: (e) => { drafts.noteBody = e.target.value; },
      }),
      h(
        'div',
        { className: 'toolbar-row', style: 'justify-content:space-between' },
        h(
          'span',
          { style: 'font-size:12px;color:var(--text-2)' },
          selectedCues.length ? `将附带 ${selectedCues.length} 条选中字幕引用` : '可在字幕页勾选片段后引用',
        ),
        h(
          'div',
          { className: 'toolbar-row' },
          state.editingNoteId
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger',
                  onclick: () => void controller.deleteNote(state.editingNoteId),
                },
                '删除',
              )
            : null,
          h('button', { type: 'submit', className: 'btn btn-primary' }, state.editingNoteId ? '保存修改' : '保存笔记'),
        ),
      ),
    );

    const list = state.notes.length === 0
      ? h('div', { className: 'empty-state' }, h('p', { className: 'empty-desc' }, '本课程暂无笔记，请在上方编辑器新建。'))
      : h(
          'div',
          { className: 'cue-list' },
          state.notes.map((n) =>
            h(
              'article',
              { className: 'note-item' },
              h(
                'div',
                { className: 'note-item-header' },
                h(
                  'div',
                  { className: 'toolbar-row' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'chip mono',
                      title: '跳转到对应字幕',
                      'aria-label': `跳转到 ${formatTimeMs(n.tMs || 0)} 字幕`,
                      onclick: () => void controller.jumpToCueTimestamp(n.tMs || 0),
                    },
                    formatTimeMs(n.tMs || 0),
                  ),
                  h('span', { className: 'tag-pill' }, n.kind || 'note'),
                  h('span', { className: 'note-title' }, n.title || '无标题笔记'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost',
                    onclick: () => {
                      drafts.noteLoadedId = null;
                      controller.setState((prev) => ({ ...prev, editingNoteId: n.id }));
                    },
                  },
                  '编辑',
                ),
              ),
              h('div', { className: 'note-body-preview' }, n.body),
              Array.isArray(n.tags) && n.tags.length > 0
                ? h(
                    'div',
                    { className: 'tag-row' },
                    n.tags.map((t) => h('span', { className: 'tag-pill' }, `#${t}`)),
                  )
                : null,
            ),
          ),
        );

    return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, actionsRow, editor, list);
  }

  function renderCausalTab(state) {
    if (!state.activeCourse) return renderEmptyCourseState();

    const links = state.causalLinks || [];
    const candidates = state.causalCandidates || [];
    const filter = state.causalFilter || 'all';
    const filtered = links.filter((item) => {
      if (filter === 'cross') return Boolean(item.crossChapter);
      if (filter === 'verified') return item.verified !== false;
      return true;
    });

    const summary = state.causalSummary || { total: links.length, verifiedCount: 0, crossChapterCount: 0 };

    const toolbar = h(
      'div',
      { className: 'toolbar-row', style: 'justify-content:space-between' },
      h(
        'div',
        { className: 'toolbar-row' },
        h(
          'button',
          {
            type: 'button',
            id: 'scan-causal-candidates-btn',
            className: 'btn btn-soft',
            onclick: () => void controller.scanCausalCandidates(),
          },
          icon('scan', 14),
          h('span', {}, '扫描规则候选'),
        ),
        h(
          'button',
          {
            type: 'button',
            id: 'ask-agent-causal-btn',
            className: 'btn btn-primary',
            onclick: () => void controller.sendCausalExtractPrompt(),
          },
          icon('sparkles', 14),
          h('span', {}, '让 Agent 提炼因果链'),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          id: 'export-causal-mermaid-btn',
          className: 'btn btn-soft',
          onclick: () => void controller.exportCausalMermaid(),
        },
        icon('download', 14),
        h('span', {}, '导出 Mermaid (.md)'),
      ),
    );

    const filterRow = h(
      'div',
      { className: 'toolbar-row', style: 'justify-content:space-between' },
      h(
        'div',
        { className: 'toolbar-row', role: 'group', 'aria-label': '因果链筛选' },
        [
          { id: 'all', label: `全部 (${links.length})` },
          { id: 'cross', label: `跨章因果 (${links.filter((l) => l.crossChapter).length})` },
          { id: 'verified', label: `已核验原句 (${links.filter((l) => l.verified !== false).length})` },
        ].map((f) =>
          h(
            'button',
            {
              type: 'button',
              className: 'chip',
              dataset: { active: filter === f.id ? 'true' : 'false' },
              onclick: () => controller.setState((prev) => ({ ...prev, causalFilter: f.id })),
            },
            f.label,
          ),
        ),
      ),
      h(
        'span',
        { className: 'tabular', style: 'font-size:12px;color:var(--text-2)' },
        `已核验 ${summary.verifiedCount ?? 0} / 共 ${links.length} 条`,
      ),
    );

    const linkCards = filtered.length > 0
      ? h(
          'div',
          { className: 'causal-list' },
          filtered.map((link) =>
            h(
              'article',
              { className: 'causal-card', dataset: { relation: link.relation || 'motivates' } },
              h(
                'div',
                { className: 'causal-card-head' },
                h(
                  'div',
                  { className: 'toolbar-row' },
                  h(
                    'span',
                    { className: 'causal-relation-pill' },
                    h('span', { className: 'rel-dot', 'aria-hidden': 'true' }),
                    h('span', {}, link.relationLabel || link.relation),
                  ),
                  h(
                    'span',
                    { className: link.verified !== false ? 'causal-badge ok' : 'causal-badge warn' },
                    link.verified !== false ? [icon('check', 11), h('span', {}, '原句已核验')] : '待核验',
                  ),
                  link.crossChapter ? h('span', { className: 'causal-badge cross' }, '跨章节') : null,
                  link.evidence ? h('span', { className: 'mono causal-evidence' }, link.evidence) : null,
                ),
                h(
                  'div',
                  { className: 'toolbar-row' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-soft btn-compact',
                      title: '将该因果链转为 Leitner 理解问答闪卡',
                      onclick: () => void controller.causalToFlashcard(link.id),
                    },
                    icon('cards', 13),
                    h('span', {}, '转深度闪卡'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-ghost btn-compact',
                      style: 'color:var(--err)',
                      onclick: () => void controller.deleteCausalLink(link.id),
                    },
                    icon('trash', 13),
                    h('span', {}, '删除'),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'causal-chain-row' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'causal-node-btn',
                    title: '跳转到前因字幕',
                    onclick: () => void controller.jumpToCueTimestamp(link.cause?.tMs ?? 0),
                  },
                  h(
                    'div',
                    { className: 'causal-node-head' },
                    h('span', { className: 'causal-role' }, '前因'),
                    h('span', { className: 'mono causal-node-time' }, formatTimeMs(link.cause?.tMs ?? 0)),
                  ),
                  h('strong', { className: 'causal-node-label' }, link.cause?.label || ''),
                  h('span', { className: 'causal-quote' }, link.cause?.quote || ''),
                ),
                h(
                  'div',
                  { className: 'causal-connector', 'aria-hidden': 'true' },
                  h('span', { className: 'causal-connector-line' }),
                  h(
                    'span',
                    { className: 'causal-connector-dot' },
                    icon('arrowRight', 12),
                  ),
                  h('span', { className: 'causal-connector-line' }),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'causal-node-btn',
                    title: '跳转到后果字幕',
                    onclick: () => void controller.jumpToCueTimestamp(link.effect?.tMs ?? 0),
                  },
                  h(
                    'div',
                    { className: 'causal-node-head' },
                    h('span', { className: 'causal-role' }, '后果'),
                    h('span', { className: 'mono causal-node-time' }, formatTimeMs(link.effect?.tMs ?? 0)),
                  ),
                  h('strong', { className: 'causal-node-label' }, link.effect?.label || ''),
                  h('span', { className: 'causal-quote' }, link.effect?.quote || ''),
                ),
              ),
              link.explanation
                ? h('div', { className: 'causal-explanation' }, link.explanation)
                : null,
            ),
          ),
        )
      : h(
          'div',
          { className: 'empty-state' },
          h('p', { className: 'empty-desc' }, '当前暂无符合筛选条件的课程因果链。点击「扫描规则候选」可离线提取显式因果锚点，或点击「让 Agent 提炼因果链」深度归纳并校验原句。'),
        );

    const candidateSection = candidates.length > 0
      ? h(
          'div',
          { className: 'panel-card' },
          h('strong', {}, `规则候选锚点（${candidates.length} 条 · 点击采纳并核验原句入库）`),
          h(
            'div',
            { className: 'causal-list' },
            candidates.map((cand) =>
              h(
                'div',
                { className: 'causal-cand-row', dataset: { relation: cand.relation || 'motivates' } },
                h(
                  'div',
                  { style: 'min-width:0;flex:1' },
                  h(
                    'div',
                    { className: 'toolbar-row' },
                    h(
                      'span',
                      { className: 'causal-relation-pill' },
                      h('span', { className: 'rel-dot', 'aria-hidden': 'true' }),
                      h('span', {}, cand.relationLabel || cand.relation),
                    ),
                    cand.crossChapter ? h('span', { className: 'causal-badge cross' }, '跨章节') : null,
                    cand.evidence ? h('span', { className: 'mono causal-evidence' }, cand.evidence) : null,
                  ),
                  h(
                    'div',
                    { style: 'font-size:12.5px;color:var(--text-strong);margin-top:4px;display:flex;flex-wrap:wrap;align-items:center;gap:6px' },
                    h('span', { className: 'mono causal-node-time' }, formatTimeMs(cand.cause?.tMs ?? 0)),
                    h('span', {}, cand.cause?.label || ''),
                    icon('arrowRight', 12),
                    h('span', { className: 'mono causal-node-time' }, formatTimeMs(cand.effect?.tMs ?? 0)),
                    h('span', {}, cand.effect?.label || ''),
                  ),
                  cand.explanation ? h('div', { style: 'font-size:11.5px;color:var(--text-2);margin-top:2px' }, cand.explanation) : null,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary btn-compact',
                    onclick: () => void controller.acceptCausalCandidate(cand),
                  },
                  icon('check', 13),
                  h('span', {}, '采纳入库'),
                ),
              ),
            ),
          ),
        )
      : null;

    return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, toolbar, filterRow, linkCards, candidateSection);
  }

  function renderCardsTab(state) {
    if (!state.activeCourse) return renderEmptyCourseState();

    const cards = state.flashcards || [];
    const dueCards = getDueFlashcards(state);
    const activeCard = dueCards[0] || null;
    const isFlipped = activeCard && state.flippedCardId === activeCard.id;

    const summaryBar = h(
      'div',
      { className: 'flashcard-header-bar tabular' },
      h(
        'div',
        { className: 'toolbar-row' },
        h('span', { style: 'font-size:12.5px;color:var(--text-2)' }, `Leitner 间隔复习 · 待复习 ${dueCards.length} / 共 ${cards.length} 张`),
        h(
          'div',
          { className: 'leitner-boxes' },
          [1, 2, 3, 4, 5].map((b) => {
            const count = state.flashcardsSummary?.boxCounts?.[b] ?? 0;
            return h(
              'span',
              { className: 'leitner-box-pill mono', dataset: { filled: count > 0 ? 'true' : 'false' } },
              `B${b}:${count}`,
            );
          }),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft',
          id: 'export-anki-tsv-btn',
          onclick: () => void controller.exportAnkiTsv(),
        },
        icon('download', 14),
        h('span', {}, '导出 Anki (TSV)'),
      ),
    );

    const reviewStage = activeCard
      ? h(
          'div',
          { className: 'flashcard-stage' },
          h(
            'div',
            { className: 'toolbar-row', style: 'justify-content:space-between' },
            h('span', { className: 'tag-pill mono' }, `Box ${activeCard.box || 1}`),
            activeCard.tMs !== undefined
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'chip mono',
                    title: '跳转到对应字幕',
                    onclick: () => void controller.jumpToCueTimestamp(activeCard.tMs || 0),
                  },
                  formatTimeMs(activeCard.tMs),
                )
              : null,
          ),
          h('div', { className: 'flashcard-eyebrow' }, '主动回忆'),
          h('div', { className: 'flashcard-front' }, activeCard.front),
          isFlipped
            ? [
                h('div', { className: 'flashcard-eyebrow' }, '解析与原句证据'),
                h('div', { className: 'flashcard-back' }, activeCard.back),
              ]
            : null,
          h(
            'div',
            { className: 'toolbar-row' },
            !isFlipped
              ? h(
                  'button',
                  {
                    type: 'button',
                    id: 'flashcard-flip-btn',
                    className: 'btn btn-primary',
                    onclick: () => controller.setState((prev) => ({ ...prev, flippedCardId: activeCard.id })),
                  },
                  h('span', {}, '显示答案'),
                  h('kbd', { className: 'kbd' }, 'Space'),
                )
              : [
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-danger',
                      onclick: () => void controller.reviewCard(activeCard.id, 'again'),
                    },
                    h('span', {}, '重来 10m'),
                    h('kbd', { className: 'kbd' }, '1'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-soft',
                      onclick: () => void controller.reviewCard(activeCard.id, 'good'),
                    },
                    h('span', {}, '记住 Good'),
                    h('kbd', { className: 'kbd' }, '2'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-primary',
                      onclick: () => void controller.reviewCard(activeCard.id, 'easy'),
                    },
                    h('span', {}, '简单 Easy'),
                    h('kbd', { className: 'kbd' }, '3'),
                  ),
                ],
          ),
        )
      : h(
          'div',
          { className: 'empty-state' },
          h('p', { className: 'empty-desc' }, cards.length ? '当前课程到期闪卡已全部复习完成！' : '暂无闪卡，可在下方快速创建。'),
        );

    const createForm = h(
      'form',
      {
        className: 'panel-card',
        onsubmit: (e) => {
          e.preventDefault();
          if (!drafts.cardFront.trim() || !drafts.cardBack.trim()) {
            controller.notify({ title: '请填写正面问题与背面答案', tone: 'warn' });
            return;
          }
          const firstCue = getSelectedCues(state)[0];
          void controller.upsertCard({
            front: drafts.cardFront.trim(),
            back: drafts.cardBack.trim(),
            ...(firstCue ? { cueId: firstCue.id, tMs: firstCue.t0Ms } : { tMs: state.focusMs || 0 }),
          }).then((created) => {
            if (created) {
              drafts.cardFront = '';
              drafts.cardBack = '';
              controller.setState((prev) => ({ ...prev }));
            }
          });
        },
      },
      h('strong', {}, '+ 新建 Leitner 闪卡'),
      h('input', {
        type: 'text',
        id: 'card-front-input',
        className: 'input',
        placeholder: '正面（问题 / 概念）',
        'aria-label': '闪卡正面',
        value: drafts.cardFront,
        oninput: (e) => { drafts.cardFront = e.target.value; },
      }),
      h('textarea', {
        id: 'card-back-input',
        className: 'textarea',
        style: 'min-height:68px',
        placeholder: '背面（解答 / 类比 / 公式）',
        'aria-label': '闪卡背面',
        value: drafts.cardBack,
        oninput: (e) => { drafts.cardBack = e.target.value; },
      }),
      h(
        'div',
        { className: 'modal-actions' },
        h('button', { type: 'submit', className: 'btn btn-primary' }, '添加闪卡'),
      ),
    );

    const list = cards.length > 0
      ? h(
          'div',
          { className: 'cue-list' },
          cards.map((c) =>
            h(
              'div',
              { className: 'glossary-row' },
              h(
                'div',
                { style: 'min-width:0' },
                h('div', { style: 'font-weight:600;color:var(--text-strong)' }, c.front),
                h('div', { className: 'mono', style: 'font-size:11.5px;color:var(--text-2);margin-top:2px' }, `Box ${c.box || 1} · ${c.lastResult || 'new'}`),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost',
                  'aria-label': `删除闪卡 ${c.front}`,
                  onclick: () => void controller.deleteCard(c.id),
                },
                '删除',
              ),
            ),
          ),
        )
      : null;

    return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, summaryBar, reviewStage, createForm, list);
  }

  function renderGlossaryTab(state) {
    const courseTerms = state.activeCourseId ? (state.glossary.byCourse[state.activeCourseId] || []) : [];
    const globalTerms = state.glossary.global || [];

    const addForm = h(
      'form',
      {
        className: 'panel-card',
        onsubmit: (e) => {
          e.preventDefault();
          if (!drafts.termSrc.trim() || !drafts.termDst.trim()) {
            controller.notify({ title: '请填写原文术语和译名', tone: 'warn' });
            return;
          }
          const scope = state.activeCourseId ? drafts.termScope : 'global';
          void controller.upsertGlossary(
            [{
              src: drafts.termSrc.trim(),
              dst: drafts.termDst.trim(),
              ...(drafts.termNote.trim() ? { note: drafts.termNote.trim() } : {}),
            }],
            scope,
          ).then((ok) => {
            if (ok) {
              drafts.termSrc = '';
              drafts.termDst = '';
              drafts.termNote = '';
              controller.setState((prev) => ({ ...prev }));
            }
          });
        },
      },
      h('strong', {}, '添加 / 更新双语术语'),
      h(
        'div',
        { className: 'toolbar-row' },
        h('input', {
          type: 'text',
          id: 'term-src-input',
          className: 'input search-input',
          placeholder: '原文术语（如 gradient descent）',
          'aria-label': '原文术语',
          value: drafts.termSrc,
          oninput: (e) => { drafts.termSrc = e.target.value; },
        }),
        h('input', {
          type: 'text',
          id: 'term-dst-input',
          className: 'input search-input',
          placeholder: '译名（如 梯度下降）',
          'aria-label': '译名',
          value: drafts.termDst,
          oninput: (e) => { drafts.termDst = e.target.value; },
        }),
        h(
          'select',
          {
            className: 'select',
            'aria-label': '术语作用域',
            onchange: (e) => { drafts.termScope = e.target.value; },
          },
          state.activeCourseId
            ? [
                h('option', { value: 'course', selected: drafts.termScope === 'course' }, '当前课程'),
                h('option', { value: 'global', selected: drafts.termScope === 'global' }, '全局术语库'),
              ]
            : [h('option', { value: 'global', selected: true }, '全局术语库')],
        ),
      ),
      h(
        'div',
        { className: 'toolbar-row' },
        h('input', {
          type: 'text',
          id: 'term-note-input',
          className: 'input search-input',
          placeholder: '补充说明（可选）',
          'aria-label': '术语说明',
          value: drafts.termNote,
          oninput: (e) => { drafts.termNote = e.target.value; },
        }),
        h('button', { type: 'submit', className: 'btn btn-primary' }, '保存术语'),
      ),
    );

    const renderTermGroup = (title, list, scope) => h(
      'div',
      { style: 'display:flex;flex-direction:column;gap:8px' },
      h('h3', { style: 'margin:0;font-size:13px;color:var(--text-2)' }, `${title} (${list.length})`),
      list.length === 0
        ? h('p', { className: 'empty-desc', style: 'font-size:12px' }, '暂无术语条目。')
        : list.map((t) =>
            h(
              'div',
              { className: 'glossary-row' },
              h(
                'div',
                {},
                h('div', {}, h('strong', {}, t.src), ' → ', h('span', { style: 'color:var(--accent)' }, t.dst)),
                t.note ? h('div', { style: 'font-size:12px;color:var(--text-2)' }, t.note) : null,
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost',
                  'aria-label': `删除术语 ${t.src}`,
                  onclick: () => void controller.removeGlossary([t.src], scope),
                },
                '移除',
              ),
            ),
          ),
    );

    return h(
      'div',
      { style: 'display:flex;flex-direction:column;gap:14px' },
      addForm,
      state.activeCourseId ? renderTermGroup('当前课程术语', courseTerms, 'course') : null,
      renderTermGroup('全局术语', globalTerms, 'global'),
    );
  }

  function renderLiveTab(state) {
    const online = Boolean(state.live?.engineOnline);
    const events = state.liveEvents || state.live?.events || [];
    const paired = pairLiveEvents(events);
    const canMessage = Boolean(state.capabilities?.canMessage);

    const headerCard = h(
      'div',
      { className: 'panel-card' },
      h(
        'div',
        { className: 'toolbar-row', style: 'justify-content:space-between' },
        h(
          'div',
          { className: 'toolbar-row' },
          h(
            'span',
            { className: 'status-pill', dataset: { tone: online ? 'ok' : 'warn' } },
            h('span', { className: 'status-dot', 'aria-hidden': 'true' }),
            h('span', {}, online ? `实时引擎在线 · ${state.live.activeSessions} 个会话` : '实时引擎离线'),
          ),
          h('span', { className: 'mono', style: 'font-size:12px;color:var(--text-2)' }, state.settings.engineUrl),
          h('span', { className: 'tag-pill tabular' }, `${paired.length} 对双语 · ${events.length} 原始事件`),
        ),
        h(
          'div',
          { className: 'toolbar-row' },
          h(
            'label',
            { className: 'toolbar-row', style: 'cursor:pointer;font-size:12.5px' },
            h('input', {
              type: 'checkbox',
              checked: state.livePolling,
              onchange: (e) => controller.setLivePolling(e.target.checked),
            }),
            h('span', {}, '自动轮询 (2.5s)'),
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-soft',
              onclick: () => void controller.pollLive(),
            },
            '立即刷新',
          ),
        ),
      ),
      h(
        'div',
        { className: 'toolbar-row', style: 'justify-content:space-between' },
        h(
          'div',
          { className: 'toolbar-row', style: 'flex:1' },
          h('input', {
            type: 'text',
            id: 'live-course-title-input',
            className: 'input search-input',
            placeholder: '保存为课程名称（可选，默认按时间命名）',
            'aria-label': '保存直播课程名称',
            value: drafts.liveCourseTitle,
            oninput: (e) => { drafts.liveCourseTitle = e.target.value; },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary',
              onclick: () => {
                void controller.saveLiveAsCourse(drafts.liveCourseTitle).then((sc) => {
                  if (sc?.courseId) {
                    drafts.liveCourseTitle = '';
                  }
                });
              },
            },
            '保存直播为课程',
          ),
        ),
        h(
          'div',
          { className: 'toolbar-row' },
          canMessage
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-soft',
                  onclick: () => void controller.sendLiveSummaryPrompt(),
                },
                '问 Agent 刚才讲了什么',
              )
            : h('span', { style: 'font-size:12px;color:var(--text-2)' }, '请在对话侧边栏打开以向 Agent 提问'),
          events.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost',
                  onclick: () => {
                    drafts.liveShowRaw = !drafts.liveShowRaw;
                    controller.setState((prev) => ({ ...prev }));
                  },
                },
                drafts.liveShowRaw ? '隐藏原始事件' : `原始事件 (${events.length})`,
              )
            : null,
        ),
      ),
      !online
        ? h(
            'p',
            { style: 'margin:0;font-size:12px;color:var(--text-2)' },
            '本地实时引擎未运行（可在仓库目录运行 `npm start` 启动 127.0.0.1:8787）；离线课程学习、笔记与闪卡不受影响。',
          )
        : null,
    );

    const pairedFeed = paired.length === 0
      ? h('div', { className: 'empty-state' }, h('p', { className: 'empty-desc' }, '暂无实时双语同传字幕片段。'))
      : h(
          'div',
          { className: 'cue-list' },
          paired.slice().reverse().map((item) =>
            h(
              'article',
              { className: 'live-pair-card' },
              h(
                'div',
                { className: 'cue-meta mono' },
                h('span', {}, `${formatTimeMs(item.t0Ms)} - ${formatTimeMs(item.t1Ms)}`),
                h('span', {}, `#${item.id}`),
                h('span', { className: 'tag-pill' }, item.dst ? '已译' : '翻译中...'),
              ),
              item.dst ? h('div', { className: 'cue-dst' }, item.dst) : null,
              item.src ? h('div', { className: 'cue-src' }, item.src) : null,
              item.ocr
                ? h(
                    'div',
                    { className: 'cue-ocr' },
                    h('span', { className: 'cue-ocr-badge' }, icon('ocr', 12), h('span', {}, 'OCR')),
                    h('span', { className: 'cue-ocr-text' }, item.ocr),
                  )
                : null,
            ),
          ),
        );

    const rawFeed = drafts.liveShowRaw && events.length > 0
      ? h(
          'div',
          { className: 'cue-list' },
          h('div', { style: 'font-size:12px;color:var(--text-2);font-weight:600' }, '原始事件流'),
          events.slice().reverse().map((ev) =>
            h(
              'div',
              { className: 'live-row' },
              h(
                'div',
                {},
                h('div', { className: 'mono', style: 'font-size:11.5px;color:var(--text-2)' }, `#${ev.seq} · ${ev.type} · ${ev.sessionId || ''}`),
                h('div', { style: 'margin-top:2px' }, ev.payload?.text || ev.text || JSON.stringify(ev.payload || {})),
              ),
            ),
          ),
        )
      : null;

    return h('div', { style: 'display:flex;flex-direction:column;gap:12px' }, headerCard, pairedFeed, rawFeed);
  }

  function renderActionDock(state) {
    if (!state.activeCourse || state.tab !== 'cues') return null;
    const { canMessage, canUpdateContext, isGlobalSurface } = state.capabilities;
    const selectedCount = state.selectedCueIds.length;

    if (isGlobalSurface) {
      return h(
        'div',
        { className: 'action-dock' },
        h('span', { style: 'font-size:12px;color:var(--text-2)' }, '请在对话侧边栏打开以发送到对话'),
      );
    }

    return h(
      'div',
      { className: 'action-dock' },
      canUpdateContext
        ? h(
            'div',
            { className: 'toolbar-row' },
            h(
              'span',
              {
                className: 'selection-pill tabular',
                dataset: { active: selectedCount > 0 ? 'true' : 'false' },
              },
              `已选 ${selectedCount} 条字幕`,
            ),
            selectedCount > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-compact',
                    onclick: () => void controller.clearSelection(),
                  },
                  '清除选中',
                )
              : null,
          )
        : null,
      canMessage
        ? h(
            'div',
            { className: 'prompt-group' },
            Object.values(STUDY_PRESETS).map((preset) =>
              h(
                'button',
                {
                  type: 'button',
                  className: preset.id === 'feynman' ? 'btn btn-primary' : 'btn btn-soft',
                  onclick: () => void controller.sendStudyPrompt(preset.id),
                },
                preset.label,
              ),
            ),
          )
        : null,
    );
  }

  function renderImportModal(state) {
    if (!state.modals.importOpen) return null;
    const close = () =>
      controller.setState((prev) => ({
        ...prev,
        modals: { ...prev.modals, importOpen: false },
      }));

    return h(
      'div',
      {
        className: 'modal-backdrop',
        onclick: (e) => {
          if (e.target === e.currentTarget) close();
        },
        onkeydown: (e) => {
          if (e.key === 'Escape') close();
        },
      },
      h(
        'form',
        {
          className: 'modal-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'import-modal-title',
          onsubmit: (e) => {
            e.preventDefault();
            const source = drafts.importSource.trim();
            if (!source) {
              controller.notify({ title: '请填写课程链接、文件路径或标识', tone: 'warn' });
              return;
            }
            void controller.importCourse({
              source,
              format: drafts.importFormat,
              ...(drafts.importTitle.trim() ? { title: drafts.importTitle.trim() } : {}),
              ...(drafts.importContent.trim() ? { content: drafts.importContent } : {}),
              langFrom: state.settings.langFrom,
              langTo: state.settings.langTo,
            });
          },
        },
        h(
          'div',
          { className: 'modal-header' },
          h('h2', { id: 'import-modal-title', className: 'modal-title' }, '导入课程'),
          h('button', { type: 'button', className: 'btn btn-ghost btn-icon', 'aria-label': '关闭', onclick: close }, icon('close', 14)),
        ),
        h(
          'label',
          { className: 'field' },
          h('span', { className: 'field-label' }, '来源（http(s) 链接 / 本地文件路径 / 课程代号）'),
          h('input', {
            type: 'text',
            id: 'import-source-input',
            className: 'input',
            placeholder: 'https://... 或 /path/to/lec01.vtt 或 cs229-lec01',
            value: drafts.importSource,
            oninput: (e) => { drafts.importSource = e.target.value; },
          }),
        ),
        h(
          'div',
          { className: 'toolbar-row' },
          h(
            'label',
            { className: 'field', style: 'flex:1' },
            h('span', { className: 'field-label' }, '课程标题（可选）'),
            h('input', {
              type: 'text',
              id: 'import-title-input',
              className: 'input',
              placeholder: '自动识别或手动命名',
              value: drafts.importTitle,
              oninput: (e) => { drafts.importTitle = e.target.value; },
            }),
          ),
          h(
            'label',
            { className: 'field' },
            h('span', { className: 'field-label' }, '格式'),
            h(
              'select',
              {
                className: 'select',
                onchange: (e) => { drafts.importFormat = e.target.value; },
              },
              ['auto', 'url', 'srt', 'vtt', 'jsonl', 'text'].map((fmt) =>
                h('option', { value: fmt, selected: drafts.importFormat === fmt }, fmt),
              ),
            ),
          ),
        ),
        h(
          'label',
          { className: 'field' },
          h('span', { className: 'field-label' }, '粘贴字幕 / 讲义内容（URL 或本地文件时留空）'),
          h('textarea', {
            id: 'import-content-input',
            className: 'textarea',
            placeholder: '粘贴 SRT / VTT / JSONL / 纯文本...',
            value: drafts.importContent,
            oninput: (e) => { drafts.importContent = e.target.value; },
          }),
        ),
        h(
          'div',
          { className: 'modal-actions' },
          h('button', { type: 'button', className: 'btn btn-soft', onclick: close }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary' }, '导入课程'),
        ),
      ),
    );
  }

  function renderSettingsModal(state) {
    if (!state.modals.settingsOpen) return null;
    const s = state.settings;
    let theme = s.theme || 'auto';
    let langFrom = s.langFrom || 'en';
    let langTo = s.langTo || 'zh';
    let engineUrl = s.engineUrl || 'http://127.0.0.1:8787';
    let obsidianEnabled = Boolean(s.obsidian?.enabled);
    let obsidianDir = s.obsidian?.dir || '';
    let obsidianAuto = Boolean(s.obsidian?.autoExport);

    const close = () =>
      controller.setState((prev) => ({
        ...prev,
        modals: { ...prev.modals, settingsOpen: false },
      }));

    return h(
      'div',
      {
        className: 'modal-backdrop',
        onclick: (e) => {
          if (e.target === e.currentTarget) close();
        },
        onkeydown: (e) => {
          if (e.key === 'Escape') close();
        },
      },
      h(
        'form',
        {
          className: 'modal-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'settings-modal-title',
          onsubmit: (e) => {
            e.preventDefault();
            void controller.saveSettings({
              theme,
              langFrom: langFrom.trim(),
              langTo: langTo.trim(),
              engineUrl: engineUrl.trim(),
              obsidian: {
                enabled: obsidianEnabled,
                dir: obsidianDir.trim(),
                autoExport: obsidianAuto,
              },
            });
          },
        },
        h(
          'div',
          { className: 'modal-header' },
          h('h2', { id: 'settings-modal-title', className: 'modal-title' }, 'LiveDub 设置'),
          h('button', { type: 'button', className: 'btn btn-ghost btn-icon', 'aria-label': '关闭', onclick: close }, icon('close', 14)),
        ),
        h(
          'div',
          { className: 'toolbar-row' },
          h(
            'label',
            { className: 'field', style: 'flex:1' },
            h('span', { className: 'field-label' }, '主题'),
            h(
              'select',
              { className: 'select', onchange: (e) => { theme = e.target.value; } },
              [
                h('option', { value: 'auto', selected: theme === 'auto' }, '跟随宿主 (auto)'),
                h('option', { value: 'dark', selected: theme === 'dark' }, '深色 (dark)'),
                h('option', { value: 'light', selected: theme === 'light' }, '浅色 (light)'),
              ],
            ),
          ),
          h(
            'label',
            { className: 'field', style: 'width:90px' },
            h('span', { className: 'field-label' }, '源语言'),
            h('input', { type: 'text', className: 'input', value: langFrom, oninput: (e) => { langFrom = e.target.value; } }),
          ),
          h(
            'label',
            { className: 'field', style: 'width:90px' },
            h('span', { className: 'field-label' }, '目标语言'),
            h('input', { type: 'text', className: 'input', value: langTo, oninput: (e) => { langTo = e.target.value; } }),
          ),
        ),
        h(
          'label',
          { className: 'field' },
          h('span', { className: 'field-label' }, '实时引擎地址（仅限本机回环）'),
          h('input', { type: 'text', className: 'input mono', value: engineUrl, oninput: (e) => { engineUrl = e.target.value; } }),
        ),
        h(
          'label',
          { className: 'toolbar-row', style: 'cursor:pointer' },
          h('input', { type: 'checkbox', checked: obsidianEnabled, onchange: (e) => { obsidianEnabled = e.target.checked; } }),
          h('span', {}, '启用 Obsidian Vault 同步'),
        ),
        h(
          'label',
          { className: 'field' },
          h('span', { className: 'field-label' }, 'Obsidian 目录路径'),
          h('input', { type: 'text', className: 'input mono', placeholder: '~/Documents/Obsidian/LiveDub', value: obsidianDir, oninput: (e) => { obsidianDir = e.target.value; } }),
        ),
        h(
          'label',
          { className: 'toolbar-row', style: 'cursor:pointer' },
          h('input', { type: 'checkbox', checked: obsidianAuto, onchange: (e) => { obsidianAuto = e.target.checked; } }),
          h('span', {}, '保存笔记时自动同步 Obsidian'),
        ),
        h(
          'div',
          { className: 'modal-actions' },
          h('button', { type: 'button', className: 'btn btn-soft', onclick: close }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary' }, '保存设置'),
        ),
      ),
    );
  }

  function renderSearchModal(state) {
    if (!state.modals?.searchOpen) return null;
    const search = state.librarySearch || { query: '', scope: 'all', loading: false, totalHits: 0, results: [], error: null };
    const scopes = [
      { id: 'all', label: '全部' },
      { id: 'cues', label: '字幕' },
      { id: 'notes', label: '笔记' },
      { id: 'causal', label: '因果链' },
      { id: 'cards', label: '闪卡' },
      { id: 'glossary', label: '术语' },
    ];
    const typeLabel = {
      cue: '字幕',
      note: '笔记',
      causal: '因果链',
      card: '闪卡',
      glossary: '术语',
    };
    const close = () =>
      controller.setState((prev) => ({
        ...prev,
        modals: { ...prev.modals, searchOpen: false },
      }));

    return h(
      'div',
      {
        className: 'modal-backdrop',
        onclick: (e) => {
          if (e.target === e.currentTarget) close();
        },
        onkeydown: (e) => {
          if (e.key === 'Escape') close();
        },
      },
      h(
        'div',
        {
          className: 'modal-dialog search-modal-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'search-modal-title',
        },
        h(
          'div',
          { className: 'modal-header search-modal-head' },
          h('h2', { id: 'search-modal-title', className: 'modal-title' }, '跨库搜索 (⌘/Ctrl+Shift+F)'),
          h('button', { type: 'button', className: 'btn btn-ghost btn-icon', 'aria-label': '关闭', onclick: close }, icon('close', 14)),
        ),
        h(
          'div',
          { className: 'search-modal-controls' },
          h(
            'form',
            {
              className: 'toolbar-row',
              onsubmit: (e) => {
                e.preventDefault();
                void controller.searchLibrary(drafts.libraryQuery, search.scope || 'all');
              },
            },
            h('input', {
              type: 'search',
              id: 'library-search-input',
              className: 'input search-input',
              placeholder: '搜索全部课程字幕、笔记、闪卡与术语...',
              'aria-label': '跨库搜索关键词',
              value: drafts.libraryQuery,
              oninput: (e) => { drafts.libraryQuery = e.target.value; },
            }),
            h('button', { type: 'submit', className: 'btn btn-primary', disabled: Boolean(search.loading) }, search.loading ? '搜索中...' : '搜索'),
          ),
          h(
            'div',
            { className: 'toolbar-row', role: 'group', 'aria-label': '搜索范围' },
            scopes.map((sc) =>
              h(
                'button',
                {
                  type: 'button',
                  className: 'chip',
                  dataset: { active: (search.scope || 'all') === sc.id ? 'true' : 'false' },
                  onclick: () => {
                    if (drafts.libraryQuery.trim()) {
                      void controller.searchLibrary(drafts.libraryQuery, sc.id);
                    } else {
                      controller.setState((prev) => ({
                        ...prev,
                        librarySearch: { ...prev.librarySearch, scope: sc.id },
                      }));
                    }
                  },
                },
                sc.label,
              ),
            ),
          ),
        ),
        search.error
          ? h('div', { className: 'surface-notice', style: 'margin:10px 16px 0;color:var(--err)' }, search.error)
          : null,
        search.query
          ? h(
              'div',
              { className: 'search-modal-meta tabular' },
              search.loading
                ? '正在检索学习库...'
                : `共找到 ${search.totalHits} 条匹配（显示前 ${search.results.length} 条）`,
            )
          : h(
              'div',
              { className: 'search-modal-meta' },
              '输入关键词后按回车搜索；点击结果可直接切换课程并定位到对应位置。',
            ),
        search.results.length > 0
          ? h(
              'div',
              { className: 'search-results-list' },
              search.results.map((hit) =>
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'search-hit-item',
                    onclick: () => void controller.openSearchResult(hit),
                  },
                  h(
                    'div',
                    { className: 'search-hit-meta' },
                    h('span', { className: 'tag-pill search-type-pill', dataset: { type: hit.type || 'cue' } }, typeLabel[hit.type] || hit.type),
                    h('span', { style: 'font-weight:600;color:var(--text-strong)' }, hit.courseTitle || hit.courseId || '全局术语表'),
                    typeof hit.tMs === 'number' ? h('span', { className: 'mono' }, formatTimeMs(hit.tMs)) : null,
                    hit.matchField ? h('span', { className: 'mono' }, hit.matchField) : null,
                  ),
                  hit.title ? h('div', { style: 'font-weight:600;color:var(--text-strong);font-size:13px' }, hit.title) : null,
                  h('div', { className: 'search-hit-snippet' }, hit.snippet || ''),
                ),
              ),
            )
          : (search.query && !search.loading
              ? h('div', { className: 'empty-state', style: 'padding:18px' }, h('p', { className: 'empty-desc' }, '没有找到匹配内容，请尝试更换关键词或范围。'))
              : null),
      ),
    );
  }

  function renderToasts(state) {
    return h(
      'div',
      { className: 'toast-stack', 'aria-live': 'polite', 'aria-atomic': 'false' },
      state.toasts.map((t) =>
        h(
          'div',
          { className: 'toast', dataset: { tone: t.tone || 'info' }, role: 'status' },
          h(
            'div',
            {},
            h('div', { className: 'toast-title' }, t.title),
            t.detail ? h('div', { className: 'toast-detail' }, t.detail) : null,
          ),
            h(
              'button',
              {
                type: 'button',
                className: 'btn btn-ghost btn-icon',
                'aria-label': '关闭提示',
                onclick: () => controller.dismissToast(t.id),
              },
              icon('close', 14),
            ),
        ),
      ),
    );
  }

  function render(state) {
    syncCourseUiDraft(state);
    const activeEl = document.activeElement;
    const focusId = activeEl && activeEl.id && rootEl.contains(activeEl) ? activeEl.id : null;
    const selStart = activeEl && typeof activeEl.selectionStart === 'number' ? activeEl.selectionStart : null;
    const selEnd = activeEl && typeof activeEl.selectionEnd === 'number' ? activeEl.selectionEnd : null;

    let tabContent;
    if (state.tab === 'cues') tabContent = renderCuesTab(state);
    else if (state.tab === 'notes') tabContent = renderNotesTab(state);
    else if (state.tab === 'causal') tabContent = renderCausalTab(state);
    else if (state.tab === 'cards') tabContent = renderCardsTab(state);
    else if (state.tab === 'glossary') tabContent = renderGlossaryTab(state);
    else tabContent = renderLiveTab(state);

    const shell = h(
      'div',
      { className: 'app-shell' },
      renderHeader(state),
      renderMobileCourseBar(state),
      h(
        'div',
        { className: 'workspace-grid' },
        renderLibraryRail(state),
        h(
          'main',
          { className: 'study-stage' },
          renderCourseHeader(state),
          renderTablist(state),
          h(
            'section',
            {
              className: 'tabpanel',
              role: 'tabpanel',
              id: `panel-${state.tab}`,
              'aria-labelledby': `tab-${state.tab}`,
            },
            state.loading
              ? h('div', { className: 'surface-notice' }, '正在同步 LiveDub 工作区...')
              : null,
            state.error
              ? h('div', { className: 'surface-notice', style: 'color:var(--err)' }, state.error)
              : null,
            tabContent,
          ),
          renderActionDock(state),
        ),
      ),
      renderImportModal(state),
      renderSettingsModal(state),
      renderSearchModal(state),
      renderToasts(state),
    );

    rootEl.replaceChildren(shell);

    if (focusId) {
      const nextFocus = document.getElementById(focusId);
      if (nextFocus) {
        nextFocus.focus({ preventScroll: true });
        if (selStart !== null && typeof nextFocus.setSelectionRange === 'function') {
          try {
            nextFocus.setSelectionRange(selStart, selEnd ?? selStart);
          } catch {
            // ignore non-selectable inputs
          }
        }
      }
    }
  }

  return { render };
}
