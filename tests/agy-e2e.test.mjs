import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { startServer } from '../engine/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INSTALLER_SCRIPT = path.join(ROOT, 'scripts', 'install-agy-plugin.mjs');
const DEMO_SRT = path.join(ROOT, 'demo', 'bilingual.srt');
const DEMO_JSONL = path.join(ROOT, 'demo', 'session.jsonl');
const SOURCE_STUDY_HTML = path.join(ROOT, 'plugins', 'agy', 'ui', 'study.html');

function makeTempDir(prefix = 'livedub-e2e-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

class McpStdioClient {
  constructor(serverPath, args = [], { cwd = os.tmpdir(), env = {} } = {}) {
    this.proc = spawn(process.execPath, [serverPath, ...args], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = '';
    this.buffer = '';
    this.nonJsonStdout = [];

    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          if (msg && Object.prototype.hasOwnProperty.call(msg, 'id') && this.pending.has(msg.id)) {
            const { resolve } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            resolve(msg);
          }
        } catch {
          this.nonJsonStdout.push(line);
        }
      }
    });

    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data', (chunk) => {
      this.stderr += chunk;
    });

    this.proc.on('exit', (code, signal) => {
      for (const [id, entry] of this.pending.entries()) {
        entry.reject?.(new Error(`MCP server exited early (code=${code}, signal=${signal}): ${this.stderr}`));
        this.pending.delete(id);
      }
    });
  }

  request(method, params = undefined, timeoutMs = 8000) {
    const id = this.nextId++;
    const payload = { jsonrpc: '2.0', id, method };
    if (params !== undefined) payload.params = params;
    return new Promise((resolve, reject) => {
      if (this.proc.exitCode !== null) {
        reject(new Error(`MCP server already exited (code=${this.proc.exitCode}): ${this.stderr}`));
        return;
      }
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP timeout for ${method} (stderr: ${this.stderr})`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
    });
  }

  notify(method, params = undefined) {
    const payload = { jsonrpc: '2.0', method };
    if (params !== undefined) payload.params = params;
    this.proc.stdin.write(`${JSON.stringify(payload)}\n`);
  }

  async callTool(name, args = {}) {
    const res = await this.request('tools/call', { name, arguments: args });
    assert.equal(res.error, undefined, `Unexpected JSON-RPC error on ${name}: ${JSON.stringify(res.error)}`);
    return res.result;
  }

  async close() {
    if (this.proc.exitCode !== null) return;
    this.proc.stdin.end();
    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.proc.kill('SIGKILL');
        resolve();
      }, 1500);
      this.proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}

async function connectStagedClient(stagedRoot, dataDir, cwd) {
  const serverPath = path.join(stagedRoot, 'backend', 'server.mjs');
  const client = new McpStdioClient(serverPath, ['--data-dir', dataDir], { cwd });
  const init = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'e2e-host', version: '1.0.0' },
  });
  assert.ok(init.result?.capabilities?.tools, 'initialize must expose tools capability');
  assert.ok(init.result?.capabilities?.resources, 'initialize must expose resources capability');
  assert.deepEqual(
    init.result?.capabilities?.prompts,
    { listChanged: false },
    'initialize must expose prompts capability',
  );
  client.notify('notifications/initialized');
  return client;
}

function httpRequest(port, reqPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: reqPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch {
            json = null;
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (body != null) req.write(body);
    req.end();
  });
}

function connectWs(url) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    const messages = [];
    socket.addEventListener('open', () => resolve({ socket, messages }));
    socket.addEventListener('message', (ev) => {
      try {
        messages.push(JSON.parse(String(ev.data)));
      } catch {
        messages.push(ev.data);
      }
    });
    socket.addEventListener('error', (err) => reject(new Error(err?.message ?? 'ws error')));
  });
}

async function waitFor(predicate, timeoutMs = 3000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timeout waiting for ${label}`);
}

// ---------------------------------------------------------------------------
// E2E-01: Isolated staging dry-run, install & self-containment verification
// ---------------------------------------------------------------------------
test('E2E-01: install-agy-plugin.mjs stages a self-contained PLUGIN_ROOT outside repo', (t) => {
  const sandbox = makeTempDir('livedub-e2e01-');
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const stagedRoot = path.join(sandbox, 'staged-livedub');

  const dry = spawnSync(process.execPath, [INSTALLER_SCRIPT, '--dest', stagedRoot, '--dry-run'], {
    encoding: 'utf8',
  });
  assert.equal(dry.status, 0, `dry-run failed: ${dry.stderr}`);
  assert.match(dry.stdout, /\[dry-run\] target:/);
  assert.equal(fs.existsSync(stagedRoot), false, 'dry-run must not write staged files');

  const install = spawnSync(process.execPath, [INSTALLER_SCRIPT, '--dest', stagedRoot], {
    encoding: 'utf8',
  });
  assert.equal(install.status, 0, `install failed: ${install.stderr}`);

  const check = spawnSync(process.execPath, [INSTALLER_SCRIPT, '--dest', stagedRoot, '--check'], {
    encoding: 'utf8',
  });
  assert.equal(check.status, 0, `staged check failed: ${check.stderr}`);

  const expectedFiles = [
    'plugin.json',
    'mcp_config.json',
    'assets/logo.svg',
    'skills/livedub-study/SKILL.md',
    'skills/livedub-code-along/SKILL.md',
    'skills/livedub-recall-review/SKILL.md',
    'skills/livedub-live-companion/SKILL.md',
    'backend/server.mjs',
    'backend/mcp-stdio.mjs',
    'backend/store.mjs',
    'backend/importer.mjs',
    'backend/flashcards.mjs',
    'backend/notes-export.mjs',
    'backend/engine-bridge.mjs',
    'backend/shared-imports.mjs',
    'backend/prompts.mjs',
    'backend/resources.mjs',
    'lib/engine/page/parse.mjs',
    'lib/engine/protocol.mjs',
    'lib/studio/jobs-kit.mjs',
    'lib/studio/session-parse.mjs',
    'ui/study.html',
  ];
  assert.equal(expectedFiles.length, 22, 'expected 22 staged plugin files');
  for (const rel of expectedFiles) {
    assert.ok(fs.existsSync(path.join(stagedRoot, rel)), `missing staged file: ${rel}`);
  }
  const stagedSkillDirs = fs.readdirSync(path.join(stagedRoot, 'skills')).sort();
  assert.deepEqual(stagedSkillDirs, [
    'livedub-code-along',
    'livedub-live-companion',
    'livedub-recall-review',
    'livedub-study',
  ]);

  const pluginJson = JSON.parse(fs.readFileSync(path.join(stagedRoot, 'plugin.json'), 'utf8'));
  assert.equal(pluginJson.name, 'livedub');
  assert.equal(pluginJson.logo, './assets/logo.svg');
  assert.equal(pluginJson.mcpServers, './mcp_config.json');

  const mcpConfig = JSON.parse(fs.readFileSync(path.join(stagedRoot, 'mcp_config.json'), 'utf8'));
  assert.equal(mcpConfig.mcpServers?.livedub?.command, 'node');
  assert.deepEqual(mcpConfig.mcpServers?.livedub?.args, [
    '${PLUGIN_ROOT}/backend/server.mjs',
    '--data-dir',
    '${PLUGIN_DATA}',
  ]);

  const uiBytes = fs.statSync(path.join(stagedRoot, 'ui', 'study.html')).size;
  assert.ok(uiBytes > 1000 && uiBytes < 10 * 1024 * 1024, `unexpected UI size: ${uiBytes}`);
});

// ---------------------------------------------------------------------------
// E2E-02 & E2E-03: Full stdio lifecycle outside repo + restart persistence
// ---------------------------------------------------------------------------
test('E2E-02 & E2E-03: staged server runs outside repo and persists all state across restarts', async (t) => {
  const sandbox = makeTempDir('livedub-e2e02-');
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const stagedRoot = path.join(sandbox, 'plugin-root');
  const dataDir = path.join(sandbox, 'plugin-data');
  const outsideCwd = path.join(sandbox, 'outside-cwd');
  fs.mkdirSync(outsideCwd, { recursive: true });

  const install = spawnSync(process.execPath, [INSTALLER_SCRIPT, '--dest', stagedRoot], {
    encoding: 'utf8',
  });
  assert.equal(install.status, 0, install.stderr);

  let srtCourseId;
  let jsonlCourseId;
  let savedNoteId;
  let createdCardId;
  let modelCardId;
  let exportedPath;

  // --- Process 1 (E2E-02) ---
  {
    const client = await connectStagedClient(stagedRoot, dataDir, outsideCwd);
    t.after(() => client.close());

    // 1. tools/list contract (9 model+app + 9 app-only = 18 tools)
    const toolsRes = await client.request('tools/list');
    const tools = toolsRes.result?.tools ?? [];
    assert.equal(tools.length, 18, `expected 18 tools, got ${tools.length}`);

    const modelTools = tools.filter((tool) => tool._meta?.ui?.visibility?.includes('model'));
    const appOnlyTools = tools.filter(
      (tool) => Array.isArray(tool._meta?.ui?.visibility) && !tool._meta.ui.visibility.includes('model'),
    );
    assert.deepEqual(
      modelTools.map((tool) => tool.name).sort(),
      [
        'get_lecture_context',
        'get_live_status',
        'import_course',
        'manage_causal_graph',
        'manage_flashcards',
        'manage_glossary',
        'manage_study_notes',
        'open_study_pane',
        'search_study_library',
      ],
    );
    assert.deepEqual(
      appOnlyTools.map((tool) => tool.name).sort(),
      [
        'app_delete_note',
        'app_get_bootstrap',
        'app_list_cues',
        'app_manage_causal',
        'app_manage_course',
        'app_manage_flashcards',
        'app_poll_live',
        'app_save_note',
        'app_save_settings',
      ],
    );

    const openPaneTool = tools.find((tool) => tool.name === 'open_study_pane');
    assert.equal(openPaneTool._meta?.ui?.resourceUri, 'ui://livedub/study.html');
    assert.deepEqual(openPaneTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'aux_pane', title: 'LiveDub 学习' },
      { type: 'global', title: 'LiveDub 课程库' },
    ]);

    // 2. resources/read UI bundle + resources/templates/list (4 templates) + prompts/list (5 prompts)
    const tplRes = await client.request('resources/templates/list');
    const templates = tplRes.result?.resourceTemplates ?? [];
    assert.equal(templates.length, 4, `expected 4 resource templates, got ${templates.length}`);
    assert.ok(
      templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/summary' && tpl.mimeType === 'text/markdown'),
      'missing summary URI template',
    );
    assert.ok(
      templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/notes' && tpl.mimeType === 'text/markdown'),
      'missing notes URI template',
    );
    assert.ok(
      templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/flashcards' && tpl.mimeType === 'text/markdown'),
      'missing flashcards URI template',
    );
    assert.ok(
      templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/causal' && tpl.mimeType === 'text/markdown'),
      'missing causal URI template',
    );

    const promptsListRes = await client.request('prompts/list');
    assert.deepEqual(
      (promptsListRes.result?.prompts ?? []).map((p) => p.name),
      ['feynman_explain', 'code_along_exercise', 'recall_quiz_3q', 'chapter_synthesis', 'extract_causal_graph'],
    );

    const resRead = await client.request('resources/read', { uri: 'ui://livedub/study.html' });
    const content = resRead.result?.contents?.[0];
    assert.equal(content?.mimeType, 'text/html;profile=mcp-app');
    assert.equal(content?._meta?.ui?.prefersBorder, false);
    assert.equal(content?.text, fs.readFileSync(SOURCE_STUDY_HTML, 'utf8'));

    // 3. open_study_pane({}) on empty store
    const emptyPane = await client.callTool('open_study_pane', {});
    assert.equal(emptyPane.isError, undefined);
    assert.equal(emptyPane.structuredContent.view, 'library');
    assert.equal(emptyPane.structuredContent.activeCourseId, null);

    // 4. import_course with demo/bilingual.srt and demo/session.jsonl
    const srtImport = await client.callTool('import_course', {
      source: DEMO_SRT,
      title: 'Gradient Descent Demo SRT',
    });
    assert.equal(srtImport.isError, undefined);
    assert.equal(srtImport.structuredContent.ok, true);
    assert.equal(srtImport.structuredContent.cueCount, 12);
    assert.ok(srtImport.structuredContent.chapterCount >= 1);
    srtCourseId = srtImport.structuredContent.courseId;

    const jsonlImport = await client.callTool('import_course', {
      source: DEMO_JSONL,
    });
    assert.equal(jsonlImport.isError, undefined);
    assert.equal(jsonlImport.structuredContent.ok, true);
    assert.ok(jsonlImport.structuredContent.cueCount > 0);
    assert.ok(jsonlImport.structuredContent.chapterCount >= 1);
    jsonlCourseId = jsonlImport.structuredContent.courseId;

    // 5. open_study_pane({}) now returns study view
    const studyPane = await client.callTool('open_study_pane', {});
    assert.equal(studyPane.structuredContent.view, 'study');
    assert.ok(studyPane.structuredContent.activeCourseId);
    assert.equal(studyPane.structuredContent.coursesSummary.length, 2);
    assert.equal(studyPane.structuredContent.stats.courseCount, 2);

    // 6. glossary upsert + get_lecture_context bilingual cues (including wrapped cue #3)
    const glossUpsert = await client.callTool('manage_glossary', {
      action: 'upsert',
      courseId: srtCourseId,
      terms: [{ src: 'gradient', dst: '梯度', note: '一阶导数向量' }],
    });
    assert.equal(glossUpsert.structuredContent.added, 1);

    const ctxRes = await client.callTool('get_lecture_context', {
      courseId: srtCourseId,
      tMs: 10000,
      windowSec: 20,
    });
    assert.equal(ctxRes.structuredContent.ok, true);
    assert.ok(ctxRes.structuredContent.chapter, 'chapter must be populated');
    assert.ok(ctxRes.structuredContent.cues.length >= 2);
    for (const cue of ctxRes.structuredContent.cues) {
      assert.ok(cue.src.trim().length > 0, `expected non-empty src on ${cue.id}`);
      assert.ok(cue.dst.trim().length > 0, `expected non-empty dst on ${cue.id}: ${JSON.stringify(cue)}`);
    }
    assert.ok(ctxRes.structuredContent.glossaryHits.some((g) => g.src === 'gradient'));

    // 7. app_get_bootstrap & app_list_cues pagination
    const boot = await client.callTool('app_get_bootstrap', { courseId: srtCourseId });
    assert.equal(boot.structuredContent.activeCourse.id, srtCourseId);
    assert.equal(boot.structuredContent.activeCourse.cueCount, 12);

    const page1 = await client.callTool('app_list_cues', { courseId: srtCourseId, offset: 0, limit: 5 });
    const page2 = await client.callTool('app_list_cues', { courseId: srtCourseId, offset: 5, limit: 5 });
    assert.equal(page1.structuredContent.total, 12);
    assert.equal(page1.structuredContent.items.length, 5);
    assert.equal(page2.structuredContent.items.length, 5);
    assert.notEqual(page1.structuredContent.items[0].id, page2.structuredContent.items[0].id);

    // 8. app_save_note + manage_study_notes (search, export_markdown)
    const noteSave = await client.callTool('app_save_note', {
      courseId: srtCourseId,
      note: {
        tMs: 8000,
        title: 'Gradient Direction Note',
        kind: 'note',
        tags: ['gradient', 'optimization'],
        quotes: [
          {
            t0Ms: 7120,
            t1Ms: 15120,
            src: 'We compute the gradient of the loss with respect to the parameters.',
            dst: '我们算损失对参数的梯度。',
          },
        ],
        body: '沿着负梯度方向迭代更新参数以降低损失函数。',
      },
    });
    assert.equal(noteSave.structuredContent.created, true);
    savedNoteId = noteSave.structuredContent.note.id;

    const noteSearch = await client.callTool('manage_study_notes', {
      action: 'search',
      courseId: srtCourseId,
      query: '负梯度',
    });
    assert.equal(noteSearch.structuredContent.notes.length, 1);
    assert.equal(noteSearch.structuredContent.notes[0].id, savedNoteId);

    const mdExport = await client.callTool('manage_study_notes', {
      action: 'export_markdown',
      courseId: srtCourseId,
    });
    exportedPath = mdExport.structuredContent.path;
    assert.match(mdExport.structuredContent.uri, /^file:\/\//);
    assert.ok(exportedPath.startsWith(path.join(dataDir, 'exports') + path.sep));
    assert.ok(fs.existsSync(exportedPath), 'exported markdown file must exist on disk');
    const mdText = fs.readFileSync(exportedPath, 'utf8');
    assert.match(mdText, /Gradient Direction Note/);
    assert.match(mdText, /沿着负梯度方向迭代更新参数/);

    // 9. app_manage_flashcards (upsert, review good -> box 2, review again -> box 1)
    const cardUpsert = await client.callTool('app_manage_flashcards', {
      action: 'upsert',
      courseId: srtCourseId,
      card: {
        front: '为什么梯度下降要沿负梯度方向走？',
        back: '梯度指向函数上升最快的方向，负梯度是局部下降最快的方向。',
        cueId: 'cue-0003',
        tMs: 7120,
      },
    });
    assert.equal(cardUpsert.structuredContent.created, true);
    assert.equal(cardUpsert.structuredContent.card.box, 1);
    createdCardId = cardUpsert.structuredContent.card.id;

    const revGood = await client.callTool('app_manage_flashcards', {
      action: 'review',
      courseId: srtCourseId,
      cardId: createdCardId,
      rating: 'good',
    });
    assert.equal(revGood.structuredContent.card.box, 2);
    assert.equal(revGood.structuredContent.card.lastResult, 'good');

    const revAgain = await client.callTool('app_manage_flashcards', {
      action: 'review',
      courseId: srtCourseId,
      cardId: createdCardId,
      rating: 'again',
    });
    assert.equal(revAgain.structuredContent.card.box, 1);
    assert.equal(revAgain.structuredContent.card.lastResult, 'again');
    const dueDeltaMs = Date.parse(revAgain.structuredContent.card.nextReviewAt) - Date.parse(revAgain.structuredContent.card.updatedAt);
    assert.equal(dueDeltaMs, 10 * 60 * 1000);

    // 9b. manage_flashcards (model+app tool #7: upsert, due, review)
    const modelUpsert = await client.callTool('manage_flashcards', {
      action: 'upsert',
      courseId: srtCourseId,
      card: {
        front: '学习率过大有什么后果？',
        back: '损失函数震荡甚至训练发散。',
        cueId: 'cue-0005',
        tMs: 18680,
      },
    });
    assert.equal(modelUpsert.structuredContent.ok, true);
    assert.equal(modelUpsert.structuredContent.created, true);
    modelCardId = modelUpsert.structuredContent.card.id;

    const dueAll = await client.callTool('manage_flashcards', { action: 'due' });
    assert.equal(dueAll.structuredContent.ok, true);
    assert.equal(dueAll.structuredContent.action, 'due');
    assert.ok(
      dueAll.structuredContent.cards.some(
        (c) => c.id === modelCardId && c.courseId === srtCourseId && c.courseTitle === 'Gradient Descent Demo SRT',
      ),
      'cross-course due must return newly created model card with course metadata',
    );

    const modelReview = await client.callTool('manage_flashcards', {
      action: 'review',
      courseId: srtCourseId,
      cardId: modelCardId,
      rating: 'good',
    });
    assert.equal(modelReview.structuredContent.card.box, 2);
    assert.equal(modelReview.structuredContent.card.lastResult, 'good');

    // 9b-2. export_anki_tsv via both manage_flashcards (model+app) and app_manage_flashcards (app-only)
    const expectedTsvHeader = '#separator:tab\n#html:false\n#columns:Front\tBack\tTags\n';
    const modelTsvExport = await client.callTool('manage_flashcards', {
      action: 'export_anki_tsv',
      courseId: srtCourseId,
    });
    assert.equal(modelTsvExport.isError, undefined);
    assert.equal(modelTsvExport.structuredContent.ok, true);
    assert.equal(modelTsvExport.structuredContent.action, 'export_anki_tsv');
    assert.equal(modelTsvExport.structuredContent.courseId, srtCourseId);
    assert.equal(modelTsvExport.structuredContent.cardCount, 2);
    assert.match(modelTsvExport.structuredContent.uri, /^file:\/\//);
    assert.equal(fileURLToPath(modelTsvExport.structuredContent.uri), modelTsvExport.structuredContent.path);
    assert.ok(modelTsvExport.structuredContent.path.startsWith(path.join(dataDir, 'exports') + path.sep));
    assert.ok(modelTsvExport.structuredContent.path.endsWith('.tsv'));
    assert.ok(fs.existsSync(modelTsvExport.structuredContent.path), 'exported TSV file must exist on disk');

    const tsvDisk = fs.readFileSync(modelTsvExport.structuredContent.path, 'utf8');
    assert.equal(modelTsvExport.structuredContent.bytes, Buffer.byteLength(tsvDisk, 'utf8'));
    assert.ok(tsvDisk.startsWith(expectedTsvHeader), `missing Anki TSV header directives:\n${tsvDisk}`);
    const tsvRows = tsvDisk.slice(expectedTsvHeader.length).trimEnd().split('\n').filter(Boolean);
    assert.equal(tsvRows.length, 2);
    for (const row of tsvRows) {
      const cols = row.split('\t');
      assert.equal(cols.length, 3, `TSV row must have exact 3 tab-separated columns: ${JSON.stringify(row)}`);
      assert.match(cols[2], /^livedub [A-Za-z0-9._-]+ box-[1-5]$/);
    }
    assert.ok(tsvRows.some((r) => r.includes('为什么梯度下降要沿负梯度方向走？') && r.endsWith('box-1')));
    assert.ok(tsvRows.some((r) => r.includes('学习率过大有什么后果？') && r.endsWith('box-2')));

    const appTsvExport = await client.callTool('app_manage_flashcards', {
      action: 'export_anki_tsv',
      courseId: srtCourseId,
    });
    assert.equal(appTsvExport.isError, undefined);
    assert.equal(appTsvExport.structuredContent.ok, true);
    assert.equal(appTsvExport.structuredContent.action, 'export_anki_tsv');
    assert.equal(appTsvExport.structuredContent.courseId, srtCourseId);
    assert.equal(appTsvExport.structuredContent.cardCount, 2);
    assert.match(appTsvExport.structuredContent.uri, /^file:\/\//);
    assert.equal(fileURLToPath(appTsvExport.structuredContent.uri), appTsvExport.structuredContent.path);
    assert.ok(fs.existsSync(appTsvExport.structuredContent.path), 'app exported TSV file must exist on disk');
    assert.equal(fs.readFileSync(appTsvExport.structuredContent.path, 'utf8'), tsvDisk);

    // 9c. Dynamic resources/list, resources/read, and prompts/get grounded in imported course
    const dynResourcesRes = await client.request('resources/list');
    const dynUris = (dynResourcesRes.result?.resources ?? []).map((r) => r.uri);
    assert.ok(dynUris.includes('ui://livedub/study.html'));
    assert.ok(dynUris.includes(`livedub://course/${srtCourseId}/summary`));
    assert.ok(dynUris.includes(`livedub://course/${srtCourseId}/notes`));
    assert.ok(dynUris.includes(`livedub://course/${srtCourseId}/flashcards`));
    assert.ok(dynUris.includes(`livedub://course/${jsonlCourseId}/summary`));
    assert.ok(dynUris.includes(`livedub://course/${jsonlCourseId}/notes`));
    assert.ok(dynUris.includes(`livedub://course/${jsonlCourseId}/flashcards`));

    const summaryRead = await client.request('resources/read', { uri: `livedub://course/${srtCourseId}/summary` });
    assert.equal(summaryRead.result?.contents?.[0]?.mimeType, 'text/markdown');
    assert.match(summaryRead.result.contents[0].text, /Gradient Descent Demo SRT/);
    assert.match(summaryRead.result.contents[0].text, /第 1 节/);

    const notesRead = await client.request('resources/read', { uri: `livedub://course/${srtCourseId}/notes` });
    assert.equal(notesRead.result?.contents?.[0]?.mimeType, 'text/markdown');
    assert.match(notesRead.result.contents[0].text, /Gradient Direction Note/);
    assert.match(notesRead.result.contents[0].text, /沿着负梯度方向迭代更新参数/);

    const flashcardsRead = await client.request('resources/read', { uri: `livedub://course/${srtCourseId}/flashcards` });
    assert.equal(flashcardsRead.result?.contents?.[0]?.mimeType, 'text/markdown');
    assert.match(flashcardsRead.result.contents[0].text, /Gradient Descent Demo SRT/);
    assert.match(flashcardsRead.result.contents[0].text, /Box 1/i);
    assert.match(flashcardsRead.result.contents[0].text, /Box 2/i);
    assert.match(flashcardsRead.result.contents[0].text, /为什么梯度下降要沿负梯度方向走/);
    assert.match(flashcardsRead.result.contents[0].text, /学习率过大有什么后果/);

    const pFeynman = await client.request('prompts/get', {
      name: 'feynman_explain',
      arguments: { courseId: srtCourseId, tMs: 8000 },
    });
    assert.equal(pFeynman.result?.messages?.[0]?.role, 'user');
    assert.match(pFeynman.result.messages[0].content.text, /gradient/i);

    const pCodeAlong = await client.request('prompts/get', {
      name: 'code_along_exercise',
      arguments: { courseId: srtCourseId, tMs: 8000, language: 'python' },
    });
    assert.match(pCodeAlong.result?.messages?.[0]?.content?.text, /python/i);
    assert.match(pCodeAlong.result.messages[0].content.text, /gradient/i);

    const pRecall = await client.request('prompts/get', {
      name: 'recall_quiz_3q',
      arguments: { courseId: srtCourseId, tMs: 8000 },
    });
    assert.match(pRecall.result?.messages?.[0]?.content?.text, /3/);
    assert.match(pRecall.result.messages[0].content.text, /gradient/i);

    const pChapter = await client.request('prompts/get', {
      name: 'chapter_synthesis',
      arguments: { courseId: srtCourseId, chapterId: 'ch-1' },
    });
    assert.match(pChapter.result?.messages?.[0]?.content?.text, /第 1 节/);
    assert.match(pChapter.result.messages[0].content.text, /梯度/);

    // 9d. Causal graph persistence in staged Process 1
    const causalRes = await client.callTool('manage_causal_graph', {
      action: 'upsert',
      courseId: srtCourseId,
      strict: true,
      link: {
        relation: 'derives',
        cause: { cueId: page1.structuredContent.items[0].id, label: '负梯度方向' },
        effect: { cueId: page1.structuredContent.items[1].id, label: '参数更新公式' },
        evidence: 'gradient',
      },
    });
    assert.equal(causalRes.structuredContent.link.verified, true);

    // 10. Persist settings before restart
    const settingsRes = await client.callTool('app_save_settings', {
      patch: { theme: 'dark', langFrom: 'en', langTo: 'zh' },
    });
    assert.equal(settingsRes.structuredContent.settings.theme, 'dark');

    assert.deepEqual(client.nonJsonStdout, [], 'MCP server must not pollute stdout with non-JSON output');
    await client.close();
  }

  // --- Process 2 (E2E-03: restart with same dataDir) ---
  {
    const client2 = await connectStagedClient(stagedRoot, dataDir, outsideCwd);
    t.after(() => client2.close());

    const boot2 = await client2.callTool('app_get_bootstrap', { courseId: srtCourseId });
    assert.equal(boot2.structuredContent.courses.length, 2);
    assert.equal(boot2.structuredContent.activeCourse.id, srtCourseId);
    assert.equal(boot2.structuredContent.activeCourse.cueCount, 12);
    assert.equal(boot2.structuredContent.settings.theme, 'dark');
    assert.equal(boot2.structuredContent.notes.length, 1);
    assert.equal(boot2.structuredContent.notes[0].id, savedNoteId);
    assert.ok(boot2.structuredContent.courses.some((c) => c.id === jsonlCourseId));

    const glossList2 = await client2.callTool('manage_glossary', {
      action: 'list',
      courseId: srtCourseId,
    });
    assert.ok(glossList2.structuredContent.courseTerms.some((tItem) => tItem.src === 'gradient'));

    const cardsList2 = await client2.callTool('app_manage_flashcards', {
      action: 'list',
      courseId: srtCourseId,
    });
    assert.equal(cardsList2.structuredContent.cards.length, 2);
    const appCardAfter = cardsList2.structuredContent.cards.find((c) => c.id === createdCardId);
    const modelCardAfter = cardsList2.structuredContent.cards.find((c) => c.id === modelCardId);
    assert.ok(appCardAfter);
    assert.equal(appCardAfter.box, 1);
    assert.equal(appCardAfter.lastResult, 'again');
    assert.ok(modelCardAfter);
    assert.equal(modelCardAfter.box, 2);
    assert.equal(modelCardAfter.lastResult, 'good');

    const summaryAfter = await client2.request('resources/read', { uri: `livedub://course/${srtCourseId}/summary` });
    assert.match(summaryAfter.result?.contents?.[0]?.text, /Gradient Descent Demo SRT/);

    const flashcardsAfter = await client2.request('resources/read', { uri: `livedub://course/${srtCourseId}/flashcards` });
    assert.equal(flashcardsAfter.result?.contents?.[0]?.mimeType, 'text/markdown');
    assert.match(flashcardsAfter.result?.contents?.[0]?.text, /为什么梯度下降要沿负梯度方向走/);

    const causalAfter = await client2.request('resources/read', { uri: `livedub://course/${srtCourseId}/causal` });
    assert.equal(causalAfter.result?.contents?.[0]?.mimeType, 'text/markdown');
    assert.match(causalAfter.result?.contents?.[0]?.text, /负梯度方向/);
    assert.match(causalAfter.result?.contents?.[0]?.text, /✓ 原句已核验/);

    await client2.close();
  }
});

// ---------------------------------------------------------------------------
// E2E-04: Live engine Origin hardening + WS -> /api/live/events -> staged MCP
// ---------------------------------------------------------------------------
test('E2E-04: staged MCP server connects to real engine/server.mjs and verifies Origin check & live events', async (t) => {
  const sandbox = makeTempDir('livedub-e2e04-');
  t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));

  const stagedRoot = path.join(sandbox, 'plugin-root');
  const dataDir = path.join(sandbox, 'plugin-data');
  const engineDataDir = path.join(sandbox, 'engine-data');
  const outsideCwd = path.join(sandbox, 'outside-cwd');
  fs.mkdirSync(engineDataDir, { recursive: true });
  fs.mkdirSync(outsideCwd, { recursive: true });

  const install = spawnSync(process.execPath, [INSTALLER_SCRIPT, '--dest', stagedRoot], {
    encoding: 'utf8',
  });
  assert.equal(install.status, 0, install.stderr);

  let sessionEmit = null;
  const srv = await startServer({
    port: 0,
    host: '127.0.0.1',
    log: () => {},
    dataDir: engineDataDir,
    closeAsrOnShutdown: false,
    desktopAppPath: path.join(engineDataDir, 'no-app'),
    config: {
      server: { host: '127.0.0.1', port: 0, maxSessions: 4 },
      asr: { provider: 'mock' },
      translate: { provider: 'deepseek', chain: ['deepseek'] },
      tts: { voiceMode: 'preset' },
      dub: { enabled: true },
    },
    sessionFactory: ({ emit }) => {
      sessionEmit = emit;
      emit({ type: 'ready', protocol: 1, sessionId: 'e2e-live', capabilities: {} });
      return {
        onAudio() {},
        onJson() {},
        close() {},
      };
    },
  });
  t.after(() => srv.close());

  // 1. Verify HTTP Origin check on engine/server.mjs
  const evilRes = await httpRequest(srv.port, '/api/live/events', {
    headers: { Origin: 'https://evil.example' },
  });
  assert.equal(evilRes.status, 403);
  assert.deepEqual(evilRes.json, { ok: false, error: 'forbidden_origin' });
  assert.equal(evilRes.headers['access-control-allow-origin'], undefined);

  const okOriginRes = await httpRequest(srv.port, '/api/live/events', {
    headers: { Origin: 'http://127.0.0.1:8787' },
  });
  assert.equal(okOriginRes.status, 200);
  assert.equal(okOriginRes.headers['access-control-allow-origin'], 'http://127.0.0.1:8787');
  assert.match(String(okOriginRes.headers.vary ?? ''), /\bOrigin\b/i);

  // 2. Establish WS session and push live events (status + visual-context + segment + translation)
  const { socket, messages } = await connectWs(`ws://127.0.0.1:${srv.port}/ws`);
  t.after(() => socket.close(1000, 'done'));
  socket.send(JSON.stringify({ type: 'hello', protocol: 1, session: { source: 'e2e-test' } }));
  await waitFor(() => messages.some((m) => m?.type === 'ready'), 3000, 'ws ready');

  sessionEmit({ type: 'status', state: 'listening', tMs: 0 });
  socket.send(JSON.stringify({ type: 'visual-context', text: 'Slide 1: Attention Is All You Need', tMs: 500 }));
  await waitFor(async () => {
    const res = await httpRequest(srv.port, '/api/live/events?since=0');
    return (res.json?.events ?? []).some((ev) => ev.type === 'visual-context');
  }, 3000, 'visual-context recorded');
  sessionEmit({ type: 'segment', id: 'seg-1', t0Ms: 0, t1Ms: 2500, text: 'Welcome to E2E live dub on attention.' });
  sessionEmit({ type: 'translation', id: 'seg-1', text: '欢迎来到关于注意力机制的端到端实时同传。', final: true });
  sessionEmit({ type: 'segment', id: 'seg-2', t0Ms: 306000, t1Ms: 309000, text: 'Multi-head attention projects queries and keys.' });
  sessionEmit({ type: 'translation', id: 'seg-2', text: '多头注意力对查询和键进行投影。', final: true });

  // 3. Configure staged MCP server to point at ephemeral engine URL and query live status/events
  let client = await connectStagedClient(stagedRoot, dataDir, outsideCwd);
  t.after(() => client.close());

  const saveRes = await client.callTool('app_save_settings', {
    patch: { engineUrl: srv.url },
  });
  assert.equal(saveRes.structuredContent.settings.engineUrl, srv.url);

  const liveStatus = await client.callTool('get_live_status', { lastSec: 60 });
  assert.equal(liveStatus.structuredContent.engineOnline, true);
  assert.equal(liveStatus.structuredContent.activeSessions, 1);
  assert.equal(liveStatus.structuredContent.recentEvents.length, 6);
  assert.deepEqual(
    liveStatus.structuredContent.recentEvents.map((ev) => ev.type),
    ['status', 'visual-context', 'segment', 'translation', 'segment', 'translation'],
  );

  const poll1 = await client.callTool('app_poll_live', { sinceSeq: 0 });
  assert.equal(poll1.structuredContent.online, true);
  assert.equal(poll1.structuredContent.activeSessions, 1);
  assert.equal(poll1.structuredContent.events.length, 6);
  assert.equal(poll1.structuredContent.latestSeq, 6);

  const poll2 = await client.callTool('app_poll_live', { sinceSeq: poll1.structuredContent.latestSeq });
  assert.equal(poll2.structuredContent.online, true);
  assert.deepEqual(poll2.structuredContent.events, []);

  // 4. Live-to-course capture via import_course(source: "live", format: "live")
  const liveImport = await client.callTool('import_course', {
    source: 'live',
    format: 'live',
    title: 'Live E2E Session',
  });
  assert.equal(liveImport.isError, undefined);
  assert.equal(liveImport.structuredContent.ok, true);
  assert.equal(liveImport.structuredContent.sourceType, 'live');
  assert.equal(liveImport.structuredContent.title, 'Live E2E Session');
  assert.equal(liveImport.structuredContent.cueCount, 2);
  assert.equal(liveImport.structuredContent.chapterCount, 2);
  const liveCourseId = liveImport.structuredContent.courseId;

  const liveBoot = await client.callTool('app_get_bootstrap', { courseId: liveCourseId });
  assert.equal(liveBoot.structuredContent.activeCourse.sourceType, 'live');
  assert.equal(liveBoot.structuredContent.activeCourse.chapters.length, 2);

  const liveCues = await client.callTool('app_list_cues', { courseId: liveCourseId, offset: 0, limit: 10 });
  assert.equal(liveCues.structuredContent.items.length, 2);
  assert.equal(liveCues.structuredContent.items[0].src, 'Welcome to E2E live dub on attention.');
  assert.equal(liveCues.structuredContent.items[0].dst, '欢迎来到关于注意力机制的端到端实时同传。');
  assert.equal(liveCues.structuredContent.items[0].ocr, 'Slide 1: Attention Is All You Need');
  assert.equal(liveCues.structuredContent.items[1].src, 'Multi-head attention projects queries and keys.');
  assert.equal(liveCues.structuredContent.items[1].dst, '多头注意力对查询和键进行投影。');

  // 5. Cross-library search via search_study_library across courses & entity types
  const refCourse = await client.callTool('import_course', {
    source: 'attention-notes.txt',
    title: 'Reference Transformer Course',
    format: 'text',
    content: 'Scaled dot-product attention scales by square root of dk.',
  });
  const refCourseId = refCourse.structuredContent.courseId;

  await client.callTool('manage_study_notes', {
    action: 'create',
    courseId: refCourseId,
    note: { tMs: 0, title: 'Attention Note', body: 'Attention weights sum to one across keys.' },
  });
  await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId: liveCourseId,
    card: { front: 'What does attention compute?', back: 'Weighted sum of values.', tMs: 0 },
  });
  await client.callTool('manage_glossary', {
    action: 'upsert',
    courseId: liveCourseId,
    terms: [{ src: 'attention', dst: '注意力机制' }],
  });

  const libSearch = await client.callTool('search_study_library', { query: 'attention', scope: 'all', limit: 20 });
  assert.equal(libSearch.isError, undefined);
  assert.equal(libSearch.structuredContent.ok, true);
  assert.ok(libSearch.structuredContent.totalHits >= 4);
  const hitTypes = new Set(libSearch.structuredContent.results.map((r) => r.type));
  assert.ok(hitTypes.has('cue'));
  assert.ok(hitTypes.has('note'));
  assert.ok(hitTypes.has('card'));
  assert.ok(hitTypes.has('glossary'));
  const hitCourses = new Set(libSearch.structuredContent.results.map((r) => r.courseId).filter(Boolean));
  assert.ok(hitCourses.has(liveCourseId) && hitCourses.has(refCourseId));

  // 6. app_manage_course lifecycle: rename, set_progress, update_chapter, restart persistence, cascading delete
  const renamed = await client.callTool('app_manage_course', {
    action: 'rename',
    courseId: liveCourseId,
    title: 'Live E2E Session Renamed',
  });
  assert.equal(renamed.isError, undefined);
  assert.equal(renamed.structuredContent.title, 'Live E2E Session Renamed');

  const progressRes = await client.callTool('app_manage_course', {
    action: 'set_progress',
    courseId: liveCourseId,
    lastMs: 306000,
    lastCueId: 'cue-0002',
    completedChapterIds: ['ch-1'],
  });
  assert.equal(progressRes.isError, undefined);
  assert.deepEqual(progressRes.structuredContent.progress.completedChapterIds, ['ch-1']);
  assert.equal(progressRes.structuredContent.progress.lastMs, 306000);

  const chapterUpd = await client.callTool('app_manage_course', {
    action: 'update_chapter',
    courseId: liveCourseId,
    chapterId: 'ch-1',
    summary: 'Introduces attention mechanism live.',
  });
  assert.equal(chapterUpd.isError, undefined);
  assert.equal(chapterUpd.structuredContent.chapter.summary, 'Introduces attention mechanism live.');

  // Restart MCP server to verify persisted progress, rename, and chapter summary
  await client.close();
  client = await connectStagedClient(stagedRoot, dataDir, outsideCwd);

  const bootAfter = await client.callTool('app_get_bootstrap', { courseId: liveCourseId });
  assert.equal(bootAfter.structuredContent.activeCourse.title, 'Live E2E Session Renamed');
  assert.equal(bootAfter.structuredContent.activeCourse.completedChapterCount, 1);
  assert.deepEqual(bootAfter.structuredContent.activeCourse.progress.completedChapterIds, ['ch-1']);
  assert.equal(bootAfter.structuredContent.activeCourse.progress.lastMs, 306000);
  assert.equal(bootAfter.structuredContent.activeCourse.progress.lastCueId, 'cue-0002');
  assert.equal(bootAfter.structuredContent.activeCourse.chapters[0].summary, 'Introduces attention mechanism live.');

  // Cascading delete
  const delRes = await client.callTool('app_manage_course', {
    action: 'delete',
    courseId: liveCourseId,
  });
  assert.equal(delRes.isError, undefined);
  assert.equal(delRes.structuredContent.ok, true);
  assert.equal(delRes.structuredContent.deleted, true);

  assert.equal(fs.existsSync(path.join(dataDir, 'courses', `${liveCourseId}.json`)), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'notes', `${liveCourseId}.json`)), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'flashcards', `${liveCourseId}.json`)), false);

  const glossAfterDelete = await client.callTool('manage_glossary', { action: 'list', courseId: liveCourseId });
  assert.deepEqual(glossAfterDelete.structuredContent.courseTerms, []);

  const bootPostDelete = await client.callTool('app_get_bootstrap', {});
  assert.equal(bootPostDelete.structuredContent.courses.some((c) => c.id === liveCourseId), false);
});
