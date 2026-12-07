import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BACKEND_DIR = path.join(ROOT, 'plugins', 'agy', 'backend');
const SERVER_PATH = path.join(BACKEND_DIR, 'server.mjs');

const EXPECTED_BACKEND_FILES = [
  'shared-imports.mjs',
  'mcp-stdio.mjs',
  'store.mjs',
  'importer.mjs',
  'flashcards.mjs',
  'notes-export.mjs',
  'engine-bridge.mjs',
  'resources.mjs',
  'prompts.mjs',
  'server.mjs',
];

function makeTempDir(prefix = 'livedub-agy-test-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function localDateString(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

class McpStdioClient {
  constructor(serverPath, args = [], env = {}) {
    this.proc = spawn(process.execPath, [serverPath, ...args], {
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

  request(method, params = undefined, timeoutMs = 5000) {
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

  rawLine(line) {
    this.proc.stdin.write(`${line}\n`);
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

async function startConnectedClient(dataDir, env = {}) {
  const client = new McpStdioClient(SERVER_PATH, ['--data-dir', dataDir], env);
  const initRes = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'test-host', version: '1.0.0' },
  });
  assert.ok(initRes.result, `initialize failed: ${JSON.stringify(initRes)}`);
  client.notify('notifications/initialized');
  return client;
}

// ---------------------------------------------------------------------------
// AB-01: Zero-dep & syntax compliance
// ---------------------------------------------------------------------------
test('AB-01: zero runtime/dev deps in root package.json and zero external imports in backend/*.mjs', () => {
  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPkg.dependencies, undefined, 'root package.json must not declare dependencies');
  assert.equal(rootPkg.devDependencies, undefined, 'root package.json must not declare devDependencies');

  assert.ok(fs.existsSync(BACKEND_DIR), 'plugins/agy/backend directory must exist');
  for (const file of EXPECTED_BACKEND_FILES) {
    const full = path.join(BACKEND_DIR, file);
    assert.ok(fs.existsSync(full), `missing backend module: ${file}`);

    const check = spawnSync(process.execPath, ['--check', full], { encoding: 'utf8' });
    assert.equal(check.status, 0, `syntax check failed for ${file}: ${check.stderr}`);

    const src = fs.readFileSync(full, 'utf8');
    const staticImports = [...src.matchAll(/^\s*import\s+(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/gm)].map((m) => m[1]);
    const dynamicImports = [...src.matchAll(/\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]);
    for (const spec of [...staticImports, ...dynamicImports]) {
      const ok = spec.startsWith('node:') || spec.startsWith('./') || spec.startsWith('../');
      assert.ok(ok, `external import "${spec}" forbidden in ${file}`);
    }
  }
});

// ---------------------------------------------------------------------------
// AB-02: MCP stdio JSON-RPC 2.0 handshake & resource contract
// ---------------------------------------------------------------------------
test('AB-02: MCP stdio handshake, ping, resources/list, resources/read, LIVEDUB_STUDY_HTML override & JSON-RPC errors', async (t) => {
  const dataDir = makeTempDir('livedub-ab02-');
  const overrideHtmlPath = path.join(dataDir, 'custom-study.html');
  fs.writeFileSync(overrideHtmlPath, '<!doctype html><html><body>Custom Override UI</body></html>', 'utf8');

  const client = new McpStdioClient(SERVER_PATH, [`--data_dir=${dataDir}`]);
  t.after(() => client.close());

  const init = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'agy-test', version: '0.1.0' },
  });
  assert.equal(init.jsonrpc, '2.0');
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.ok(init.result.capabilities.tools);
  assert.ok(init.result.capabilities.resources);
  assert.equal(init.result.serverInfo.name, 'livedub');
  assert.equal(init.result.serverInfo.version, '0.8.0');

  client.notify('notifications/initialized');
  const ping = await client.request('ping');
  assert.deepEqual(ping.result, {});

  const resList = await client.request('resources/list');
  const uiRes = resList.result.resources.find((r) => r.uri === 'ui://livedub/study.html');
  assert.ok(uiRes, 'ui://livedub/study.html must be in resources/list');
  assert.equal(uiRes.mimeType, 'text/html;profile=mcp-app');
  assert.equal(uiRes._meta?.ui?.prefersBorder, false);

  const resRead = await client.request('resources/read', { uri: 'ui://livedub/study.html' });
  assert.equal(resRead.result.contents.length, 1);
  assert.equal(resRead.result.contents[0].uri, 'ui://livedub/study.html');
  assert.equal(resRead.result.contents[0].mimeType, 'text/html;profile=mcp-app');
  assert.equal(resRead.result.contents[0]._meta?.ui?.prefersBorder, false);
  assert.ok(resRead.result.contents[0].text.length > 0);
  assert.ok(Buffer.byteLength(resRead.result.contents[0].text, 'utf8') < 10 * 1024 * 1024);

  const unknownRes = await client.request('resources/read', { uri: 'ui://livedub/missing.html' });
  assert.equal(unknownRes.error?.code, -32602);

  const unknownMethod = await client.request('nonexistent/method');
  assert.equal(unknownMethod.error?.code, -32601);

  const unknownTool = await client.request('tools/call', { name: 'no_such_tool', arguments: {} });
  assert.equal(unknownTool.error?.code, -32602);

  // Test LIVEDUB_STUDY_HTML dynamic read without restart (new process with env var)
  const clientOverride = await startConnectedClient(dataDir, { LIVEDUB_STUDY_HTML: overrideHtmlPath });
  t.after(() => clientOverride.close());
  const readOverride = await clientOverride.request('resources/read', { uri: 'ui://livedub/study.html' });
  assert.match(readOverride.result.contents[0].text, /Custom Override UI/);
  fs.writeFileSync(overrideHtmlPath, '<!doctype html><html><body>Updated Live Edit</body></html>', 'utf8');
  const readUpdated = await clientOverride.request('resources/read', { uri: 'ui://livedub/study.html' });
  assert.match(readUpdated.result.contents[0].text, /Updated Live Edit/);

  assert.deepEqual(client.nonJsonStdout, [], 'server must never emit non-JSON to stdout');
});

// ---------------------------------------------------------------------------
// AB-03: Visibility separation (9 model+app tools, 9 app-only tools)
// ---------------------------------------------------------------------------
test('AB-03: tools/list exposes exact 9 model+app tools and 9 app-only tools', async (t) => {
  const dataDir = makeTempDir('livedub-ab03-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const { result } = await client.request('tools/list');
  const byName = new Map(result.tools.map((tool) => [tool.name, tool]));

  const modelTools = [
    'open_study_pane',
    'import_course',
    'get_lecture_context',
    'manage_study_notes',
    'manage_glossary',
    'manage_flashcards',
    'get_live_status',
    'search_study_library',
    'manage_causal_graph',
  ];
  const appOnlyTools = [
    'app_get_bootstrap',
    'app_list_cues',
    'app_save_note',
    'app_delete_note',
    'app_save_settings',
    'app_manage_flashcards',
    'app_poll_live',
    'app_manage_course',
    'app_manage_causal',
  ];

  assert.equal(result.tools.length, 18);
  for (const name of modelTools) {
    const tool = byName.get(name);
    assert.ok(tool, `missing model+app tool ${name}`);
    assert.deepEqual(tool._meta?.ui?.visibility, ['model', 'app'], `${name} visibility mismatch`);
  }
  for (const name of appOnlyTools) {
    const tool = byName.get(name);
    assert.ok(tool, `missing app-only tool ${name}`);
    assert.deepEqual(tool._meta?.ui?.visibility, ['app'], `${name} must be app-only`);
  }
});

// ---------------------------------------------------------------------------
// AB-04: open_study_pane {} default & entrypoints _meta
// ---------------------------------------------------------------------------
test('AB-04: open_study_pane({}) on empty data dir returns library view and valid entrypoints _meta', async (t) => {
  const dataDir = makeTempDir('livedub-ab04-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const { result: listResult } = await client.request('tools/list');
  const openTool = listResult.tools.find((tool) => tool.name === 'open_study_pane');
  assert.equal(openTool._meta?.ui?.resourceUri, 'ui://livedub/study.html');
  assert.deepEqual(openTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
    { type: 'aux_pane', title: 'LiveDub 学习' },
    { type: 'global', title: 'LiveDub 课程库' },
  ]);

  const res = await client.callTool('open_study_pane', {});
  assert.notEqual(res.isError, true);
  assert.equal(res.structuredContent.ok, true);
  assert.equal(res.structuredContent.view, 'library');
  assert.equal(res.structuredContent.activeCourseId, null);
  assert.equal(res.structuredContent.focusMs, 0);
  assert.equal(res.structuredContent.tab, 'cues');
  assert.deepEqual(res.structuredContent.coursesSummary, []);
  assert.equal(res.structuredContent.stats.courseCount, 0);

  const missing = await client.callTool('open_study_pane', { courseId: 'missing-course' });
  assert.equal(missing.isError, true);
  assert.equal(missing.structuredContent.error.code, 'COURSE_NOT_FOUND');
});

// ---------------------------------------------------------------------------
// AB-05: import_course multi-format & SSRF guard
// ---------------------------------------------------------------------------
test('AB-05: import_course supports SRT (>250 cues uncapped), VTT, JSONL, text, HTTP URL, auto-chaptering, and SSRF guard', async (t) => {
  const dataDir = makeTempDir('livedub-ab05-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  // 1. Local .srt file with 260 cues (>200 web cap, uncapped locally) + gap >2500ms after >=60s
  const srtBlocks = [];
  for (let i = 0; i < 260; i += 1) {
    // First 20 cues span 0..80s (4s each), then a 5s gap at i=20 to trigger chapter split
    const gapShift = i >= 20 ? 5000 : 0;
    const t0 = i * 4000 + gapShift;
    const t1 = t0 + 3500;
    const fmt = (ms) => {
      const h = Math.floor(ms / 3_600_000);
      const m = Math.floor((ms % 3_600_000) / 60_000);
      const s = Math.floor((ms % 60_000) / 1000);
      const f = ms % 1000;
      return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(f).padStart(3, '0')}`;
    };
    srtBlocks.push(`${i + 1}\n${fmt(t0)} --> ${fmt(t1)}\nLine ${i + 1} English\n第 ${i + 1} 行中文`);
  }
  const srtPath = path.join(dataDir, 'lecture.srt');
  fs.writeFileSync(srtPath, srtBlocks.join('\n\n'), 'utf8');

  const srtRes = await client.callTool('import_course', { source: srtPath, title: 'Large SRT Course' });
  assert.notEqual(srtRes.isError, true);
  assert.equal(srtRes.structuredContent.cueCount, 260);
  assert.ok(srtRes.structuredContent.chapterCount >= 2, 'should auto-segment chapters on >2500ms gap and 5-min cap');

  const srtCourseId = srtRes.structuredContent.courseId;
  const page2 = await client.callTool('app_list_cues', { courseId: srtCourseId, offset: 250, limit: 20 });
  assert.equal(page2.structuredContent.total, 260);
  assert.equal(page2.structuredContent.items.length, 10);
  assert.equal(page2.structuredContent.items[0].src, 'Line 251 English');
  assert.equal(page2.structuredContent.items[0].dst, '第 251 行中文');

  // 2. Inline VTT + multi-line wrapped bilingual SRT
  const multiLineSrtRes = await client.callTool('import_course', {
    source: 'multiline-bilingual.srt',
    format: 'srt',
    content: [
      '1',
      '00:00:07,120 --> 00:00:15,120',
      'The idea is simple.',
      'We compute the gradient of the loss.',
      'And take a small step.',
      '思路很简单。我们算损失的梯度。然后朝反方向走一',
      '小步。',
    ].join('\n'),
  });
  assert.equal(multiLineSrtRes.structuredContent.ok, true);
  const mlCtx = await client.callTool('get_lecture_context', {
    courseId: multiLineSrtRes.structuredContent.courseId,
    tMs: 10_000,
  });
  assert.equal(mlCtx.structuredContent.cues[0].src, 'The idea is simple. We compute the gradient of the loss. And take a small step.');
  assert.equal(mlCtx.structuredContent.cues[0].dst, '思路很简单。我们算损失的梯度。然后朝反方向走一小步。');

  const vttRes = await client.callTool('import_course', {
    source: 'inline-vtt-demo.vtt',
    content: 'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\nHello VTT\n\n00:00:05.000 --> 00:00:08.000\nSecond cue\n',
  });
  assert.equal(vttRes.structuredContent.ok, true);
  assert.equal(vttRes.structuredContent.cueCount, 2);

  // 3. Livedub session JSONL (via studio/session-parse.mjs)
  const jsonlPath = path.join(dataDir, 'session.jsonl');
  fs.writeFileSync(
    jsonlPath,
    [
      JSON.stringify({ type: 'meta', title: 'Live Session 1', langFrom: 'en', langTo: 'zh', video: 'https://example.edu/v.mp4' }),
      JSON.stringify({ type: 'segment', id: 'seg-1', t0Ms: 1000, t1Ms: 4200, text: 'Gradient descent minimizes loss.' }),
      JSON.stringify({ type: 'translation', id: 'seg-1', text: '梯度下降最小化损失。', final: true }),
      JSON.stringify({ type: 'segment', id: 'seg-2', t0Ms: 5000, t1Ms: 9000, text: 'Learning rate controls step size.' }),
      JSON.stringify({ type: 'translation', id: 'seg-2', text: '学习率控制步长。', final: true }),
    ].join('\n'),
    'utf8',
  );
  const jsonlRes = await client.callTool('import_course', { source: jsonlPath });
  assert.equal(jsonlRes.structuredContent.ok, true);
  assert.equal(jsonlRes.structuredContent.title, 'Live Session 1');
  assert.equal(jsonlRes.structuredContent.cueCount, 2);
  const jsonlCtx = await client.callTool('get_lecture_context', { courseId: jsonlRes.structuredContent.courseId, tMs: 2000 });
  assert.equal(jsonlCtx.structuredContent.cues[0].dst, '梯度下降最小化损失。');

  // 4. Plain text
  const txtRes = await client.callTool('import_course', {
    source: 'notes-raw.txt',
    format: 'text',
    content: 'First paragraph.\n\nSecond paragraph.',
  });
  assert.equal(txtRes.structuredContent.cueCount, 2);
  assert.ok(txtRes.structuredContent.warnings.some((w) => w.includes('8 秒')));

  // 5. Mocked HTTP URL (real collectPage against local ephemeral server)
  const httpServer = http.createServer((req, res) => {
    if (req.url === '/course.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><head><title>HTTP Course Page</title></head><body>
        <video src="/video.mp4"></video>
        <track kind="subtitles" srclang="en" src="/en.vtt">
        <track kind="subtitles" srclang="zh" src="/zh.vtt">
      </body></html>`);
      return;
    }
    if (req.url === '/en.vtt') {
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
      res.end('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nWelcome everyone\n');
      return;
    }
    if (req.url === '/zh.vtt') {
      res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8' });
      res.end('WEBVTT\n\n00:00:01.100 --> 00:00:03.100\n欢迎大家\n');
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  t.after(() => httpServer.close());
  const { port } = httpServer.address();

  const urlRes = await client.callTool('import_course', { source: `http://127.0.0.1:${port}/course.html` });
  assert.equal(urlRes.structuredContent.ok, true);
  assert.equal(urlRes.structuredContent.title, 'HTTP Course Page');
  assert.equal(urlRes.structuredContent.sourceType, 'url');
  assert.equal(urlRes.structuredContent.cueCount, 1);
  const urlCtx = await client.callTool('get_lecture_context', { courseId: urlRes.structuredContent.courseId, tMs: 1500 });
  assert.equal(urlCtx.structuredContent.cues[0].src, 'Welcome everyone');
  assert.equal(urlCtx.structuredContent.cues[0].dst, '欢迎大家');

  // 6. SSRF / bad URL rejections
  const ssrfRes = await client.callTool('import_course', { source: 'http://169.254.169.254/latest/meta-data/' });
  assert.equal(ssrfRes.isError, true);
  assert.equal(ssrfRes.structuredContent.error.code, 'BLOCKED_URL');

  const fileUrlRes = await client.callTool('import_course', { source: 'file:///etc/passwd' });
  assert.equal(fileUrlRes.isError, true);
  assert.ok(['BLOCKED_URL', 'INVALID_INPUT'].includes(fileUrlRes.structuredContent.error.code));
});

// ---------------------------------------------------------------------------
// AB-06: 64 KiB compact cap on all model-visible tools
// ---------------------------------------------------------------------------
test('AB-06: model-visible tools enforce <= 65,536 bytes CallToolResult cap with truncation flag', async (t) => {
  const dataDir = makeTempDir('livedub-ab06-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  // Import a course with 180 long cues (~450 chars each) inside a 300s window
  const lines = [];
  for (let i = 0; i < 180; i += 1) {
    const t0 = i * 1000;
    const t1 = t0 + 900;
    const pad = 'x'.repeat(420);
    lines.push(`${i + 1}\n00:${String(Math.floor(t0 / 60000)).padStart(2, '0')}:${String(Math.floor((t0 % 60000) / 1000)).padStart(2, '0')},000 --> 00:${String(Math.floor(t1 / 60000)).padStart(2, '0')}:${String(Math.floor((t1 % 60000) / 1000)).padStart(2, '0')},900\nCue ${i} ${pad}\n译文 ${i} ${pad}`);
  }
  const imp = await client.callTool('import_course', {
    source: 'oversized-cues.srt',
    format: 'srt',
    content: lines.join('\n\n'),
  });
  const courseId = imp.structuredContent.courseId;

  const ctx = await client.callTool('get_lecture_context', {
    courseId,
    tMs: 90_000,
    windowSec: 300,
  });
  assert.notEqual(ctx.isError, true);
  const ctxBytes = Buffer.byteLength(JSON.stringify(ctx), 'utf8');
  assert.ok(ctxBytes <= 65536, `get_lecture_context exceeded 64 KiB: ${ctxBytes}`);
  assert.equal(ctx.structuredContent.truncated, true);

  // Create large notes and verify manage_study_notes list & export_markdown stay <= 64 KiB
  for (let i = 0; i < 6; i += 1) {
    await client.callTool('app_save_note', {
      courseId,
      note: { tMs: i * 1000, title: `Big Note ${i}`, body: `B${i}-` + 'y'.repeat(18000) },
    });
  }
  const notesList = await client.callTool('manage_study_notes', { action: 'list', courseId });
  const listBytes = Buffer.byteLength(JSON.stringify(notesList), 'utf8');
  assert.ok(listBytes <= 65536, `manage_study_notes(list) exceeded 64 KiB: ${listBytes}`);

  const mdExport = await client.callTool('manage_study_notes', { action: 'export_markdown', courseId });
  const mdBytes = Buffer.byteLength(JSON.stringify(mdExport), 'utf8');
  assert.ok(mdBytes <= 65536, `manage_study_notes(export_markdown) exceeded 64 KiB: ${mdBytes}`);
});

// ---------------------------------------------------------------------------
// AB-07: Atomic concurrent writes, path safety, & glossary upsert/remove
// ---------------------------------------------------------------------------
test('AB-07: concurrent app_save_note preserves all notes, rejects bad IDs, and manage_glossary deduplicates case-insensitively', async (t) => {
  const dataDir = makeTempDir('livedub-ab07-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'concurrent-notes.txt',
    format: 'text',
    content: 'Alpha\nBeta',
  });
  const courseId = imp.structuredContent.courseId;

  // Fire 15 concurrent app_save_note calls
  const saves = Array.from({ length: 15 }, (_, idx) =>
    client.callTool('app_save_note', {
      courseId,
      note: { tMs: idx * 1000, title: `Note ${idx}`, body: `Body ${idx}`, tags: ['parallel'] },
    }),
  );
  const results = await Promise.all(saves);
  assert.ok(results.every((r) => r.structuredContent?.ok === true));

  const listed = await client.callTool('manage_study_notes', { action: 'list', courseId });
  assert.equal(listed.structuredContent.notes.length, 15);

  const notesFile = path.join(dataDir, 'notes', `${courseId}.json`);
  const parsed = JSON.parse(fs.readFileSync(notesFile, 'utf8'));
  assert.equal(parsed.notes.length, 15);
  const leftoverTmp = fs.readdirSync(path.join(dataDir, 'notes')).filter((name) => name.includes('.tmp-'));
  assert.deepEqual(leftoverTmp, []);

  // Traversal / invalid ID check
  const badId = await client.callTool('manage_study_notes', { action: 'list', courseId: '../etc' });
  assert.equal(badId.isError, true);
  assert.equal(badId.structuredContent.error.code, 'INVALID_INPUT');

  // Glossary case-insensitive upsert / merge / remove
  const g1 = await client.callTool('manage_glossary', {
    action: 'upsert',
    terms: [
      { src: 'gradient descent', dst: '梯度下降', note: 'first' },
      { src: 'Learning Rate', dst: '学习率' },
    ],
  });
  assert.equal(g1.structuredContent.added, 2);

  const g2 = await client.callTool('manage_glossary', {
    action: 'upsert',
    terms: [{ src: 'Gradient Descent', dst: '梯度下降法', note: 'updated' }],
  });
  assert.equal(g2.structuredContent.added, 0);
  assert.equal(g2.structuredContent.updated, 1);
  assert.equal(g2.structuredContent.totalInScope, 2);

  await client.callTool('manage_glossary', {
    action: 'upsert',
    courseId,
    terms: [{ src: 'learning rate', dst: '步长（学习率）' }],
  });

  const gList = await client.callTool('manage_glossary', { action: 'list', courseId });
  assert.equal(gList.structuredContent.global.length, 2);
  assert.equal(gList.structuredContent.courseTerms.length, 1);
  const mergedLr = gList.structuredContent.merged.find((item) => item.src.toLowerCase() === 'learning rate');
  assert.equal(mergedLr.dst, '步长（学习率）');

  const gRem = await client.callTool('manage_glossary', {
    action: 'remove',
    removeSrc: ['GRADIENT DESCENT'],
  });
  assert.equal(gRem.structuredContent.removed, 1);
  assert.equal(gRem.structuredContent.totalInScope, 1);
});

// ---------------------------------------------------------------------------
// AB-08: Markdown & Obsidian export contracts
// ---------------------------------------------------------------------------
test('AB-08: export_markdown and export_obsidian contracts (disabled error + vault write + index)', async (t) => {
  const dataDir = makeTempDir('livedub-ab08-');
  const vaultDir = makeTempDir('livedub-vault-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'obsidian-course.txt',
    title: 'CS229 Lecture 1',
    format: 'text',
    content: 'Gradient descent is iterative.',
  });
  const courseId = imp.structuredContent.courseId;

  await client.callTool('manage_study_notes', {
    action: 'create',
    courseId,
    note: {
      tMs: 12000,
      title: 'Key Intuition',
      body: '沿着负梯度方向更新参数。',
      quotes: [{ t0Ms: 0, t1Ms: 8000, src: 'Gradient descent is iterative.', dst: '梯度下降是迭代的。' }],
      tags: ['core'],
      kind: 'note',
    },
  });

  // Markdown export
  const mdRes = await client.callTool('manage_study_notes', { action: 'export_markdown', courseId });
  assert.notEqual(mdRes.isError, true);
  assert.ok(mdRes.structuredContent.uri.startsWith('file://'));
  assert.ok(fs.existsSync(mdRes.structuredContent.path));
  assert.equal(fileURLToPath(mdRes.structuredContent.uri), mdRes.structuredContent.path);
  const mdText = fs.readFileSync(mdRes.structuredContent.path, 'utf8');
  assert.match(mdText, /generatedBy:\s*"livedub"/);
  assert.match(mdText, /沿着负梯度方向更新参数/);

  // Obsidian disabled -> OBSIDIAN_NOT_CONFIGURED
  const obsErr = await client.callTool('manage_study_notes', { action: 'export_obsidian', courseId });
  assert.equal(obsErr.isError, true);
  assert.equal(obsErr.structuredContent.error.code, 'OBSIDIAN_NOT_CONFIGURED');

  // Enable Obsidian & export
  await client.callTool('app_save_settings', {
    patch: { obsidian: { enabled: true, dir: vaultDir, assetsSubdir: 'livedub-assets', autoExport: false } },
  });

  const obsOk = await client.callTool('manage_study_notes', { action: 'export_obsidian', courseId });
  assert.notEqual(obsOk.isError, true);
  assert.equal(obsOk.structuredContent.action, 'export_obsidian');
  const expectedDate = localDateString();
  assert.ok(obsOk.structuredContent.path.endsWith(`CS229 Lecture 1-${expectedDate}.md`));
  assert.ok(fs.existsSync(obsOk.structuredContent.path));
  assert.ok(fs.existsSync(obsOk.structuredContent.indexPath));
  assert.equal(path.basename(obsOk.structuredContent.indexPath), 'livedub-notes-index.md');

  const vaultNote = fs.readFileSync(obsOk.structuredContent.path, 'utf8');
  assert.match(vaultNote, /source:\s*"livedub"/);
  assert.match(vaultNote, /tags:\s*\[livedub,\s*video-notes\]/);
  const indexContent = fs.readFileSync(obsOk.structuredContent.indexPath, 'utf8');
  assert.match(indexContent, /CS229 Lecture 1/);
});

// ---------------------------------------------------------------------------
// AB-09: Leitner flashcards & settings validation
// ---------------------------------------------------------------------------
test('AB-09: app_manage_flashcards Leitner box transitions and app_save_settings loopback validation', async (t) => {
  const dataDir = makeTempDir('livedub-ab09-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'flashcards-course.txt',
    format: 'text',
    content: 'Loss function basics.',
  });
  const courseId = imp.structuredContent.courseId;

  const created = await client.callTool('app_manage_flashcards', {
    action: 'upsert',
    courseId,
    card: { front: 'What is SGD?', back: 'Stochastic Gradient Descent', tMs: 0 },
  });
  assert.equal(created.structuredContent.created, true);
  const cardId = created.structuredContent.card.id;
  assert.equal(created.structuredContent.card.box, 1);

  // good -> box 2 (+1 day)
  const r1 = await client.callTool('app_manage_flashcards', { action: 'review', courseId, cardId, rating: 'good' });
  assert.equal(r1.structuredContent.card.box, 2);
  assert.equal(r1.structuredContent.card.lastResult, 'good');
  const diff1 = new Date(r1.structuredContent.card.nextReviewAt).getTime() - new Date(r1.structuredContent.card.updatedAt).getTime();
  assert.ok(diff1 >= 23 * 3600 * 1000 && diff1 <= 25 * 3600 * 1000);

  // easy -> box 4 (+7 days)
  const r2 = await client.callTool('app_manage_flashcards', { action: 'review', courseId, cardId, rating: 'easy' });
  assert.equal(r2.structuredContent.card.box, 4);
  const diff2 = new Date(r2.structuredContent.card.nextReviewAt).getTime() - new Date(r2.structuredContent.card.updatedAt).getTime();
  assert.ok(diff2 >= 6.9 * 86400 * 1000 && diff2 <= 7.1 * 86400 * 1000);

  // again -> box 1 (+10 minutes)
  const r3 = await client.callTool('app_manage_flashcards', { action: 'review', courseId, cardId, rating: 'again' });
  assert.equal(r3.structuredContent.card.box, 1);
  assert.equal(r3.structuredContent.card.lastResult, 'again');
  const diff3 = new Date(r3.structuredContent.card.nextReviewAt).getTime() - new Date(r3.structuredContent.card.updatedAt).getTime();
  assert.ok(diff3 >= 9 * 60 * 1000 && diff3 <= 11 * 60 * 1000);

  // delete & missing check
  const delOk = await client.callTool('app_manage_flashcards', { action: 'delete', courseId, cardId });
  assert.equal(delOk.structuredContent.deleted, true);
  const delMissing = await client.callTool('app_manage_flashcards', { action: 'delete', courseId, cardId });
  assert.equal(delMissing.isError, true);
  assert.equal(delMissing.structuredContent.error.code, 'CARD_NOT_FOUND');

  // Settings SSRF & schema validation
  const badUrl = await client.callTool('app_save_settings', { patch: { engineUrl: 'http://evil.com:8787' } });
  assert.equal(badUrl.isError, true);
  assert.equal(badUrl.structuredContent.error.code, 'INVALID_INPUT');

  const badKey = await client.callTool('app_save_settings', { patch: { unknownKey: 123 } });
  assert.equal(badKey.isError, true);
  assert.equal(badKey.structuredContent.error.code, 'INVALID_INPUT');

  const okSettings = await client.callTool('app_save_settings', {
    patch: { theme: 'dark', engineUrl: 'http://127.0.0.1:19999' },
  });
  assert.equal(okSettings.structuredContent.ok, true);
  assert.equal(okSettings.structuredContent.settings.theme, 'dark');
});

// ---------------------------------------------------------------------------
// AB-10: engine-bridge online & offline resilience
// ---------------------------------------------------------------------------
test('AB-10: get_live_status and app_poll_live handle offline engine gracefully and stream seq events when online', async (t) => {
  const dataDir = makeTempDir('livedub-ab10-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  // Point engineUrl to closed ephemeral port
  const probePortServer = http.createServer();
  await new Promise((resolve) => probePortServer.listen(0, '127.0.0.1', resolve));
  const closedPort = probePortServer.address().port;
  await new Promise((resolve) => probePortServer.close(resolve));

  await client.callTool('app_save_settings', { patch: { engineUrl: `http://127.0.0.1:${closedPort}` } });

  const offlineStatus = await client.callTool('get_live_status', { lastSec: 60 });
  assert.notEqual(offlineStatus.isError, true);
  assert.equal(offlineStatus.structuredContent.engineOnline, false);
  assert.deepEqual(offlineStatus.structuredContent.recentEvents, []);

  const offlinePoll = await client.callTool('app_poll_live', { sinceSeq: 5 });
  assert.notEqual(offlinePoll.isError, true);
  assert.equal(offlinePoll.structuredContent.online, false);
  assert.equal(offlinePoll.structuredContent.latestSeq, 5);
  assert.deepEqual(offlinePoll.structuredContent.events, []);

  // Now spin up mock local HTTP engine
  const now = Date.now();
  const mockEvents = [
    { seq: 1, sessionId: 's_1', type: 'segment', ts: now - 2000, payload: { id: 'seg-1', t0Ms: 1000, t1Ms: 3000, text: 'Hello world' } },
    { seq: 2, sessionId: 's_1', type: 'translation', ts: now - 1000, payload: { id: 'seg-1', text: '你好世界', final: true } },
  ];
  const mockEngine = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: '0.8.0', providers: { asr: 'whisper-local', translate: 'deepseek', tts: 'minimax' } }));
      return;
    }
    if (parsed.pathname === '/api/live/events') {
      const since = Number(parsed.searchParams.get('since') ?? 0);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, seq: 2, sessions: 1, events: mockEvents.filter((e) => e.seq > since) }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mockEngine.listen(0, '127.0.0.1', resolve));
  t.after(() => mockEngine.close());
  const onlinePort = mockEngine.address().port;

  await client.callTool('app_save_settings', { patch: { engineUrl: `http://127.0.0.1:${onlinePort}` } });

  const onlineStatus = await client.callTool('get_live_status', { lastSec: 60 });
  assert.equal(onlineStatus.structuredContent.engineOnline, true);
  assert.equal(onlineStatus.structuredContent.activeSessions, 1);
  assert.equal(onlineStatus.structuredContent.latestSeq, 2);
  assert.equal(onlineStatus.structuredContent.providers.translate, 'deepseek');
  assert.equal(onlineStatus.structuredContent.recentEvents.length, 2);

  const pollSince1 = await client.callTool('app_poll_live', { sinceSeq: 1 });
  assert.equal(pollSince1.structuredContent.online, true);
  assert.equal(pollSince1.structuredContent.latestSeq, 2);
  assert.equal(pollSince1.structuredContent.events.length, 1);
  assert.equal(pollSince1.structuredContent.events[0].seq, 2);
});

