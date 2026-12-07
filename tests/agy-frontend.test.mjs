import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND_DIR = path.join(ROOT, 'plugins', 'agy', 'frontend');
const STUDY_HTML = path.join(ROOT, 'plugins', 'agy', 'ui', 'study.html');

// ---------------------------------------------------------------------------
// 1. Pure zero-DOM state & prompt tests (AF-03, AF-04)
// ---------------------------------------------------------------------------

test('state store: course switching, cue pagination/search, multi-select, notes, flashcards, live merge', async () => {
  const stateMod = await import('../plugins/agy/frontend/src/state.mjs');
  const {
    createInitialState,
    applyBootstrap,
    selectCourse,
    setTab,
    setCuesData,
    toggleCueSelection,
    clearCueSelection,
    getSelectedCues,
    upsertNoteInState,
    removeNoteInState,
    setFlashcardsInState,
    upsertCardInState,
    getDueFlashcards,
    mergeLiveEvents,
    deriveCapabilities,
  } = stateMod;

  let state = createInitialState();
  assert.equal(state.tab, 'cues');
  assert.deepEqual(state.selectedCueIds, []);

  // Bootstrap hydration
  state = applyBootstrap(state, {
    courses: [
      { id: 'c1', title: 'Course 1', cueCount: 120, noteCount: 1, dueCardCount: 1 },
      { id: 'c2', title: 'Course 2', cueCount: 30, noteCount: 0, dueCardCount: 0 },
    ],
    activeCourse: {
      id: 'c1',
      title: 'Course 1',
      cueCount: 120,
      chapters: [{ id: 'ch-1', title: 'Intro', startMs: 0, endMs: 60000 }],
    },
    notes: [
      { id: 'n1', courseId: 'c1', tMs: 1000, body: 'Initial note', tags: [], quotes: [], kind: 'note' },
    ],
    glossary: { global: [{ src: 'gradient descent', dst: '梯度下降' }], byCourse: {} },
    flashcardsSummary: { total: 1, dueCount: 1, boxCounts: { 1: 1, 2: 0, 3: 0, 4: 0, 5: 0 } },
    settings: { theme: 'auto', langFrom: 'en', langTo: 'zh', engineUrl: 'http://127.0.0.1:8787', obsidian: { enabled: false } },
    live: { engineOnline: false, activeSessions: 0, latestSeq: 0 },
  });

  assert.equal(state.activeCourse.id, 'c1');
  assert.equal(state.courses.length, 2);
  assert.equal(state.notes.length, 1);

  // Cue pagination & query
  state = setCuesData(state, {
    total: 120,
    offset: 50,
    limit: 50,
    query: 'gradient',
    items: [
      { id: 'cue-51', t0Ms: 61000, t1Ms: 64000, src: 'Gradient descent step', dst: '梯度下降步长' },
      { id: 'cue-52', t0Ms: 65000, t1Ms: 68000, src: 'Learning rate alpha', dst: '学习率 alpha' },
    ],
  });
  assert.equal(state.cuesPage.offset, 50);
  assert.equal(state.cuesPage.query, 'gradient');
  assert.equal(state.cuesPage.items.length, 2);

  // Multi-select & clear
  state = toggleCueSelection(state, 'cue-52');
  state = toggleCueSelection(state, 'cue-51');
  assert.deepEqual(state.selectedCueIds, ['cue-52', 'cue-51']);
  // getSelectedCues returns cues sorted chronologically by t0Ms
  const selected = getSelectedCues(state);
  assert.deepEqual(selected.map((c) => c.id), ['cue-51', 'cue-52']);

  state = toggleCueSelection(state, 'cue-52');
  assert.deepEqual(state.selectedCueIds, ['cue-51']);
  state = clearCueSelection(state);
  assert.deepEqual(state.selectedCueIds, []);

  // Course switching clears selection and resets cues offset
  state = toggleCueSelection(state, 'cue-51');
  state = selectCourse(state, 'c2');
  assert.equal(state.activeCourseId, 'c2');
  assert.deepEqual(state.selectedCueIds, []);
  assert.equal(state.cuesPage.offset, 0);

  // Tab switch
  state = setTab(state, 'notes');
  assert.equal(state.tab, 'notes');

  // Note upsert & remove
  state = upsertNoteInState(state, { id: 'n2', courseId: 'c1', tMs: 500, body: 'Second' });
  assert.equal(state.notes.length, 2);
  assert.equal(state.notes[0].id, 'n2'); // sorted by tMs asc
  state = upsertNoteInState(state, { id: 'n2', courseId: 'c1', tMs: 500, body: 'Second edited' });
  assert.equal(state.notes.length, 2);
  assert.equal(state.notes[0].body, 'Second edited');
  state = removeNoteInState(state, 'n2');
  assert.equal(state.notes.length, 1);

  // Flashcards queue
  const now = Date.parse('2026-12-07T12:00:00.000Z');
  state = setFlashcardsInState(state, [
    { id: 'card-1', front: 'Q1', back: 'A1', box: 1, nextReviewAt: '2026-12-07T11:50:00.000Z' },
    { id: 'card-2', front: 'Q2', back: 'A2', box: 2, nextReviewAt: '2026-12-08T12:00:00.000Z' },
  ]);
  assert.equal(getDueFlashcards(state, now).length, 1);
  state = upsertCardInState(state, { id: 'card-1', front: 'Q1', back: 'A1', box: 2, nextReviewAt: '2026-12-08T12:00:00.000Z' });
  assert.equal(getDueFlashcards(state, now).length, 0);

  // Live event merge & dedupe
  state = mergeLiveEvents(state, {
    online: true,
    latestSeq: 3,
    activeSessions: 1,
    events: [
      { seq: 2, type: 'translation', ts: 200, payload: { text: '你好' } },
      { seq: 1, type: 'segment', ts: 100, payload: { text: 'Hello' } },
    ],
  });
  state = mergeLiveEvents(state, {
    online: true,
    latestSeq: 4,
    activeSessions: 1,
    events: [
      { seq: 2, type: 'translation', ts: 200, payload: { text: '你好' } },
      { seq: 3, type: 'segment', ts: 300, payload: { text: 'World' } },
    ],
  });
  assert.deepEqual(state.liveEvents.map((e) => e.seq), [1, 2, 3]);
  assert.equal(state.live.latestSeq, 4);

  // Capability gating (AF-03)
  const auxCaps = deriveCapabilities({ message: {}, updateModelContext: {}, openLinks: {}, serverTools: {} });
  assert.equal(auxCaps.canMessage, true);
  assert.equal(auxCaps.canUpdateContext, true);
  assert.equal(auxCaps.isGlobalSurface, false);

  const globalCaps = deriveCapabilities({ openLinks: {}, serverTools: {} });
  assert.equal(globalCaps.canMessage, false);
  assert.equal(globalCaps.canUpdateContext, false);
  assert.equal(globalCaps.isGlobalSurface, true);
});

