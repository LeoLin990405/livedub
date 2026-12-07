import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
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

// ---------------------------------------------------------------------------
// 3. Built single-file UI artifact assertions (AF-01, AF-05)
// ---------------------------------------------------------------------------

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

  // v1.2 Deep Study UX Polish assertions
  assert.ok(stat.size < 500 * 1024, `study.html (${stat.size} B) must stay < 500 KiB`);
  assert.doesNotMatch(html, /\bwindow\.confirm\s*\(/, 'must never use window.confirm()');
  const decodedHtml = html.replace(/\\u([0-9a-fA-F]{4})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
  assert.match(decodedHtml, /app_manage_course/);
  assert.match(decodedHtml, /保存直播为课程/);
  assert.match(decodedHtml, /问 Agent 刚才讲了什么/);
  assert.match(decodedHtml, /确认删除/);
});