// ---------------------------------------------------------------------------
// AB-11: manage_flashcards (model+app tool #7, cross-course due, 64 KiB cap)
// ---------------------------------------------------------------------------
test('AB-11: manage_flashcards supports upsert, list, review, delete, cross-course due aggregation, and 64 KiB cap', async (t) => {
  const dataDir = makeTempDir('livedub-ab11-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const impA = await client.callTool('import_course', {
    source: 'course-a.txt',
    title: 'Course A',
    format: 'text',
    content: 'Backpropagation basics.',
  });
  const courseAId = impA.structuredContent.courseId;

  const impB = await client.callTool('import_course', {
    source: 'course-b.txt',
    title: 'Course B',
    format: 'text',
    content: 'Attention mechanism.',
  });
  const courseBId = impB.structuredContent.courseId;

  // Upsert two cards in Course A and one in Course B
  const cA1 = await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId: courseAId,
    card: { front: 'What is backprop?', back: 'Reverse-mode automatic differentiation.' },
  });
  assert.equal(cA1.structuredContent.ok, true);
  assert.equal(cA1.structuredContent.created, true);
  const cardA1Id = cA1.structuredContent.card.id;

  const cA2 = await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId: courseAId,
    card: { front: 'Vanishing gradient?', back: 'Gradients shrink exponentially across deep layers.' },
  });
  const cardA2Id = cA2.structuredContent.card.id;

  // Review cardA1 as good (+1 day -> not due), delete cardA2
  const reviewed = await client.callTool('manage_flashcards', {
    action: 'review',
    courseId: courseAId,
    cardId: cardA1Id,
    rating: 'good',
  });
  assert.equal(reviewed.structuredContent.card.box, 2);
  assert.equal(reviewed.structuredContent.card.lastResult, 'good');

  const deleted = await client.callTool('manage_flashcards', {
    action: 'delete',
    courseId: courseAId,
    cardId: cardA2Id,
  });
  assert.equal(deleted.structuredContent.deleted, true);

  // Create due cards: Course B first, then Course A
  const cB1 = await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId: courseBId,
    card: { front: 'What is scaled dot-product attention?', back: 'softmax(QK^T / sqrt(d_k)) V' },
  });
  const cardB1Id = cB1.structuredContent.card.id;

  await new Promise((r) => setTimeout(r, 10));
  const cA3 = await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId: courseAId,
    card: { front: 'What is momentum?', back: 'Exponential moving average of past gradients.' },
  });
  const cardA3Id = cA3.structuredContent.card.id;

  // Cross-course due (courseId omitted)
  const dueAll = await client.callTool('manage_flashcards', { action: 'due' });
  assert.equal(dueAll.structuredContent.ok, true);
  assert.equal(dueAll.structuredContent.action, 'due');
  assert.equal(dueAll.structuredContent.courseId, null);
  assert.equal(dueAll.structuredContent.totalDue, 2);
  assert.equal(dueAll.structuredContent.cards.length, 2);
  assert.equal(dueAll.structuredContent.cards[0].id, cardB1Id);
  assert.equal(dueAll.structuredContent.cards[0].courseId, courseBId);
  assert.equal(dueAll.structuredContent.cards[0].courseTitle, 'Course B');
  assert.equal(dueAll.structuredContent.cards[1].id, cardA3Id);
  assert.equal(dueAll.structuredContent.cards[1].courseId, courseAId);
  assert.equal(dueAll.structuredContent.cards[1].courseTitle, 'Course A');
  assert.ok(dueAll.structuredContent.cards[0].nextReviewAt <= dueAll.structuredContent.cards[1].nextReviewAt);

  // Cross-course due with limit: 1
  const dueLimited = await client.callTool('manage_flashcards', { action: 'due', limit: 1 });
  assert.equal(dueLimited.structuredContent.cards.length, 1);
  assert.equal(dueLimited.structuredContent.totalDue, 2);

  // Course-scoped due
  const dueCourseA = await client.callTool('manage_flashcards', { action: 'due', courseId: courseAId });
  assert.equal(dueCourseA.structuredContent.courseId, courseAId);
  assert.equal(dueCourseA.structuredContent.cards.length, 1);
  assert.equal(dueCourseA.structuredContent.cards[0].id, cardA3Id);

  // Missing course on due -> COURSE_NOT_FOUND
  const dueMissing = await client.callTool('manage_flashcards', { action: 'due', courseId: 'no-such-course' });
  assert.equal(dueMissing.isError, true);
  assert.equal(dueMissing.structuredContent.error.code, 'COURSE_NOT_FOUND');

  // Missing courseId on non-due -> INVALID_INPUT
  const listNoCourse = await client.callTool('manage_flashcards', { action: 'list' });
  assert.equal(listNoCourse.isError, true);
  assert.equal(listNoCourse.structuredContent.error.code, 'INVALID_INPUT');

  // 64 KiB cap enforcement on oversized cards list/due
  for (let i = 0; i < 20; i += 1) {
    await client.callTool('manage_flashcards', {
      action: 'upsert',
      courseId: courseBId,
      card: { front: `Big Card ${i}`, back: `Answer ${i}-` + 'z'.repeat(6000) },
    });
  }
  const bigList = await client.callTool('manage_flashcards', { action: 'list', courseId: courseBId, limit: 50 });
  const bigListBytes = Buffer.byteLength(JSON.stringify(bigList), 'utf8');
  assert.ok(bigListBytes <= 65536, `manage_flashcards(list) exceeded 64 KiB: ${bigListBytes}`);
  assert.equal(bigList.structuredContent.truncated, true);
});

