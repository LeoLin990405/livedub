import phSearch from '@phosphor-icons/core/assets/duotone/magnifying-glass-duotone.svg';
import phSparkles from '@phosphor-icons/core/assets/duotone/sparkle-duotone.svg';
import phScan from '@phosphor-icons/core/assets/duotone/scan-duotone.svg';
import phCards from '@phosphor-icons/core/assets/duotone/cards-duotone.svg';
import phPlus from '@phosphor-icons/core/assets/duotone/plus-duotone.svg';
import phSettings from '@phosphor-icons/core/assets/duotone/gear-six-duotone.svg';
import phDownload from '@phosphor-icons/core/assets/duotone/download-simple-duotone.svg';
import phArrowRight from '@phosphor-icons/core/assets/duotone/arrow-right-duotone.svg';
import phCheck from '@phosphor-icons/core/assets/duotone/check-duotone.svg';
import phClose from '@phosphor-icons/core/assets/duotone/x-duotone.svg';
import phFileText from '@phosphor-icons/core/assets/duotone/file-text-duotone.svg';
import phPencil from '@phosphor-icons/core/assets/duotone/pencil-simple-duotone.svg';
import phTrash from '@phosphor-icons/core/assets/duotone/trash-duotone.svg';
import phGradCap from '@phosphor-icons/core/assets/duotone/graduation-cap-duotone.svg';
import phSubtitles from '@phosphor-icons/core/assets/duotone/subtitles-duotone.svg';
import phNotePencil from '@phosphor-icons/core/assets/duotone/note-pencil-duotone.svg';
import phGitBranch from '@phosphor-icons/core/assets/duotone/git-branch-duotone.svg';
import phTranslate from '@phosphor-icons/core/assets/duotone/translate-duotone.svg';
import phBroadcast from '@phosphor-icons/core/assets/duotone/broadcast-duotone.svg';
import {
  renderEmptyLibraryIllustration,
  renderDeckCompleteIllustration,
  renderLiveIdleIllustration,
} from './illustrations.mjs';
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

const TAB_ICONS = {
  cues: phSubtitles,
  notes: phNotePencil,
  causal: phGitBranch,
  cards: phCards,
  glossary: phTranslate,
  live: phBroadcast,
};

function phIcon(asset, size = 15) {
  if (!asset || !Array.isArray(asset.shapes) || typeof document.createElementNS !== 'function') {
    return h('span', { className: 'ui-icon', 'aria-hidden': 'true' });
  }
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'ui-icon');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', asset.viewBox || '0 0 256 256');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');
  for (const [shapeTag, attrs] of asset.shapes) {
    const child = document.createElementNS(svgNS, shapeTag);
    for (const [k, v] of Object.entries(attrs || {})) {
      child.setAttribute(k, String(v));
    }
    svg.appendChild(child);
  }
  return svg;
}

