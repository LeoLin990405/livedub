import {
  createInitialState,
  deriveCapabilities,
  applyBootstrap,
  applyToolResult,
  selectCourse as selectCourseState,
  setTab as setTabState,
  setCuesData,
  toggleCueSelection,
  clearCueSelection,
  getSelectedCues,
  upsertNoteInState,
  removeNoteInState,
  setFlashcardsInState,
  upsertCardInState,
  removeCardInState,
  setCausalLinksInState,
  setCausalCandidatesInState,
  upsertCausalLinkInState,
  removeCausalLinkInState,
  setGlossaryInState,
  mergeLiveEvents,
  pairLiveEvents,
  setCourseProgressInState,
  renameCourseInState,
  addToast,
  dismissToast,
} from './state.mjs';
import {
  findMatchedGlossary,
  buildModelContextItems,
  buildStudyPrompt,
  buildLiveSummaryPrompt,
  buildCausalExtractPrompt,
} from './prompts.mjs';

const DEFAULT_TOGGLE_AUX_PANE_SCHEMA = {
  parse(value) {
    return value && typeof value === 'object' ? value : {};
  },
};

function extractStructured(res) {
  if (!res || typeof res !== 'object') return null;
  if (res.structuredContent && typeof res.structuredContent === 'object') {
    return res.structuredContent;
  }
  const text = res.content?.[0]?.text;
  if (typeof text === 'string' && text.trim().startsWith('{')) {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }
  return null;
}

function getToolErrorMessage(res, sc, fallback) {
  if (sc?.error?.message) return sc.error.message;
  const text = res?.content?.[0]?.text;
  if (typeof text === 'string' && text.trim()) return text.trim();
  return fallback;
}