// ---------------------------------------------------------------------------
// AB-12: Dynamic MCP Resources & URI Templates
// ---------------------------------------------------------------------------
test('AB-12: resources/templates/list, dynamic resources/list, and resources/read for livedub://course/<id>/summary|notes', async (t) => {
  const dataDir = makeTempDir('livedub-ab12-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const tplRes = await client.request('resources/templates/list');
  assert.ok(Array.isArray(tplRes.result?.resourceTemplates));
  const templates = tplRes.result.resourceTemplates;
  assert.equal(templates.length, 4);
  assert.ok(templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/summary' && tpl.mimeType === 'text/markdown'));
  assert.ok(templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/notes' && tpl.mimeType === 'text/markdown'));
  assert.ok(templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/flashcards' && tpl.mimeType === 'text/markdown'));
  assert.ok(templates.some((tpl) => tpl.uriTemplate === 'livedub://course/{courseId}/causal' && tpl.mimeType === 'text/markdown'));

  const imp = await client.callTool('import_course', {
    source: 'res-course.srt',
    title: 'Dynamic Resource Course',
    format: 'srt',
    content: '1\n00:00:01,000 --> 00:00:05,000\nNeural networks learn representations.\n神经网络学习表征。\n',
  });
  const courseId = imp.structuredContent.courseId;

  await client.callTool('manage_study_notes', {
    action: 'create',
    courseId,
    note: { tMs: 1000, title: 'Representation Learning', body: '隐藏层提取层次化特征。', kind: 'note' },
  });
  await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId,
    card: { front: 'What do hidden layers learn?', back: 'Hierarchical representations.' },
  });

  const listRes = await client.request('resources/list');
  const uris = listRes.result.resources.map((r) => r.uri);
  assert.ok(uris.includes('ui://livedub/study.html'));
  assert.ok(uris.includes(`livedub://course/${courseId}/summary`));
  assert.ok(uris.includes(`livedub://course/${courseId}/notes`));
  assert.ok(uris.includes(`livedub://course/${courseId}/flashcards`));
  assert.ok(uris.includes(`livedub://course/${courseId}/causal`));

  const summaryRead = await client.request('resources/read', { uri: `livedub://course/${courseId}/summary` });
  assert.equal(summaryRead.result.contents.length, 1);
  assert.equal(summaryRead.result.contents[0].mimeType, 'text/markdown');
  assert.match(summaryRead.result.contents[0].text, /Dynamic Resource Course/);
  assert.match(summaryRead.result.contents[0].text, /第 1 节/);

  const notesRead = await client.request('resources/read', { uri: `livedub://course/${courseId}/notes` });
  assert.equal(notesRead.result.contents.length, 1);
  assert.equal(notesRead.result.contents[0].mimeType, 'text/markdown');
  assert.match(notesRead.result.contents[0].text, /generatedBy:\s*"livedub"/);
  assert.match(notesRead.result.contents[0].text, /隐藏层提取层次化特征/);

  const missingCourseRead = await client.request('resources/read', { uri: 'livedub://course/missing-course/summary' });
  assert.equal(missingCourseRead.error?.code, -32602);

  const invalidUriRead = await client.request('resources/read', { uri: 'livedub://course/bad..id/notes' });
  assert.equal(invalidUriRead.error?.code, -32602);
});

// ---------------------------------------------------------------------------
// AB-13: MCP Prompts Capability (prompts/list, prompts/get, error handling)
// ---------------------------------------------------------------------------
test('AB-13: initialize advertises capabilities.prompts and prompts/list + prompts/get serve 5 lecture-grounded prompts', async (t) => {
  const dataDir = makeTempDir('livedub-ab13-');
  const client = new McpStdioClient(SERVER_PATH, ['--data-dir', dataDir]);
  t.after(() => client.close());

  const init = await client.request('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'agy-test', version: '1.1.0' },
  });
  assert.deepEqual(init.result.capabilities.prompts, { listChanged: false });
  client.notify('notifications/initialized');

  const listRes = await client.request('prompts/list');
  const promptNames = listRes.result.prompts.map((p) => p.name);
  assert.deepEqual(promptNames, [
    'feynman_explain',
    'code_along_exercise',
    'recall_quiz_3q',
    'chapter_synthesis',
    'extract_causal_graph',
  ]);

  const imp = await client.callTool('import_course', {
    source: 'prompts-course.srt',
    title: 'Gradient Descent Deep Dive',
    format: 'srt',
    content: [
      '1',
      '00:00:01,000 --> 00:00:05,000',
      'Gradient descent steps opposite to the gradient.',
      '梯度下降沿梯度的反方向前进。',
      '',
      '2',
      '00:00:06,000 --> 00:00:10,000',
      'The learning rate scales each update.',
      '学习率缩放每次参数更新的步长。',
    ].join('\n'),
  });
  const courseId = imp.structuredContent.courseId;

  const p1 = await client.request('prompts/get', {
    name: 'feynman_explain',
    arguments: { courseId, tMs: 2000 },
  });
  assert.equal(p1.result.messages[0].role, 'user');
  assert.equal(p1.result.messages[0].content.type, 'text');
  assert.match(p1.result.messages[0].content.text, /Gradient descent steps opposite to the gradient/);

  const p2 = await client.request('prompts/get', {
    name: 'code_along_exercise',
    arguments: { courseId, tMs: 2000, language: 'python' },
  });
  assert.match(p2.result.messages[0].content.text, /python/i);
  assert.match(p2.result.messages[0].content.text, /Gradient descent/);

  const p3 = await client.request('prompts/get', {
    name: 'recall_quiz_3q',
    arguments: { courseId, tMs: 2000 },
  });
  assert.match(p3.result.messages[0].content.text, /3/);
  assert.match(p3.result.messages[0].content.text, /learning rate/i);

  const p4 = await client.request('prompts/get', {
    name: 'chapter_synthesis',
    arguments: { courseId, chapterId: 'ch-1' },
  });
  assert.match(p4.result.messages[0].content.text, /第 1 节/);
  assert.match(p4.result.messages[0].content.text, /梯度下降/);

  const unknownPrompt = await client.request('prompts/get', {
    name: 'no_such_prompt',
    arguments: { courseId },
  });
  assert.equal(unknownPrompt.error?.code, -32602);

  const missingCoursePrompt = await client.request('prompts/get', {
    name: 'feynman_explain',
    arguments: { courseId: 'does-not-exist' },
  });
  assert.equal(missingCoursePrompt.error?.code, -32602);
});

// ---------------------------------------------------------------------------
// AB-14: import_course format: "live" capture + offline/empty error paths
// ---------------------------------------------------------------------------
test('AB-14: import_course format="live" captures paired segments + translations + OCR and handles offline/empty errors', async (t) => {
  const dataDir = makeTempDir('livedub-ab14-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  // 1. Offline engine -> ENGINE_OFFLINE
  const probeClosed = http.createServer();
  await new Promise((resolve) => probeClosed.listen(0, '127.0.0.1', resolve));
  const closedPort = probeClosed.address().port;
  await new Promise((resolve) => probeClosed.close(resolve));
  await client.callTool('app_save_settings', { patch: { engineUrl: `http://127.0.0.1:${closedPort}` } });

  const offlineRes = await client.callTool('import_course', { source: 'live', format: 'live' });
  assert.equal(offlineRes.isError, true);
  assert.equal(offlineRes.structuredContent.error.code, 'ENGINE_OFFLINE');

  // 2. Online engine with 0 segments -> PARSE_FAILED
  let mockEvents = [{ seq: 1, sessionId: 's_1', type: 'status', ts: Date.now(), payload: { state: 'listening' } }];
  const mockEngine = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    if (parsed.pathname === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, version: '0.8.0' }));
      return;
    }
    if (parsed.pathname === '/api/live/events') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, seq: mockEvents.length, sessions: 1, events: mockEvents }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise((resolve) => mockEngine.listen(0, '127.0.0.1', resolve));
  t.after(() => mockEngine.close());
  const onlinePort = mockEngine.address().port;
  await client.callTool('app_save_settings', { patch: { engineUrl: `http://127.0.0.1:${onlinePort}` } });

  const emptyRes = await client.callTool('import_course', { source: 'live', format: 'auto' });
  assert.equal(emptyRes.isError, true);
  assert.equal(emptyRes.structuredContent.error.code, 'PARSE_FAILED');

  // 3. Online engine with segments, final + non-final translations, and visual-context / visual_context OCR
  const now = Date.now();
  mockEvents = [
    { seq: 1, sessionId: 's_1', type: 'visual-context', ts: now - 9500, payload: { text: 'Slide 1: Transformers' } },
    { seq: 2, sessionId: 's_1', type: 'segment', ts: now - 9000, payload: { id: 'seg-2', t0Ms: 5000, t1Ms: 8500, text: 'Self-attention scales quadratically.' } },
    { seq: 3, sessionId: 's_1', type: 'translation', ts: now - 8500, payload: { id: 'seg-2', text: '自注意力具有平方复杂度。', final: true } },
    { seq: 4, sessionId: 's_1', type: 'segment', ts: now - 15000, payload: { id: 'seg-1', t0Ms: 1000, t1Ms: 4000, text: 'Welcome to lecture two.' } },
    { seq: 5, sessionId: 's_1', type: 'translation', ts: now - 14500, payload: { id: 'seg-1', text: '欢迎来到第二讲（草稿）', final: false } },
    { seq: 6, sessionId: 's_1', type: 'translation', ts: now - 14000, payload: { id: 'seg-1', text: '欢迎来到第二讲。', final: true } },
    { seq: 7, sessionId: 's_1', type: 'visual_context', ts: now - 14800, payload: { text: 'Slide 0: Intro' } },
  ];

  const liveImp = await client.callTool('import_course', {
    source: 'live',
    format: 'auto',
    lastSec: 120,
  });
  assert.notEqual(liveImp.isError, true);
  assert.equal(liveImp.structuredContent.ok, true);
  assert.equal(liveImp.structuredContent.sourceType, 'live');
  assert.match(liveImp.structuredContent.title, /^LiveDub 实时课程 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(liveImp.structuredContent.cueCount, 2);
  assert.ok(liveImp.structuredContent.chapterCount >= 1);

  const cuesRes = await client.callTool('app_list_cues', { courseId: liveImp.structuredContent.courseId, offset: 0, limit: 10 });
  assert.equal(cuesRes.structuredContent.items.length, 2);
  // Sorted ascending by t0Ms
  assert.equal(cuesRes.structuredContent.items[0].src, 'Welcome to lecture two.');
  assert.equal(cuesRes.structuredContent.items[0].dst, '欢迎来到第二讲。');
  assert.equal(cuesRes.structuredContent.items[0].ocr, 'Slide 0: Intro');
  assert.equal(cuesRes.structuredContent.items[1].src, 'Self-attention scales quadratically.');
  assert.equal(cuesRes.structuredContent.items[1].dst, '自注意力具有平方复杂度。');
  assert.equal(cuesRes.structuredContent.items[1].ocr, 'Slide 1: Transformers');

  // 4. Direct options.fetch injection test for importer.mjs
  const { PluginStore } = await import(pathToFileURL(path.join(BACKEND_DIR, 'store.mjs')).href);
  const { importCourse } = await import(pathToFileURL(path.join(BACKEND_DIR, 'importer.mjs')).href);
  const unitStore = new PluginStore(makeTempDir('livedub-ab14-unit-'));
  unitStore.ensureBaseLayout();
  const unitRes = await importCourse(
    unitStore,
    { source: 'live', format: 'live', title: 'Injected Fetch Live' },
    {
      fetch: async (url) => {
        if (String(url).endsWith('/health')) {
          return { ok: true, json: async () => ({ ok: true, version: '0.8.0' }) };
        }
        return {
          ok: true,
          json: async () => ({
            ok: true,
            seq: 2,
            sessions: 1,
            events: [
              { seq: 1, sessionId: 'u1', type: 'segment', ts: Date.now(), payload: { id: 's1', t0Ms: 0, t1Ms: 2000, text: 'Mocked live cue' } },
              { seq: 2, sessionId: 'u1', type: 'translation', ts: Date.now(), payload: { id: 's1', text: '模拟实时字幕', final: true } },
            ],
          }),
        };
      },
    },
  );
  assert.equal(unitRes.sourceType, 'live');
  assert.equal(unitRes.title, 'Injected Fetch Live');
  assert.equal(unitRes.cueCount, 1);
  assert.notEqual(unitRes.courseId, liveImp.structuredContent.courseId);
});

