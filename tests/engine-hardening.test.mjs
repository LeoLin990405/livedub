import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { test } from 'node:test';

import { startServer } from '../engine/server.mjs';
import { collectPage } from '../engine/page/parse.mjs';
import { createStreamCloudAsr } from '../engine/asr/stream-cloud.mjs';
import { attachWebSocketServer } from '../engine/ws.mjs';
import { createSession } from '../engine/pipeline.mjs';
import {
  buildVideoNotesMarkdown,
  isSafeObsidianSubdir,
  notesFileFor,
  notesSlugForVideoId,
  normalizeNoteCreate,
  saveNotesStore,
} from '../engine/notes/service.mjs';
import { silencePcm } from './helpers.mjs';

function makeTempDir(prefix = 'livedub-hardening-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function testConfig() {
  return {
    server: { host: '127.0.0.1', port: 0, maxSessions: 4 },
    asr: { provider: 'mock' },
    translate: { provider: 'deepseek', chain: ['deepseek'] },
    tts: { voiceMode: 'preset' },
    dub: { enabled: true },
  };
}

function httpRequest(port, reqPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: reqPath,
        method,
        headers,
      },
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
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`timeout waiting for ${label}`);
}

function buildMaskedClientFrame({ fin = true, opcode = 0x2, payload = Buffer.alloc(0) }) {
  const len = payload.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = (fin ? 0x80 : 0x00) | opcode;
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = (fin ? 0x80 : 0x00) | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = (fin ? 0x80 : 0x00) | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) masked[i] = payload[i] ^ mask[i & 3];
  return Buffer.concat([header, mask, masked]);
}

// ---------------------------------------------------------------------------
// 2. HTTP Origin / CORS hardening
// ---------------------------------------------------------------------------

