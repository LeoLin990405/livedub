#!/usr/bin/env node
/**
 * 零依赖 MCP App 截图脚本：
 *   1. 拉起真实 plugins/agy/backend/server.mjs（临时 --data-dir），通过 stdio MCP 写入多课程、
 *      双语字幕、章节掌握度、笔记、术语、课程内部因果边（strict: true 核验）与 Leitner 闪卡；
 *   2. 起一个本地环回 HTTP 宿主页，把 <iframe src="/study.html"> 的 @modelcontextprotocol/ext-apps
 *      JSON-RPC (ui/initialize + tools/call) 转发给真实 stdio MCP 服务端；
 *   3. 启动本机 Chrome headless + 内置 WebSocket CDP，截取 5 张高分 PNG 到 docs/assets/agy-*.png。
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SCRIPT_DIR, '..');
const MCP_SERVER_PATH = path.join(REPO_ROOT, 'plugins', 'agy', 'backend', 'server.mjs');
const STUDY_HTML_PATH = path.join(REPO_ROOT, 'plugins', 'agy', 'ui', 'study.html');
const ASSETS_DIR = path.join(REPO_ROOT, 'docs', 'assets');

const CHROME_CANDIDATES = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].filter(Boolean);

function findChromeBin() {
  for (const candidate of CHROME_CANDIDATES) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error('未找到本机 Chrome / Chromium 可执行文件，可通过 CHROME_BIN 环境变量指定。');
}

class StdioMcpClient {
  constructor(serverPath, dataDir) {
    this.child = spawn(process.execPath, [serverPath, '--data-dir', dataDir], {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env },
    });
    this.nextId = 1;
    this.pending = new Map();
    this.stderr = [];
    let buffer = '';

    this.child.stdout.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      let nl = buffer.indexOf('\n');
      while (nl >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (line) {
          try {
            const msg = JSON.parse(line);
            if (msg.id != null && this.pending.has(msg.id)) {
              const { resolve, reject } = this.pending.get(msg.id);
              this.pending.delete(msg.id);
              if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
              else resolve(msg.result);
            }
          } catch {
            /* ignore non-json */
          }
        }
        nl = buffer.indexOf('\n');
      }
    });

    this.child.stderr.on('data', (chunk) => {
      this.stderr.push(chunk.toString('utf8'));
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error(`MCP request timeout: ${method}`));
        }
      }, 15_000);
      this.pending.set(id, {
        resolve: (res) => {
          clearTimeout(timer);
          resolve(res);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      });
      this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`);
  }

  async init() {
    await this.request('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'agy-screenshot-harness', version: '1.0.0' },
    });
    this.notify('notifications/initialized', {});
  }

  async callTool(name, args = {}) {
    return this.request('tools/call', { name, arguments: args });
  }

  async close() {
    try {
      this.child.stdin.end();
      this.child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
}

async function seedWorkspaceData(mcp) {
  const ch1AndCh2Jsonl = [
    // Chapter 1 (00:01 - 01:08, 8 cues)
    { t0Ms: 1000, t1Ms: 7000, src: 'Traditional RNNs process tokens step by step sequentially.', dst: '传统 RNN 需要按时间步逐个顺序处理序列。', ocr: 'Recurrent Bottleneck · O(N) Sequential' },
    { t0Ms: 10000, t1Ms: 17000, src: 'Therefore vanishing gradients hurt long sequences and parallel GPU training is blocked.', dst: '因此梯度消失会损害长序列记忆，且难以做 GPU 并行训练。' },
    { t0Ms: 19000, t1Ms: 26000, src: 'To solve this bottleneck, Self-Attention connects every pair of tokens directly.', dst: '为了解决这一瓶颈，自注意力机制直接在任意两个词元之间建立连接。', ocr: 'Attention(Q, K, V) = softmax(QK^T / sqrt(d_k)) V' },
    { t0Ms: 28000, t1Ms: 35000, src: 'Large dot products push softmax into extremely small gradient regions.', dst: '点积数值过大会把 softmax 推入梯度极小的饱和区。' },
    { t0Ms: 37000, t1Ms: 44000, src: 'Dividing by sqrt(d_k) keeps dot-product variance stable at 1.', dst: '除以根号 d_k 使点积方差稳定保持为 1，从而避免梯度消失。' },
    { t0Ms: 46000, t1Ms: 52000, src: 'Each position emits Query, Key, and Value projections in parallel.', dst: '每个位置都会并行投影生成 Query、Key 与 Value 向量。' },
    { t0Ms: 54000, t1Ms: 60000, src: 'Unlike recurrence, path length between any two words is O(1).', dst: '不同于循环结构，任意两个词之间的依赖路径长度降为 O(1)。' },
    { t0Ms: 62000, t1Ms: 68000, src: 'This completes the single-head Scaled Dot-Product Attention block.', dst: '至此我们完成了单头缩放点积注意力的核心推导。' },
    // Chapter 2 (01:16 - 02:24, 8 cues, separated by 8s gap after >=60s ch1)
    { t0Ms: 76000, t1Ms: 82000, src: 'Next, Multi-Head Attention projects representations into h subspaces.', dst: '接下来，多头注意力把表示投影到 h 个不同的语义子空间。', ocr: 'MultiHead(Q, K, V) = Concat(head_1, ..., head_h) W^O' },
    { t0Ms: 84000, t1Ms: 91000, src: 'Single-head averaging limits attending to different syntactic positions jointly.', dst: '因为单头平均会限制模型同时关注不同句法位置的依赖。' },
    { t0Ms: 93000, t1Ms: 100000, src: 'Splitting d_model across h heads keeps total compute comparable to single-head.', dst: '将模型维度均分到多个注意力头后，总计算量与单头基本持平。' },
    { t0Ms: 102000, t1Ms: 109000, src: 'Positional Encoding injects order because Self-Attention is permutation-equivariant.', dst: '由于自注意力本身对排列等变，必须引入位置编码来注入序列顺序。', ocr: 'PE(pos, 2i) = sin(pos / 10000^(2i/d_model))' },
    { t0Ms: 111000, t1Ms: 118000, src: 'Residual connections and LayerNorm stabilize deep Transformer stacks.', dst: '残差连接与层归一化共同稳定深层 Transformer 的梯度传播。' },
    { t0Ms: 120000, t1Ms: 127000, src: 'Feed-Forward Networks process each token position independently with ReLU or GELU.', dst: '前馈网络对每个词元位置独立做非线性变换。' },
    { t0Ms: 129000, t1Ms: 136000, src: 'Decoder self-attention applies a causal mask so future tokens cannot leak.', dst: '解码器自注意力施加因果掩码，防止后续词元提前泄漏信息。' },
    { t0Ms: 138000, t1Ms: 144000, src: 'Together these blocks scale cleanly across thousands of accelerator cores.', dst: '这些模块协同工作，使大模型能高效扩展到大规模算力集群。' },
  ].map((row) => JSON.stringify(row)).join('\n');

  const transformerRes = await mcp.callTool('import_course', {
    source: 'cs229-transformer-deep-dive.jsonl',
    title: 'Stanford CS224N · Transformer 与注意力机制精讲',
    format: 'jsonl',
    content: ch1AndCh2Jsonl,
  });
  const courseId = transformerRes.structuredContent.courseId;

  // Rename chapters nicely & mark Chapter 1 completed for mastery progress bar
  const boot = await mcp.callTool('app_get_bootstrap', { courseId });
  const chapters = boot.structuredContent.activeCourse.chapters || [];
  if (chapters[0]) {
    await mcp.callTool('app_manage_course', {
      action: 'update_chapter',
      courseId,
      chapterId: chapters[0].id,
      title: '1. 从 RNN 瓶颈到缩放点积注意力',
      summary: '从序列计算瓶颈出发，推导 QKV 注意力与 1/sqrt(d_k) 缩放因子的数学动机。',
    });
    await mcp.callTool('app_manage_course', {
      action: 'set_progress',
      courseId,
      completedChapterIds: [chapters[0].id],
    });
  }
  if (chapters[1]) {
    await mcp.callTool('app_manage_course', {
      action: 'update_chapter',
      courseId,
      chapterId: chapters[1].id,
      title: '2. 多头注意力、位置编码与残差稳定',
      summary: '多子空间注意力机制、正余弦位置编码及编码器-解码器因果掩码。',
    });
  }

  // Second course in library rail
  await mcp.callTool('import_course', {
    source: path.join(REPO_ROOT, 'demo', 'bilingual.srt'),
    title: 'MIT 6.S191 · Gradient Descent & Backpropagation',
  });

  // Glossary terms
  await mcp.callTool('manage_glossary', {
    action: 'upsert',
    courseId,
    terms: [
      { src: 'Self-Attention', dst: '自注意力机制', note: '任意两位置 O(1) 路径长度全局交互' },
      { src: 'softmax', dst: '归一化指数函数', note: '输入方差过大时进入饱和区' },
      { src: 'Positional Encoding', dst: '位置编码', note: '补偿注意力的排列等变性' },
    ],
  });

  // Fetch cues for grounded notes, causal links, and flashcards
  const cuesPage = await mcp.callTool('app_list_cues', { courseId, offset: 0, limit: 20 });
  const cues = cuesPage.structuredContent.items;

  await mcp.callTool('app_save_note', {
    courseId,
    note: {
      tMs: cues[3].t0Ms,
      title: '为什么点积注意力一定要除以 √d_k？',
      kind: 'note',
      tags: ['attention', 'gradient-stability'],
      quotes: [{ t0Ms: cues[3].t0Ms, t1Ms: cues[3].t1Ms, src: cues[3].src, dst: cues[3].dst }],
      body: '当向量维度 d_k 较大时，点积方差会放大为 d_k，导致 softmax 输出接近 one-hot 进而梯度趋近于 0。除以 sqrt(d_k) 可以把方差拉回 1。',
    },
  });

  await mcp.callTool('app_save_note', {
    courseId,
    note: {
      tMs: cues[11].t0Ms,
      title: '自注意力与位置编码的关系',
      kind: 'visual',
      tags: ['positional-encoding', 'transformer'],
      quotes: [{ t0Ms: cues[11].t0Ms, t1Ms: cues[11].t1Ms, src: cues[11].src, dst: cues[11].dst }],
      body: '纯 Self-Attention 矩阵乘法天然对 token 顺序排列等变，因此必须叠加正余弦或旋转位置编码。',
    },
  });

  // Upsert verified internal causal links
  const causalUpsert = await mcp.callTool('manage_causal_graph', {
    action: 'upsert',
    courseId,
    strict: true,
    links: [
      {
        relation: 'motivates',
        cause: { cueId: cues[1].id, quote: 'vanishing gradients hurt long sequences', label: 'RNN 梯度消失与串行阻塞' },
        effect: { cueId: cues[2].id, quote: 'Self-Attention connects every pair of tokens', label: '引入自注意力 O(1) 直连' },
        evidence: 'bottleneck / Self-Attention',
        explanation: '传统 RNN 序列依赖阻碍 GPU 并行且梯度逐层衰减，直接催生直接建模任意位置交互的 Self-Attention。',
      },
      {
        relation: 'derives',
        cause: { cueId: cues[3].id, quote: 'Large dot products push softmax into extremely small gradient regions', label: '大点积推入 softmax 饱和区' },
        effect: { cueId: cues[4].id, quote: 'Dividing by sqrt(d_k) keeps dot-product variance stable at 1', label: '除以 √d_k 保持方差为 1' },
        evidence: 'sqrt(d_k) 缩放因子',
        explanation: '方差按维度 d_k 线性增长，除以标准差 sqrt(d_k) 是保持训练梯度稳定可微的直接推论。',
      },
      {
        relation: 'prerequisite',
        cause: { cueId: cues[5].id, quote: 'Each position emits Query, Key, and Value projections', label: '单头 QKV 并行投影' },
        effect: { cueId: cues[8].id, quote: 'Multi-Head Attention projects representations into h subspaces', label: '多头分拆 h 个语义子空间' },
        evidence: 'Multi-Head 子空间',
        explanation: '在单头 QKV 投影的基础上，第 2 章将其扩展为多子空间并行注意力以捕获句法与语义多重依赖。',
      },
    ],
  });

  const firstLinkId = causalUpsert.structuredContent.links[0].id;
  const secondLinkId = causalUpsert.structuredContent.links[1].id;
  await mcp.callTool('manage_causal_graph', { action: 'to_flashcard', courseId, linkId: secondLinkId });
  await mcp.callTool('manage_causal_graph', { action: 'to_flashcard', courseId, linkId: firstLinkId });
  const extraCard = await mcp.callTool('manage_flashcards', {
    action: 'upsert',
    courseId,
    card: {
      front: '为什么 Self-Attention 必须叠加 Positional Encoding（位置编码）？',
      back: '因为不带位置信息的自注意力计算对输入序列满足排列等变性（Permutation Equivariance），无法感知词序。',
      cueId: cues[11].id,
      tMs: cues[11].t0Ms,
    },
  });
  await mcp.callTool('manage_flashcards', {
    action: 'review',
    courseId,
    cardId: extraCard.structuredContent.card.id,
    rating: 'good',
  });

  return { courseId };
}

function buildHostHtml() {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Antigravity LiveDub Host Shell</title>
  <style>
    html, body { margin: 0; padding: 0; width: 100%; height: 100%; overflow: hidden; background: #0f1315; }
    iframe { display: block; width: 100%; height: 100%; border: 0; }
  </style>
</head>
<body>
  <iframe id="mcp-frame" src="/study.html"></iframe>
  <script>
    const qp = new URLSearchParams(location.search);
    const theme = qp.get('theme') === 'light' ? 'light' : 'dark';
    document.body.style.background = theme === 'light' ? '#FAF8F5' : '#161514';

    const hostVars = theme === 'light'
      ? {
          '--color-background-primary': '#FAF8F5',
          '--color-background-secondary': '#F3F0EA',
          '--color-background-tertiary': '#FFFFFF',
          '--color-text-primary': '#1C1917',
          '--color-text-secondary': '#57534E',
          '--color-border-primary': 'rgba(28, 25, 23, 0.08)',
          '--color-ring-primary': '#9A4D2E',
        }
      : {
          '--color-background-primary': '#161514',
          '--color-background-secondary': '#1C1B19',
          '--color-background-tertiary': '#21201D',
          '--color-text-primary': '#ECEAE4',
          '--color-text-secondary': '#A6A096',
          '--color-border-primary': 'rgba(236, 234, 228, 0.08)',
          '--color-ring-primary': '#D4956A',
        };

    const iframe = document.getElementById('mcp-frame');
    let toolCallsFinished = 0;

    window.addEventListener('message', async (event) => {
      if (event.source !== iframe.contentWindow) return;
      const msg = event.data;
      if (!msg || typeof msg !== 'object') return;

      if (msg.method === 'ui/initialize' && msg.id != null) {
        iframe.contentWindow.postMessage({
          jsonrpc: '2.0',
          id: msg.id,
          result: {
            protocolVersion: '2026-01-26',
            hostInfo: { name: 'antigravity-host', version: '1.0.0' },
            hostCapabilities: {
              serverTools: {},
              openLinks: {},
              message: { text: {} },
              updateModelContext: { text: {} },
            },
            hostContext: {
              theme,
              styles: { variables: hostVars },
            },
          },
        }, '*');
        return;
      }

      if (msg.method === 'ui/notifications/initialized') {
        const courseId = qp.get('courseId');
        const tab = qp.get('tab');
        if (courseId || tab) {
          iframe.contentWindow.postMessage({
            jsonrpc: '2.0',
            method: 'ui/notifications/tool-result',
            params: {
              content: [],
              structuredContent: {
                ok: true,
                ...(courseId ? { activeCourseId: courseId } : {}),
                ...(tab ? { tab } : {}),
              },
            },
          }, '*');
        }
        return;
      }

      if (msg.method === 'tools/call' && msg.id != null) {
        try {
          const resp = await fetch('/mcp-tool', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(msg.params || {}),
          });
          const result = await resp.json();
          iframe.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result }, '*');
          toolCallsFinished += 1;
          window.__toolCallsFinished = toolCallsFinished;
        } catch (err) {
          iframe.contentWindow.postMessage({
            jsonrpc: '2.0',
            id: msg.id,
            error: { code: -32603, message: String(err) },
          }, '*');
        }
        return;
      }

      if (msg.id != null && (msg.method === 'ui/update-model-context' || msg.method === 'ui/message' || msg.method === 'com.google.antigravity/toggle-aux-pane')) {
        iframe.contentWindow.postMessage({ jsonrpc: '2.0', id: msg.id, result: {} }, '*');
      }
    });
  </script>
</body>
</html>`;
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  async send(method, params = {}, sessionId = undefined) {
    await this.ready;
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    this.ws.close();
  }
}

