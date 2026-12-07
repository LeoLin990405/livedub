import readline from 'node:readline';

export const MODEL_CAP_BYTES = 65_536;
export const HOST_TRAJECTORY_CAP_BYTES = 1_048_576;
const TRUNCATION_WARNING = '输出已按 64 KiB 上限截断，请在面板中分页查看完整内容。';

export class RpcError extends Error {
  constructor(code, message, data = undefined) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.data = data;
  }
}

export class ToolError extends Error {
  constructor(code, message, hint = '') {
    super(message);
    this.name = 'ToolError';
    this.code = code;
    this.hint = hint;
  }

  toCallToolResult() {
    const payload = {
      ok: false,
      error: {
        code: this.code,
        message: this.message,
        ...(this.hint ? { hint: this.hint } : {}),
      },
    };
    return {
      isError: true,
      content: [{ type: 'text', text: JSON.stringify(payload) }],
      structuredContent: payload,
    };
  }
}

export function logStderr(message) {
  process.stderr.write(`[livedub-mcp] ${String(message ?? '')}\n`);
}

export function makeToolResult(structuredContent, textSummary = '') {
  const contentText = textSummary ? String(textSummary) : JSON.stringify(structuredContent);
  return {
    content: [{ type: 'text', text: contentText }],
    structuredContent,
  };
}

export function isModelVisibleTool(toolDef) {
  const vis = toolDef?._meta?.ui?.visibility;
  if (!Array.isArray(vis) || vis.length === 0) return true;
  return vis.includes('model');
}

function serializedBytes(obj) {
  return Buffer.byteLength(JSON.stringify(obj), 'utf8');
}

function shrinkLongStringsInArray(arr, maxLen) {
  let changed = false;
  for (const item of arr) {
    if (!item || typeof item !== 'object') continue;
    for (const key of ['body', 'src', 'dst', 'text', 'ocr', 'summary', 'front', 'back', 'explanation']) {
      if (typeof item[key] === 'string' && item[key].length > maxLen) {
        item[key] = `${item[key].slice(0, maxLen)}…`;
        changed = true;
      }
    }
  }
  return changed;
}

/**
 * Deterministically enforces byte cap (64 KiB for model-visible tools) on CallToolResult.
 */
export function enforceCallToolResultCap(result, limitBytes = MODEL_CAP_BYTES) {
  if (!result || typeof result !== 'object') return result;
  if (serializedBytes(result) <= limitBytes) return result;

  const cloned = structuredClone(result);
  const sc = cloned.structuredContent && typeof cloned.structuredContent === 'object' ? cloned.structuredContent : null;
  if (sc) {
    sc.truncated = true;
    const warnings = Array.isArray(sc.warnings) ? sc.warnings : [];
    if (!warnings.includes(TRUNCATION_WARNING)) warnings.push(TRUNCATION_WARNING);
    sc.warnings = warnings;
  }

  const syncTextFromSc = () => {
    if (sc && Array.isArray(cloned.content) && cloned.content[0]?.type === 'text') {
      cloned.content[0].text = JSON.stringify(sc);
    }
  };
  syncTextFromSc();

  if (sc) {
    if (typeof sc.preview === 'string' && sc.preview.length > 512) {
      while (serializedBytes(cloned) > limitBytes && sc.preview.length > 256) {
        sc.preview = `${sc.preview.slice(0, Math.floor(sc.preview.length / 2))}\n…(已截断)`;
        syncTextFromSc();
      }
    }

    if (typeof sc.mermaid === 'string' && sc.mermaid.length > 512) {
      while (serializedBytes(cloned) > limitBytes && sc.mermaid.length > 256) {
        sc.mermaid = `${sc.mermaid.slice(0, Math.floor(sc.mermaid.length / 2))}\n%% ...(已截断)`;
        syncTextFromSc();
      }
    }

    const arrayKeys = ['cues', 'notes', 'items', 'cards', 'links', 'candidates', 'results', 'recentEvents', 'coursesSummary', 'merged', 'global', 'courseTerms', 'glossaryHits'];
    for (const maxStr of [300, 120]) {
      if (serializedBytes(cloned) <= limitBytes) break;
      for (const key of arrayKeys) {
        if (Array.isArray(sc[key]) && shrinkLongStringsInArray(sc[key], maxStr)) {
          syncTextFromSc();
        }
      }
    }

    let guard = 0;
    while (serializedBytes(cloned) > limitBytes && guard < 1000) {
      guard += 1;
      let targetKey = null;
      let targetLen = 0;
      for (const key of arrayKeys) {
        if (Array.isArray(sc[key]) && sc[key].length > targetLen) {
          targetLen = sc[key].length;
          targetKey = key;
        }
      }
      if (!targetKey || targetLen === 0) break;
      const dropCount = targetLen > 20 ? Math.ceil(targetLen / 3) : 1;
      sc[targetKey] = sc[targetKey].slice(0, Math.max(0, targetLen - dropCount));
      syncTextFromSc();
    }
  }

  if (serializedBytes(cloned) > limitBytes && Array.isArray(cloned.content) && cloned.content[0]?.type === 'text') {
    const overhead = serializedBytes({ ...cloned, content: [{ type: 'text', text: '' }] });
    const avail = Math.max(128, limitBytes - overhead - 32);
    let txt = cloned.content[0].text;
    while (Buffer.byteLength(txt, 'utf8') > avail && txt.length > 0) {
      txt = txt.slice(0, Math.max(0, Math.floor(txt.length * 0.75)));
    }
    cloned.content[0].text = `${txt}…`;
  }

  return cloned;
}