test('pairLiveEvents & resolveFlashcardShortcut: live pairing with OCR and keyboard shortcut resolution', async () => {
  const { pairLiveEvents, resolveFlashcardShortcut } = await import('../plugins/agy/frontend/src/state.mjs');

  assert.equal(typeof pairLiveEvents, 'function');
  const paired = pairLiveEvents([
    { seq: 1, type: 'visual-context', ts: 1050, text: 'Slide 1: Linear Regression' },
    { seq: 2, type: 'segment', id: 'seg-1', t0Ms: 1000, t1Ms: 3500, ts: 1000, text: 'Hello linear model.' },
    { seq: 3, type: 'translation', id: 'seg-1', ts: 1200, text: '你好线性', final: false },
    { seq: 4, type: 'translation', id: 'seg-1', ts: 1400, text: '你好线性模型。', final: true },
    { seq: 5, type: 'segment', id: 'seg-2', t0Ms: 4000, t1Ms: 6500, ts: 4100, text: 'Next topic.' },
    { seq: 6, type: 'translation', id: 'seg-2', ts: 4300, text: '部分翻译', final: false },
    { seq: 7, type: 'visual_context', ts: 4050, text: 'Slide 2: Gradient Descent' },
  ]);

  assert.deepEqual(paired, [
    {
      id: 'seg-1',
      t0Ms: 1000,
      t1Ms: 3500,
      src: 'Hello linear model.',
      dst: '你好线性模型。',
      ocr: 'Slide 1: Linear Regression',
      ts: 1000,
    },
    {
      id: 'seg-2',
      t0Ms: 4000,
      t1Ms: 6500,
      src: 'Next topic.',
      dst: '',
      ocr: 'Slide 2: Gradient Descent',
      ts: 4100,
    },
  ]);

  assert.equal(typeof resolveFlashcardShortcut, 'function');
  assert.equal(resolveFlashcardShortcut(' ', { isFlipped: false, hasActiveCard: true, isEditable: false }), 'flip');
  assert.equal(resolveFlashcardShortcut('Enter', { isFlipped: false, hasActiveCard: true, isEditable: false }), 'flip');
  assert.equal(resolveFlashcardShortcut('1', { isFlipped: false, hasActiveCard: true, isEditable: false }), null);
  assert.equal(resolveFlashcardShortcut('1', { isFlipped: true, hasActiveCard: true, isEditable: false }), 'again');
  assert.equal(resolveFlashcardShortcut('2', { isFlipped: true, hasActiveCard: true, isEditable: false }), 'good');
  assert.equal(resolveFlashcardShortcut('3', { isFlipped: true, hasActiveCard: true, isEditable: false }), 'easy');
  assert.equal(resolveFlashcardShortcut(' ', { isFlipped: true, hasActiveCard: true, isEditable: false }), null);
  assert.equal(resolveFlashcardShortcut(' ', { isFlipped: false, hasActiveCard: false, isEditable: false }), null);
  assert.equal(resolveFlashcardShortcut('1', { isFlipped: true, hasActiveCard: true, isEditable: true }), null);
});

test('prompts module: formats LiveDub context pill & 3 study prompts', async () => {
  const {
    formatSelectedCuesContext,
    findMatchedGlossary,
    buildStudyPrompt,
    buildModelContextItems,
  } = await import('../plugins/agy/frontend/src/prompts.mjs');

  const course = { id: 'cs229-lec01', title: 'CS229 Lecture 1' };
  const cues = [
    { id: 'cue-1', t0Ms: 65000, t1Ms: 69000, src: 'Gradient descent updates theta.', dst: '梯度下降更新参数 theta。' },
    { id: 'cue-2', t0Ms: 70000, t1Ms: 74000, src: 'Learning rate controls step size.', dst: '学习率控制步长。' },
  ];
  const glossary = {
    global: [{ src: 'gradient descent', dst: '梯度下降' }],
    byCourse: { 'cs229-lec01': [{ src: 'learning rate', dst: '学习率' }, { src: 'unused', dst: '不用' }] },
  };

  const matched = findMatchedGlossary(cues, glossary, course.id);
  assert.deepEqual(matched.map((t) => `${t.src}=${t.dst}`), [
    'gradient descent=梯度下降',
    'learning rate=学习率',
  ]);

  const ctxText = formatSelectedCuesContext(course, cues, matched);
  assert.match(ctxText, /^\[LiveDub 课程上下文\]/);
  assert.match(ctxText, /课程: CS229 Lecture 1 \(cs229-lec01\)/);
  assert.match(ctxText, /时间段: 01:05 - 01:14/);
  assert.match(ctxText, /- \[01:05\] EN: Gradient descent updates theta\. \| ZH: 梯度下降更新参数 theta。/);
  assert.match(ctxText, /相关术语: gradient descent=梯度下降, learning rate=学习率/);

  const feynman = buildStudyPrompt('feynman', { course, cues, matchedGlossary: matched });
  assert.match(feynman, /费曼学习法精讲当前课程片段/);
  assert.match(feynman, /Gradient descent updates theta/);

  const code = buildStudyPrompt('code', { course, cues, matchedGlossary: matched });
  assert.match(code, /可运行代码练习/);

  const quiz = buildStudyPrompt('quiz', { course, cues, matchedGlossary: matched });
  assert.match(quiz, /3 道概念检测题/);

  assert.equal(typeof buildModelContextItems, 'function');
  const items = buildModelContextItems(course, cues, matched);
  assert.deepEqual(items, [
    { type: 'text', text: ctxText },
    {
      type: 'resource_link',
      uri: 'livedub://course/cs229-lec01/summary',
      name: 'CS229 Lecture 1 Summary',
      mimeType: 'text/markdown',
    },
  ]);

  const itemsWithoutCourseId = buildModelContextItems({ title: 'No ID Course' }, cues, matched);
  assert.equal(itemsWithoutCourseId.length, 1);
  assert.equal(itemsWithoutCourseId[0].type, 'text');

  const itemsEncoded = buildModelContextItems({ id: 'course 2026/a', title: 'Encoded' }, cues, matched);
  assert.equal(itemsEncoded.length, 2);
  assert.equal(itemsEncoded[1].uri, 'livedub://course/course%202026%2Fa/summary');
});

test('prompts module: buildLiveSummaryPrompt formats paired live items & handles empty list', async () => {
  const { buildLiveSummaryPrompt } = await import('../plugins/agy/frontend/src/prompts.mjs');
  assert.equal(typeof buildLiveSummaryPrompt, 'function');

  const prompt = buildLiveSummaryPrompt([
    {
      id: 'seg-1',
      t0Ms: 65000,
      t1Ms: 70000,
      src: 'Gradient descent updates parameters.',
      dst: '梯度下降更新参数。',
      ocr: 'Slide 4: SGD',
      ts: 1733573400000,
    },
  ]);
  assert.match(prompt, /总结|刚才讲/);
  assert.match(prompt, /\[01:05\]/);
  assert.match(prompt, /Gradient descent updates parameters/);
  assert.match(prompt, /梯度下降更新参数/);
  assert.match(prompt, /Slide 4: SGD/);

  const emptyPrompt = buildLiveSummaryPrompt([]);
  assert.match(emptyPrompt, /LiveDub|实时/);
});