// ---------------------------------------------------------------------------
// AB-15: search_study_library cross-course & scoped search + 64 KiB cap
// ---------------------------------------------------------------------------
test('AB-15: search_study_library searches cues, notes, glossary, cards across courses and enforces 64 KiB cap', async (t) => {
  const dataDir = makeTempDir('livedub-ab15-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const c1 = await client.callTool('import_course', {
    source: 'search-c1.srt',
    title: 'Optimization 101',
    format: 'srt',
    content: '1\n00:00:01,000 --> 00:00:04,000\nMomentum accelerates SGD.\n动量法加速随机梯度下降。\n',
  });
  const course1 = c1.structuredContent.courseId;

  const c2 = await client.callTool('import_course', {
    source: 'search-c2.srt',
    title: 'Transformers 101',
    format: 'srt',
    content: '1\n00:00:01,000 --> 00:00:04,000\nLayerNorm stabilizes training.\n层归一化稳定训练。\n',
  });
  const course2 = c2.structuredContent.courseId;

  await client.callTool('manage_study_notes', {
    action: 'create',
    courseId: course2,
    note: { tMs: 2000, title: 'Optimizer Note', body: 'Adam combines momentum and RMSProp.', tags: ['adam', 'momentum'] },
  });
  await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId: course1,
    card: { front: 'What does momentum reduce?', back: 'Oscillations in high-curvature directions.', tMs: 1000 },
  });
  await client.callTool('manage_glossary', {
    action: 'upsert',
    terms: [{ src: 'momentum', dst: '动量', note: 'Exponential moving average' }],
  });

  // Cross-course search across all scopes
  const allHits = await client.callTool('search_study_library', { query: 'MOMENTUM' });
  assert.notEqual(allHits.isError, true);
  assert.equal(allHits.structuredContent.ok, true);
  assert.equal(allHits.structuredContent.scope, 'all');
  assert.equal(allHits.structuredContent.truncated, false);
  const hitTypes = new Set(allHits.structuredContent.results.map((r) => r.type));
  assert.ok(hitTypes.has('cue'));
  assert.ok(hitTypes.has('note'));
  assert.ok(hitTypes.has('card'));
  assert.ok(hitTypes.has('glossary'));
  assert.ok(allHits.structuredContent.totalHits >= 4);

  // Scoped to notes
  const noteHits = await client.callTool('search_study_library', { query: 'momentum', scope: 'notes' });
  assert.equal(noteHits.structuredContent.results.length, 1);
  assert.equal(noteHits.structuredContent.results[0].type, 'note');
  assert.equal(noteHits.structuredContent.results[0].courseId, course2);

  // Scoped to course1
  const c1Hits = await client.callTool('search_study_library', { query: 'momentum', courseId: course1 });
  assert.ok(c1Hits.structuredContent.results.every((r) => r.courseId === course1));
  assert.ok(c1Hits.structuredContent.results.some((r) => r.type === 'cue'));
  assert.ok(c1Hits.structuredContent.results.some((r) => r.type === 'card'));

  // Missing courseId -> COURSE_NOT_FOUND
  const missingCourse = await client.callTool('search_study_library', { query: 'momentum', courseId: 'missing-id' });
  assert.equal(missingCourse.isError, true);
  assert.equal(missingCourse.structuredContent.error.code, 'COURSE_NOT_FOUND');

  // 64 KiB cap enforcement with many oversized notes
  for (let i = 0; i < 20; i += 1) {
    await client.callTool('app_save_note', {
      courseId: course2,
      note: { tMs: i * 1000, title: `Huge Match ${i}`, body: `hugecapneedle ` + 'x'.repeat(5000) },
    });
  }
  const bigSearch = await client.callTool('search_study_library', { query: 'hugecapneedle', scope: 'notes', limit: 50 });
  const bigBytes = Buffer.byteLength(JSON.stringify(bigSearch), 'utf8');
  assert.ok(bigBytes <= 65536, `search_study_library exceeded 64 KiB: ${bigBytes}`);
});