test('HTTP Origin / CORS: 无 Origin 放行且无通配符，合法 Origin 回显+Vary，非法/null Origin 返回 403', async () => {
  const dataDir = makeTempDir('livedub-cors-');
  const srv = await startServer({
    port: 0,
    host: '127.0.0.1',
    log: () => {},
    dataDir,
    closeAsrOnShutdown: false,
    desktopAppPath: path.join(dataDir, 'no-app'),
    config: testConfig(),
    sessionFactory: () => ({ onAudio() {}, onJson() {}, close() {} }),
  });
  try {
    // 1. 无 Origin header（CLI / Swift / Node）：允许请求，不返回 Access-Control-Allow-Origin: *
    const noOrigin = await httpRequest(srv.port, '/api/config');
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);

    // 2. 合法 Origin（localhost / 127.0.0.1 / chrome-extension）：回显 Origin + Vary: Origin
    for (const origin of [
      'http://127.0.0.1:8787',
      'http://localhost:5173',
      'https://localhost:5173',
      'chrome-extension://abcdefghijklmnop',
    ]) {
      const okRes = await httpRequest(srv.port, '/api/config', { headers: { Origin: origin } });
      assert.equal(okRes.status, 200, origin);
      assert.equal(okRes.headers['access-control-allow-origin'], origin, origin);
      assert.match(String(okRes.headers.vary ?? ''), /\bOrigin\b/i, origin);

      const preflight = await httpRequest(srv.port, '/api/config', {
        method: 'OPTIONS',
        headers: { Origin: origin },
      });
      assert.equal(preflight.status, 204, `OPTIONS ${origin}`);
      assert.equal(preflight.headers['access-control-allow-origin'], origin, `OPTIONS ${origin}`);
      assert.match(String(preflight.headers.vary ?? ''), /\bOrigin\b/i, `OPTIONS ${origin}`);
    }

    // 3. Origin: null 与外部 Origin -> /api/* 返回 403 forbidden_origin，且无 Access-Control-Allow-Origin
    for (const badOrigin of ['null', 'https://evil.example.com', 'http://192.168.1.50:8080', 'file:///tmp/x.html']) {
      const badRes = await httpRequest(srv.port, '/api/config', { headers: { Origin: badOrigin } });
      assert.equal(badRes.status, 403, badOrigin);
      assert.deepEqual(badRes.json, { ok: false, error: 'forbidden_origin' });
      assert.equal(badRes.headers['access-control-allow-origin'], undefined, badOrigin);

      const badPreflight = await httpRequest(srv.port, '/api/config', {
        method: 'OPTIONS',
        headers: { Origin: badOrigin },
      });
      assert.equal(badPreflight.status, 403, `OPTIONS ${badOrigin}`);
      assert.deepEqual(badPreflight.json, { ok: false, error: 'forbidden_origin' });
      assert.equal(badPreflight.headers['access-control-allow-origin'], undefined, `OPTIONS ${badOrigin}`);
    }
  } finally {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 3. IPv6 SSRF hardening
// ---------------------------------------------------------------------------

test('IPv6 SSRF: 拦截 ULA(fc00::/7)、::、fe80::/10 及 hex/dotted IPv4-mapped(::ffff:0:0/96)，保留 ::ffff:7f00:1 与 ::1 本地测试能力', async () => {
  let fetches = 0;
  const fetchImpl = async () => {
    fetches += 1;
    return new Response('<html><head><title>ok</title></head></html>', {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  };
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];

  const blockedUrls = [
    'http://[::]/',
    'http://[0:0:0:0:0:0:0:0]/',
    'http://[fc00::1]/',
    'http://[fd12:3456:789a::1]/',
    'http://[fe80::1]/',
    'http://[::ffff:169.254.169.254]/latest',
    'http://[::ffff:a9fe:a9fe]/latest',
    'http://[::ffff:0:0]/',
    'http://[::ffff:0.0.0.0]/',
    'http://[0:0:0:0:0:ffff:a9fe:a9fe]/latest',
  ];

  for (const target of blockedUrls) {
    fetches = 0;
    await assert.rejects(
      () => collectPage(target, { fetch: fetchImpl, lookup: publicLookup }),
      (err) => err.code === 'blocked_url' && err.statusCode === 400,
      `expected blocked_url for ${target}`,
    );
    assert.equal(fetches, 0, target);
  }

  for (const resolvedIp of ['fc00::1', 'fd00::1', '::', '::ffff:a9fe:a9fe', '::ffff:169.254.169.254', '0:0:0:0:0:ffff:169.254.169.254']) {
    fetches = 0;
    await assert.rejects(
      () =>
        collectPage('http://rebind.example/page', {
          fetch: fetchImpl,
          lookup: async () => [{ address: resolvedIp, family: 6 }],
        }),
      (err) => err.code === 'blocked_url' && err.statusCode === 400,
      `expected blocked_url for DNS ${resolvedIp}`,
    );
    assert.equal(fetches, 0, resolvedIp);
  }

  // ::ffff:7f00:1 与 ::1 按 127.0.0.1 本地策略保持放行
  const localMapped = await collectPage('http://[::ffff:7f00:1]/course', {
    fetch: fetchImpl,
    lookup: async () => {
      throw new Error('should not lookup IP literal');
    },
  });
  assert.equal(localMapped.title, 'ok');
});

// ---------------------------------------------------------------------------
// 4. Bounded buffer in stream-cloud.mjs
// ---------------------------------------------------------------------------

test('stream-cloud: buffered PCM 受 maxBufferMs 滑动窗口限制，且重放后释放已重放项', async () => {
  class MockWebSocket extends EventTarget {
    constructor() {
      super();
      this.sent = [];
      this.closed = false;
      queueMicrotask(() => {
        if (!this.closed) this.dispatchEvent(new Event('open'));
      });
    }
    send(data) {
      this.sent.push(data);
    }
    close() {
      this.closed = true;
    }
    triggerServerClose() {
      this.closed = true;
      this.dispatchEvent(new Event('close'));
    }
  }

  let activeSocket = null;
  class CapturingMockWebSocket extends MockWebSocket {
    constructor() {
      super();
      activeSocket = this;
    }
  }

  const replayedChunks = [];
  const asr = createStreamCloudAsr({
    config: {
      asr: {
        provider: 'stream-cloud',
        streamCloud: {
          url: 'ws://127.0.0.1:9999/asr',
          connectTimeoutMs: 1000,
          maxBufferMs: 200, // 200ms * 32 bytes/ms = 6,400 bytes
        },
      },
    },
    WebSocketImpl: CapturingMockWebSocket,
    fallbackFactory: async () => ({
      async push(pcm, tMs) {
        replayedChunks.push({ bytes: pcm.length, tMs });
      },
      async flush() {},
      async close() {},
    }),
  });

  await asr.warmup();
  // 推入 5 帧 * 100ms (3200 bytes) = 16,000 bytes (500ms)
  for (let i = 0; i < 5; i += 1) {
    await asr.push(silencePcm(100, 16000), i * 100);
  }
  assert.equal(activeSocket.sent.length, 5);

  // 触发断线降级
  activeSocket.triggerServerClose();
  await waitFor(() => replayedChunks.length >= 2, 2000, 'fallback replay');

  const replayedBytesBeforeMore = replayedChunks.reduce((sum, item) => sum + item.bytes, 0);
  assert.ok(replayedBytesBeforeMore <= 6400, `重放字节 ${replayedBytesBeforeMore} 应 <= 6400`);
  assert.deepEqual(
    replayedChunks.map((c) => c.tMs),
    [300, 400],
  );

  // 降级后继续 push，只追加新帧（不重复重放旧帧）
  await asr.push(silencePcm(100, 16000), 500);
  assert.deepEqual(
    replayedChunks.map((c) => c.tMs),
    [300, 400, 500],
  );
  await asr.close();
});

// ---------------------------------------------------------------------------
// 5. WebSocket frame safety (ws.mjs)
// ---------------------------------------------------------------------------

test('ws: 单帧或分片累计超过 maxPayload 时发送 1009 关闭，不抛未捕获异常', async () => {
  const errors = [];
  const server = http.createServer();
  const closedEvents = [];
  attachWebSocketServer(server, {
    path: '/ws',
    maxPayload: 64,
    log: (...args) => errors.push(args.join(' ')),
    onConnection(ws) {
      ws.on('close', (code, reason) => closedEvents.push({ code, reason }));
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;

  try {
    // Case A: 单帧 > maxPayload (64)
    {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      await new Promise((resolve, reject) => {
        ws.addEventListener('open', resolve);
        ws.addEventListener('error', () => reject(new Error('ws open error')));
      });
      const closeInfo = new Promise((resolve) => {
        ws.addEventListener('close', (ev) => resolve({ code: ev.code, reason: ev.reason }));
      });
      ws.send(Buffer.alloc(128, 0x41));
      const res = await closeInfo;
      assert.equal(res.code, 1009);
    }

    // Case B: 多个合法小分片累计超过 maxPayload (30 + 30 + 30 = 90 > 64)
    {
      const net = await import('node:net');
      const socket = net.connect(port, '127.0.0.1');
      await new Promise((resolve) => socket.once('connect', resolve));
      const key = Buffer.from('0123456789abcdef').toString('base64');
      socket.write(
        [
          'GET /ws HTTP/1.1',
          `Host: 127.0.0.1:${port}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '',
          '',
        ].join('\r\n'),
      );
      const chunks = [];
      let handshakeDone = false;
      await new Promise((resolve) => {
        socket.on('data', (chunk) => {
          chunks.push(chunk);
          if (!handshakeDone && Buffer.concat(chunks).toString('utf8').includes('\r\n\r\n')) {
            handshakeDone = true;
            resolve();
          }
        });
      });

      const prevCount = closedEvents.length;
      socket.write(buildMaskedClientFrame({ fin: false, opcode: 0x2, payload: Buffer.alloc(30, 1) }));
      socket.write(buildMaskedClientFrame({ fin: false, opcode: 0x0, payload: Buffer.alloc(30, 2) }));
      socket.write(buildMaskedClientFrame({ fin: true, opcode: 0x0, payload: Buffer.alloc(30, 3) }));

      await waitFor(() => closedEvents.length > prevCount, 2000, 'fragmented 1009 close');
      assert.equal(closedEvents[prevCount].code, 1009);
      socket.destroy();
    }
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

// ---------------------------------------------------------------------------
// 6. Read-only Live Observer API: GET /api/live/events
// ---------------------------------------------------------------------------

test('GET /api/live/events: 记录 segment/final translation/status/visual-context，支持 since 过滤与 200 条环形上限', async () => {
  const dataDir = makeTempDir('livedub-live-events-');
  let sessionEmit = null;
  const srv = await startServer({
    port: 0,
    host: '127.0.0.1',
    log: () => {},
    dataDir,
    closeAsrOnShutdown: false,
    desktopAppPath: path.join(dataDir, 'no-app'),
    config: testConfig(),
    sessionFactory: ({ emit }) => {
      sessionEmit = emit;
      emit({ type: 'ready', protocol: 1, sessionId: 'test', capabilities: {} });
      return {
        onAudio() {},
        onJson() {},
        close() {},
      };
    },
  });

  try {
    // 初始无会话无事件
    const emptyRes = await httpRequest(srv.port, '/api/live/events');
    assert.equal(emptyRes.status, 200);
    assert.equal(emptyRes.headers['cache-control'], 'no-store');
    assert.deepEqual(emptyRes.json, { ok: true, seq: 0, sessions: 0, events: [] });

    // HEAD 支持，POST 返回 405
    const headRes = await httpRequest(srv.port, '/api/live/events', { method: 'HEAD' });
    assert.equal(headRes.status, 200);
    assert.equal(headRes.text, '');
    const postRes = await httpRequest(srv.port, '/api/live/events', { method: 'POST' });
    assert.equal(postRes.status, 405);
    assert.match(String(postRes.headers.allow ?? ''), /GET/);

    // 建立 WS 会话并发送 hello
    const { socket, messages } = await connectWs(`ws://127.0.0.1:${srv.port}/ws`);
    socket.send(JSON.stringify({ type: 'hello', protocol: 1, session: { source: 'test' } }));
    await waitFor(() => messages.some((m) => m?.type === 'ready'), 3000, 'ws ready');

    // 触发各类事件（partial、dub 和 final=false translation 不应入环；apiKey 密钥字段应被脱敏）
    sessionEmit({ type: 'partial', text: 'skip me', t0Ms: 0, t1Ms: 100 });
    sessionEmit({ type: 'dub', id: 'seg-1', pcm: 'AAAA', t0Ms: 0, t1Ms: 500 });
    sessionEmit({ type: 'status', state: 'listening', message: 'ok', tMs: 0, apiKey: 'sk-secret-do-not-leak' });
    sessionEmit({ type: 'segment', id: 'seg-1', text: 'hello', t0Ms: 0, t1Ms: 500 });
    sessionEmit({ type: 'translation', id: 'seg-1', text: '你', final: false });
    sessionEmit({ type: 'translation', id: 'seg-1', text: '你好', final: true });
    sessionEmit({ type: 'visual-context', text: 'Slide 1', tMs: 600 });
    sessionEmit({ type: 'visual_context', text: 'Slide 2', tMs: 700 });

    const allRes = await httpRequest(srv.port, '/api/live/events?since=0');
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.ok, true);
    assert.equal(allRes.json.sessions, 1);
    assert.equal(allRes.json.seq, 5);
    assert.deepEqual(
      allRes.json.events.map((ev) => ev.type),
      ['status', 'segment', 'translation', 'visual-context', 'visual_context'],
    );
    assert.equal(allRes.text.includes('sk-secret-do-not-leak'), false);
    for (const ev of allRes.json.events) {
      assert.equal(typeof ev.seq, 'number');
      assert.ok(typeof ev.sessionId === 'string' && ev.sessionId.startsWith('s_'));
      assert.equal(typeof ev.ts, 'number');
      assert.equal(typeof ev.payload, 'object');
    }

    // since=3 只返回 4, 5
    const deltaRes = await httpRequest(srv.port, '/api/live/events?since=3');
    assert.equal(deltaRes.status, 200);
    assert.equal(deltaRes.json.seq, 5);
    assert.deepEqual(
      deltaRes.json.events.map((ev) => ev.seq),
      [4, 5],
    );

    // 超过 200 条时仅保留最近 200 条
    for (let i = 0; i < 205; i += 1) {
      sessionEmit({ type: 'segment', id: `bulk-${i}`, text: `line ${i}`, t0Ms: i, t1Ms: i + 1 });
    }
    const cappedRes = await httpRequest(srv.port, '/api/live/events?since=0');
    assert.equal(cappedRes.status, 200);
    assert.equal(cappedRes.json.seq, 210);
    assert.equal(cappedRes.json.events.length, 200);
    assert.equal(cappedRes.json.events[0].seq, 11);
    assert.equal(cappedRes.json.events[199].seq, 210);

    socket.close(1000, 'done');
  } finally {
    await srv.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// 7. EH-06: End-to-End plan.rate Catch-Up Acceleration (pipeline + studio + extension)
// ---------------------------------------------------------------------------

function extractSection(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.notEqual(start, -1, `missing start marker: ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.notEqual(end, -1, `missing end marker: ${endMarker}`);
  return source.slice(start, end);
}

test('EH-06: Session 透传并钳制 plan.rate，按有效时长推进 scheduledEndMs；studio 与 extension 按 rate 设置 playbackRate.value', async () => {
  // 1) Engine pipeline: rate=1.2 透传并压缩 scheduledEndMs；rate=1 省略 rate 字段；极值钳制到 [0.5, 2.0]
  const runPipelineCase = async (planRates) => {
    const events = [];
    let asrOnEvent = null;
    let planIndex = 0;
    const config = {
      ...testConfig(),
      tts: {
        provider: 'mock',
        sampleRate: 24000,
        speed: 1,
        voiceMode: 'preset',
        presetVoices: { default: 'mock-female' },
        chunk: { minClauseChars: 2, maxChunkChars: 80 },
      },
    };
    const session = await createSession({
      id: 'eh-06-rate',
      options: { source: 'test', langFrom: 'en', langTo: 'zh' },
      emit: (ev) => events.push(ev),
      log: () => {},
      deps: {
        config,
        createAsr: ({ onEvent }) => {
          asrOnEvent = onEvent;
          return { async start() {}, async push() {}, async flush() {}, async close() {} };
        },
        createTranslator: () => ({
          name: 'mock-tr',
          async translate() {
            return { text: '测试句子。' };
          },
        }),
        createTts: () => ({
          name: 'mock-tts',
          async *synthesizeStream() {
            // 24000 Hz * 2 bytes/sample * 1.2s = 57,600 bytes -> durationMs = 1200
            yield { pcm: Buffer.alloc(57600), sampleRate: 24000 };
            yield { pcm: Buffer.alloc(57600), sampleRate: 24000 };
          },
        }),
        createScheduler: () => ({
          name: 'mock-sched',
          plan({ readyAtMs }) {
            const rate = planRates[planIndex] ?? 1;
            planIndex += 1;
            return { action: 'play', startMs: readyAtMs, rate };
          },
        }),
        createVoiceManager: () => ({
          async ensureVoice() {
            return { mode: 'preset', voiceId: 'mock-female', degraded: false };
          },
        }),
        splitForTtsFallback: (text) => [String(text).trim()],
      },
    });

    await waitFor(() => events.some((e) => e?.type === 'ready'), 3000, 'eh-06 ready');
    session.onAudio(silencePcm(100, 16000), 0);
    asrOnEvent({ type: 'final', text: 'Hello world.', t0Ms: 0, t1Ms: 500, lang: 'en' });
    await waitFor(() => events.some((e) => e?.type === 'dub' && e.final === true), 3000, 'eh-06 dub final');
    await session.close('eh-06 done');
    return events.filter((e) => e?.type === 'dub');
  };

  // Case A: rate=1.2 -> 1200ms 音频有效占用 Math.max(1, Math.round(1200 / 1.2)) = 1000ms
  const accelDubs = await runPipelineCase([1.2, 1.2]);
  const chunksA = accelDubs.filter((d) => !d.final);
  const finalA = accelDubs.find((d) => d.final);
  assert.equal(chunksA.length, 2);
  assert.equal(chunksA[0].durationMs, 1200);
  assert.equal(chunksA[0].rate, 1.2);
  assert.equal(chunksA[1].rate, 1.2);
  assert.equal(chunksA[1].startMs, chunksA[0].startMs + Math.max(1, Math.round(1200 / 1.2)));
  assert.equal(finalA.startMs, chunksA[1].startMs + Math.max(1, Math.round(1200 / 1.2)));

  // Case B: rate=1 -> 省略 rate（不破坏旧契约），scheduledEndMs 推进 1200ms
  const normalDubs = await runPipelineCase([1, 1]);
  const chunksB = normalDubs.filter((d) => !d.final);
  assert.equal(chunksB.length, 2);
  assert.equal('rate' in chunksB[0], false);
  assert.equal(chunksB[1].startMs, chunksB[0].startMs + 1200);

  // Case C: 极值钳制 [0.5, 2.0]
  const clampedDubs = await runPipelineCase([5, 0.1]);
  const chunksC = clampedDubs.filter((d) => !d.final);
  assert.equal(chunksC[0].rate, 2);
  assert.equal(chunksC[1].startMs, chunksC[0].startMs + Math.max(1, Math.round(1200 / 2)));
  assert.equal(chunksC[1].rate, 0.5);
  const finalC = clampedDubs.find((d) => d.final);
  assert.equal(finalC.startMs, chunksC[1].startMs + Math.max(1, Math.round(1200 / 0.5)));

  // 2) studio/app.mjs: playDubEvent 设置 source.playbackRate.value（钳制 [0.5, 2.0]）
  const studioSource = fs.readFileSync(new URL('../studio/app.mjs', import.meta.url), 'utf8');
  const playDubSnippet = extractSection(
    studioSource,
    'function playDubEvent(event, { nowMs })',
    '// -------------------------------------------------------------------- 字幕',
  );
  const studioSources = [];
  const studioLogs = [];
  const studioSandbox = {
    Math,
    Number,
    String,
    decodePcmBase64: () => new Int16Array([1000, -1000]),
    getAudioContext: () => ({
      state: 'running',
      currentTime: 10,
      createBuffer: (_ch, len) => ({ getChannelData: () => new Float32Array(len) }),
      createBufferSource: () => {
        const src = { buffer: null, playbackRate: { value: 1 }, connect() {}, start() {}, onended: null };
        studioSources.push(src);
        return src;
      },
    }),
    state: { capture: { dubGain: {} }, dub: { active: new Set() } },
    duckOriginal: () => {},
    formatMs: (ms) => `${ms}ms`,
    logEvent: (tag, msg) => studioLogs.push({ tag, msg }),
  };
  vm.runInNewContext(`${playDubSnippet}\nglobalThis.__playDubEvent = playDubEvent;`, studioSandbox);
  for (const [inputRate, expectedRate] of [
    [1.2, 1.2],
    [5, 2],
    [0.1, 0.5],
    [undefined, 1],
  ]) {
    studioSandbox.__playDubEvent(
      { seq: 1, pcm: 'AAAA', sampleRate: 24000, startMs: 1000, durationMs: 1200, ...(inputRate !== undefined ? { rate: inputRate } : {}) },
      { nowMs: 1000 },
    );
    const created = studioSources.at(-1);
    assert.equal(created.playbackRate.value, expectedRate, `studio playbackRate for rate=${inputRate}`);
  }
  assert.match(studioLogs[0].msg, /1000ms/, 'studio dub log reflects effective durationMs / rate');

  // 3) extension/offscreen.js: scheduleDub 设置 source.playbackRate.value（钳制 [0.5, 2.0]）
  const offscreenSource = fs.readFileSync(new URL('../extension/offscreen.js', import.meta.url), 'utf8');
  const scheduleDubSnippet = extractSection(
    offscreenSource,
    'function scheduleDub(event)',
    'function computeDubStartTime(',
  );
  const extSources = [];
  const extSandbox = {
    Math,
    Number,
    base64ToFloat32: () => new Float32Array([0.1, -0.1]),
    log: () => {},
    computeDubStartTime: () => 10.05,
    runtime: {
      dubSources: new Set(),
      monitorCtx: {
        createBuffer: (_ch, len) => ({ getChannelData: () => new Float32Array(len) }),
        createBufferSource: () => {
          const src = { buffer: null, playbackRate: { value: 1 }, connect() { return this; }, start() {}, onended: null };
          extSources.push(src);
          return src;
        },
        createGain: () => ({ gain: { value: 1 }, connect() { return this; }, disconnect() {} }),
        destination: {},
      },
    },
  };
  vm.runInNewContext(`${scheduleDubSnippet}\nglobalThis.__scheduleDub = scheduleDub;`, extSandbox);
  for (const [inputRate, expectedRate] of [
    [1.2, 1.2],
    [5, 2],
    [0.1, 0.5],
    [undefined, 1],
  ]) {
    extSandbox.__scheduleDub({
      pcm: 'AAAA',
      sampleRate: 24000,
      startMs: 1000,
      durationMs: 1200,
      ...(inputRate !== undefined ? { rate: inputRate } : {}),
    });
    const created = extSources.at(-1);
    assert.equal(created.playbackRate.value, expectedRate, `offscreen playbackRate for rate=${inputRate}`);
  }
});

// ---------------------------------------------------------------------------
// 8. EH-07: Notes & Obsidian Service Module Unit Tests (engine/notes/service.mjs)
// ---------------------------------------------------------------------------

test('EH-07: engine/notes/service.mjs 导出纯函数与 Markdown 生成器行为一致', () => {
  // 1) notesSlugForVideoId: 保留安全可读前缀 + 10位 sha1 防碰撞，空串/纯符号回退 video-<hash>
  const slugA = notesSlugForVideoId('youtube:abc/123?t=1');
  const slugB = notesSlugForVideoId('youtube:abc_123?t=1');
  assert.match(slugA, /^youtube-abc-123-t-1-[0-9a-f]{10}$/);
  assert.notEqual(slugA, slugB);
  assert.match(notesSlugForVideoId('///'), /^video-[0-9a-f]{10}$/);
  assert.equal(notesSlugForVideoId('course-1'), notesSlugForVideoId('course-1'));

  // 2) normalizeNoteCreate: 正常规范化、tag 去重、默认值与错误校验
  const ok = normalizeNoteCreate({
    video: { id: ' vid-1 ', title: ' Lecture 1 ', url: 'https://example.com/v/1', durationMs: 90500.4 },
    tMs: 12345.6,
    body: 'Key point',
    quotes: [{ t0Ms: 12000, src: 'Hello', dst: '你好' }],
    tags: [' ml ', 'ml', 'notes'],
    imageUrl: '/api/notes/assets/img_1.png',
  });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.value, {
    video: { id: 'vid-1', title: 'Lecture 1', url: 'https://example.com/v/1', durationMs: 90500 },
    tMs: 12346,
    body: 'Key point',
    quotes: [{ t0Ms: 12000, src: 'Hello', dst: '你好' }],
    tags: ['ml', 'notes'],
    imageUrl: '/api/notes/assets/img_1.png',
    kind: 'note',
    source: 'studio',
  });

  assert.equal(normalizeNoteCreate({ video: { id: 'v' }, extra: 1 }).error.code, 'unknown_field');
  assert.equal(normalizeNoteCreate({ video: { id: '' } }).error.code, 'invalid_video');
  assert.equal(normalizeNoteCreate({ video: { id: 'v' }, tMs: -1 }).error.code, 'invalid_tms');
  assert.equal(normalizeNoteCreate({ video: { id: 'v' }, body: 'a'.repeat(201 * 1024) }).error.code, 'body_too_large');
  assert.equal(normalizeNoteCreate({ video: { id: 'v' }, imageUrl: 'https://evil.test/x.png' }).error.code, 'invalid_image');
  assert.equal(normalizeNoteCreate({ video: { id: 'v' }, kind: 'bogus' }).error.code, 'invalid_kind');
  assert.equal(normalizeNoteCreate({ video: { id: 'v' }, source: 'bogus' }).error.code, 'invalid_source');

  // 3) isSafeObsidianSubdir: 允许安全子目录，拒绝空串/点段/非法字符
  assert.equal(isSafeObsidianSubdir('livedub-assets'), true);
  assert.equal(isSafeObsidianSubdir('nested/assets_v2'), true);
  assert.equal(isSafeObsidianSubdir('\\assets\\'), true);
  for (const bad of ['', '.', '..', 'a/../b', 'a/./b', 'dir with space', 'bad*name']) {
    assert.equal(isSafeObsidianSubdir(bad), false, `expected unsafe subdir: ${bad}`);
  }

  // 4) buildVideoNotesMarkdown: 按 tMs 升序输出 front matter、引用、标签、截图与 Obsidian 字段
  const dataDir = makeTempDir('livedub-eh07-notes-');
  try {
    const state = { dataDir, notesStatsCache: null };
    const video = { id: 'eh07-vid', title: 'Course Alpha', url: 'https://example.com/a', durationMs: 125000 };
    const file = notesFileFor(state, video.id);
    saveNotesStore(state, file, {
      version: 1,
      video,
      notes: [
        {
          id: 'n_2',
          video,
          tMs: 65000,
          body: 'Second note',
          kind: 'visual',
          source: 'studio',
          tags: ['t2'],
          imageUrl: '/api/notes/assets/frame_2.png',
        },
        {
          id: 'n_1',
          video,
          tMs: 5000,
          body: 'First note',
          kind: 'note',
          source: 'cli',
          quotes: [{ src: 'Source line', dst: '译文行' }],
        },
      ],
    });

    const md = buildVideoNotesMarkdown(state, video.id, { forObsidian: true });
    assert.match(md, /^---\ntitle: "Course Alpha"\nvideoId: "eh07-vid"/);
    assert.match(md, /notes: 2\n/);
    assert.match(md, /source: "livedub"\ntags: \[livedub, video-notes\]/);
    const firstIdx = md.indexOf('## [00:00:05](?t=5000) · 笔记');
    const secondIdx = md.indexOf('## [00:01:05](?t=65000) · 图文笔记');
    assert.ok(firstIdx !== -1 && secondIdx !== -1 && firstIdx < secondIdx, 'notes should be sorted by tMs ascending');
    assert.match(md, /> 原文：Source line\n> 译文：译文行/);
    assert.match(md, /标签：t2\n!\[截图\]\(\/api\/notes\/assets\/frame_2\.png\)/);

    const emptyMd = buildVideoNotesMarkdown(state, 'missing-video');
    assert.match(emptyMd, /notes: 0\n/);
    assert.match(emptyMd, /（还没有笔记）/);
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