// ---------------------------------------------------------------------------
// 2. App lifecycle, handler ordering, capability gating & host error handling (AF-02, AF-03, AF-04, AF-05)
// ---------------------------------------------------------------------------

function createMockApp({ capabilities = { message: {}, updateModelContext: {}, serverTools: {} }, hostContext = { theme: 'dark', styles: { variables: { '--color-background-primary': '#07080d' } } }, requestImpl } = {}) {
  const events = [];
  const toolCalls = [];
  const contextUpdates = [];
  const messagesSent = [];
  let connected = false;

  const app = {
    _ontoolinput: null,
    _ontoolresult: null,
    _ontoolcancelled: null,
    _onhostcontextchanged: null,
    set ontoolinput(fn) {
      events.push({ type: 'bind:ontoolinput', beforeConnect: !connected });
      this._ontoolinput = fn;
    },
    get ontoolinput() { return this._ontoolinput; },
    set ontoolresult(fn) {
      events.push({ type: 'bind:ontoolresult', beforeConnect: !connected });
      this._ontoolresult = fn;
    },
    get ontoolresult() { return this._ontoolresult; },
    set ontoolcancelled(fn) {
      events.push({ type: 'bind:ontoolcancelled', beforeConnect: !connected });
      this._ontoolcancelled = fn;
    },
    get ontoolcancelled() { return this._ontoolcancelled; },
    set onhostcontextchanged(fn) {
      events.push({ type: 'bind:onhostcontextchanged', beforeConnect: !connected });
      this._onhostcontextchanged = fn;
    },
    get onhostcontextchanged() { return this._onhostcontextchanged; },
    async connect() {
      events.push({ type: 'connect' });
      connected = true;
    },
    getHostContext() {
      return hostContext;
    },
    getHostCapabilities() {
      return capabilities;
    },
    async callServerTool({ name, arguments: args }) {
      toolCalls.push({ name, args });
      if (name === 'app_get_bootstrap') {
        return {
          structuredContent: {
            ok: true,
            courses: [{ id: 'c1', title: 'Test Course', cueCount: 2, noteCount: 0, dueCardCount: 0 }],
            activeCourse: { id: 'c1', title: 'Test Course', cueCount: 2, chapters: [] },
            notes: [],
            glossary: { global: [], byCourse: {} },
            flashcardsSummary: { total: 0, dueCount: 0, boxCounts: {} },
            settings: { theme: 'auto', langFrom: 'en', langTo: 'zh', engineUrl: 'http://127.0.0.1:8787', obsidian: { enabled: false } },
            live: { engineOnline: false, activeSessions: 0, latestSeq: 0 },
          },
        };
      }
      if (name === 'app_list_cues') {
        return {
          structuredContent: {
            ok: true,
            courseId: 'c1',
            total: 2,
            offset: 0,
            limit: 50,
            items: [
              { id: 'cue-1', t0Ms: 1000, t1Ms: 3000, src: 'Hello', dst: '你好' },
              { id: 'cue-2', t0Ms: 4000, t1Ms: 7000, src: 'World', dst: '世界' },
            ],
          },
        };
      }
      if (name === 'manage_study_notes' && args.action === 'export_markdown') {
        return {
          structuredContent: {
            ok: true,
            action: 'export_markdown',
            courseId: 'c1',
            path: '/tmp/test-2026-12-07.md',
            uri: 'file:///tmp/test-2026-12-07.md',
            bytes: 120,
          },
        };
      }
      if (name === 'app_save_note') {
        return { structuredContent: { ok: true, created: true, note: { id: 'note-1', courseId: 'c1', tMs: 1000, ...args.note } } };
      }
      return { structuredContent: { ok: true } };
    },
    async updateModelContext(params) {
      contextUpdates.push(params);
      return {};
    },
    async sendMessage(params) {
      messagesSent.push(params);
      return {};
    },
    async request(req, _schema) {
      if (requestImpl) return requestImpl(req);
      return {};
    },
  };

  return { app, events, toolCalls, contextUpdates, messagesSent };
}