// ---------------------------------------------------------------------------
// AB-16: app_manage_course (rename, update_chapter, set_progress, delete)
// ---------------------------------------------------------------------------
test('AB-16: app_manage_course handles rename, update_chapter, set_progress across reload, and cascading delete', async (t) => {
  const dataDir = makeTempDir('livedub-ab16-');
  let client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'manage-course.srt',
    title: 'Original Course Title',
    format: 'srt',
    content: [
      '1\n00:00:01,000 --> 00:00:04,000\nChapter 1 cue\n第一章字幕\n',
      '2\n00:05:10,000 --> 00:05:14,000\nChapter 2 cue\n第二章字幕\n',
    ].join('\n'),
  });
  const courseId = imp.structuredContent.courseId;
  assert.equal(imp.structuredContent.chapterCount, 2);

  await client.callTool('app_save_note', { courseId, note: { tMs: 1000, body: 'Note to be deleted' } });
  await client.callTool('app_manage_flashcards', { action: 'upsert', courseId, card: { front: 'Q', back: 'A' } });
  await client.callTool('manage_glossary', { action: 'upsert', courseId, terms: [{ src: 'epoch', dst: '轮次' }] });
  await client.callTool('manage_glossary', { action: 'upsert', terms: [{ src: 'loss', dst: '损失' }] });

  // 1. Rename
  const renamed = await client.callTool('app_manage_course', {
    action: 'rename',
    courseId,
    title: 'Renamed Course Title',
  });
  assert.notEqual(renamed.isError, true);
  assert.equal(renamed.structuredContent.ok, true);
  assert.equal(renamed.structuredContent.title, 'Renamed Course Title');

  const emptyRename = await client.callTool('app_manage_course', {
    action: 'rename',
    courseId,
    title: '   ',
  });
  assert.equal(emptyRename.isError, true);
  assert.equal(emptyRename.structuredContent.error.code, 'INVALID_INPUT');

  // 2. Update chapter
  const chUpd = await client.callTool('app_manage_course', {
    action: 'update_chapter',
    courseId,
    chapterId: 'ch-1',
    title: 'Introduction & Motivation',
    summary: 'Covers core problem formulation.',
  });
  assert.notEqual(chUpd.isError, true);
  assert.equal(chUpd.structuredContent.chapter.id, 'ch-1');
  assert.equal(chUpd.structuredContent.chapter.title, 'Introduction & Motivation');
  assert.equal(chUpd.structuredContent.chapter.summary, 'Covers core problem formulation.');

  const chMissing = await client.callTool('app_manage_course', {
    action: 'update_chapter',
    courseId,
    chapterId: 'ch-999',
    title: 'Nope',
  });
  assert.equal(chMissing.isError, true);
  assert.equal(chMissing.structuredContent.error.code, 'INVALID_INPUT');

  // 3. Set progress (dedupes and filters invalid chapter IDs)
  const prog = await client.callTool('app_manage_course', {
    action: 'set_progress',
    courseId,
    lastMs: 310_000,
    lastCueId: 'cue-0002',
    completedChapterIds: ['ch-1', 'ch-1', 'nonexistent-ch'],
  });
  assert.notEqual(prog.isError, true);
  assert.equal(prog.structuredContent.progress.lastMs, 310_000);
  assert.equal(prog.structuredContent.progress.lastCueId, 'cue-0002');
  assert.deepEqual(prog.structuredContent.progress.completedChapterIds, ['ch-1']);

  // Verify persistence across server restart
  await client.close();
  client = await startConnectedClient(dataDir);

  const boot = await client.callTool('app_get_bootstrap', { courseId });
  assert.equal(boot.structuredContent.activeCourse.title, 'Renamed Course Title');
  assert.equal(boot.structuredContent.activeCourse.chapters[0].title, 'Introduction & Motivation');
  assert.equal(boot.structuredContent.activeCourse.completedChapterCount, 1);
  assert.deepEqual(boot.structuredContent.activeCourse.progress.completedChapterIds, ['ch-1']);
  assert.equal(boot.structuredContent.activeCourse.progress.lastMs, 310_000);
  assert.equal(boot.structuredContent.courses[0].completedChapterCount, 1);
  assert.deepEqual(boot.structuredContent.courses[0].progress.completedChapterIds, ['ch-1']);

  // 4. Cascading delete
  const del = await client.callTool('app_manage_course', { action: 'delete', courseId });
  assert.notEqual(del.isError, true);
  assert.equal(del.structuredContent.ok, true);
  assert.equal(del.structuredContent.deleted, true);

  assert.equal(fs.existsSync(path.join(dataDir, 'courses', `${courseId}.json`)), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'notes', `${courseId}.json`)), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'flashcards', `${courseId}.json`)), false);

  const glossAfter = await client.callTool('manage_glossary', { action: 'list', courseId });
  assert.deepEqual(glossAfter.structuredContent.courseTerms, []);
  assert.equal(glossAfter.structuredContent.global.length, 1);
});