async function launchChrome(chromeBin, userDataDir) {
  const child = spawn(
    chromeBin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      '--hide-scrollbars',
      '--remote-debugging-port=0',
      `--user-data-dir=${userDataDir}`,
      'about:blank',
    ],
    { stdio: ['ignore', 'pipe', 'pipe'] },
  );

  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Chrome DevTools 启动超时')), 15_000);
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
      const m = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome 提前退出 (code=${code}): ${stderr}`));
    });
  });

  return { child, wsUrl };
}

async function captureScene(cdp, sessionId, url, { width, height, outPath, afterLoadJs = '' }) {
  await cdp.send(
    'Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: 2, mobile: false },
    sessionId,
  );
  await cdp.send('Page.navigate', { url }, sessionId);

  // Wait for iframe #app children & initial MCP tool hydration
  for (let i = 0; i < 40; i += 1) {
    await new Promise((r) => setTimeout(r, 150));
    const evalRes = await cdp.send(
      'Runtime.evaluate',
      {
        expression: `(() => {
          const doc = document.getElementById('mcp-frame')?.contentDocument;
          const app = doc?.getElementById('app');
          const loading = doc?.querySelector('.surface-notice')?.textContent?.includes('正在同步');
          return Boolean(app && app.children.length > 0 && !loading && (window.__toolCallsFinished || 0) >= 2);
        })()`,
        returnByValue: true,
      },
      sessionId,
    );
    if (evalRes?.result?.value) break;
  }

  if (afterLoadJs) {
    await cdp.send(
      'Runtime.evaluate',
      { expression: afterLoadJs, awaitPromise: true, returnByValue: true },
      sessionId,
    );
  }
  await new Promise((r) => setTimeout(r, 350));

  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' }, sessionId);
  fs.writeFileSync(outPath, Buffer.from(shot.data, 'base64'));
  console.log(`✔ captured ${path.relative(REPO_ROOT, outPath)} (${width}x${height}@2x)`);
}

async function main() {
  const chromeBin = findChromeBin();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'livedub-agy-shots-'));
  const dataDir = path.join(tmpRoot, 'data');
  const chromeProfileDir = path.join(tmpRoot, 'chrome-profile');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(chromeProfileDir, { recursive: true });

  const mcp = new StdioMcpClient(MCP_SERVER_PATH, dataDir);
  let httpServer = null;
  let chrome = null;
  let cdp = null;

  try {
    await mcp.init();
    const { courseId } = await seedWorkspaceData(mcp);
    const studyHtml = fs.readFileSync(STUDY_HTML_PATH, 'utf8');
    const hostHtml = buildHostHtml();

    httpServer = http.createServer(async (req, res) => {
      const reqUrl = new URL(req.url, 'http://127.0.0.1');
      if (reqUrl.pathname === '/host.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(hostHtml);
        return;
      }
      if (reqUrl.pathname === '/study.html') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(studyHtml);
        return;
      }
      if (reqUrl.pathname === '/mcp-tool' && req.method === 'POST') {
        let raw = '';
        req.on('data', (c) => { raw += c.toString('utf8'); });
        req.on('end', async () => {
          try {
            const { name, arguments: args } = JSON.parse(raw || '{}');
            const result = await mcp.callTool(name, args || {});
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify(result));
          } catch (err) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ isError: true, content: [{ type: 'text', text: err.message }] }));
          }
        });
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    const port = httpServer.address().port;
    const baseUrl = `http://127.0.0.1:${port}/host.html`;

    chrome = await launchChrome(chromeBin, chromeProfileDir);
    cdp = new CdpClient(chrome.wsUrl);
    const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: true });
    await cdp.send('Page.enable', {}, sessionId);
    await cdp.send('Runtime.enable', {}, sessionId);

    // 1. Dark global view: cues + library sidebar + chapter mastery + selected cues
    await captureScene(
      cdp,
      sessionId,
      `${baseUrl}?theme=dark&tab=cues&courseId=${encodeURIComponent(courseId)}`,
      {
        width: 1280,
        height: 800,
        outPath: path.join(ASSETS_DIR, 'agy-study-cues-dark.png'),
        afterLoadJs: `(async () => {
          const doc = document.getElementById('mcp-frame').contentDocument;
          const checks = doc.querySelectorAll('.cue-check');
          if (checks[3]) checks[3].click();
          if (checks[4]) checks[4].click();
        })()`,
      },
    );

    // 2. Dark causal graph tab: verified cards + cross-chapter badge + rule candidate scan
    await captureScene(
      cdp,
      sessionId,
      `${baseUrl}?theme=dark&tab=causal&courseId=${encodeURIComponent(courseId)}`,
      {
        width: 1280,
        height: 800,
        outPath: path.join(ASSETS_DIR, 'agy-causal-graph-dark.png'),
        afterLoadJs: `(async () => {
          const doc = document.getElementById('mcp-frame').contentDocument;
          doc.getElementById('tab-causal')?.click();
          await new Promise(r => setTimeout(r, 250));
          doc.getElementById('scan-causal-candidates-btn')?.click();
          await new Promise(r => setTimeout(r, 350));
          doc.querySelectorAll('.toast button').forEach((b) => b.click());
          await new Promise(r => setTimeout(r, 80));
        })()`,
      },
    );

    // 3. Dark flashcards tab: active causal flashcard flipped open + Anki TSV button
    await captureScene(
      cdp,
      sessionId,
      `${baseUrl}?theme=dark&tab=cards&courseId=${encodeURIComponent(courseId)}`,
      {
        width: 1280,
        height: 800,
        outPath: path.join(ASSETS_DIR, 'agy-flashcards-dark.png'),
        afterLoadJs: `(async () => {
          const doc = document.getElementById('mcp-frame').contentDocument;
          doc.getElementById('tab-cards')?.click();
          await new Promise(r => setTimeout(r, 250));
          doc.getElementById('flashcard-flip-btn')?.click();
          await new Promise(r => setTimeout(r, 200));
        })()`,
      },
    );

    // 4. Dark global search modal open with cross-library query results
    await captureScene(
      cdp,
      sessionId,
      `${baseUrl}?theme=dark&tab=cues&courseId=${encodeURIComponent(courseId)}`,
      {
        width: 1280,
        height: 800,
        outPath: path.join(ASSETS_DIR, 'agy-search-modal-dark.png'),
        afterLoadJs: `(async () => {
          const doc = document.getElementById('mcp-frame').contentDocument;
          const openBtn = doc.getElementById('open-library-search-btn')
            || Array.from(doc.querySelectorAll('button')).find((b) => b.textContent.includes('搜索'));
          if (openBtn) openBtn.click();
          await new Promise(r => setTimeout(r, 150));
          const input = doc.getElementById('library-search-input');
          if (input) {
            input.value = 'softmax';
            input.dispatchEvent(new Event('input', { bubbles: true }));
            input.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
          }
          await new Promise(r => setTimeout(r, 350));
        })()`,
      },
    );

    // 5. Light narrow aux_pane sidebar view (480x860)
    await captureScene(
      cdp,
      sessionId,
      `${baseUrl}?theme=light&tab=causal&courseId=${encodeURIComponent(courseId)}`,
      {
        width: 480,
        height: 860,
        outPath: path.join(ASSETS_DIR, 'agy-aux-pane-light.png'),
        afterLoadJs: `(async () => {
          const doc = document.getElementById('mcp-frame').contentDocument;
          doc.getElementById('tab-causal')?.click();
          await new Promise(r => setTimeout(r, 250));
        })()`,
      },
    );
  } finally {
    try { cdp?.close(); } catch { /* ignore */ }
    if (chrome?.child && chrome.child.exitCode === null) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1500);
        chrome.child.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        try { chrome.child.kill('SIGTERM'); } catch { resolve(); }
      });
    }
    try { httpServer?.close(); } catch { /* ignore */ }
    await mcp.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 6, retryDelay: 80 });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