test('app-controller: binds handlers BEFORE connect(), never auto-pushes context, gates capabilities, handles toggle-aux-pane & theme', async () => {
  const { createController } = await import('../plugins/agy/frontend/src/app-controller.mjs');

  const appliedThemes = [];
  const appliedVars = [];
  const mock = createMockApp();

  const controller = createController({
    app: mock.app,
    applyDocumentTheme: (t) => appliedThemes.push(t),
    applyHostStyleVariables: (v) => appliedVars.push(v),
  });

  await controller.init();

  // AF-02: All 4 handlers bound strictly BEFORE connect()
  const connectIdx = mock.events.findIndex((e) => e.type === 'connect');
  assert.ok(connectIdx >= 4, 'connect must run after 4 handler bindings');
  for (const h of ['bind:ontoolinput', 'bind:ontoolresult', 'bind:ontoolcancelled', 'bind:onhostcontextchanged']) {
    const idx = mock.events.findIndex((e) => e.type === h);
    assert.ok(idx >= 0 && idx < connectIdx, `${h} must be registered before connect()`);
  }

  // AF-05: Initial theme & CSS variables applied; live host context change applies theme & vars
  assert.deepEqual(appliedThemes, ['dark']);
  assert.deepEqual(appliedVars, [{ '--color-background-primary': '#07080d' }]);
  mock.app.onhostcontextchanged({ theme: 'light', styles: { variables: { '--color-background-primary': '#eef1f7' } } });
  assert.deepEqual(appliedThemes, ['dark', 'light']);
  assert.equal(appliedVars.length, 2);

  // AF-04: Bootstrap & cue loading MUST NOT call updateModelContext
  assert.equal(mock.contextUpdates.length, 0);

  // Push handlers: ontoolinput -> loading, ontoolcancelled -> cancelled, ontoolresult -> updates tab/focusMs
  mock.app.ontoolinput({ arguments: { tab: 'notes', tMs: 12000 } });
  assert.equal(controller.getState().loading, true);
  assert.equal(controller.getState().tab, 'notes');
  mock.app.ontoolcancelled();
  assert.equal(controller.getState().cancelled, true);
  assert.equal(controller.getState().loading, false);
  mock.app.ontoolresult({ structuredContent: { ok: true, tab: 'cues', focusMs: 5000, activeCourseId: 'c1' } });
  assert.equal(controller.getState().tab, 'cues');
  assert.equal(controller.getState().focusMs, 5000);

  // Polling live events must not trigger updateModelContext
  await controller.pollLive();
  assert.equal(mock.contextUpdates.length, 0);

  // Explicit cue selection DOES call updateModelContext with text + resource_link
  await controller.toggleCue('cue-1');
  assert.equal(mock.contextUpdates.length, 1);
  assert.equal(mock.contextUpdates[0].content.length, 2);
  assert.equal(mock.contextUpdates[0].content[0].type, 'text');
  assert.match(mock.contextUpdates[0].content[0].text, /\[LiveDub 课程上下文\]/);
  assert.match(mock.contextUpdates[0].content[0].text, /Hello/);
  assert.deepEqual(mock.contextUpdates[0].content[1], {
    type: 'resource_link',
    uri: 'livedub://course/c1/summary',
    name: 'Test Course Summary',
    mimeType: 'text/markdown',
  });

  // Explicit selectCues([...]) updates model context with text + resource_link
  await controller.selectCues(['cue-1', 'cue-2']);
  assert.equal(mock.contextUpdates.length, 2);
  assert.equal(mock.contextUpdates[1].content.length, 2);
  assert.equal(mock.contextUpdates[1].content[0].type, 'text');
  assert.match(mock.contextUpdates[1].content[0].text, /Hello/);
  assert.match(mock.contextUpdates[1].content[0].text, /World/);
  assert.deepEqual(mock.contextUpdates[1].content[1], {
    type: 'resource_link',
    uri: 'livedub://course/c1/summary',
    name: 'Test Course Summary',
    mimeType: 'text/markdown',
  });

  // Explicit clear calls updateModelContext({ content: [] })
  await controller.clearSelection();
  assert.equal(mock.contextUpdates.length, 3);
  assert.deepEqual(mock.contextUpdates[2], { content: [] });

  // One-click study prompts invoke sendMessage
  await controller.sendStudyPrompt('feynman');
  await controller.sendStudyPrompt('code');
  await controller.sendStudyPrompt('quiz');
  assert.equal(mock.messagesSent.length, 3);
  assert.match(mock.messagesSent[0].content[0].text, /费曼学习法/);
  assert.match(mock.messagesSent[1].content[0].text, /代码练习/);
  assert.match(mock.messagesSent[2].content[0].text, /3 道概念检测题/);

  // Eager note save calls app_save_note immediately
  await controller.saveNote({ tMs: 1000, body: 'Eager note' });
  assert.ok(mock.toolCalls.some((c) => c.name === 'app_save_note'));

  // AF-04: toggle-aux-pane handles -32601 gracefully with toast fallback
  const mock32601 = createMockApp({
    requestImpl: async () => {
      const err = new Error('Method not found');
      err.code = -32601;
      throw err;
    },
  });
  const ctrl32601 = createController({
    app: mock32601.app,
    applyDocumentTheme: () => {},
    applyHostStyleVariables: () => {},
  });
  await ctrl32601.init();
  const exportRes1 = await ctrl32601.exportAndOpenMarkdown();
  assert.equal(exportRes1.ok, true);
  assert.ok(ctrl32601.getState().toasts.some((t) => /导出/.test(t.title)));

  // AF-04: toggle-aux-pane handles { isError: true } gracefully with toast fallback
  const mockIsErr = createMockApp({
    requestImpl: async () => ({ isError: true }),
  });
  const ctrlIsErr = createController({
    app: mockIsErr.app,
    applyDocumentTheme: () => {},
    applyHostStyleVariables: () => {},
  });
  await ctrlIsErr.init();
  const exportRes2 = await ctrlIsErr.exportAndOpenMarkdown();
  assert.equal(exportRes2.ok, true);
  assert.ok(ctrlIsErr.getState().toasts.some((t) => /导出/.test(t.title)));

  // AF-03: Global surface without message / updateModelContext caps blocks those calls cleanly
  const globalMock = createMockApp({ capabilities: { serverTools: {}, openLinks: {} } });
  const globalCtrl = createController({
    app: globalMock.app,
    applyDocumentTheme: () => {},
    applyHostStyleVariables: () => {},
  });
  await globalCtrl.init();
  assert.equal(globalCtrl.getState().capabilities.isGlobalSurface, true);
  await globalCtrl.toggleCue('cue-1');
  assert.equal(globalMock.contextUpdates.length, 0);
  await globalCtrl.selectCues(['cue-1', 'cue-2']);
  assert.equal(globalMock.contextUpdates.length, 0);
  await globalCtrl.clearSelection();
  assert.equal(globalMock.contextUpdates.length, 0);
  await globalCtrl.sendStudyPrompt('feynman');
  assert.equal(globalMock.messagesSent.length, 0);
});