// ---------------------------------------------------------------------------
// AB-17: livedub://course/<id>/flashcards dynamic resource
// ---------------------------------------------------------------------------
test('AB-17: livedub://course/<id>/flashcards renders Leitner deck Markdown and rejects missing course', async (t) => {
  const dataDir = makeTempDir('livedub-ab17-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'fc-res.txt',
    title: 'Flashcard Resource Course',
    format: 'text',
    content: 'Spaced repetition boosts long-term retention.',
  });
  const courseId = imp.structuredContent.courseId;

  const c1 = await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId,
    card: { front: 'What is active recall?', back: 'Retrieving memory from scratch rather than passive re-reading.', tMs: 0 },
  });
  await client.callTool('manage_flashcards', {
    action: 'review',
    courseId,
    cardId: c1.structuredContent.card.id,
    rating: 'good',
  });
  await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId,
    card: { front: 'Why Leitner boxes?', back: 'Schedule harder cards more frequently.' },
  });

  const readRes = await client.request('resources/read', { uri: `livedub://course/${courseId}/flashcards` });
  assert.equal(readRes.result.contents.length, 1);
  assert.equal(readRes.result.contents[0].mimeType, 'text/markdown');
  const md = readRes.result.contents[0].text;
  assert.match(md, /Flashcard Resource Course/);
  assert.match(md, /Box 1/i);
  assert.match(md, /Box 2/i);
  assert.match(md, /What is active recall\?/);
  assert.match(md, /Retrieving memory from scratch/);
  assert.match(md, /Why Leitner boxes\?/);

  const missingRead = await client.request('resources/read', { uri: 'livedub://course/missing-course/flashcards' });
  assert.equal(missingRead.error?.code, -32602);
});