function causalBeamLine() {
  if (typeof document.createElementNS !== 'function') return null;
  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'causal-beam-line');
  svg.setAttribute('viewBox', '0 0 48 4');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS(svgNS, 'line');
  track.setAttribute('x1', '0');
  track.setAttribute('y1', '2');
  track.setAttribute('x2', '48');
  track.setAttribute('y2', '2');
  track.setAttribute('class', 'causal-beam-track');
  const pulse = document.createElementNS(svgNS, 'line');
  pulse.setAttribute('x1', '0');
  pulse.setAttribute('y1', '2');
  pulse.setAttribute('x2', '48');
  pulse.setAttribute('y2', '2');
  pulse.setAttribute('class', 'causal-beam-pulse');
  svg.appendChild(track);
  svg.appendChild(pulse);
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
    showCardCreateForm: false,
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

  function openImportModal() {
    controller.setState((prev) => ({
      ...prev,
      modals: { ...prev.modals, importOpen: true },
    }));
  }

  function openSettingsModal() {
    controller.setState((prev) => ({
      ...prev,
      modals: { ...prev.modals, settingsOpen: true },
    }));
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

  function renderMobileTopbar(state) {
    const courses = state.courses || [];
    const liveOnline = Boolean(state.live?.engineOnline);
    const liveLabel = liveOnline
      ? `直播在线 (${state.live.activeSessions || 0})`
      : '引擎离线';

    return h(
      'header',
      { className: 'mobile-topbar' },
      h('span', { className: 'brand-tile', 'aria-hidden': 'true' }, phIcon(phGradCap, 16)),
      h(
        'select',
        {
          className: 'ui-select flex-1 min-w-0 font-medium',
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
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-icon status-pill',
          dataset: { tone: liveOnline ? 'ok' : 'idle' },
          'aria-label': `实时同传状态：${liveLabel}`,
          title: liveLabel,
          onclick: () => controller.setTab('live'),
        },
        h('span', { className: 'status-dot', 'aria-hidden': 'true' }),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-icon',
          'aria-label': '跨库搜索',
          title: '跨库搜索 (⌘/Ctrl+Shift+F)',
          onclick: openSearchModal,
        },
        phIcon(phSearch, 14),
        h('span', { className: 'sr-only' }, '搜索'),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-primary btn-icon',
          'aria-label': '导入课程',
          title: '导入课程',
          onclick: openImportModal,
        },
        phIcon(phPlus, 15),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-ghost btn-icon',
          'aria-label': '打开设置',
          title: '设置',
          onclick: openSettingsModal,
        },
        phIcon(phSettings, 15),
      ),
    );
  }

  function renderLibraryRail(state) {
    const q = (state.courseSearch || '').trim().toLowerCase();
    const filtered = (state.courses || []).filter((c) => {
      if (!q) return true;
      return `${c.title || ''} ${c.id || ''} ${c.sourceType || ''}`.toLowerCase().includes(q);
    });
    const liveOnline = Boolean(state.live?.engineOnline);
    const liveLabel = liveOnline
      ? `直播在线 (${state.live.activeSessions || 0})`
      : '引擎离线';

    return h(
      'aside',
      { className: 'library-rail', 'aria-label': '课程库' },
      h(
        'div',
        { className: 'flex items-center justify-between gap-2' },
        h(
          'div',
          { className: 'flex items-center gap-2.5 min-w-0' },
          h('span', { className: 'brand-tile', 'aria-hidden': 'true' }, phIcon(phGradCap, 16)),
          h('div', { className: 'flex flex-col min-w-0' },
            h('strong', { className: 'text-[14px] font-semibold leading-tight tracking-tight text-fg truncate' }, 'LiveDub'),
            h('span', { className: 'text-[11px] text-fg-subtle leading-tight' }, 'Lecture Studio'),
          ),
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-xs status-pill px-2',
            dataset: { tone: liveOnline ? 'ok' : 'idle' },
            'aria-label': `实时同传状态：${liveLabel}`,
            title: liveLabel,
            onclick: () => controller.setTab('live'),
          },
          h('span', { className: 'status-dot', 'aria-hidden': 'true' }),
          h('span', { className: 'text-[11px]' }, liveOnline ? '直播中' : '离线'),
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          id: 'open-library-search-btn',
          className: 'ui-input w-full flex items-center justify-between text-left cursor-pointer text-fg-muted hover:border-border-strong',
          'aria-label': '跨库搜索',
          title: '跨库搜索 (⌘/Ctrl+Shift+F)',
          onclick: openSearchModal,
        },
        h('span', { className: 'inline-flex items-center gap-2 text-[12.5px]' }, phIcon(phSearch, 14), h('span', {}, '跨库搜索...')),
        h('kbd', { className: 'kbd-cap' }, '⌘⇧F'),
      ),
      h(
        'div',
        { className: 'flex items-center justify-between pt-1' },
        h('h2', { className: 'm-0 text-[11.5px] font-medium text-fg-subtle' }, `课程库 (${state.courses.length})`),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost btn-xs px-2 text-[12px]',
            onclick: openImportModal,
          },
          phIcon(phPlus, 13),
          h('span', {}, '导入'),
        ),
      ),
      h('input', {
        type: 'search',
        className: 'ui-input w-full',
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
        { className: 'flex flex-col gap-0.5 flex-1 overflow-y-auto' },
        filtered.length === 0
          ? h('p', { className: 'text-xs text-fg-muted px-1 py-2 m-0' }, '暂无匹配课程，点击右上角导入。')
          : filtered.map((c) =>
              h(
                'button',
                {
                  type: 'button',
                  className: 'course-item',
                  'aria-current': c.id === state.activeCourseId ? 'true' : undefined,
                  onclick: () => void controller.selectCourse(c.id),
                },
                h('div', { className: 'text-[13px] font-medium text-fg truncate' }, c.title || c.id),
                h(
                  'div',
                  { className: 'flex items-center gap-1.5 text-[11.5px] text-fg-subtle tabular' },
                  h('span', {}, `${c.cueCount ?? 0} 句 · ${c.noteCount ?? 0} 笔记`),
                  c.dueCardCount ? h('span', { style: 'color:var(--accent)', className: 'font-medium' }, `· ${c.dueCardCount} 待复习`) : null,
                ),
              ),
            ),
      ),
      h(
        'div',
        { className: 'pt-2.5 border-t border-border' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-ghost w-full justify-start px-2',
            'aria-label': '打开设置',
            onclick: openSettingsModal,
          },
          phIcon(phSettings, 14),
          h('span', {}, '工作区设置'),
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
      { className: 'tabbar-scroll' },
      h(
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
            TAB_ICONS[tab] ? h('span', { className: 'tab-icon', 'aria-hidden': 'true' }, phIcon(TAB_ICONS[tab], 14)) : null,
            h('span', {}, TAB_LABELS[tab]),
            badge !== null && badge > 0
              ? h('span', { className: 'tab-badge tabular' }, String(badge))
              : null,
          );
        }),
      ),
    );
  }

  function renderEmptyCourseState() {
    return h(
      'div',
      { className: 'studio-card flex flex-col items-center text-center py-10 px-6 gap-3.5' },
      renderEmptyLibraryIllustration(),
      h('h2', { className: 'text-lg font-semibold tracking-tight m-0 text-fg' }, '欢迎使用 LiveDub 双语研习工作区'),
      h(
        'p',
        { className: 'text-[13px] text-fg-muted max-w-md m-0 leading-relaxed' },
        '导入公开课网页链接、SRT/VTT 字幕、LiveDub 录制 JSONL 或文本讲义，即可开始双语精读、笔记、因果脉络归纳与间隔重复闪卡。',
      ),
      h(
        'div',
        { className: 'flex flex-wrap items-center gap-2 pt-1' },
        h(
          'button',
          { type: 'button', className: 'btn btn-primary', onclick: openImportModal },
          phIcon(phPlus, 14),
          h('span', {}, '导入第一门课程'),
        ),
        h(
          'button',
          { type: 'button', className: 'btn btn-soft', onclick: () => controller.setTab('live') },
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
      'header',
      { className: 'flex flex-col gap-1.5' },
      h(
        'div',
        { className: 'flex items-start justify-between gap-3' },
        isRenaming
          ? h(
              'form',
              {
                className: 'flex flex-wrap items-center gap-2 flex-1',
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
                className: 'ui-input flex-1 min-w-[180px]',
                'aria-label': '重命名课程',
                value: drafts.renameTitle,
                oninput: (e) => { drafts.renameTitle = e.target.value; },
              }),
              h('button', { type: 'submit', className: 'btn btn-primary btn-xs' }, '保存'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost btn-xs',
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
              { className: 'flex flex-col gap-1.5 min-w-0 flex-1' },
              h('h1', { className: 'm-0 font-serif text-[22px] md:text-[24px] font-semibold tracking-[-0.015em] leading-snug text-fg' }, course.title || course.id),
              h(
                'div',
                { className: 'flex flex-wrap items-center gap-2 text-xs text-fg-muted tabular' },
                h('span', {}, `${course.cueCount ?? 0} 句双语字幕`),
                totalChapters > 0
                  ? [
                      h('span', {}, `· 已掌握 ${completedCount}/${totalChapters} 节 (${pct}%)`),
                      h(
                        'div',
                        {
                          className: 'mastery-inline-track',
                          role: 'progressbar',
                          'aria-label': '章节掌握进度',
                          'aria-valuemin': '0',
                          'aria-valuemax': String(totalChapters),
                          'aria-valuenow': String(completedCount),
                        },
                        h('div', { className: 'mastery-inline-fill', style: `width:${pct}%` }),
                      ),
                    ]
                  : null,
              ),
            ),
        !isRenaming
          ? h(
              'div',
              { className: 'flex items-center gap-0.5 shrink-0' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost btn-icon opacity-55 hover:opacity-100',
                  'aria-label': '重命名课程',
                  title: '重命名课程',
                  onclick: () => {
                    drafts.renamingCourseId = course.id;
                    drafts.renameTitle = course.title || '';
                    drafts.confirmDeleteCourseId = null;
                    controller.setState((prev) => ({ ...prev }));
                  },
                },
                phIcon(phPencil, 14),
              ),
              isConfirmingDelete
                ? [
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-danger btn-xs ms-1',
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
                        className: 'btn btn-ghost btn-xs',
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
                      className: 'btn btn-ghost btn-icon opacity-55 hover:opacity-100 hover:text-err',
                      'aria-label': '删除课程',
                      title: '删除课程',
                      onclick: () => {
                        drafts.confirmDeleteCourseId = course.id;
                        controller.setState((prev) => ({ ...prev }));
                      },
                    },
                    phIcon(phTrash, 14),
                  ),
            )
          : null,
      ),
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
          { className: 'flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5', 'aria-label': '章节跳转与掌握标记' },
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
                h('span', { className: 'mono opacity-75' }, formatTimeMs(ch.startMs)),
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
                phIcon(phCheck, 13),
              ),
            );
          }),
        )
      : null;

    const searchBar = h(
      'form',
      {
        className: 'flex items-center gap-2',
        onsubmit: (e) => {
          e.preventDefault();
          const q = drafts.cueQuery.trim();
          drafts.lastSyncedQuery = q;
          void controller.loadCues(0, q);
        },
      },
      h(
        'div',
        { className: 'search-field-wrap' },
        h('span', { className: 'search-field-icon', 'aria-hidden': 'true' }, phIcon(phSearch, 14)),
        h('input', {
          type: 'search',
          id: 'cue-search-input',
          className: 'ui-input',
          placeholder: '筛选本课双语字幕 / OCR 幻灯片...',
          'aria-label': '搜索双语字幕',
          value: drafts.cueQuery,
          oninput: (e) => {
            drafts.cueQuery = e.target.value;
          },
        }),
        h('kbd', { className: 'kbd-cap search-field-kbd text-fg-subtle', 'aria-hidden': 'true' }, '/'),
      ),
      h('button', { type: 'submit', className: 'btn btn-ghost btn-xs' }, '搜索'),
      state.cuesPage.query
        ? h(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-xs',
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
      ? h('div', { className: 'py-10 px-4 text-center text-sm text-fg-muted border-t border-border' }, '当前条件下没有字幕片段。')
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
                { className: 'inline-flex items-center justify-center pt-1 cursor-pointer', 'aria-label': `选择字幕 ${formatTimeMs(cue.t0Ms)}` },
                h('input', {
                  type: 'checkbox',
                  className: 'cue-check-box cue-check',
                  checked: isSelected,
                  onchange: () => void controller.toggleCue(cue.id),
                }),
              ),
              h(
                'span',
                {
                  className: 'mono text-[11.5px] text-fg-subtle pt-1 cursor-pointer whitespace-nowrap',
                  title: cue.id ? `${formatTimeMs(cue.t0Ms)} - ${formatTimeMs(cue.t1Ms)} (${cue.id})` : `${formatTimeMs(cue.t0Ms)} - ${formatTimeMs(cue.t1Ms)}`,
                  onclick: () => void controller.toggleCue(cue.id),
                },
                formatTimeMs(cue.t0Ms),
              ),
              h(
                'div',
                {
                  className: 'min-w-0 cursor-pointer',
                  onclick: () => void controller.toggleCue(cue.id),
                },
                cue.dst ? h('div', { className: 'text-[15px] font-medium text-fg leading-[1.55] max-w-[68ch]' }, cue.dst) : null,
                cue.src ? h('div', { className: 'text-[13.5px] text-fg-muted leading-[1.5] mt-1 max-w-[68ch]' }, cue.src) : null,
                cue.ocr
                  ? h(
                      'div',
                      { className: 'cue-ocr-callout' },
                      h('span', { className: 'inline-flex items-center gap-1 mono text-[10.5px] font-semibold text-fg' }, phIcon(phFileText, 12), h('span', {}, 'OCR')),
                      h('span', {}, cue.ocr),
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
      { className: 'flex items-center justify-between gap-2 pt-1' },
      h('span', { className: 'tabular text-xs text-fg-muted' }, `显示 ${startIdx}–${endIdx} / 共 ${total} 条`),
      h(
        'div',
        { className: 'flex items-center gap-1.5' },
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-xs',
            disabled: !hasPrev,
            onclick: () => void controller.loadCues(Math.max(0, offset - limit), state.cuesPage.query),
          },
          '上一页',
        ),
        h(
          'button',
          {
            type: 'button',
            className: 'btn btn-soft btn-xs',
            disabled: !hasNext,
            onclick: () => void controller.loadCues(offset + limit, state.cuesPage.query),
          },
          '下一页',
        ),
      ),
    );

    return h('div', { className: 'flex flex-col gap-3' }, chapterStrip, searchBar, cueRows, pagination);
  }

  function renderNotesTab(state) {
    if (!state.activeCourse) return renderEmptyCourseState();
    syncNoteDraft(state);

    const selectedCues = getSelectedCues(state);
    const actionsRow = h(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-2' },
      h(
        'button',
        {
          type: 'button',
          className: 'btn btn-soft btn-xs',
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
        phIcon(phPlus, 14),
        h('span', {}, '新建笔记'),
      ),
      h(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        h('button', { type: 'button', className: 'btn btn-soft btn-xs', onclick: () => void controller.exportObsidian() }, '同步 Obsidian'),
        h(
          'button',
          { type: 'button', className: 'btn btn-primary btn-xs', onclick: () => void controller.exportAndOpenMarkdown() },
          phIcon(phDownload, 13),
          h('span', {}, '导出并打开 Markdown'),
        ),
      ),
    );

    const editor = h(
      'form',
      {
        className: 'studio-card p-4 flex flex-col gap-3',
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
        { className: 'flex flex-wrap items-center gap-2' },
        h('input', {
          type: 'text',
          id: 'note-title-input',
          className: 'ui-input flex-1 min-w-[160px]',
          placeholder: '笔记标题（可选）',
          'aria-label': '笔记标题',
          value: drafts.noteTitle,
          oninput: (e) => { drafts.noteTitle = e.target.value; },
        }),
        h('input', {
          type: 'text',
          id: 'note-time-input',
          className: 'ui-input mono w-24',
          placeholder: '00:00',
          'aria-label': '时间戳 MM:SS',
          value: drafts.noteTime,
          oninput: (e) => { drafts.noteTime = e.target.value; },
        }),
        h(
          'select',
          {
            className: 'ui-select',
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
        className: 'ui-input',
        placeholder: '标签（逗号分隔，例如 core, optimization）',
        'aria-label': '笔记标签',
        value: drafts.noteTags,
        oninput: (e) => { drafts.noteTags = e.target.value; },
      }),
      h('textarea', {
        id: 'note-body-input',
        className: 'ui-textarea min-h-24',
        placeholder: '输入 Markdown 笔记内容...',
        'aria-label': '笔记正文',
        value: drafts.noteBody,
        oninput: (e) => { drafts.noteBody = e.target.value; },
      }),
      h(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        h(
          'span',
          { className: 'text-xs text-fg-muted' },
          selectedCues.length ? `将附带 ${selectedCues.length} 条选中字幕引用` : '可在字幕页勾选片段后引用',
        ),
        h(
          'div',
          { className: 'flex items-center gap-2' },
          state.editingNoteId
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-danger btn-xs',
                  onclick: () => void controller.deleteNote(state.editingNoteId),
                },
                '删除',
              )
            : null,
          h('button', { type: 'submit', className: 'btn btn-primary btn-xs' }, state.editingNoteId ? '保存修改' : '保存笔记'),
        ),
      ),
    );

    const list = state.notes.length === 0
      ? h('div', { className: 'py-8 px-4 text-center text-sm text-fg-muted' }, '本课程暂无笔记，请在上方编辑器新建。')
      : h(
          'div',
          { className: 'flex flex-col' },
          state.notes.map((n) =>
            h(
              'article',
              { className: 'py-4 px-1 border-b border-border last:border-b-0 flex flex-col gap-2' },
              h(
                'div',
                { className: 'flex items-center justify-between gap-2' },
                h(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-soft btn-xs mono',
                      title: '跳转到对应字幕',
                      'aria-label': `跳转到 ${formatTimeMs(n.tMs || 0)} 字幕`,
                      onclick: () => void controller.jumpToCueTimestamp(n.tMs || 0),
                    },
                    formatTimeMs(n.tMs || 0),
                  ),
                  h('span', { className: 'pill-badge' }, n.kind || 'note'),
                  h('span', { className: 'font-semibold text-sm text-fg' }, n.title || '无标题笔记'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-xs',
                    onclick: () => {
                      drafts.noteLoadedId = null;
                      controller.setState((prev) => ({ ...prev, editingNoteId: n.id }));
                    },
                  },
                  '编辑',
                ),
              ),
              h('div', { className: 'whitespace-pre-wrap text-[14px] leading-relaxed text-fg max-w-[70ch]' }, n.body),
              Array.isArray(n.tags) && n.tags.length > 0
                ? h(
                    'div',
                    { className: 'flex flex-wrap gap-1.5' },
                    n.tags.map((t) => h('span', { className: 'pill-badge' }, `#${t}`)),
                  )
                : null,
            ),
          ),
        );

    return h('div', { className: 'flex flex-col gap-3' }, actionsRow, editor, list);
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
      { className: 'flex flex-wrap items-center justify-between gap-2' },
      h(
        'div',
        { className: 'flex flex-wrap items-center gap-1.5', role: 'group', 'aria-label': '因果链筛选' },
        [
          { id: 'all', label: `全部 (${links.length})` },
          { id: 'cross', label: `跨章因果 (${links.filter((l) => l.crossChapter).length})` },
          { id: 'verified', label: `已核验原句 (${links.filter((l) => l.verified !== false).length})` },
        ].map((f) =>
          h(
            'button',
            {
              type: 'button',
              className: filter === f.id ? 'btn btn-xs btn-active-filter' : 'btn btn-soft btn-xs',
              dataset: { active: filter === f.id ? 'true' : 'false' },
              onclick: () => controller.setState((prev) => ({ ...prev, causalFilter: f.id })),
            },
            f.label,
          ),
        ),
        h('span', { className: 'tabular text-xs text-fg-subtle ms-1' }, `${summary.verifiedCount ?? 0}/${links.length} 已核验`),
      ),
      h(
        'div',
        { className: 'flex flex-wrap items-center gap-1.5' },
        h(
          'button',
          {
            type: 'button',
            id: 'scan-causal-candidates-btn',
            className: 'btn btn-soft btn-xs',
            onclick: () => void controller.scanCausalCandidates(),
          },
          phIcon(phScan, 13),
          h('span', {}, '扫描规则候选'),
        ),
        h(
          'button',
          {
            type: 'button',
            id: 'export-causal-mermaid-btn',
            className: 'btn btn-soft btn-xs',
            onclick: () => void controller.exportCausalMermaid(),
          },
          phIcon(phDownload, 13),
          h('span', {}, '导出 Mermaid (.md)'),
        ),
        h(
          'button',
          {
            type: 'button',
            id: 'ask-agent-causal-btn',
            className: 'btn btn-primary btn-xs',
            onclick: () => void controller.sendCausalExtractPrompt(),
          },
          phIcon(phSparkles, 13),
          h('span', {}, '让 Agent 提炼因果链'),
        ),
      ),
    );

    const linkCards = filtered.length > 0
      ? h(
          'div',
          { className: 'flex flex-col gap-3.5' },
          filtered.map((link) =>
            h(
              'article',
              { className: 'causal-card', dataset: { relation: link.relation || 'motivates' } },
              h(
                'div',
                { className: 'flex flex-wrap items-center justify-between gap-2' },
                h(
                  'div',
                  { className: 'flex flex-wrap items-center gap-2.5' },
                  h(
                    'span',
                    { className: 'causal-rel-label' },
                    h('span', { className: 'w-1.5 h-1.5 rounded-full', style: 'background:var(--rel-color)', 'aria-hidden': 'true' }),
                    h('span', {}, link.relationLabel || link.relation),
                  ),
                  h(
                    'span',
                    {
                      className: 'inline-flex items-center gap-1 text-[11.5px]',
                      style: `color:${link.verified !== false ? 'var(--ok)' : 'var(--warn)'}`,
                    },
                    link.verified !== false ? [phIcon(phCheck, 12), h('span', {}, '原句已核验')] : '待核验',
                  ),
                  link.crossChapter
                    ? h('span', { className: 'pill-badge' }, '跨章节')
                    : null,
                  link.evidence ? h('span', { className: 'mono text-[11px] text-fg-subtle' }, link.evidence) : null,
                ),
                h(
                  'div',
                  { className: 'flex items-center gap-1' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-ghost btn-xs',
                      title: '将该因果链转为 Leitner 理解问答闪卡',
                      onclick: () => void controller.causalToFlashcard(link.id),
                    },
                    phIcon(phCards, 13),
                    h('span', {}, '转深度闪卡'),
                  ),
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-ghost btn-icon opacity-55 hover:opacity-100 hover:text-err',
                      'aria-label': '删除因果链',
                      title: '删除因果链',
                      onclick: () => void controller.deleteCausalLink(link.id),
                    },
                    phIcon(phTrash, 13),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'causal-flow' },
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'causal-node-tile',
                    title: '跳转到前因字幕',
                    onclick: () => void controller.jumpToCueTimestamp(link.cause?.tMs ?? 0),
                  },
                  h(
                    'div',
                    { className: 'flex items-center justify-between gap-2 w-full' },
                    h('span', { className: 'text-[11px] font-medium text-fg-subtle' }, '前因'),
                    h('span', { className: 'mono text-[11px] text-fg-subtle' }, formatTimeMs(link.cause?.tMs ?? 0)),
                  ),
                  h('strong', { className: 'text-[14px] font-semibold text-fg leading-snug' }, link.cause?.label || ''),
                  h('span', { className: 'text-[12.5px] text-fg-muted leading-relaxed pl-2.5 border-l-2 border-border-strong' }, link.cause?.quote || ''),
                ),
                h(
                  'div',
                  { className: 'causal-bridge', 'aria-hidden': 'true' },
                  causalBeamLine(),
                  h('span', { className: 'causal-bridge-arrow' }, phIcon(phArrowRight, 13)),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'causal-node-tile',
                    title: '跳转到后果字幕',
                    onclick: () => void controller.jumpToCueTimestamp(link.effect?.tMs ?? 0),
                  },
                  h(
                    'div',
                    { className: 'flex items-center justify-between gap-2 w-full' },
                    h('span', { className: 'text-[11px] font-medium text-fg-subtle' }, '后果'),
                    h('span', { className: 'mono text-[11px] text-fg-subtle' }, formatTimeMs(link.effect?.tMs ?? 0)),
                  ),
                  h('strong', { className: 'text-[14px] font-semibold text-fg leading-snug' }, link.effect?.label || ''),
                  h('span', { className: 'text-[12.5px] text-fg-muted leading-relaxed pl-2.5 border-l-2 border-border-strong' }, link.effect?.quote || ''),
                ),
              ),
              link.explanation
                ? h('div', { className: 'causal-footnote' }, link.explanation)
                : null,
            ),
          ),
        )
      : h(
          'div',
          { className: 'py-10 px-4 text-center text-sm text-fg-muted border-t border-border' },
          '当前暂无符合筛选条件的课程因果链。点击「扫描规则候选」可离线提取显式因果锚点，或点击「让 Agent 提炼因果链」深度归纳并校验原句。',
        );

    const candidateSection = candidates.length > 0
      ? h(
          'div',
          { className: 'studio-card p-5 flex flex-col gap-3' },
          h('strong', { className: 'text-sm font-semibold text-fg' }, `规则候选锚点（${candidates.length} 条 · 点击采纳并核验原句入库）`),
          h(
            'div',
            { className: 'flex flex-col gap-2' },
            candidates.map((cand) =>
              h(
                'div',
                {
                  className: 'causal-cand-row flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-muted/65',
                  dataset: { relation: cand.relation || 'motivates' },
                },
                h(
                  'div',
                  { className: 'min-w-0 flex-1' },
                  h(
                    'div',
                    { className: 'flex flex-wrap items-center gap-2' },
                    h(
                      'span',
                      { className: 'causal-rel-label' },
                      h('span', { className: 'w-1.5 h-1.5 rounded-full', style: 'background:var(--rel-color)', 'aria-hidden': 'true' }),
                      h('span', {}, cand.relationLabel || cand.relation),
                    ),
                    cand.crossChapter ? h('span', { className: 'pill-badge' }, '跨章节') : null,
                    cand.evidence ? h('span', { className: 'mono text-[11px] text-fg-subtle' }, cand.evidence) : null,
                  ),
                  h(
                    'div',
                    { className: 'text-[13px] font-medium mt-1.5 flex flex-wrap items-center gap-1.5 text-fg' },
                    h('span', { className: 'mono text-xs text-fg-subtle' }, formatTimeMs(cand.cause?.tMs ?? 0)),
                    h('span', {}, cand.cause?.label || ''),
                    phIcon(phArrowRight, 12),
                    h('span', { className: 'mono text-xs text-fg-subtle' }, formatTimeMs(cand.effect?.tMs ?? 0)),
                    h('span', {}, cand.effect?.label || ''),
                  ),
                  cand.explanation ? h('div', { className: 'text-xs text-fg-muted mt-1' }, cand.explanation) : null,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-primary btn-xs',
                    onclick: () => void controller.acceptCausalCandidate(cand),
                  },
                  phIcon(phCheck, 13),
                  h('span', {}, '采纳入库'),
                ),
              ),
            ),
          ),
        )
      : null;

    return h('div', { className: 'flex flex-col gap-3.5' }, toolbar, linkCards, candidateSection);
  }

  function renderCardsTab(state) {
    if (!state.activeCourse) return renderEmptyCourseState();

    const cards = state.flashcards || [];
    const dueCards = getDueFlashcards(state);
    const activeCard = dueCards[0] || null;
    const isFlipped = activeCard && state.flippedCardId === activeCard.id;

    const summaryBar = h(
      'div',
      { className: 'flex flex-wrap items-center justify-between gap-2 tabular' },
      h(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        h('span', { className: 'text-xs text-fg-muted' }, `Leitner 间隔复习 · 待复习 ${dueCards.length} / 共 ${cards.length} 张`),
        h(
          'div',
          { className: 'inline-flex items-center gap-1' },
          [1, 2, 3, 4, 5].map((b) => {
            const count = state.flashcardsSummary?.boxCounts?.[b] ?? 0;
            return h(
              'span',
              {
                className: 'pill-badge mono',
                style: count > 0
                  ? 'background:var(--accent-soft);color:var(--accent);font-weight:600'
                  : undefined,
              },
              `B${b}:${count}`,
            );
          }),
        ),
      ),
      h(
        'div',
        { className: 'flex items-center gap-1.5' },
        h(
          'button',
          {
            type: 'button',
            id: 'toggle-card-create-btn',
            className: 'btn btn-ghost btn-xs',
            onclick: () => {
              drafts.showCardCreateForm = !drafts.showCardCreateForm;
              controller.setState((prev) => ({ ...prev }));
            },
          },
          phIcon(phPlus, 13),
          h('span', {}, drafts.showCardCreateForm ? '收起表单' : '新建闪卡'),
        ),
        h(
          'button',
          {
            type: 'button',
            id: 'export-anki-tsv-btn',
            className: 'btn btn-soft btn-xs',
            onclick: () => void controller.exportAnkiTsv(),
          },
          phIcon(phDownload, 13),
          h('span', {}, '导出 Anki (TSV)'),
        ),
      ),
    );

    const reviewStage = activeCard
      ? h(
          'div',
          { className: 'flashcard-deck-wrap' },
          h(
            'div',
            { className: 'flashcard-face' },
            h(
              'div',
              { className: 'flex items-center justify-between gap-2' },
              h('span', { className: 'pill-badge mono', style: 'color:var(--accent);background:var(--accent-soft);font-weight:600' }, `Box ${activeCard.box || 1}`),
              activeCard.tMs !== undefined
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'btn btn-ghost btn-xs mono',
                      title: '跳转到对应字幕',
                      onclick: () => void controller.jumpToCueTimestamp(activeCard.tMs || 0),
                    },
                    formatTimeMs(activeCard.tMs),
                  )
                : null,
            ),
            h('div', { className: 'text-[12px] text-fg-subtle' }, '主动回忆'),
            h('div', { className: 'font-serif text-[20px] md:text-[21px] font-semibold text-fg leading-[1.45]' }, activeCard.front),
            isFlipped
              ? h(
                  'div',
                  { className: 'flashcard-answer' },
                  h('div', { className: 'text-[12px] text-fg-subtle' }, '解析与原句证据'),
                  h('div', { className: 'flashcard-answer-body' }, activeCard.back),
                )
              : null,
            h(
              'div',
              { className: 'flex flex-wrap items-center gap-2 pt-1' },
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
                    h('kbd', { className: 'kbd-cap' }, 'Space'),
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
                      h('kbd', { className: 'kbd-cap' }, '1'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-soft',
                        onclick: () => void controller.reviewCard(activeCard.id, 'good'),
                      },
                      h('span', {}, '记住 Good'),
                      h('kbd', { className: 'kbd-cap' }, '2'),
                    ),
                    h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-primary',
                        onclick: () => void controller.reviewCard(activeCard.id, 'easy'),
                      },
                      h('span', {}, '简单 Easy'),
                      h('kbd', { className: 'kbd-cap' }, '3'),
                    ),
                  ],
            ),
          ),
        )
      : h(
          'div',
          { className: 'studio-card flex flex-col items-center py-9 px-4 text-center gap-3' },
          renderDeckCompleteIllustration(),
          h('p', { className: 'm-0 text-sm text-fg-muted' }, cards.length ? '当前课程到期闪卡已全部复习完成！' : '暂无闪卡，可在下方快速创建。'),
        );

    const showCreateForm = drafts.showCardCreateForm || cards.length === 0;
    const createForm = showCreateForm
      ? h(
          'form',
          {
            className: 'studio-card p-5 flex flex-col gap-3 mt-1',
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
                  drafts.showCardCreateForm = false;
                  controller.setState((prev) => ({ ...prev }));
                }
              });
            },
          },
          h('strong', { className: 'text-sm font-semibold text-fg' }, '新建 Leitner 闪卡'),
          h('input', {
            type: 'text',
            id: 'card-front-input',
            className: 'ui-input',
            placeholder: '正面（问题 / 概念）',
            'aria-label': '闪卡正面',
            value: drafts.cardFront,
            oninput: (e) => { drafts.cardFront = e.target.value; },
          }),
          h('textarea', {
            id: 'card-back-input',
            className: 'ui-textarea min-h-[68px]',
            placeholder: '背面（解答 / 类比 / 公式）',
            'aria-label': '闪卡背面',
            value: drafts.cardBack,
            oninput: (e) => { drafts.cardBack = e.target.value; },
          }),
          h(
            'div',
            { className: 'flex justify-end gap-2' },
            cards.length > 0
              ? h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-xs',
                    onclick: () => {
                      drafts.showCardCreateForm = false;
                      controller.setState((prev) => ({ ...prev }));
                    },
                  },
                  '取消',
                )
              : null,
            h('button', { type: 'submit', className: 'btn btn-primary btn-xs' }, '添加闪卡'),
          ),
        )
      : null;

    const list = cards.length > 0
      ? h(
          'div',
          { className: 'flex flex-col mt-2' },
          h('div', { className: 'text-xs font-medium text-fg-subtle pb-2 border-b border-border' }, `全部闪卡 (${cards.length})`),
          cards.map((c) =>
            h(
              'div',
              { className: 'flex items-start justify-between gap-3 py-3 px-1 border-b border-border last:border-b-0' },
              h(
                'div',
                { className: 'min-w-0' },
                h('div', { className: 'text-sm font-medium text-fg' }, c.front),
                h('div', { className: 'mono text-xs text-fg-subtle mt-0.5' }, `Box ${c.box || 1} · ${c.lastResult || 'new'}`),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost btn-icon opacity-55 hover:opacity-100 hover:text-err',
                  'aria-label': `删除闪卡 ${c.front}`,
                  title: '删除闪卡',
                  onclick: () => void controller.deleteCard(c.id),
                },
                phIcon(phTrash, 13),
              ),
            ),
          ),
        )
      : null;

    return h('div', { className: 'flex flex-col gap-4' }, summaryBar, reviewStage, createForm, list);
  }

  function renderGlossaryTab(state) {
    const courseTerms = state.activeCourseId ? (state.glossary.byCourse[state.activeCourseId] || []) : [];
    const globalTerms = state.glossary.global || [];

    const addForm = h(
      'form',
      {
        className: 'studio-card p-4 flex flex-col gap-3',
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
      h('strong', { className: 'text-sm font-semibold text-fg' }, '添加 / 更新双语术语'),
      h(
        'div',
        { className: 'flex flex-wrap items-center gap-2' },
        h('input', {
          type: 'text',
          id: 'term-src-input',
          className: 'ui-input flex-1 min-w-[150px]',
          placeholder: '原文术语（如 gradient descent）',
          'aria-label': '原文术语',
          value: drafts.termSrc,
          oninput: (e) => { drafts.termSrc = e.target.value; },
        }),
        h('input', {
          type: 'text',
          id: 'term-dst-input',
          className: 'ui-input flex-1 min-w-[150px]',
          placeholder: '译名（如 梯度下降）',
          'aria-label': '译名',
          value: drafts.termDst,
          oninput: (e) => { drafts.termDst = e.target.value; },
        }),
        h(
          'select',
          {
            className: 'ui-select',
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
        { className: 'flex flex-wrap items-center gap-2' },
        h('input', {
          type: 'text',
          id: 'term-note-input',
          className: 'ui-input flex-1 min-w-[160px]',
          placeholder: '补充说明（可选）',
          'aria-label': '术语说明',
          value: drafts.termNote,
          oninput: (e) => { drafts.termNote = e.target.value; },
        }),
        h('button', { type: 'submit', className: 'btn btn-primary btn-xs' }, '保存术语'),
      ),
    );

    const renderTermGroup = (title, list, scope) => h(
      'div',
      { className: 'flex flex-col gap-1.5' },
      h('h3', { className: 'm-0 text-xs font-medium text-fg-subtle pb-1.5 border-b border-border' }, `${title} (${list.length})`),
      list.length === 0
        ? h('p', { className: 'text-xs text-fg-muted m-0 py-2' }, '暂无术语条目。')
        : h(
            'div',
            { className: 'flex flex-col' },
            list.map((t) =>
              h(
                'div',
                { className: 'flex items-start justify-between gap-3 py-3 px-1 border-b border-border last:border-b-0' },
                h(
                  'div',
                  {},
                  h('div', { className: 'text-sm text-fg' }, h('strong', {}, t.src), ' → ', h('span', { style: 'color:var(--accent)', className: 'font-semibold' }, t.dst)),
                  t.note ? h('div', { className: 'text-xs text-fg-muted mt-0.5' }, t.note) : null,
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-ghost btn-xs',
                    'aria-label': `删除术语 ${t.src}`,
                    onclick: () => void controller.removeGlossary([t.src], scope),
                  },
                  '移除',
                ),
              ),
            ),
          ),
    );

    return h(
      'div',
      { className: 'flex flex-col gap-4' },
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
      { className: 'studio-card p-4 flex flex-col gap-3' },
      h(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        h(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          h(
            'span',
            { className: 'pill-badge status-pill', dataset: { tone: online ? 'ok' : 'warn' } },
            h('span', { className: 'status-dot', 'aria-hidden': 'true' }),
            h('span', {}, online ? `实时引擎在线 · ${state.live.activeSessions} 个会话` : '实时引擎离线'),
          ),
          h('span', { className: 'mono text-xs text-fg-subtle' }, state.settings.engineUrl),
          h('span', { className: 'pill-badge tabular' }, `${paired.length} 对双语 · ${events.length} 原始事件`),
        ),
        h(
          'div',
          { className: 'flex items-center gap-2' },
          h(
            'label',
            { className: 'inline-flex items-center gap-1.5 cursor-pointer text-xs text-fg-muted' },
            h('input', {
              type: 'checkbox',
              className: 'cue-check-box',
              checked: state.livePolling,
              onchange: (e) => controller.setLivePolling(e.target.checked),
            }),
            h('span', {}, '自动轮询 (2.5s)'),
          ),
          h('button', { type: 'button', className: 'btn btn-soft btn-xs', onclick: () => void controller.pollLive() }, '立即刷新'),
        ),
      ),
      h(
        'div',
        { className: 'flex flex-wrap items-center justify-between gap-2' },
        h(
          'div',
          { className: 'flex flex-wrap items-center gap-2 flex-1' },
          h('input', {
            type: 'text',
            id: 'live-course-title-input',
            className: 'ui-input flex-1 min-w-[180px]',
            placeholder: '保存为课程名称（可选，默认按时间命名）',
            'aria-label': '保存直播课程名称',
            value: drafts.liveCourseTitle,
            oninput: (e) => { drafts.liveCourseTitle = e.target.value; },
          }),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-primary btn-xs',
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
          { className: 'flex flex-wrap items-center gap-2' },
          canMessage
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-soft btn-xs',
                  onclick: () => void controller.sendLiveSummaryPrompt(),
                },
                '问 Agent 刚才讲了什么',
              )
            : h('span', { className: 'text-xs text-fg-muted' }, '请在对话侧边栏打开以向 Agent 提问'),
          events.length > 0
            ? h(
                'button',
                {
                  type: 'button',
                  className: 'btn btn-ghost btn-xs',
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
            { className: 'm-0 text-xs text-fg-muted' },
            '本地实时引擎未运行（可在仓库目录运行 `npm start` 启动 127.0.0.1:8787）；离线课程学习、笔记与闪卡不受影响。',
          )
        : null,
    );

    const pairedFeed = paired.length === 0
      ? h(
          'div',
          { className: 'studio-card flex flex-col items-center py-9 px-4 text-center gap-3' },
          renderLiveIdleIllustration(),
          h('p', { className: 'm-0 text-sm text-fg-muted' }, '暂无实时双语同传字幕片段。'),
        )
      : h(
          'div',
          { className: 'flex flex-col' },
          paired.slice().reverse().map((item) =>
            h(
              'article',
              { className: 'py-3.5 px-1 border-b border-border last:border-b-0 flex flex-col gap-1' },
              h(
                'div',
                { className: 'flex items-center gap-2 mono text-xs text-fg-subtle' },
                h('span', {}, `${formatTimeMs(item.t0Ms)} - ${formatTimeMs(item.t1Ms)}`),
                h('span', { className: 'pill-badge' }, item.dst ? '已译' : '翻译中...'),
              ),
              item.dst ? h('div', { className: 'text-[15px] font-medium text-fg leading-snug' }, item.dst) : null,
              item.src ? h('div', { className: 'text-[13.5px] text-fg-muted leading-snug' }, item.src) : null,
              item.ocr
                ? h(
                    'div',
                    { className: 'cue-ocr-callout' },
                    h('span', { className: 'inline-flex items-center gap-1 mono text-[10.5px] font-semibold text-fg' }, phIcon(phFileText, 12), h('span', {}, 'OCR')),
                    h('span', {}, item.ocr),
                  )
                : null,
            ),
          ),
        );

    const rawFeed = drafts.liveShowRaw && events.length > 0
      ? h(
          'div',
          { className: 'studio-card overflow-hidden' },
          h('div', { className: 'px-4 py-2 text-xs font-semibold text-fg-muted border-b border-border' }, '原始事件流'),
          events.slice().reverse().map((ev) =>
            h(
              'div',
              { className: 'px-4 py-2.5 border-b border-border last:border-b-0' },
              h('div', { className: 'mono text-[11px] text-fg-subtle' }, `#${ev.seq} · ${ev.type} · ${ev.sessionId || ''}`),
              h('div', { className: 'text-sm text-fg mt-0.5' }, ev.payload?.text || ev.text || JSON.stringify(ev.payload || {})),
            ),
          ),
        )
      : null;

    return h('div', { className: 'flex flex-col gap-3' }, headerCard, pairedFeed, rawFeed);
  }

  function renderActionDock(state) {
    if (!state.activeCourse || state.tab !== 'cues') return null;
    const { canMessage, canUpdateContext, isGlobalSurface } = state.capabilities;
    const selectedCount = state.selectedCueIds.length;

    const dockInner = isGlobalSurface
      ? h(
          'div',
          { className: 'action-dock' },
          h('span', { className: 'text-xs text-fg-muted' }, '请在对话侧边栏打开以发送到对话'),
        )
      : h(
          'div',
          { className: 'action-dock' },
          canUpdateContext
            ? h(
                'div',
                { className: 'flex items-center gap-2' },
                h(
                  'span',
                  {
                    className: 'pill-badge tabular',
                    style: selectedCount > 0
                      ? 'background:var(--accent-soft);color:var(--accent);font-weight:600'
                      : undefined,
                  },
                  `已选 ${selectedCount} 条字幕`,
                ),
                selectedCount > 0
                  ? h(
                      'button',
                      {
                        type: 'button',
                        className: 'btn btn-ghost btn-xs',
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
                { className: 'flex flex-wrap items-center gap-1.5' },
                Object.values(STUDY_PRESETS).map((preset) =>
                  h(
                    'button',
                    {
                      type: 'button',
                      className: preset.id === 'feynman' ? 'btn btn-primary btn-xs' : 'btn btn-soft btn-xs',
                      onclick: () => void controller.sendStudyPrompt(preset.id),
                    },
                    preset.label,
                  ),
                ),
              )
            : null,
        );

    return h('div', { className: 'action-dock-wrap' }, dockInner);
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
          { className: 'flex items-center justify-between gap-2' },
          h('h2', { id: 'import-modal-title', className: 'm-0 text-base font-semibold text-fg' }, '导入课程'),
          h('button', { type: 'button', className: 'btn btn-ghost btn-icon', 'aria-label': '关闭', onclick: close }, phIcon(phClose, 15)),
        ),
        h(
          'label',
          { className: 'flex flex-col gap-1' },
          h('span', { className: 'text-xs font-medium text-fg-muted' }, '来源（http(s) 链接 / 本地文件路径 / 课程代号）'),
          h('input', {
            type: 'text',
            id: 'import-source-input',
            className: 'ui-input',
            placeholder: 'https://... 或 /path/to/lec01.vtt 或 cs229-lec01',
            value: drafts.importSource,
            oninput: (e) => { drafts.importSource = e.target.value; },
          }),
        ),
        h(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          h(
            'label',
            { className: 'flex flex-col gap-1 flex-1 min-w-[160px]' },
            h('span', { className: 'text-xs font-medium text-fg-muted' }, '课程标题（可选）'),
            h('input', {
              type: 'text',
              id: 'import-title-input',
              className: 'ui-input',
              placeholder: '自动识别或手动命名',
              value: drafts.importTitle,
              oninput: (e) => { drafts.importTitle = e.target.value; },
            }),
          ),
          h(
            'label',
            { className: 'flex flex-col gap-1' },
            h('span', { className: 'text-xs font-medium text-fg-muted' }, '格式'),
            h(
              'select',
              {
                className: 'ui-select',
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
          { className: 'flex flex-col gap-1' },
          h('span', { className: 'text-xs font-medium text-fg-muted' }, '粘贴字幕 / 讲义内容（URL 或本地文件时留空）'),
          h('textarea', {
            id: 'import-content-input',
            className: 'ui-textarea min-h-24',
            placeholder: '粘贴 SRT / VTT / JSONL / 纯文本...',
            value: drafts.importContent,
            oninput: (e) => { drafts.importContent = e.target.value; },
          }),
        ),
        h(
          'div',
          { className: 'flex justify-end gap-2 pt-1' },
          h('button', { type: 'button', className: 'btn btn-soft btn-xs', onclick: close }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary btn-xs' }, '导入课程'),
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
          { className: 'flex items-center justify-between gap-2' },
          h('h2', { id: 'settings-modal-title', className: 'm-0 text-base font-semibold text-fg' }, 'LiveDub 设置'),
          h('button', { type: 'button', className: 'btn btn-ghost btn-icon', 'aria-label': '关闭', onclick: close }, phIcon(phClose, 15)),
        ),
        h(
          'div',
          { className: 'flex flex-wrap items-center gap-2' },
          h(
            'label',
            { className: 'flex flex-col gap-1 flex-1 min-w-[140px]' },
            h('span', { className: 'text-xs font-medium text-fg-muted' }, '主题'),
            h(
              'select',
              { className: 'ui-select', onchange: (e) => { theme = e.target.value; } },
              [
                h('option', { value: 'auto', selected: theme === 'auto' }, '跟随宿主 (auto)'),
                h('option', { value: 'dark', selected: theme === 'dark' }, '深色 (dark)'),
                h('option', { value: 'light', selected: theme === 'light' }, '浅色 (light)'),
              ],
            ),
          ),
          h(
            'label',
            { className: 'flex flex-col gap-1 w-[88px]' },
            h('span', { className: 'text-xs font-medium text-fg-muted' }, '源语言'),
            h('input', { type: 'text', className: 'ui-input', value: langFrom, oninput: (e) => { langFrom = e.target.value; } }),
          ),
          h(
            'label',
            { className: 'flex flex-col gap-1 w-[88px]' },
            h('span', { className: 'text-xs font-medium text-fg-muted' }, '目标语言'),
            h('input', { type: 'text', className: 'ui-input', value: langTo, oninput: (e) => { langTo = e.target.value; } }),
          ),
        ),
        h(
          'label',
          { className: 'flex flex-col gap-1' },
          h('span', { className: 'text-xs font-medium text-fg-muted' }, '实时引擎地址（仅限本机回环）'),
          h('input', { type: 'text', className: 'ui-input mono', value: engineUrl, oninput: (e) => { engineUrl = e.target.value; } }),
        ),
        h(
          'label',
          { className: 'inline-flex items-center gap-2 cursor-pointer text-sm text-fg' },
          h('input', { type: 'checkbox', className: 'cue-check-box', checked: obsidianEnabled, onchange: (e) => { obsidianEnabled = e.target.checked; } }),
          h('span', {}, '启用 Obsidian Vault 同步'),
        ),
        h(
          'label',
          { className: 'flex flex-col gap-1' },
          h('span', { className: 'text-xs font-medium text-fg-muted' }, 'Obsidian 目录路径'),
          h('input', { type: 'text', className: 'ui-input mono', placeholder: '~/Documents/Obsidian/LiveDub', value: obsidianDir, oninput: (e) => { obsidianDir = e.target.value; } }),
        ),
        h(
          'label',
          { className: 'inline-flex items-center gap-2 cursor-pointer text-sm text-fg' },
          h('input', { type: 'checkbox', className: 'cue-check-box', checked: obsidianAuto, onchange: (e) => { obsidianAuto = e.target.checked; } }),
          h('span', {}, '保存笔记时自动同步 Obsidian'),
        ),
        h(
          'div',
          { className: 'flex justify-end gap-2 pt-1' },
          h('button', { type: 'button', className: 'btn btn-soft btn-xs', onclick: close }, '取消'),
          h('button', { type: 'submit', className: 'btn btn-primary btn-xs' }, '保存设置'),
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
    const typeDotColor = {
      cue: 'var(--rel-derives)',
      note: 'var(--rel-prerequisite)',
      causal: 'var(--accent)',
      card: 'var(--ok)',
      glossary: 'var(--rel-visual)',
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
        h('h2', { id: 'search-modal-title', className: 'sr-only' }, '跨库搜索 (⌘/Ctrl+Shift+F)'),
        h(
          'form',
          {
            className: 'flex items-center gap-2.5 px-4 py-2.5 border-b border-border',
            onsubmit: (e) => {
              e.preventDefault();
              void controller.searchLibrary(drafts.libraryQuery, search.scope || 'all');
            },
          },
          phIcon(phSearch, 16),
          h('input', {
            type: 'search',
            id: 'library-search-input',
            className: 'flex-1 min-w-0 bg-transparent border-0 text-[14px] text-fg outline-none py-1.5 placeholder:text-fg-subtle',
            placeholder: '跨库搜索全部课程字幕、笔记、因果链、闪卡与术语...',
            'aria-label': '跨库搜索关键词',
            value: drafts.libraryQuery,
            oninput: (e) => { drafts.libraryQuery = e.target.value; },
          }),
          h('button', { type: 'submit', className: 'btn btn-primary btn-xs', disabled: Boolean(search.loading) }, search.loading ? '搜索中...' : '搜索'),
          h('button', { type: 'button', className: 'btn btn-ghost btn-icon', 'aria-label': '关闭', onclick: close }, phIcon(phClose, 15)),
        ),
        h(
          'div',
          { className: 'flex flex-wrap items-center justify-between gap-2 px-4 py-2 border-b border-border bg-muted/40' },
          h(
            'div',
            { className: 'flex flex-wrap items-center gap-1.5', role: 'group', 'aria-label': '搜索范围' },
            scopes.map((sc) =>
              h(
                'button',
                {
                  type: 'button',
                  className: (search.scope || 'all') === sc.id ? 'btn btn-xs btn-active-filter' : 'btn btn-soft btn-xs',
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
          search.query
            ? h(
                'span',
                { className: 'text-xs text-fg-subtle tabular' },
                search.loading ? '检索中...' : `共 ${search.totalHits} 条`,
              )
            : null,
        ),
        search.error
          ? h('div', { className: 'px-4 py-2 text-xs text-err border-b border-border' }, search.error)
          : null,
        !search.query
          ? h(
              'div',
              { className: 'px-4 py-5 text-center text-xs text-fg-muted' },
              '输入关键词后按回车搜索；点击结果可直接切换课程并定位到对应位置。',
            )
          : null,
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
                    { className: 'flex flex-wrap items-center gap-2 text-xs text-fg-muted' },
                    h(
                      'span',
                      { className: 'inline-flex items-center gap-1.5 text-[11.5px] font-medium text-fg-muted' },
                      h('span', { className: 'w-1.5 h-1.5 rounded-full', style: `background:${typeDotColor[hit.type] || 'var(--fg-subtle)'}`, 'aria-hidden': 'true' }),
                      h('span', {}, typeLabel[hit.type] || hit.type),
                    ),
                    h('span', { className: 'font-semibold text-fg' }, hit.courseTitle || hit.courseId || '全局术语表'),
                    typeof hit.tMs === 'number' ? h('span', { className: 'mono text-fg-subtle' }, formatTimeMs(hit.tMs)) : null,
                    hit.matchField ? h('span', { className: 'mono text-fg-subtle opacity-75' }, hit.matchField) : null,
                  ),
                  hit.title ? h('div', { className: 'font-semibold text-[13px] text-fg' }, hit.title) : null,
                  h('div', { className: 'search-hit-snippet' }, hit.snippet || ''),
                ),
              ),
            )
          : (search.query && !search.loading
              ? h('div', { className: 'py-7 px-4 text-center text-sm text-fg-muted' }, '没有找到匹配内容，请尝试更换关键词或范围。')
              : null),
        h(
          'div',
          { className: 'flex items-center justify-between px-4 py-2 border-t border-border bg-muted/40 text-[11px] text-fg-subtle' },
          h('span', {}, '点击条目立即定位并切换上下文'),
          h('span', { className: 'inline-flex items-center gap-1.5' }, h('kbd', { className: 'kbd-cap' }, '↵'), '跳转', h('kbd', { className: 'kbd-cap ms-1' }, 'Esc'), '关闭'),
        ),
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
            h('div', { className: 'font-semibold text-fg' }, t.title),
            t.detail ? h('div', { className: 'text-xs text-fg-muted mt-0.5 break-words' }, t.detail) : null,
          ),
          h(
            'button',
            {
              type: 'button',
              className: 'btn btn-ghost btn-icon',
              'aria-label': '关闭提示',
              onclick: () => controller.dismissToast(t.id),
            },
            phIcon(phClose, 13),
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
      renderMobileTopbar(state),
      h(
        'div',
        { className: 'workspace-grid' },
        renderLibraryRail(state),
        h(
          'main',
          { className: 'study-stage' },
          h(
            'div',
            { className: 'stage-inner' },
            renderCourseHeader(state),
            renderTablist(state),
            h(
              'section',
              {
                className: 'flex flex-col gap-3.5',
                role: 'tabpanel',
                id: `panel-${state.tab}`,
                'aria-labelledby': `tab-${state.tab}`,
              },
              state.loading
                ? h('div', { className: 'studio-card px-3.5 py-2.5 text-xs text-fg-muted' }, '正在同步 LiveDub 工作区...')
                : null,
              state.error
                ? h('div', { className: 'studio-card px-3.5 py-2.5 text-xs text-err' }, state.error)
                : null,
              tabContent,
            ),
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