test('app-controller v1.2: toggleChapterCompleted, renameCourse, deleteCourse, saveLiveAsCourse, jumpToCueTimestamp, sendLiveSummaryPrompt', async () => {
  const { createController } = await import('../plugins/agy/frontend/src/app-controller.mjs');

  const multiPageCues = Array.from({ length: 120 }, (_, i) => ({
    id: `cue-${i + 1}`,
    t0Ms: i * 2000,
    t1Ms: i * 2000 + 1800,
    src: `English line ${i + 1}`,
    dst: `中文字幕 ${i + 1}`,
  }));

  let currentCourseTitle = 'Course One';
  let completedChapterIds = ['ch-1'];
  let deletedIds = new Set();
  let bootstrapCalls = 0;
  const toolCalls = [];
  const messagesSent = [];

  const mockApp = {
    ontoolinput: null,
    ontoolresult: null,
    ontoolcancelled: null,
    onhostcontextchanged: null,
    async connect() {},
    getHostContext() { return { theme: 'light' }; },
    getHostCapabilities() { return { message: {}, updateModelContext: {}, serverTools: {} }; },
    async sendMessage(params) {
      messagesSent.push(params);
      return {};
    },
    async updateModelContext() { return {}; },
    async callServerTool({ name, arguments: args }) {
      toolCalls.push({ name, args });
      if (name === 'app_get_bootstrap') {
        bootstrapCalls += 1;
        const courses = [
          ...(!deletedIds.has('c1')
            ? [{ id: 'c1', title: currentCourseTitle, cueCount: 120, completedChapterCount: completedChapterIds.length }]
            : []),
          { id: 'c2', title: 'Course Two', cueCount: 10, completedChapterCount: 0 },
          ...(args?.courseId === 'live-1'
            ? [{ id: 'live-1', title: 'Live Lecture', sourceType: 'live', cueCount: 2, completedChapterCount: 0 }]
            : []),
        ];
        const targetId = args?.courseId && !deletedIds.has(args.courseId)
          ? args.courseId
          : courses[0]?.id ?? null;
        return {
          structuredContent: {
            ok: true,
            courses,
            activeCourse: targetId
              ? {
                  id: targetId,
                  title: targetId === 'live-1' ? 'Live Lecture' : (targetId === 'c1' ? currentCourseTitle : 'Course Two'),
                  cueCount: targetId === 'c1' ? 120 : 2,
                  durationMs: targetId === 'c1' ? 240000 : 4000,
                  chapters: [
                    { id: 'ch-1', title: '第 1 节', startMs: 0, endMs: 120000 },
                    { id: 'ch-2', title: '第 2 节', startMs: 120000, endMs: 240000 },
                  ],
                  progress: { completedChapterIds: [...completedChapterIds] },
                }
              : null,
            notes: [],
            glossary: { global: [], byCourse: {} },
            flashcardsSummary: { total: 0, dueCount: 0, boxCounts: {} },
            settings: { theme: 'auto', langFrom: 'en', langTo: 'zh', engineUrl: 'http://127.0.0.1:8787', obsidian: { enabled: false } },
            live: { engineOnline: true, activeSessions: 1, latestSeq: 2 },
          },
        };
      }
      if (name === 'app_list_cues') {
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 50;
        const filtered = args.query
          ? multiPageCues.filter((c) => c.src.includes(args.query))
          : multiPageCues;
        return {
          structuredContent: {
            ok: true,
            courseId: args.courseId,
            total: filtered.length,
            offset,
            limit,
            items: filtered.slice(offset, offset + limit),
          },
        };
      }
      if (name === 'app_manage_course') {
        if (args.action === 'set_progress') {
          completedChapterIds = [...(args.completedChapterIds || [])];
          return {
            structuredContent: {
              ok: true,
              action: 'set_progress',
              courseId: args.courseId,
              progress: { completedChapterIds: [...completedChapterIds] },
            },
          };
        }
        if (args.action === 'rename') {
          currentCourseTitle = args.title;
          return { structuredContent: { ok: true, action: 'rename', courseId: args.courseId, title: args.title } };
        }
        if (args.action === 'delete') {
          deletedIds.add(args.courseId);
          return { structuredContent: { ok: true, action: 'delete', deleted: true, courseId: args.courseId } };
        }
      }
      if (name === 'import_course') {
        return {
          structuredContent: {
            ok: true,
            courseId: 'live-1',
            title: args.title || 'Live Lecture',
            sourceType: 'live',
            cueCount: 2,
            chapterCount: 1,
          },
        };
      }
      return { structuredContent: { ok: true } };
    },
  };

  const controller = createController({ app: mockApp });
  await controller.init();
  assert.equal(controller.getState().activeCourseId, 'c1');

  // 1. toggleChapterCompleted
  await controller.toggleChapterCompleted('ch-2');
  const setProgCall = toolCalls.find((c) => c.name === 'app_manage_course' && c.args.action === 'set_progress');
  assert.ok(setProgCall, 'should call app_manage_course with action set_progress');
  assert.deepEqual(setProgCall.args.completedChapterIds, ['ch-1', 'ch-2']);
  assert.deepEqual(controller.getState().activeCourse.progress.completedChapterIds, ['ch-1', 'ch-2']);

  await controller.toggleChapterCompleted('ch-1');
  assert.deepEqual(controller.getState().activeCourse.progress.completedChapterIds, ['ch-2']);

  // 2. renameCourse
  await controller.renameCourse('Renamed Course One');
  const renameCall = toolCalls.find((c) => c.name === 'app_manage_course' && c.args.action === 'rename');
  assert.ok(renameCall, 'should call app_manage_course with action rename');
  assert.equal(renameCall.args.title, 'Renamed Course One');
  assert.equal(controller.getState().activeCourse.title, 'Renamed Course One');

  // 3. jumpToCueTimestamp (with active search query + multi-page seek)
  controller.setTab('notes');
  await controller.loadCues(0, 'line 1');
  assert.equal(controller.getState().cuesPage.query, 'line 1');
  await controller.jumpToCueTimestamp(210000); // cue-106 -> offset 100
  assert.equal(controller.getState().tab, 'cues');
  assert.equal(controller.getState().focusMs, 210000);
  assert.equal(controller.getState().cuesPage.query, '');
  assert.equal(controller.getState().cuesPage.offset, 100);
  assert.ok(controller.getState().cuesPage.items.some((c) => c.t0Ms <= 210000 && c.t1Ms >= 210000));

  // 4. sendLiveSummaryPrompt
  controller.setState((prev) => ({
    ...prev,
    liveEvents: [
      { seq: 1, type: 'segment', id: 's1', t0Ms: 1000, t1Ms: 3000, ts: 1000, text: 'Live speech' },
      { seq: 2, type: 'translation', id: 's1', ts: 1200, text: '实时演讲', final: true },
    ],
  }));
  await controller.sendLiveSummaryPrompt();
  assert.equal(messagesSent.length, 1);
  assert.match(messagesSent[0].content[0].text, /Live speech/);

  // 5. saveLiveAsCourse
  await controller.saveLiveAsCourse('My Live Class');
  const importLiveCall = toolCalls.find((c) => c.name === 'import_course');
  assert.ok(importLiveCall, 'should call import_course');
  assert.equal(importLiveCall.args.source, 'live');
  assert.equal(importLiveCall.args.format, 'live');
  assert.equal(importLiveCall.args.title, 'My Live Class');
  assert.equal(controller.getState().activeCourseId, 'live-1');

  // 6. deleteCourse reloads bootstrap
  const beforeDeleteBootstrap = bootstrapCalls;
  await controller.deleteCourse('c1');
  const deleteCall = toolCalls.find((c) => c.name === 'app_manage_course' && c.args.action === 'delete');
  assert.ok(deleteCall, 'should call app_manage_course with action delete');
  assert.equal(deleteCall.args.courseId, 'c1');
  assert.ok(bootstrapCalls > beforeDeleteBootstrap, 'deleteCourse must reload bootstrap');
});