// ---------------------------------------------------------------------------
// AB-18: Anki TSV flashcard export via manage_flashcards & app_manage_flashcards
// ---------------------------------------------------------------------------
test('AB-18: export_anki_tsv via manage_flashcards and app_manage_flashcards writes valid Anki UTF-8 TSV', async (t) => {
  const dataDir = makeTempDir('livedub-ab18-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'anki-course.txt',
    title: 'Anki Export: Linear/Algebra?',
    format: 'text',
    content: 'Eigenvalues and eigenvectors.',
  });
  const courseId = imp.structuredContent.courseId;

  const emptyCourseImp = await client.callTool('import_course', {
    source: 'anki-empty.txt',
    title: 'Empty Anki Deck',
    format: 'text',
    content: 'No cards here.',
  });
  const emptyCourseId = emptyCourseImp.structuredContent.courseId;

  const c1 = await client.callTool('manage_flashcards', {
    action: 'upsert',
    courseId,
    card: {
      front: '  What is\tAx = λx?\r\nExplain briefly.  ',
      back: '  Eigenvalue\tequation:\nLine 2\r\nLine 3\t(λ scalar)  ',
      tMs: 1000,
    },
  });
  assert.equal(c1.structuredContent.created, true);

  await client.callTool('manage_flashcards', {
    action: 'review',
    courseId,
    cardId: c1.structuredContent.card.id,
    rating: 'good',
  });

  await client.callTool('app_manage_flashcards', {
    action: 'upsert',
    courseId,
    card: {
      front: 'Trace of a matrix?',
      back: 'Sum of diagonal entries\nand sum of eigenvalues.',
      tMs: 2000,
    },
  });

  // 1. Model+app tool: manage_flashcards({ action: 'export_anki_tsv', courseId })
  const modelExp = await client.callTool('manage_flashcards', {
    action: 'export_anki_tsv',
    courseId,
  });
  assert.notEqual(modelExp.isError, true);
  assert.equal(modelExp.structuredContent.ok, true);
  assert.equal(modelExp.structuredContent.action, 'export_anki_tsv');
  assert.equal(modelExp.structuredContent.courseId, courseId);
  assert.equal(modelExp.structuredContent.cardCount, 2);
  assert.ok(modelExp.structuredContent.uri.startsWith('file://'));
  assert.equal(fileURLToPath(modelExp.structuredContent.uri), modelExp.structuredContent.path);
  assert.ok(modelExp.structuredContent.path.endsWith(`-flashcards-${localDateString()}.tsv`));
  assert.ok(fs.existsSync(modelExp.structuredContent.path));

  const diskTsv = fs.readFileSync(modelExp.structuredContent.path, 'utf8');
  assert.equal(modelExp.structuredContent.bytes, Buffer.byteLength(diskTsv, 'utf8'));
  assert.ok(Buffer.byteLength(modelExp.structuredContent.preview, 'utf8') <= 16_384);
  assert.ok(Buffer.byteLength(JSON.stringify(modelExp), 'utf8') <= 65_536);

  const expectedHeader = '#separator:tab\n#html:false\n#columns:Front\tBack\tTags\n';
  assert.ok(diskTsv.startsWith(expectedHeader), `missing Anki header directives in:\n${diskTsv}`);

  const dataRows = diskTsv
    .slice(expectedHeader.length)
    .trimEnd()
    .split('\n')
    .filter(Boolean);
  assert.equal(dataRows.length, 2);
  for (const row of dataRows) {
    const cols = row.split('\t');
    assert.equal(cols.length, 3, `row must have exact 3 tab-separated columns: ${JSON.stringify(row)}`);
    assert.match(cols[2], /^livedub [A-Za-z0-9._-]+ box-[1-5]$/);
  }
  const escapedRow = dataRows.find((r) => r.includes('Ax = λx?'));
  assert.ok(escapedRow, 'must contain card 1');
  const [escapedFront, escapedBack, escapedTags] = escapedRow.split('\t');
  assert.equal(escapedFront, 'What is Ax = λx? ; Explain briefly.');
  assert.equal(escapedBack, 'Eigenvalue equation: ; Line 2 ; Line 3 (λ scalar)');
  assert.ok(escapedTags.endsWith('box-2'));

  // 2. App-only tool: app_manage_flashcards({ action: 'export_anki_tsv', courseId })
  const appExp = await client.callTool('app_manage_flashcards', {
    action: 'export_anki_tsv',
    courseId,
  });
  assert.notEqual(appExp.isError, true);
  assert.equal(appExp.structuredContent.ok, true);
  assert.equal(appExp.structuredContent.action, 'export_anki_tsv');
  assert.equal(appExp.structuredContent.cardCount, 2);
  assert.equal(fs.readFileSync(appExp.structuredContent.path, 'utf8'), diskTsv);

  // 3. Empty deck -> cardCount: 0, header-only TSV
  const emptyExp = await client.callTool('manage_flashcards', {
    action: 'export_anki_tsv',
    courseId: emptyCourseId,
  });
  assert.notEqual(emptyExp.isError, true);
  assert.equal(emptyExp.structuredContent.cardCount, 0);
  assert.equal(fs.readFileSync(emptyExp.structuredContent.path, 'utf8'), expectedHeader);

  // 4. Missing course -> COURSE_NOT_FOUND for both tools
  const missingModel = await client.callTool('manage_flashcards', {
    action: 'export_anki_tsv',
    courseId: 'does-not-exist',
  });
  assert.equal(missingModel.isError, true);
  assert.equal(missingModel.structuredContent.error.code, 'COURSE_NOT_FOUND');

  const missingApp = await client.callTool('app_manage_flashcards', {
    action: 'export_anki_tsv',
    courseId: 'does-not-exist',
  });
  assert.equal(missingApp.isError, true);
  assert.equal(missingApp.structuredContent.error.code, 'COURSE_NOT_FOUND');

  // 5. Large deck (> 16 KiB) enforces preview <= 16 KiB and CallToolResult <= 64 KiB
  for (let i = 0; i < 20; i += 1) {
    await client.callTool('app_manage_flashcards', {
      action: 'upsert',
      courseId,
      card: { front: `Large Card ${i}`, back: `概念解释 ${i}：` + '测'.repeat(600) },
    });
  }
  const bigExp = await client.callTool('manage_flashcards', {
    action: 'export_anki_tsv',
    courseId,
  });
  assert.notEqual(bigExp.isError, true);
  assert.equal(bigExp.structuredContent.cardCount, 22);
  assert.ok(bigExp.structuredContent.bytes > 16_384);
  assert.ok(Buffer.byteLength(bigExp.structuredContent.preview, 'utf8') <= 16_384);
  assert.ok(Buffer.byteLength(JSON.stringify(bigExp), 'utf8') <= 65_536);
});