function writeJsonLine(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function jsonRpcError(id, code, message, data = undefined) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  return { jsonrpc: '2.0', id: id ?? null, error: err };
}

export function runStdioMcpServer({
  serverInfo,
  tools,
  resources = [],
  listResources = null,
  resourceTemplates = [],
  listResourceTemplates = null,
  onReadResource,
  prompts = [],
  listPrompts = null,
  onGetPrompt = null,
}) {
  const toolMap = new Map(tools.map((t) => [t.name, t]));
  const resourceMap = new Map(resources.map((r) => [r.uri, r]));
  const supportedVersions = new Set(['2025-03-26', '2024-11-05']);

  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity,
  });

  const handleMessage = async (msg) => {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
      writeJsonLine(jsonRpcError(null, -32600, 'Invalid Request'));
      return;
    }

    const hasId = Object.prototype.hasOwnProperty.call(msg, 'id') && msg.id !== undefined;
    const id = msg.id;
    const method = msg.method;

    if (typeof method !== 'string') {
      if (hasId) writeJsonLine(jsonRpcError(id, -32600, 'Invalid Request: missing method'));
      return;
    }

    // Notifications require no response
    if (!hasId || method.startsWith('notifications/')) {
      return;
    }

    const params = msg.params ?? {};

    if (method === 'initialize') {
      const reqVer = typeof params.protocolVersion === 'string' ? params.protocolVersion : '2025-03-26';
      const protocolVersion = supportedVersions.has(reqVer) ? reqVer : '2025-03-26';
      writeJsonLine({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            prompts: { listChanged: false },
          },
          serverInfo,
        },
      });
      return;
    }

    if (method === 'ping') {
      writeJsonLine({ jsonrpc: '2.0', id, result: {} });
      return;
    }

    if (method === 'resources/list') {
      try {
        const listed = typeof listResources === 'function' ? await listResources() : resources;
        writeJsonLine({
          jsonrpc: '2.0',
          id,
          result: { resources: listed },
        });
      } catch (err) {
        writeJsonLine(jsonRpcError(id, -32603, err?.message ?? 'Failed to list resources'));
      }
      return;
    }

    if (method === 'resources/templates/list') {
      try {
        const templates = typeof listResourceTemplates === 'function' ? await listResourceTemplates() : resourceTemplates;
        writeJsonLine({
          jsonrpc: '2.0',
          id,
          result: { resourceTemplates: templates },
        });
      } catch (err) {
        writeJsonLine(jsonRpcError(id, -32603, err?.message ?? 'Failed to list resource templates'));
      }
      return;
    }

    if (method === 'resources/read') {
      const uri = typeof params.uri === 'string' ? params.uri : '';
      if (!uri) {
        writeJsonLine(jsonRpcError(id, -32602, 'Invalid params: missing uri'));
        return;
      }
      const meta = resourceMap.get(uri) ?? null;
      try {
        const contentItem = await onReadResource(uri, meta);
        if (!contentItem) {
          writeJsonLine(jsonRpcError(id, -32602, `Unknown resource URI: ${uri}`));
          return;
        }
        writeJsonLine({
          jsonrpc: '2.0',
          id,
          result: { contents: [contentItem] },
        });
      } catch (err) {
        if (err instanceof RpcError) {
          writeJsonLine(jsonRpcError(id, err.code, err.message, err.data));
          return;
        }
        writeJsonLine(jsonRpcError(id, -32603, err?.message ?? 'Failed to read resource'));
      }
      return;
    }

    if (method === 'prompts/list') {
      try {
        const listed = typeof listPrompts === 'function' ? await listPrompts() : prompts;
        writeJsonLine({
          jsonrpc: '2.0',
          id,
          result: { prompts: listed },
        });
      } catch (err) {
        writeJsonLine(jsonRpcError(id, -32603, err?.message ?? 'Failed to list prompts'));
      }
      return;
    }

    if (method === 'prompts/get') {
      const name = typeof params.name === 'string' ? params.name : '';
      if (!name) {
        writeJsonLine(jsonRpcError(id, -32602, 'Invalid params: missing prompt name'));
        return;
      }
      const rawArgs = params.arguments;
      if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
        writeJsonLine(jsonRpcError(id, -32602, 'Invalid arguments: expected object'));
        return;
      }
      if (typeof onGetPrompt !== 'function') {
        writeJsonLine(jsonRpcError(id, -32602, `Unknown prompt: ${name}`));
        return;
      }
      try {
        const promptResult = await onGetPrompt(name, rawArgs ?? {});
        if (!promptResult) {
          writeJsonLine(jsonRpcError(id, -32602, `Unknown prompt: ${name}`));
          return;
        }
        writeJsonLine({
          jsonrpc: '2.0',
          id,
          result: promptResult,
        });
      } catch (err) {
        if (err instanceof RpcError) {
          writeJsonLine(jsonRpcError(id, err.code, err.message, err.data));
          return;
        }
        writeJsonLine(jsonRpcError(id, -32603, err?.message ?? 'Failed to get prompt'));
      }
      return;
    }

    if (method === 'tools/list') {
      writeJsonLine({
        jsonrpc: '2.0',
        id,
        result: {
          tools: tools.map(({ handler: _handler, ...schema }) => schema),
        },
      });
      return;
    }

    if (method === 'tools/call') {
      const name = typeof params.name === 'string' ? params.name : '';
      const tool = toolMap.get(name);
      if (!tool) {
        writeJsonLine(jsonRpcError(id, -32602, `Unknown tool: ${name}`));
        return;
      }
      const rawArgs = params.arguments;
      if (rawArgs !== undefined && (rawArgs === null || typeof rawArgs !== 'object' || Array.isArray(rawArgs))) {
        writeJsonLine(jsonRpcError(id, -32602, 'Invalid arguments: expected object'));
        return;
      }
      try {
        let result = await tool.handler(rawArgs ?? {});
        const cap = isModelVisibleTool(tool) ? MODEL_CAP_BYTES : HOST_TRAJECTORY_CAP_BYTES;
        result = enforceCallToolResultCap(result, cap);
        writeJsonLine({ jsonrpc: '2.0', id, result });
      } catch (err) {
        if (err instanceof ToolError) {
          const errResult = enforceCallToolResultCap(err.toCallToolResult(), MODEL_CAP_BYTES);
          writeJsonLine({ jsonrpc: '2.0', id, result: errResult });
          return;
        }
        logStderr(`Unhandled error in tool ${name}: ${err?.stack ?? err}`);
        const fallback = new ToolError('IO_ERROR', String(err?.message ?? err)).toCallToolResult();
        writeJsonLine({ jsonrpc: '2.0', id, result: fallback });
      }
      return;
    }

    writeJsonLine(jsonRpcError(id, -32601, `Method not found: ${method}`));
  };

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      writeJsonLine(jsonRpcError(null, -32700, 'Parse error'));
      return;
    }
    handleMessage(parsed).catch((err) => {
      logStderr(`Fatal message handler error: ${err?.stack ?? err}`);
    });
  });

  rl.on('close', () => {
    process.exitCode = 0;
  });
}