test('app-controller v1.3: searchLibrary, openSearchResult, exportAnkiTsv (-32601 fallback)', async () => {
  const { createController } = await import('../plugins/agy/frontend/src/app-controller.mjs');

  const toolCalls = [];
  let activeCourseId = 'c1';
  const c2Cues = Array.from({ length: 70 }, (_, i) => ({
    id: `c2-cue-${i + 1}`,
    t0Ms: i * 1000,
    t1Ms: i * 1000 + 800,
    src: `Course 2 line ${i + 1}`,
    dst: `课程2台词 ${i + 1}`,
  }));

  const makeMockApp = (requestImpl) => ({
    ontoolinput: null,
    ontoolresult: null,
    ontoolcancelled: null,
    onhostcontextchanged: null,
    async connect() {},
    getHostContext() { return { theme: 'light' }; },
    getHostCapabilities() { return { message: {}, updateModelContext: {}, serverTools: {} }; },
    async updateModelContext() { return {}; },
    async sendMessage() { return {}; },
    async request(req, _schema) {
      if (requestImpl) return requestImpl(req);
      return {};
    },
    async callServerTool({ name, arguments: args }) {
      toolCalls.push({ name, args });
      if (name === 'app_get_bootstrap') {
        activeCourseId = args?.courseId || 'c1';
        return {
          structuredContent: {
            ok: true,
            courses: [
              { id: 'c1', title: 'Course One', cueCount: 10 },
              { id: 'c2', title: 'Course Two', cueCount: 70 },
            ],
            activeCourse: {
              id: activeCourseId,
              title: activeCourseId === 'c2' ? 'Course Two' : 'Course One',
              cueCount: activeCourseId === 'c2' ? 70 : 10,
              chapters: [],
            },
            notes: activeCourseId === 'c2'
              ? [{ id: 'n-c2-1', courseId: 'c2', tMs: 5000, title: 'Note C2', body: 'Body C2' }]
              : [],
            glossary: { global: [{ src: 'backprop', dst: '反向传播' }], byCourse: {} },
            flashcardsSummary: { total: 0, dueCount: 0, boxCounts: {} },
            settings: { theme: 'auto', langFrom: 'en', langTo: 'zh', engineUrl: 'http://127.0.0.1:8787', obsidian: { enabled: false } },
            live: { engineOnline: false, activeSessions: 0, latestSeq: 0 },
          },
        };
      }
      if (name === 'app_list_cues') {
        const offset = args.offset ?? 0;
        const limit = args.limit ?? 50;
        const list = args.courseId === 'c2' ? c2Cues : [{ id: 'c1-cue-1', t0Ms: 1000, t1Ms: 2000, src: 'Intro', dst: '介绍' }];
        return {
          structuredContent: {
            ok: true,
            courseId: args.courseId,
            total: list.length,
            offset,
            limit,
            items: list.slice(offset, offset + limit),
          },
        };
      }
      if (name === 'search_study_library') {
        return {
          structuredContent: {
            ok: true,
            query: args.query,
            scope: args.scope || 'all',
            totalHits: 4,
            results: [
              { type: 'cue', courseId: 'c2', courseTitle: 'Course Two', id: 'c2-cue-60', tMs: 59000, snippet: 'Course 2 line 60', matchField: 'src' },
              { type: 'note', courseId: 'c2', courseTitle: 'Course Two', id: 'n-c2-1', tMs: 5000, title: 'Note C2', snippet: 'Body C2', matchField: 'body' },
              { type: 'card', courseId: 'c1', courseTitle: 'Course One', id: 'card-1', snippet: 'Q1', matchField: 'front' },
              { type: 'glossary', courseId: null, courseTitle: '全局术语表', snippet: 'backprop = 反向传播', matchField: 'src' },
            ],
            truncated: false,
          },
        };
      }
      if (name === 'app_manage_flashcards') {
        if (args.action === 'export_anki_tsv') {
          return {
            structuredContent: {
              ok: true,
              action: 'export_anki_tsv',
              courseId: args.courseId,
              cardCount: 3,
              path: '/tmp/course-one-flashcards-2026-12-07.tsv',
              uri: 'file:///tmp/course-one-flashcards-2026-12-07.tsv',
              bytes: 256,
              preview: '#separator:tab\n#html:false\n',
            },
          };
        }
        return { structuredContent: { ok: true, cards: [] } };
      }
      return { structuredContent: { ok: true } };
    },
  });

  const controller = createController({ app: makeMockApp() });
  await controller.init();
  assert.equal(controller.getState().activeCourseId, 'c1');

  // 1. searchLibrary calls search_study_library({ query, scope, limit: 30 }) and populates state.librarySearch
  controller.setState((prev) => ({
    ...prev,
    modals: { ...prev.modals, searchOpen: true },
  }));
  const searchRes = await controller.searchLibrary('gradient', 'cues');
  assert.ok(searchRes);
  const searchCall = toolCalls.find((c) => c.name === 'search_study_library');
  assert.ok(searchCall, 'should call search_study_library');
  assert.deepEqual(searchCall.args, { query: 'gradient', scope: 'cues', limit: 30 });
  assert.equal(controller.getState().librarySearch.query, 'gradient');
  assert.equal(controller.getState().librarySearch.scope, 'cues');
  assert.equal(controller.getState().librarySearch.totalHits, 4);
  assert.equal(controller.getState().librarySearch.results.length, 4);

  // 2. openSearchResult: cue -> switches course if different, navigates to cues + jumpToCueTimestamp, closes modal
  await controller.openSearchResult({ type: 'cue', courseId: 'c2', id: 'c2-cue-60', tMs: 59000 });
  assert.equal(controller.getState().activeCourseId, 'c2');
  assert.equal(controller.getState().tab, 'cues');
  assert.equal(controller.getState().focusMs, 59000);
  assert.equal(controller.getState().modals.searchOpen, false);
  assert.equal(controller.getState().cuesPage.offset, 50);

  // 3. openSearchResult: note -> navigates to notes + sets editingNoteId, closes modal
  controller.setState((prev) => ({ ...prev, modals: { ...prev.modals, searchOpen: true } }));
  await controller.openSearchResult({ type: 'note', courseId: 'c2', id: 'n-c2-1', tMs: 5000 });
  assert.equal(controller.getState().tab, 'notes');
  assert.equal(controller.getState().editingNoteId, 'n-c2-1');
  assert.equal(controller.getState().modals.searchOpen, false);

  // 4. openSearchResult: card -> switches back to c1 & opens cards tab
  await controller.openSearchResult({ type: 'card', courseId: 'c1', id: 'card-1' });
  assert.equal(controller.getState().activeCourseId, 'c1');
  assert.equal(controller.getState().tab, 'cards');

  // 5. openSearchResult: glossary (global hit with courseId: null) -> opens glossary tab without crashing
  await controller.openSearchResult({ type: 'glossary', courseId: null });
  assert.equal(controller.getState().tab, 'glossary');

  // 6. exportAnkiTsv: calls app_manage_flashcards + attempts toggle-aux-pane with -32601 graceful fallback toast
  const auxRequests = [];
  const ctrl32601 = createController({
    app: makeMockApp(async (req) => {
      auxRequests.push(req);
      const err = new Error('Method not found');
      err.code = -32601;
      throw err;
    }),
  });
  await ctrl32601.init();
  const exportRes = await ctrl32601.exportAnkiTsv();
  assert.equal(exportRes.ok, true);
  assert.equal(exportRes.cardCount, 3);
  assert.ok(auxRequests.some((r) => r.method === 'com.google.antigravity/toggle-aux-pane' && r.params?.uri === 'file:///tmp/course-one-flashcards-2026-12-07.tsv'));
  assert.ok(ctrl32601.getState().toasts.some((t) => /Anki|TSV/.test(t.title)));
});

// ---------------------------------------------------------------------------
// 3. Built single-file UI artifact assertions (AF-01, AF-05, AF-06)
// ---------------------------------------------------------------------------