// ---------------------------------------------------------------------------
// AB-19: Causal candidate extraction (connectives + cross-chapter + OCR)
// ---------------------------------------------------------------------------
test('AB-19: manage_causal_graph candidates extracts explicit connectives, cross-chapter prerequisites, and OCR links', async (t) => {
  const dataDir = makeTempDir('livedub-ab19-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  // Two chapters separated by >= 3s gap and >= 60s / >= 8 cues per chapter so auto-segmentation yields 2 chapters
  const jsonlRows = [];
  for (let i = 0; i < 8; i += 1) {
    const t0 = 1000 + i * 8500;
    const t1 = t0 + 4000;
    if (i === 0) {
      jsonlRows.push(JSON.stringify({ t0Ms: t0, t1Ms: t1, src: 'RNN processes tokens sequentially.', dst: 'RNN 逐步处理序列。' }));
    } else if (i === 1) {
      jsonlRows.push(JSON.stringify({ t0Ms: t0, t1Ms: t1, src: 'Therefore vanishing gradients hurt long sequences and attention solves this bottleneck.', dst: '因此梯度消失影响长序列，为了解决这个瓶颈我们引入注意力机制。' }));
    } else {
      jsonlRows.push(JSON.stringify({ t0Ms: t0, t1Ms: t1, src: `Recurrent context step ${i} prepares attention.`, dst: `循环上下文第 ${i} 步铺垫注意力。` }));
    }
  }
  for (let i = 0; i < 8; i += 1) {
    const t0 = 75000 + i * 8500;
    const t1 = t0 + 4000;
    if (i === 0) {
      jsonlRows.push(JSON.stringify({
        t0Ms: t0,
        t1Ms: t1,
        src: 'Scaled Dot-Product Attention stabilizes softmax gradients compared to additive attention.',
        dst: '缩放点积注意力相比加法注意力能稳定 softmax 梯度。',
        ocr: 'Slide 2: Scaled Dot-Product Attention',
      }));
    } else {
      jsonlRows.push(JSON.stringify({ t0Ms: t0, t1Ms: t1, src: `Attention matrix computation detail ${i}.`, dst: `注意力矩阵计算细节 ${i}。` }));
    }
  }
  const jsonl = jsonlRows.join('\n');

  const imp = await client.callTool('import_course', {
    source: 'causal-demo.jsonl',
    title: 'Attention Mechanism Causal Course',
    format: 'jsonl',
    content: jsonl,
  });
  const courseId = imp.structuredContent.courseId;
  assert.ok(imp.structuredContent.chapterCount >= 2);

  await client.callTool('manage_glossary', {
    action: 'upsert',
    courseId,
    terms: [{ src: 'Attention', dst: '注意力机制' }],
  });

  const candRes = await client.callTool('manage_causal_graph', {
    action: 'candidates',
    courseId,
    limit: 25,
  });
  assert.notEqual(candRes.isError, true);
  assert.equal(candRes.structuredContent.ok, true);
  const cands = candRes.structuredContent.candidates;
  assert.ok(cands.length >= 3, `expected >= 3 causal candidates, got ${cands.length}`);
  assert.ok(cands.some((c) => c.relation === 'derives' || c.relation === 'motivates'));
  assert.ok(cands.some((c) => c.relation === 'prerequisite' && c.crossChapter === true));
  assert.ok(cands.some((c) => c.relation === 'visual_prompts_speech' && c.source === 'rule_ocr'));
});

// ---------------------------------------------------------------------------
// AB-20: Causal evidence verification (strict mode, quote mismatch, inverted timeline, cascade delete)
// ---------------------------------------------------------------------------
test('AB-20: manage_causal_graph enforces cue quote grounding, inverted timeline check, and cascading delete', async (t) => {
  const dataDir = makeTempDir('livedub-ab20-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'verify-causal.srt',
    title: 'Verification Course',
    format: 'srt',
    content: [
      '1',
      '00:00:02,000 --> 00:00:05,000',
      'Large dot products push softmax into small gradient regions.',
      '大点积会把 softmax 推入梯度极小的饱和区。',
      '',
      '2',
      '00:00:06,000 --> 00:00:10,000',
      'Dividing by sqrt(d_k) keeps variance at 1.',
      '除以根号 d_k 使方差保持为 1。',
    ].join('\n'),
  });
  const courseId = imp.structuredContent.courseId;
  const cues = (await client.callTool('app_list_cues', { courseId, offset: 0, limit: 10 })).structuredContent.items;
  const c1 = cues[0];
  const c2 = cues[1];

  // Valid strict upsert with real substrings
  const validUpsert = await client.callTool('manage_causal_graph', {
    action: 'upsert',
    courseId,
    strict: true,
    link: {
      relation: 'motivates',
      cause: { cueId: c1.id, quote: 'push softmax into small gradient regions', label: '大点积导致 softmax 饱和' },
      effect: { cueId: c2.id, quote: 'Dividing by sqrt(d_k) keeps variance at 1', label: '缩放因子 sqrt(d_k)' },
      evidence: 'softmax 梯度饱和',
      explanation: '为了防止点积过大引起 softmax 饱和，引入缩放因子。',
    },
  });
  assert.notEqual(validUpsert.isError, true);
  assert.equal(validUpsert.structuredContent.link.verified, true);
  assert.deepEqual(validUpsert.structuredContent.link.verificationIssues, []);
  const linkId = validUpsert.structuredContent.link.id;

  // Fabricated quote with strict: true -> rejected INVALID_INPUT
  const strictFail = await client.callTool('manage_causal_graph', {
    action: 'upsert',
    courseId,
    strict: true,
    link: {
      relation: 'derives',
      cause: { cueId: c1.id, quote: 'Totally fabricated quote not in cue' },
      effect: { cueId: c2.id, quote: 'Dividing by sqrt(d_k)' },
    },
  });
  assert.equal(strictFail.isError, true);
  assert.equal(strictFail.structuredContent.error.code, 'INVALID_INPUT');

  // Inverted timeline with strict: false -> persisted as unverified with inverted_timeline issue
  const invertedRes = await client.callTool('app_manage_causal', {
    action: 'upsert',
    courseId,
    strict: false,
    link: {
      relation: 'derives',
      cause: { cueId: c2.id, quote: 'keeps variance at 1' },
      effect: { cueId: c1.id, quote: 'small gradient regions' },
    },
  });
  assert.notEqual(invertedRes.isError, true);
  assert.equal(invertedRes.structuredContent.link.verified, false);
  assert.ok(invertedRes.structuredContent.link.verificationIssues.includes('inverted_timeline'));

  // open_study_pane reports causalSummary count in stats & course summary
  const pane = await client.callTool('open_study_pane', { courseId, tab: 'causal' });
  assert.equal(pane.structuredContent.tab, 'causal');
  assert.equal(pane.structuredContent.stats.totalCausalLinks, 2);

  // Delete single link & verify cascade on course delete
  const delOne = await client.callTool('manage_causal_graph', {
    action: 'delete',
    courseId,
    linkId,
  });
  assert.equal(delOne.structuredContent.deleted, true);
  assert.equal(delOne.structuredContent.summary.total, 1);

  await client.callTool('app_manage_course', { action: 'delete', courseId });
  assert.equal(fs.existsSync(path.join(dataDir, 'causal', `${courseId}.json`)), false);
});

// ---------------------------------------------------------------------------
// AB-21: Causal-to-flashcard loop, Mermaid export, dynamic resource, prompt, library search
// ---------------------------------------------------------------------------
test('AB-21: causal to_flashcard, export_mermaid, livedub://.../causal, extract_causal_graph prompt & search_study_library', async (t) => {
  const dataDir = makeTempDir('livedub-ab21-');
  const client = await startConnectedClient(dataDir);
  t.after(() => client.close());

  const imp = await client.callTool('import_course', {
    source: 'loop.srt',
    title: 'Backprop Causal Loop',
    format: 'srt',
    content: [
      '1',
      '00:00:01,000 --> 00:00:04,000',
      'Chain rule decomposes composite derivatives layer by layer.',
      '链式法则逐层分解复合函数的导数。',
      '',
      '2',
      '00:00:05,000 --> 00:00:09,000',
      'Reverse-mode autodiff reuses intermediate gradients efficiently.',
      '反向传播复用中间梯度，显著降低计算量。',
    ].join('\n'),
  });
  const courseId = imp.structuredContent.courseId;
  const cues = (await client.callTool('app_list_cues', { courseId, offset: 0, limit: 10 })).structuredContent.items;

  const up = await client.callTool('manage_causal_graph', {
    action: 'upsert',
    courseId,
    strict: true,
    link: {
      relation: 'derives',
      cause: { cueId: cues[0].id, label: '链式法则逐层分解' },
      effect: { cueId: cues[1].id, label: '反向传播复用梯度' },
      evidence: '链式法则',
      explanation: '基于链式法则，可以从输出层向输入层一次缓存复用局部偏导。',
    },
  });
  const linkId = up.structuredContent.link.id;

  // 1. Convert causal link to Leitner flashcard
  const fcRes = await client.callTool('manage_causal_graph', {
    action: 'to_flashcard',
    courseId,
    linkId,
  });
  assert.notEqual(fcRes.isError, true);
  assert.equal(fcRes.structuredContent.created, true);
  assert.match(fcRes.structuredContent.card.front, /为什么.*链式法则逐层分解.*推导出.*反向传播复用梯度/);
  assert.match(fcRes.structuredContent.card.back, /一次缓存复用局部偏导/);

  // 2. Export Mermaid Markdown
  const expRes = await client.callTool('manage_causal_graph', {
    action: 'export_mermaid',
    courseId,
  });
  assert.notEqual(expRes.isError, true);
  assert.match(expRes.structuredContent.mermaid, /^flowchart LR/);
  assert.ok(fs.existsSync(expRes.structuredContent.path));

  // 3. Read livedub://course/<id>/causal resource
  const resRead = await client.request('resources/read', { uri: `livedub://course/${courseId}/causal` });
  assert.equal(resRead.result.contents[0].mimeType, 'text/markdown');
  assert.match(resRead.result.contents[0].text, /```mermaid/);
  assert.match(resRead.result.contents[0].text, /✓ 原句已核验/);

  // 4. Get extract_causal_graph prompt
  const promptRes = await client.request('prompts/get', {
    name: 'extract_causal_graph',
    arguments: { courseId },
  });
  assert.equal(promptRes.result.messages[0].role, 'user');
  assert.match(promptRes.result.messages[0].content.text, new RegExp(cues[0].id));
  assert.match(promptRes.result.messages[0].content.text, /manage_causal_graph/);

  // 5. Search study library scope="causal"
  const searchRes = await client.callTool('search_study_library', {
    query: '局部偏导',
    scope: 'causal',
  });
  assert.equal(searchRes.structuredContent.ok, true);
  assert.equal(searchRes.structuredContent.totalHits, 1);
  assert.equal(searchRes.structuredContent.results[0].type, 'causal');
  assert.equal(searchRes.structuredContent.results[0].id, linkId);
});