export function createController({
  app,
  applyDocumentTheme = () => {},
  applyHostStyleVariables = () => {},
  onStateChange = () => {},
  toggleAuxPaneResultSchema = DEFAULT_TOGGLE_AUX_PANE_SCHEMA,
} = {}) {
  let state = createInitialState();
  let pollTimer = null;
  let lastAppliedTheme = null;

  function setState(updater) {
    state = typeof updater === 'function' ? updater(state) : updater;
    onStateChange(state);
    return state;
  }

  function notify(toast) {
    setState((prev) => addToast(prev, toast));
  }

  function applyThemeFromState(ctxTheme) {
    const hostTheme = ctxTheme === 'dark' || ctxTheme === 'light' ? ctxTheme : state.hostTheme;
    const pref = state.settings?.theme || 'auto';
    const effective = pref === 'dark' || pref === 'light' ? pref : hostTheme;
    if ((effective === 'dark' || effective === 'light') && effective !== lastAppliedTheme) {
      lastAppliedTheme = effective;
      applyDocumentTheme(effective);
    }
  }

  function handleHostContext(ctx) {
    if (!ctx || typeof ctx !== 'object') return;
    if (ctx.theme === 'dark' || ctx.theme === 'light') {
      setState((prev) => ({ ...prev, hostTheme: ctx.theme }));
      applyThemeFromState(ctx.theme);
    }
    if (ctx.styles?.variables) {
      applyHostStyleVariables(ctx.styles.variables);
    }
  }

  async function callTool(name, args = {}) {
    const res = await app.callServerTool({ name, arguments: args });
    const sc = extractStructured(res);
    if (res?.isError || sc?.ok === false) {
      const message = getToolErrorMessage(res, sc, `${name} 调用失败`);
      throw Object.assign(new Error(message), {
        code: sc?.error?.code || 'TOOL_ERROR',
        hint: sc?.error?.hint,
        structuredContent: sc,
      });
    }
    return sc ?? {};
  }

  async function loadCues(offset = state.cuesPage.offset, query = state.cuesPage.query) {
    const courseId = state.activeCourseId;
    if (!courseId) {
      setState((prev) => setCuesData(prev, { total: 0, offset: 0, limit: 50, query: '', items: [] }));
      return;
    }
    const sc = await callTool('app_list_cues', {
      courseId,
      offset: Math.max(0, offset),
      limit: state.cuesPage.limit || 50,
      ...(query ? { query } : {}),
    });
    setState((prev) => setCuesData(prev, { ...sc, query }));
  }

  async function loadFlashcards(courseId = state.activeCourseId) {
    if (!courseId) {
      setState((prev) => setFlashcardsInState(prev, []));
      return;
    }
    const sc = await callTool('app_manage_flashcards', { action: 'list', courseId });
    setState((prev) => setFlashcardsInState(prev, sc.cards || []));
  }

  async function loadCausalLinks(courseId = state.activeCourseId) {
    if (!courseId) {
      setState((prev) => setCausalLinksInState(prev, []));
      return [];
    }
    const sc = await callTool('app_manage_causal', { action: 'list', courseId });
    setState((prev) => setCausalLinksInState(prev, sc.links || [], sc.summary || null));
    return sc.links || [];
  }

  async function bootstrap(courseId = state.activeCourseId) {
    try {
      const args = courseId ? { courseId } : {};
      const sc = await callTool('app_get_bootstrap', args);
      setState((prev) => applyBootstrap(prev, sc));
      applyThemeFromState(state.hostTheme);
      if (state.activeCourseId) {
        await Promise.all([
          loadCues(0, ''),
          loadFlashcards(state.activeCourseId),
          loadCausalLinks(state.activeCourseId),
        ]);
      }
      return sc;
    } catch (err) {
      setState((prev) => ({ ...prev, loading: false, error: err.message || '加载失败' }));
      notify({ title: '加载工作区失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function init() {
    // Register ALL host push handlers BEFORE connect() so no initial notification is missed.
    app.ontoolinput = ({ arguments: args } = {}) => {
      setState((prev) => ({
        ...prev,
        loading: true,
        cancelled: false,
        ...(args?.courseId ? { activeCourseId: args.courseId } : {}),
        ...(args?.tab ? { tab: args.tab } : {}),
        ...(typeof args?.tMs === 'number' ? { focusMs: args.tMs } : {}),
      }));
    };

    app.ontoolresult = (result) => {
      const sc = extractStructured(result);
      if (!sc) return;
      const prevCourseId = state.activeCourseId;
      setState((prev) => applyToolResult(prev, sc));
      if (sc.activeCourseId && sc.activeCourseId !== prevCourseId) {
        void bootstrap(sc.activeCourseId);
      } else if (sc.courseId && sc.courseId !== prevCourseId) {
        void bootstrap(sc.courseId);
      }
    };

    app.ontoolcancelled = () => {
      setState((prev) => ({ ...prev, loading: false, cancelled: true }));
    };

    app.onhostcontextchanged = (ctx) => {
      handleHostContext(ctx);
    };

    await app.connect();

    const hostCtx = app.getHostContext?.();
    if (hostCtx) {
      handleHostContext(hostCtx);
    }

    const caps = deriveCapabilities(app.getHostCapabilities?.());
    setState((prev) => ({ ...prev, capabilities: caps }));

    await bootstrap(state.activeCourseId);
  }

  async function selectCourse(courseId) {
    setState((prev) => selectCourseState(prev, courseId));
    await bootstrap(courseId);
  }

  function setTab(tab) {
    setState((prev) => setTabState(prev, tab));
    if (tab === 'cards' && state.activeCourseId) {
      void loadFlashcards(state.activeCourseId);
    }
    if (tab === 'causal' && state.activeCourseId) {
      void loadCausalLinks(state.activeCourseId);
    }
    if (tab === 'live' && state.livePolling) {
      void pollLive();
    }
  }

  async function syncSelectedModelContext() {
    if (!state.capabilities.canUpdateContext) return;
    const selected = getSelectedCues(state);
    if (selected.length === 0) {
      await app.updateModelContext({ content: [] });
      return;
    }
    const matched = findMatchedGlossary(selected, state.glossary, state.activeCourseId);
    const course = state.activeCourse || (state.activeCourseId ? { id: state.activeCourseId } : null);
    const content = buildModelContextItems(course, selected, matched);
    await app.updateModelContext({ content });
  }

  /** Apply a cue selection state transition and push updated model context if supported. */
  async function updateCueSelection(updater) {
    setState(updater);
    try {
      await syncSelectedModelContext();
    } catch (err) {
      notify({ title: '同步上下文失败', detail: err.message, tone: 'warn' });
    }
  }

  async function toggleCue(cueId) {
    await updateCueSelection((prev) => toggleCueSelection(prev, cueId));
  }

  async function selectCues(cueIds = []) {
    const normalized = Array.from(new Set((Array.isArray(cueIds) ? cueIds : []).filter(Boolean)));
    await updateCueSelection((prev) => ({ ...prev, selectedCueIds: normalized }));
  }

  async function clearSelection() {
    setState((prev) => clearCueSelection(prev));
    if (!state.capabilities.canUpdateContext) return;
    try {
      await app.updateModelContext({ content: [] });
    } catch (err) {
      notify({ title: '清除上下文失败', detail: err.message, tone: 'warn' });
    }
  }

  function pickExcerptCues() {
    const selected = getSelectedCues(state);
    if (selected.length > 0) return selected;
    const items = state.cuesPage.items;
    if (!items.length) return [];
    const idx = items.findIndex((c) => (c.t1Ms ?? c.t0Ms ?? 0) >= (state.focusMs || 0));
    const start = Math.max(0, (idx === -1 ? 0 : idx) - 2);
    return items.slice(start, start + 6);
  }

  async function sendStudyPrompt(presetId) {
    if (!state.capabilities.canMessage) {
      notify({ title: '请在对话侧边栏打开以发送到对话', tone: 'info' });
      return { ok: false, blocked: true };
    }
    if (!state.activeCourse) {
      notify({ title: '请先选择或导入一门课程', tone: 'warn' });
      return { ok: false };
    }
    const cues = pickExcerptCues();
    const matched = findMatchedGlossary(cues, state.glossary, state.activeCourseId);
    const text = buildStudyPrompt(presetId, {
      course: state.activeCourse,
      cues,
      focusMs: state.focusMs,
      matchedGlossary: matched,
    });
    try {
      const res = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      if (res?.isError) {
        notify({ title: '发送学习指令被宿主拒绝', tone: 'warn' });
        return { ok: false };
      }
      notify({ title: '已发送到对话', tone: 'ok' });
      return { ok: true };
    } catch (err) {
      notify({ title: '发送学习指令失败', detail: err.message, tone: 'err' });
      return { ok: false };
    }
  }

  async function saveNote(noteInput) {
    const courseId = state.activeCourseId;
    if (!courseId) return null;
    try {
      const sc = await callTool('app_save_note', { courseId, note: noteInput });
      if (sc.note) {
        setState((prev) => ({
          ...upsertNoteInState(prev, sc.note),
          editingNoteId: sc.note.id,
        }));
      }
      if (sc.obsidianWarning) {
        notify({ title: '笔记已保存（Obsidian 同步警告）', detail: sc.obsidianWarning, tone: 'warn' });
      } else {
        notify({ title: '笔记已保存', tone: 'ok' });
      }
      return sc;
    } catch (err) {
      notify({ title: '保存笔记失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function deleteNote(noteId) {
    const courseId = state.activeCourseId;
    if (!courseId || !noteId) return false;
    try {
      await callTool('app_delete_note', { courseId, noteId });
      setState((prev) => removeNoteInState(prev, noteId));
      notify({ title: '笔记已删除', tone: 'ok' });
      return true;
    } catch (err) {
      notify({ title: '删除笔记失败', detail: err.message, tone: 'err' });
      return false;
    }
  }

  async function openExportedFileInAuxPane(exportedPath, uri, label) {
    if (uri && typeof app.request === 'function') {
      try {
        const res = await app.request(
          {
            method: 'com.google.antigravity/toggle-aux-pane',
            params: { tabType: 'fileView', uri },
          },
          toggleAuxPaneResultSchema,
        );
        if (res?.isError) {
          notify({
            title: `已导出 ${label} 到 ${exportedPath}`,
            detail: '当前视图不支持侧栏打开文件',
            tone: 'info',
          });
        } else {
          notify({ title: `已导出并打开 ${label}`, detail: exportedPath, tone: 'ok' });
        }
      } catch {
        // Gracefully catch -32601 or unsupported host extension
        notify({ title: `已导出 ${label}：${exportedPath}`, tone: 'ok' });
      }
    } else {
      notify({ title: `已导出 ${label}：${exportedPath}`, tone: 'ok' });
    }
  }

  async function exportAndOpenMarkdown() {
    const courseId = state.activeCourseId;
    if (!courseId) {
      notify({ title: '请先选择课程', tone: 'warn' });
      return { ok: false };
    }
    try {
      const sc = await callTool('manage_study_notes', {
        action: 'export_markdown',
        courseId,
      });
      const exportedPath = sc.path || '';
      const uri = sc.uri || (exportedPath ? `file://${exportedPath}` : '');
      await openExportedFileInAuxPane(exportedPath, uri, 'Markdown');
      return { ok: true, ...sc };
    } catch (err) {
      notify({ title: '导出 Markdown 失败', detail: err.message, tone: 'err' });
      return { ok: false };
    }
  }

  async function exportAnkiTsv() {
    const courseId = state.activeCourseId;
    if (!courseId) {
      notify({ title: '请先选择课程', tone: 'warn' });
      return { ok: false };
    }
    try {
      const sc = await callTool('app_manage_flashcards', {
        action: 'export_anki_tsv',
        courseId,
      });
      const exportedPath = sc.path || '';
      const uri = sc.uri || (exportedPath ? `file://${exportedPath}` : '');
      await openExportedFileInAuxPane(exportedPath, uri, 'Anki TSV');
      return { ok: true, ...sc };
    } catch (err) {
      notify({ title: '导出 Anki TSV 失败', detail: err.message, tone: 'err' });
      return { ok: false };
    }
  }

  async function exportObsidian() {
    const courseId = state.activeCourseId;
    if (!courseId) return { ok: false };
    try {
      const sc = await callTool('manage_study_notes', {
        action: 'export_obsidian',
        courseId,
      });
      notify({ title: '已同步到 Obsidian', detail: sc.path || '', tone: 'ok' });
      return { ok: true, ...sc };
    } catch (err) {
      notify({ title: '导出 Obsidian 失败', detail: err.hint || err.message, tone: 'warn' });
      return { ok: false };
    }
  }

  async function upsertGlossary(terms, scope = 'course') {
    const courseId = scope === 'course' ? state.activeCourseId : undefined;
    try {
      await callTool('manage_glossary', {
        action: 'upsert',
        ...(courseId ? { courseId } : {}),
        terms,
      });
      const list = await callTool('manage_glossary', {
        action: 'list',
        ...(state.activeCourseId ? { courseId: state.activeCourseId } : {}),
      });
      setState((prev) => setGlossaryInState(prev, list));
      notify({ title: '术语已更新', tone: 'ok' });
      return true;
    } catch (err) {
      notify({ title: '更新术语失败', detail: err.message, tone: 'err' });
      return false;
    }
  }

  async function removeGlossary(removeSrc, scope = 'course') {
    const courseId = scope === 'course' ? state.activeCourseId : undefined;
    try {
      await callTool('manage_glossary', {
        action: 'remove',
        ...(courseId ? { courseId } : {}),
        removeSrc,
      });
      const list = await callTool('manage_glossary', {
        action: 'list',
        ...(state.activeCourseId ? { courseId: state.activeCourseId } : {}),
      });
      setState((prev) => setGlossaryInState(prev, list));
      notify({ title: '术语已删除', tone: 'ok' });
      return true;
    } catch (err) {
      notify({ title: '删除术语失败', detail: err.message, tone: 'err' });
      return false;
    }
  }

  async function upsertCard(card) {
    const courseId = state.activeCourseId;
    if (!courseId) return null;
    try {
      const sc = await callTool('app_manage_flashcards', {
        action: 'upsert',
        courseId,
        card,
      });
      if (sc.card) {
        setState((prev) => upsertCardInState(prev, sc.card));
      }
      notify({ title: sc.created ? '闪卡已创建' : '闪卡已更新', tone: 'ok' });
      return sc.card;
    } catch (err) {
      notify({ title: '保存闪卡失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function reviewCard(cardId, rating) {
    const courseId = state.activeCourseId;
    if (!courseId || !cardId) return null;
    try {
      const sc = await callTool('app_manage_flashcards', {
        action: 'review',
        courseId,
        cardId,
        rating,
      });
      if (sc.card) {
        setState((prev) => ({
          ...upsertCardInState(prev, sc.card),
          flippedCardId: null,
        }));
      }
      return sc.card;
    } catch (err) {
      notify({ title: '复习评分失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function deleteCard(cardId) {
    const courseId = state.activeCourseId;
    if (!courseId || !cardId) return false;
    try {
      await callTool('app_manage_flashcards', { action: 'delete', courseId, cardId });
      setState((prev) => removeCardInState(prev, cardId));
      notify({ title: '闪卡已删除', tone: 'ok' });
      return true;
    } catch (err) {
      notify({ title: '删除闪卡失败', detail: err.message, tone: 'err' });
      return false;
    }
  }

  async function importCourse(params) {
    try {
      const sc = await callTool('import_course', params);
      setState((prev) => ({
        ...prev,
        modals: { ...prev.modals, importOpen: false },
      }));
      notify({
        title: `已导入：${sc.title || sc.courseId}`,
        detail: `${sc.cueCount ?? 0} 条字幕 · ${sc.chapterCount ?? 0} 个章节`,
        tone: 'ok',
      });
      await bootstrap(sc.courseId);
      return sc;
    } catch (err) {
      notify({ title: '导入课程失败', detail: err.hint || err.message, tone: 'err' });
      return null;
    }
  }

  async function saveSettings(patch) {
    try {
      const sc = await callTool('app_save_settings', { patch });
      if (sc.settings) {
        setState((prev) => ({
          ...prev,
          settings: sc.settings,
          modals: { ...prev.modals, settingsOpen: false },
        }));
        applyThemeFromState(state.hostTheme);
      }
      notify({ title: '设置已保存', tone: 'ok' });
      return sc.settings;
    } catch (err) {
      notify({ title: '保存设置失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function pollLive() {
    try {
      const sc = await callTool('app_poll_live', { sinceSeq: state.live.latestSeq || 0 });
      setState((prev) => mergeLiveEvents(prev, sc));
      return sc;
    } catch {
      return null;
    }
  }

  function setLivePolling(enabled) {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    setState((prev) => ({ ...prev, livePolling: Boolean(enabled) }));
    if (enabled) {
      void pollLive();
      pollTimer = setInterval(() => {
        void pollLive();
      }, 2500);
    }
  }

  async function jumpToCueTimestamp(tMs) {
    const targetMs = Math.max(0, Math.round(Number(tMs) || 0));
    setState((prev) => ({
      ...setTabState(prev, 'cues'),
      focusMs: targetMs,
    }));
    const courseId = state.activeCourseId;
    if (!courseId) return false;

    const limit = state.cuesPage.limit || 50;
    const hasUnfiltered = !state.cuesPage.query && state.cuesPage.items.length > 0;

    const coversPage = (items, offset, total) => {
      if (!items.length) return false;
      const firstStart = items[0].t0Ms ?? 0;
      const lastEnd = items[items.length - 1].t1Ms ?? items[items.length - 1].t0Ms ?? 0;
      if (targetMs >= firstStart && targetMs <= lastEnd) return true;
      if (offset === 0 && targetMs <= lastEnd) return true;
      if (offset + items.length >= total && targetMs >= firstStart) return true;
      return false;
    };

    if (hasUnfiltered && coversPage(state.cuesPage.items, state.cuesPage.offset, state.cuesPage.total)) {
      return true;
    }

    let lo = 0;
    let hi = 0;
    let bestPage = null;

    if (hasUnfiltered && state.cuesPage.total > limit) {
      const currentPage = Math.floor(state.cuesPage.offset / limit);
      const lastPage = Math.max(0, Math.floor((state.cuesPage.total - 1) / limit));
      const firstStart = state.cuesPage.items[0].t0Ms ?? 0;
      if (targetMs < firstStart) {
        lo = 0;
        hi = Math.max(0, currentPage - 1);
      } else {
        lo = Math.min(lastPage, currentPage + 1);
        hi = lastPage;
      }
    } else {
      const page0 = await callTool('app_list_cues', { courseId, offset: 0, limit });
      bestPage = page0;
      const p0Items = page0.items || [];
      if (coversPage(p0Items, page0.offset ?? 0, page0.total ?? p0Items.length) || (page0.total ?? 0) <= limit) {
        setState((prev) => setCuesData(prev, { ...page0, query: '' }));
        return true;
      }
      lo = 1;
      hi = Math.max(1, Math.floor(((page0.total ?? 0) - 1) / limit));
    }

    for (let step = 0; step < 12 && lo <= hi; step += 1) {
      const mid = Math.floor((lo + hi) / 2);
      const page = await callTool('app_list_cues', { courseId, offset: mid * limit, limit });
      const items = page.items || [];
      if (items.length === 0) {
        hi = mid - 1;
        continue;
      }
      bestPage = page;
      const pFirst = items[0].t0Ms ?? 0;
      const pLast = items[items.length - 1].t1Ms ?? items[items.length - 1].t0Ms ?? 0;
      if (targetMs < pFirst) {
        hi = mid - 1;
      } else if (targetMs > pLast) {
        lo = mid + 1;
      } else {
        break;
      }
    }

    if (bestPage) {
      setState((prev) => setCuesData(prev, { ...bestPage, query: '' }));
    }
    return true;
  }

  function jumpToChapter(startMs) {
    return jumpToCueTimestamp(startMs);
  }

  async function toggleChapterCompleted(chapterId) {
    const courseId = state.activeCourseId;
    if (!courseId || !chapterId || !state.activeCourse) return null;
    const prevIds = Array.isArray(state.activeCourse.progress?.completedChapterIds)
      ? state.activeCourse.progress.completedChapterIds
      : [];
    const nextIds = prevIds.includes(chapterId)
      ? prevIds.filter((id) => id !== chapterId)
      : [...prevIds, chapterId];
    try {
      const sc = await callTool('app_manage_course', {
        action: 'set_progress',
        courseId,
        completedChapterIds: nextIds,
      });
      const nextProgress = sc?.progress && Array.isArray(sc.progress.completedChapterIds)
        ? sc.progress
        : { ...(state.activeCourse.progress || {}), completedChapterIds: nextIds };
      setState((prev) => setCourseProgressInState(prev, nextProgress, courseId));
      return nextProgress;
    } catch (err) {
      notify({ title: '更新章节进度失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function renameCourse(title, courseId = state.activeCourseId) {
    const trimmed = String(title || '').trim();
    if (!courseId || !trimmed) {
      notify({ title: '课程名称不能为空', tone: 'warn' });
      return null;
    }
    try {
      const sc = await callTool('app_manage_course', {
        action: 'rename',
        courseId,
        title: trimmed,
      });
      const finalTitle = sc?.title || trimmed;
      setState((prev) => renameCourseInState(prev, courseId, finalTitle));
      notify({ title: '课程已重命名', tone: 'ok' });
      return sc;
    } catch (err) {
      notify({ title: '重命名课程失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function deleteCourse(courseId = state.activeCourseId) {
    if (!courseId) return false;
    try {
      await callTool('app_manage_course', {
        action: 'delete',
        courseId,
      });
      const deletedActive = courseId === state.activeCourseId;
      if (deletedActive) {
        setState((prev) => ({
          ...prev,
          activeCourseId: null,
          activeCourse: null,
          selectedCueIds: [],
          editingNoteId: null,
          flippedCardId: null,
        }));
      }
      await bootstrap(deletedActive ? null : state.activeCourseId);
      notify({ title: '课程已删除', tone: 'ok' });
      return true;
    } catch (err) {
      notify({ title: '删除课程失败', detail: err.message, tone: 'err' });
      return false;
    }
  }

  async function saveLiveAsCourse(title = '') {
    const trimmed = String(title || '').trim();
    const sc = await importCourse({
      source: 'live',
      format: 'live',
      ...(trimmed ? { title: trimmed } : {}),
    });
    if (sc?.courseId) {
      setState((prev) => setTabState(prev, 'cues'));
    }
    return sc;
  }

  async function sendLiveSummaryPrompt() {
    if (!state.capabilities.canMessage) {
      notify({ title: '请在对话侧边栏打开以发送到对话', tone: 'info' });
      return { ok: false, blocked: true };
    }
    const paired = pairLiveEvents(state.liveEvents);
    const text = buildLiveSummaryPrompt(paired);
    try {
      const res = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      if (res?.isError) {
        notify({ title: '发送总结请求被宿主拒绝', tone: 'warn' });
        return { ok: false };
      }
      notify({ title: '已发送到对话', tone: 'ok' });
      return { ok: true };
    } catch (err) {
      notify({ title: '发送总结请求失败', detail: err.message, tone: 'err' });
      return { ok: false };
    }
  }

  async function searchLibrary(query, scope = state.librarySearch?.scope || 'all') {
    const VALID_SCOPES = new Set(['all', 'cues', 'notes', 'cards', 'glossary', 'causal']);
    const normalizedScope = VALID_SCOPES.has(scope) ? scope : 'all';
    const trimmed = String(query || '').trim();
    if (!trimmed) {
      setState((prev) => ({
        ...prev,
        librarySearch: {
          query: '',
          scope: normalizedScope,
          loading: false,
          totalHits: 0,
          results: [],
          error: null,
        },
      }));
      return { ok: true, query: '', scope: normalizedScope, totalHits: 0, results: [] };
    }
    setState((prev) => ({
      ...prev,
      librarySearch: {
        ...prev.librarySearch,
        query: trimmed,
        scope: normalizedScope,
        loading: true,
        error: null,
      },
    }));
    try {
      const sc = await callTool('search_study_library', {
        query: trimmed,
        scope: normalizedScope,
        limit: 30,
      });
      const results = Array.isArray(sc.results) ? sc.results : [];
      const totalHits = Number.isFinite(sc.totalHits) ? sc.totalHits : results.length;
      setState((prev) => ({
        ...prev,
        librarySearch: {
          query: trimmed,
          scope: normalizedScope,
          loading: false,
          totalHits,
          results,
          error: null,
        },
      }));
      return sc;
    } catch (err) {
      setState((prev) => ({
        ...prev,
        librarySearch: {
          ...prev.librarySearch,
          query: trimmed,
          scope: normalizedScope,
          loading: false,
          error: err.message || '跨库搜索失败',
        },
      }));
      notify({ title: '跨库搜索失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function openSearchResult(hit) {
    if (!hit || typeof hit !== 'object') return false;
    setState((prev) => ({
      ...prev,
      modals: { ...prev.modals, searchOpen: false },
    }));
    if (hit.courseId && hit.courseId !== state.activeCourseId) {
      await selectCourse(hit.courseId);
    }
    if (hit.type === 'cue') {
      await jumpToCueTimestamp(hit.tMs ?? 0);
    } else if (hit.type === 'note') {
      setState((prev) => ({
        ...setTabState(prev, 'notes'),
        editingNoteId: hit.id || null,
      }));
    } else if (hit.type === 'card') {
      setTab('cards');
    } else if (hit.type === 'causal') {
      setTab('causal');
    } else if (hit.type === 'glossary') {
      setTab('glossary');
    } else {
      setTab('cues');
    }
    return true;
  }

  async function scanCausalCandidates(chapterId = null) {
    const courseId = state.activeCourseId;
    if (!courseId) return [];
    try {
      const sc = await callTool('app_manage_causal', {
        action: 'candidates',
        courseId,
        ...(chapterId ? { chapterId } : {}),
        limit: 25,
      });
      const list = Array.isArray(sc.candidates) ? sc.candidates : [];
      setState((prev) => setCausalCandidatesInState(prev, list));
      notify({
        title: list.length ? `发现 ${list.length} 条规则因果候选` : '未扫描到显式因果连接词',
        detail: list.length ? '可直接点击采纳入库，或发送给 Agent 深挖跨章推导链' : '可点击「让 Agent 提炼因果链」进行语义归纳',
        tone: list.length ? 'ok' : 'info',
      });
      return list;
    } catch (err) {
      notify({ title: '扫描因果候选失败', detail: err.message, tone: 'err' });
      return [];
    }
  }

  async function saveCausalLink(rawLink) {
    const courseId = state.activeCourseId;
    if (!courseId) return null;
    try {
      const sc = await callTool('app_manage_causal', {
        action: 'upsert',
        courseId,
        link: rawLink,
      });
      const saved = sc.link || (Array.isArray(sc.links) ? sc.links[0] : null);
      if (saved) {
        setState((prev) => upsertCausalLinkInState(prev, saved, sc.summary || null));
      } else {
        await loadCausalLinks(courseId);
      }
      notify({ title: '已保存因果边并核验原句', tone: 'ok' });
      return saved;
    } catch (err) {
      notify({ title: '保存因果边失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function acceptCausalCandidate(candidate) {
    if (!candidate || typeof candidate !== 'object') return null;
    const saved = await saveCausalLink({
      relation: candidate.relation,
      cause: {
        cueId: candidate.cause?.cueId,
        quote: candidate.cause?.quote,
        label: candidate.cause?.label,
      },
      effect: {
        cueId: candidate.effect?.cueId,
        quote: candidate.effect?.quote,
        label: candidate.effect?.label,
      },
      ...(candidate.evidence ? { evidence: candidate.evidence } : {}),
      ...(candidate.explanation ? { explanation: candidate.explanation } : {}),
      source: candidate.source || 'rule_connective',
    });
    if (saved) {
      setState((prev) =>
        setCausalCandidatesInState(
          prev,
          prev.causalCandidates.filter(
            (c) =>
              !(
                c.relation === candidate.relation &&
                c.cause?.cueId === candidate.cause?.cueId &&
                c.effect?.cueId === candidate.effect?.cueId
              ),
          ),
        ),
      );
    }
    return saved;
  }

  async function deleteCausalLink(linkId) {
    const courseId = state.activeCourseId;
    if (!courseId || !linkId) return false;
    try {
      const sc = await callTool('app_manage_causal', {
        action: 'delete',
        courseId,
        linkId,
      });
      setState((prev) => removeCausalLinkInState(prev, linkId, sc.summary || null));
      notify({ title: '因果边已删除', tone: 'ok' });
      return true;
    } catch (err) {
      notify({ title: '删除因果边失败', detail: err.message, tone: 'err' });
      return false;
    }
  }

  async function causalToFlashcard(linkId) {
    const courseId = state.activeCourseId;
    if (!courseId || !linkId) return null;
    try {
      const sc = await callTool('app_manage_causal', {
        action: 'to_flashcard',
        courseId,
        linkId,
      });
      if (sc.card) {
        setState((prev) => upsertCardInState(prev, sc.card));
      }
      notify({ title: sc.created ? '已生成深度因果闪卡' : '已更新关联因果闪卡', tone: 'ok' });
      return sc.card || null;
    } catch (err) {
      notify({ title: '生成因果闪卡失败', detail: err.message, tone: 'err' });
      return null;
    }
  }

  async function exportCausalMermaid() {
    const courseId = state.activeCourseId;
    if (!courseId) {
      notify({ title: '请先选择课程', tone: 'warn' });
      return { ok: false };
    }
    try {
      const sc = await callTool('app_manage_causal', {
        action: 'export_mermaid',
        courseId,
      });
      const exportedPath = sc.path || '';
      const uri = sc.uri || (exportedPath ? `file://${exportedPath}` : '');
      await openExportedFileInAuxPane(exportedPath, uri, 'Mermaid 因果图');
      return { ok: true, ...sc };
    } catch (err) {
      notify({ title: '导出 Mermaid 因果图失败', detail: err.message, tone: 'err' });
      return { ok: false };
    }
  }

  async function sendCausalExtractPrompt() {
    if (!state.capabilities.canMessage) {
      notify({ title: '请在对话侧边栏打开以发送到对话', tone: 'info' });
      return { ok: false, blocked: true };
    }
    if (!state.activeCourse) {
      notify({ title: '请先选择或导入一门课程', tone: 'warn' });
      return { ok: false };
    }
    const cues = pickExcerptCues();
    const text = buildCausalExtractPrompt(state.activeCourse, cues, state.causalCandidates);
    try {
      const res = await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text }],
      });
      if (res?.isError) {
        notify({ title: '发送因果提炼请求被宿主拒绝', tone: 'warn' });
        return { ok: false };
      }
      notify({ title: '已发送因果提炼请求到对话', tone: 'ok' });
      return { ok: true };
    } catch (err) {
      notify({ title: '发送因果提炼请求失败', detail: err.message, tone: 'err' });
      return { ok: false };
    }
  }

  return {
    getState: () => state,
    setState,
    notify,
    dismissToast: (id) => setState((prev) => dismissToast(prev, id)),
    init,
    bootstrap,
    selectCourse,
    setTab,
    loadCues,
    toggleCue,
    selectCues,
    clearSelection,
    sendStudyPrompt,
    sendLiveSummaryPrompt,
    saveNote,
    deleteNote,
    exportAndOpenMarkdown,
    exportAnkiTsv,
    exportObsidian,
    upsertGlossary,
    removeGlossary,
    loadFlashcards,
    upsertCard,
    reviewCard,
    deleteCard,
    importCourse,
    saveLiveAsCourse,
    toggleChapterCompleted,
    renameCourse,
    deleteCourse,
    saveSettings,
    pollLive,
    setLivePolling,
    jumpToChapter,
    jumpToCueTimestamp,
    searchLibrary,
    openSearchResult,
    loadCausalLinks,
    scanCausalCandidates,
    saveCausalLink,
    acceptCausalCandidate,
    deleteCausalLink,
    causalToFlashcard,
    exportCausalMermaid,
    sendCausalExtractPrompt,
  };
}