test('frontend pure modules (state, prompts, app-controller) have zero bare npm imports for CI', () => {
  const pureFiles = ['state.mjs', 'prompts.mjs', 'app-controller.mjs'];
  for (const name of pureFiles) {
    const src = fs.readFileSync(path.join(FRONTEND_DIR, 'src', name), 'utf8');
    const imports = [...src.matchAll(/^\s*import\b[\s\S]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    for (const spec of imports) {
      assert.ok(
        spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('node:'),
        `${name} must not have bare npm import "${spec}"`,
      );
    }
  }
});

test('built single-file artifact plugins/agy/ui/study.html satisfies AF-01 and AF-05 invariants', () => {
  assert.ok(fs.existsSync(STUDY_HTML), `Expected built UI at ${STUDY_HTML}`);
  const stat = fs.statSync(STUDY_HTML);
  assert.ok(stat.size > 1024, 'study.html must be non-empty');
  assert.ok(stat.size < 10 * 1024 * 1024, `study.html (${stat.size} B) must be < 10 MiB`);

  const html = fs.readFileSync(STUDY_HTML, 'utf8');
  assert.match(html, /^<!doctype html>/i, 'must start with HTML5 doctype');

  // Zero external script/link/@import
  assert.doesNotMatch(html, /<script\b[^>]*\bsrc\s*=/i, 'must not reference external <script src=...>');
  assert.doesNotMatch(html, /<link\b[^>]*\bhref\s*=\s*["']?https?:/i, 'must not reference external <link href=http...>');
  assert.doesNotMatch(html, /@import\s+url\s*\(/i, 'must not contain @import url(...)');

  // Zero browser storage APIs
  assert.doesNotMatch(html, /\blocalStorage\b/, 'must not use localStorage');
  assert.doesNotMatch(html, /\bsessionStorage\b/, 'must not use sessionStorage');
  assert.doesNotMatch(html, /\bindexedDB\b/, 'must not use indexedDB');
  assert.doesNotMatch(html, /\bdocument\.cookie\b/, 'must not use document.cookie');

  // Design tokens & host CSS variables (AF-05)
  assert.match(html, /--color-background-primary/);
  assert.match(html, /--color-text-primary/);
  assert.match(html, /:focus-visible/);
  assert.match(html, /prefers-reduced-motion/);
  assert.match(html, /tabular-nums/);
  assert.match(html, /min-height:\s*32px/);

  // Accessible ARIA roles, keyboard nav & live region (AF-05)
  assert.match(html, /role="tablist"/);
  assert.match(html, /role="tab"/);
  assert.match(html, /role="tabpanel"/);
  assert.match(html, /aria-live="polite"/);
  assert.match(html, /ArrowRight/);
  assert.match(html, /ArrowLeft/);

  // v1.2 & v1.3 UX assertions
  assert.ok(stat.size < 500 * 1024, `study.html (${stat.size} B) must stay < 500 KiB`);
  assert.doesNotMatch(html, /\bwindow\.confirm\s*\(/, 'must never use window.confirm()');
  const decodedHtml = html.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  assert.match(decodedHtml, /app_manage_course/);
  assert.match(decodedHtml, /保存直播为课程/);
  assert.match(decodedHtml, /问 Agent 刚才讲了什么/);
  assert.match(decodedHtml, /确认删除/);
  assert.match(decodedHtml, /search_study_library/);
  assert.match(decodedHtml, /export_anki_tsv/);
  assert.match(decodedHtml, /导出 Anki \(TSV\)/);
  assert.match(decodedHtml, /跨库搜索/);
});

test('AF-06: built study.html boots cleanly in node:vm, renders #app, and sends ui/initialize via postMessage', async () => {
  const html = fs.readFileSync(STUDY_HTML, 'utf8');
  const match = html.match(/<script>([\s\S]*?)<\/script>/i);
  assert.ok(match && match[1], 'study.html must contain an inline <script> bundle');
  const bundleCode = match[1].replace(/<\\\/script/gi, '</script');

  const createMockNode = (nodeType, tagName = '') => {
    const node = {
      nodeType,
      tagName: tagName ? tagName.toUpperCase() : undefined,
      id: '',
      className: '',
      value: '',
      textContent: '',
      checked: false,
      disabled: false,
      selected: false,
      hidden: false,
      isConnected: true,
      style: {
        setProperty() {},
      },
      dataset: {},
      attributes: {},
      children: [],
      childNodes: [],
      listeners: new Map(),
      parentNode: null,
      setAttribute(k, v) {
        this.attributes[k] = String(v);
        if (k === 'id') this.id = String(v);
        if (k === 'class') this.className = String(v);
      },
      getAttribute(k) {
        if (k === 'id') return this.id || null;
        return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null;
      },
      addEventListener(type, fn) {
        if (!this.listeners.has(type)) this.listeners.set(type, new Set());
        this.listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        this.listeners.get(type)?.delete(fn);
      },
      appendChild(child) {
        if (child && typeof child === 'object') {
          child.parentNode = this;
          this.childNodes.push(child);
          if (child.nodeType === 1) this.children.push(child);
        }
        return child;
      },
      replaceChildren(...nodes) {
        this.childNodes = [];
        this.children = [];
        for (const n of nodes) this.appendChild(n);
      },
      contains(target) {
        if (target === this) return true;
        return this.childNodes.some((c) => typeof c.contains === 'function' && c.contains(target));
      },
      focus() {},
      select() {},
      getBoundingClientRect() {
        return { width: 800, height: 600, top: 0, left: 0, right: 800, bottom: 600 };
      },
    };
    return node;
  };

  const rootEl = createMockNode(1, 'div');
  rootEl.id = 'app';
  const docEl = createMockNode(1, 'html');
  const bodyEl = createMockNode(1, 'body');
  const headEl = createMockNode(1, 'head');
  bodyEl.appendChild(rootEl);

  const findById = (node, id) => {
    if (!node) return null;
    if (node.id === id) return node;
    for (const child of node.childNodes || []) {
      const hit = findById(child, id);
      if (hit) return hit;
    }
    return null;
  };

  const docListeners = new Map();
  const mockDocument = {
    documentElement: docEl,
    body: bodyEl,
    head: headEl,
    activeElement: null,
    createElement(tag) {
      return createMockNode(1, tag);
    },
    createElementNS(_ns, tag) {
      return createMockNode(1, tag);
    },
    createTextNode(text) {
      const txt = createMockNode(3);
      txt.textContent = String(text);
      return txt;
    },
    getElementById(id) {
      return findById(docEl, id) || findById(bodyEl, id) || findById(headEl, id);
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const postedMessages = [];
  const winListeners = new Map();
  const activeTimers = new Set();

  const mockWindow = {
    document: mockDocument,
    innerWidth: 1024,
    innerHeight: 768,
    location: { href: 'about:blank' },
    parent: {
      postMessage(msg, targetOrigin) {
        postedMessages.push({ msg, targetOrigin });
      },
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb) {
      const id = setTimeout(() => cb(Date.now()), 0);
      id.unref?.();
      activeTimers.add(id);
      return id;
    },
    cancelAnimationFrame(id) {
      clearTimeout(id);
      activeTimers.delete(id);
    },
    ResizeObserver: class {
      observe() {}
      disconnect() {}
    },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  };
  mockWindow.window = mockWindow;
  mockWindow.self = mockWindow;
  mockWindow.globalThis = mockWindow;

  const trackedSetTimeout = (fn, ms, ...args) => {
    const id = setTimeout(fn, ms, ...args);
    id.unref?.();
    activeTimers.add(id);
    return id;
  };
  const trackedClearTimeout = (id) => {
    clearTimeout(id);
    activeTimers.delete(id);
  };
  const trackedSetInterval = (fn, ms, ...args) => {
    const id = setInterval(fn, ms, ...args);
    id.unref?.();
    activeTimers.add(id);
    return id;
  };
  const trackedClearInterval = (id) => {
    clearInterval(id);
    activeTimers.delete(id);
  };

  const uncaughtErrors = [];
  const context = vm.createContext({
    ...mockWindow,
    console: {
      log() {},
      info() {},
      debug() {},
      warn() {},
      error(...args) {
        uncaughtErrors.push(args.map(String).join(' '));
      },
    },
    setTimeout: trackedSetTimeout,
    clearTimeout: trackedClearTimeout,
    setInterval: trackedSetInterval,
    clearInterval: trackedClearInterval,
    queueMicrotask,
    Promise,
    AbortController,
    AbortSignal,
    URL,
    URLSearchParams,
    TextEncoder,
    TextDecoder,
    crypto,
    Error,
    TypeError,
    RangeError,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Array,
    Object,
    String,
    Number,
    Boolean,
    JSON,
    Math,
    Date,
    RegExp,
  });

  try {
    vm.runInContext(bundleCode, context, { filename: 'study.html#inline-script' });
    // Flush microtasks so App.connect() -> PostMessageTransport.send(ui/initialize) fires
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.deepEqual(uncaughtErrors, [], `Unexpected console/uncaught errors during boot: ${uncaughtErrors.join('; ')}`);
    assert.ok(rootEl.children.length > 0, '#app root element must receive rendered child nodes');
    assert.ok(
      postedMessages.some((entry) => entry.msg?.jsonrpc === '2.0' && entry.msg?.method === 'ui/initialize'),
      `Expected window.parent.postMessage to receive JSON-RPC ui/initialize; got: ${JSON.stringify(postedMessages)}`,
    );
  } finally {
    for (const id of activeTimers) {
      clearTimeout(id);
      clearInterval(id);
    }
  }
});

test('app-controller v1.4 (causal graph): scanCausalCandidates, acceptCausalCandidate, causalToFlashcard, exportCausalMermaid, sendCausalExtractPrompt, openSearchResult causal', async () => {
  const { createController } = await import('../plugins/agy/frontend/src/app-controller.mjs');
  const { setCausalLinksInState, setCausalCandidatesInState } = await import('../plugins/agy/frontend/src/state.mjs');

  const toolCalls = [];
  const messages = [];
  const paneRequests = [];
  const sampleLink = {
    id: 'cl-1',
    relation: 'derives',
    relationLabel: '推导得出',
    cause: { cueId: 'cue-1', tMs: 1000, quote: 'Hello', label: 'A' },
    effect: { cueId: 'cue-2', tMs: 4000, quote: 'World', label: 'B' },
    evidence: 'therefore',
    verified: true,
    crossChapter: false,
  };

  const mockApp = {
    async connect() {},
    getHostContext() { return { theme: 'light' }; },
    getHostCapabilities() { return { message: {}, updateModelContext: {}, serverTools: {} }; },
    async callServerTool({ name, arguments: args }) {
      toolCalls.push({ name, args });
      if (name === 'app_get_bootstrap') {
        return {
          structuredContent: {
            ok: true,
            courses: [{ id: 'c1', title: 'Causal UI Test', cueCount: 2, causalLinkCount: 1 }],
            activeCourse: { id: 'c1', title: 'Causal UI Test', cueCount: 2, chapters: [] },
            notes: [],
            glossary: { global: [], byCourse: {} },
            flashcardsSummary: { total: 0, dueCount: 0, boxCounts: {} },
            causalSummary: { total: 1, verifiedCount: 1, crossChapterCount: 0 },
            settings: { theme: 'auto', langFrom: 'en', langTo: 'zh', engineUrl: 'http://127.0.0.1:8787', obsidian: { enabled: false } },
            live: { engineOnline: false, activeSessions: 0, latestSeq: 0 },
          },
        };
      }
      if (name === 'app_list_cues') {
        return {
          structuredContent: {
            ok: true,
            courseId: 'c1',
            total: 2,
            offset: 0,
            limit: 50,
            items: [
              { id: 'cue-1', t0Ms: 1000, t1Ms: 3000, src: 'Hello', dst: '你好' },
              { id: 'cue-2', t0Ms: 4000, t1Ms: 7000, src: 'World', dst: '世界' },
            ],
          },
        };
      }
      if (name === 'app_manage_causal') {
        if (args.action === 'list') {
          return { structuredContent: { ok: true, links: [sampleLink], summary: { total: 1, verifiedCount: 1, crossChapterCount: 0 } } };
        }
        if (args.action === 'candidates') {
          return {
            structuredContent: {
              ok: true,
              count: 1,
              candidates: [
                {
                  relation: 'motivates',
                  relationLabel: '动机引出',
                  cause: { cueId: 'cue-1', tMs: 1000, quote: 'Hello', label: 'A' },
                  effect: { cueId: 'cue-2', tMs: 4000, quote: 'World', label: 'B' },
                  evidence: 'to solve',
                },
              ],
            },
          };
        }
        if (args.action === 'upsert') {
          return {
            structuredContent: {
              ok: true,
              link: { ...args.link, id: 'cl-2', relationLabel: '动机引出', verified: true },
              summary: { total: 2, verifiedCount: 2, crossChapterCount: 0 },
            },
          };
        }
        if (args.action === 'to_flashcard') {
          return {
            structuredContent: {
              ok: true,
              created: true,
              card: { id: 'card-cl-1', front: 'Why A -> B?', back: 'Evidence', box: 1, nextReviewAt: new Date().toISOString() },
            },
          };
        }
        if (args.action === 'export_mermaid') {
          return {
            structuredContent: {
              ok: true,
              path: '/tmp/c1-causal.md',
              uri: 'file:///tmp/c1-causal.md',
              mermaid: 'flowchart LR',
              linkCount: 2,
            },
          };
        }
      }
      return { structuredContent: { ok: true } };
    },
    async sendMessage(msg) {
      messages.push(msg);
      return {};
    },
    async request(req) {
      paneRequests.push(req);
      return {};
    },
  };

  const controller = createController({ app: mockApp });
  await controller.init();
  assert.equal(controller.getState().causalLinks.length, 1);

  const cands = await controller.scanCausalCandidates();
  assert.equal(cands.length, 1);
  assert.equal(controller.getState().causalCandidates.length, 1);

  const accepted = await controller.acceptCausalCandidate(cands[0]);
  assert.equal(accepted.id, 'cl-2');
  assert.equal(controller.getState().causalLinks.length, 2);
  assert.equal(controller.getState().causalCandidates.length, 0);

  const card = await controller.causalToFlashcard('cl-1');
  assert.equal(card.id, 'card-cl-1');
  assert.ok(controller.getState().flashcards.some((c) => c.id === 'card-cl-1'));

  const exp = await controller.exportCausalMermaid();
  assert.equal(exp.ok, true);
  assert.equal(paneRequests[0]?.method, 'com.google.antigravity/toggle-aux-pane');

  const promptRes = await controller.sendCausalExtractPrompt();
  assert.equal(promptRes.ok, true);
  assert.match(messages[0].content[0].text, /manage_causal_graph/);

  // Pure reducers sanity
  let st = setCausalCandidatesInState(controller.getState(), cands);
  st = setCausalLinksInState(st, [sampleLink]);
  assert.equal(st.causalLinks.length, 1);

  await controller.openSearchResult({ type: 'causal', courseId: 'c1', id: 'cl-1', tMs: 1000 });
  assert.equal(controller.getState().tab, 'causal');
});
