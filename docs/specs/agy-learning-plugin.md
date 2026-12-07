# LiveDub Antigravity Learning Plugin (`livedub`) — SDD Specification

- **Status**: Frozen Phase 1 Specification (v1.0)
- **Target Plugin Name**: `livedub` (`~/.gemini/config/plugins/livedub/`)
- **Repo Root**: `/Users/leo/livedub` (Node `>=22.0.0`, tested on Node `v26.14.0`, ESM, **root `package.json` MUST remain zero runtime npm dependencies**)
- **Authoritative References**:
  - [docs/CONTRACTS.md](../CONTRACTS.md)
  - [docs/DESIGN.md](../DESIGN.md)
  - [engine/page/parse.mjs](../../engine/page/parse.mjs)
  - [engine/server.mjs](../../engine/server.mjs)
  - [engine/protocol.mjs](../../engine/protocol.mjs)
  - [studio/jobs-kit.mjs](../../studio/jobs-kit.mjs)
  - [studio/session-parse.mjs](../../studio/session-parse.mjs)

---

## 1. Architecture & Process Boundary

### 1.1 Dual-Layer System Topology

The plugin decouples AI-native learning workflows (course ingestion, bilingual study workspace, notes, glossary, flashcards, prompt injection) from real-time audio/ASR/TTS media processing:

```text
+-------------------------------------------------------------------------+
| Antigravity Host (Electron / Webview + Language Server)                 |
|                                                                         |
|  +---------------------------------+     +---------------------------+  |
|  | MCP App Iframe (Opaque/Unique   |     | Model / Agent Runtime     |  |
|  | Origin, CSP: default-src 'none')|     | (sees ONLY ["model","app"]|  |
|  |                                 |     |  tools; <=64 KiB outputs) |  |
|  |  plugins/agy/ui/study.html      |     +-------------+-------------+  |
|  |  (@modelcontextprotocol/ext-apps|                   |                |
|  +----------------+----------------+                   |                |
|                   | postMessage JSON-RPC               |                |
|                   v (callServerTool / sendMessage /    |                |
|                      updateModelContext / toggle-aux)  |                |
|  +-----------------------------------------------------+-------------+  |
|  | Antigravity MCP Client Bridge                                     |  |
|  +----------------------------------+--------------------------------+  |
+-------------------------------------|-----------------------------------+
                                      | Stdio (NDJSON JSON-RPC 2.0)
                                      v
+-------------------------------------------------------------------------+
| Layer 1: Zero-Dependency Node ESM Stdio MCP Server                      |
|   ${PLUGIN_ROOT}/backend/server.mjs --data-dir ${PLUGIN_DATA}           |
|                                                                         |
|   - Resource server: ui://livedub/study.html                            |
|   - 6 Model+App tools + 7 App-only tools                                |
|   - Course importer (reuses engine/page/parse.mjs + studio/session-parse|
|   - Atomic JSON store in ${PLUGIN_DATA}                                 |
|   - engine-bridge.mjs (loopback HTTP client; graceful offline fallback) |
+-------------------------------------+-----------------------------------+
                                      | Optional HTTP (127.0.0.1:8787)
                                      | ONLY when engine is running
                                      v
+-------------------------------------------------------------------------+
| Layer 2 (Optional): Existing LiveDub Media Engine                       |
|   engine/server.mjs (HTTP + WS /ws)                                     |
|   - Real-time PCM -> Whisper ASR -> Translation -> TTS Dub              |
|   - GET /health                                                         |
|   - GET /api/live/events?since=<seq>          (engine-hardening)      |
+-------------------------------------------------------------------------+
```

#### Component Responsibilities

1. **Zero-Dependency Node ESM Stdio MCP Server (`plugins/agy/backend/`)**:
   - Pure Node.js `>=22` ESM (`node:fs`, `node:path`, `node:http`, `node:crypto`, `node:url`, `node:readline`). **Zero npm runtime or dev dependencies.**
   - Implements MCP over `stdin`/`stdout` (newline-delimited JSON-RPC 2.0; all diagnostics go strictly to `stderr` or file logger—never `stdout`).
   - Owns all persistent state in `${PLUGIN_DATA}` and serves the pre-built HTML bundle `ui://livedub/study.html`.
   - Must pass `node scripts/lint.mjs` (`node --check`).
2. **Isolated Frontend Workspace (`plugins/agy/frontend/`) -> Single-File UI (`plugins/agy/ui/study.html`)**:
   - `plugins/agy/frontend/` holds its own `package.json` (with `@modelcontextprotocol/ext-apps` and `esbuild` ONLY inside `plugins/agy/frontend/`). Root `/Users/leo/livedub/package.json` MUST NOT be modified to add runtime dependencies.
   - `esbuild` bundles TypeScript/ESM + CSS into a single self-contained HTML document at `plugins/agy/ui/study.html` (`< 10 MiB`).
   - `plugins/agy/ui/study.html` is committed/staged as a build artifact so staging and runtime require zero `npm install` or `esbuild` execution at install time.
3. **On-Demand Live Engine Bridge (`plugins/agy/backend/engine-bridge.mjs`)**:
   - Connects on demand via Node's built-in `fetch` / `node:http` to `settings.engineUrl` (default `http://127.0.0.1:8787`, constrained to loopback hosts `127.0.0.1`, `localhost`, `[::1]`).
   - Queries `/health` and `/api/live/events?since=<seq>` with short timeouts (1200ms).
   - Never blocks or fails core study tools (`open_study_pane`, `import_course`, `manage_study_notes`, `manage_glossary`, `app_manage_flashcards`) when the engine is offline; returns `{ engineOnline: false }` / `{ online: false, events: [] }`.

### 1.2 Why Zero `connectDomains` Are Needed in Default Mode

Under Antigravity's MCP App security model (`default-src 'none'`):
- External `fetch`, `XHR`, and `WebSocket` calls from inside the iframe are blocked unless origins are whitelisted in resource `_meta.ui.csp.connectDomains`.
- In this architecture, the iframe (`study.html`) **never** makes HTTP/WS requests directly—neither to `127.0.0.1:8787`, nor to course URLs, nor to Obsidian.
- Every UI-to-backend operation—initial load (`app_get_bootstrap`), cue pagination (`app_list_cues`), eager note persistence (`app_save_note`, `app_delete_note`), flashcard review (`app_manage_flashcards`), settings (`app_save_settings`), and live observer polling (`app_poll_live`)—travels over `app.callServerTool()` through the host's `postMessage` JSON-RPC bridge to the local Stdio MCP Server.
- The Stdio MCP Server performs loopback `fetch` to `127.0.0.1:8787` (via `engine-bridge.mjs`) and SSRF-checked URL fetching (via `engine/page/parse.mjs`) in Node.js, keeping credentials/paths on the server and all calls auditable by the host.
- Therefore, `ui://livedub/study.html` omits `csp` (or sets no `connectDomains` / `resourceDomains`), avoiding CSP relaxation and cross-origin failure modes across sandboxed iframe origins.

### 1.3 Standalone Staging (`scripts/install-agy-plugin.mjs` -> `~/.gemini/config/plugins/livedub/`)

`scripts/install-agy-plugin.mjs` (zero-dependency Node ESM script) stages a **100% self-contained** plugin directory at `~/.gemini/config/plugins/livedub/` (overridable via `--dest <dir>` for testing or `--dry-run` for inspection).

#### Staged `${PLUGIN_ROOT}` Directory Layout

```text
~/.gemini/config/plugins/livedub/         # ${PLUGIN_ROOT}
├── plugin.json                           # Antigravity plugin manifest
├── mcp_config.json                       # MCP server command referencing ${PLUGIN_ROOT} & ${PLUGIN_DATA}
├── assets/
│   └── logo.svg                          # Plugin icon
├── backend/
│   ├── server.mjs                        # Stdio MCP JSON-RPC entrypoint
│   ├── mcp-stdio.mjs                     # NDJSON framing, lifecycle, error normalization
│   ├── store.mjs                         # Atomic file persistence & serialization queues in ${PLUGIN_DATA}
│   ├── importer.mjs                      # URL / SRT / VTT / JSONL / text ingestion + chapterizer
│   ├── flashcards.mjs                    # Leitner box scheduling & review state
│   ├── notes-export.mjs                  # Markdown & Obsidian vault exporter (no-deps)
│   ├── engine-bridge.mjs                 # On-demand loopback bridge to livedub HTTP engine
│   └── shared-imports.mjs                # Resolves shared helpers (repo dev mode vs staged lib/)
├── lib/                                  # Staged copies of pure-ESM repo modules (self-contained!)
│   ├── engine/
│   │   ├── page/parse.mjs
│   │   └── protocol.mjs
│   └── studio/
│       ├── jobs-kit.mjs
│       └── session-parse.mjs
└── ui/
    └── study.html                        # Pre-built single-file MCP App UI (< 10 MiB)
```

#### Self-Containment Rules

1. **No Repo Path Coupling**: `backend/shared-imports.mjs` resolves `parse.mjs`, `protocol.mjs`, `jobs-kit.mjs`, and `session-parse.mjs` by checking `../lib/...` (relative to `backend/`, present in staged `${PLUGIN_ROOT}`) first, falling back to `../../../engine/...` and `../../../studio/...` when running directly from the source repo (`/Users/leo/livedub/plugins/agy/backend/`). Once staged, deleting or moving `/Users/leo/livedub` does not break the installed plugin.
2. **Manifest Contracts**:
   - `plugin.json`:
     ```json
     {
       "name": "livedub",
       "displayName": "LiveDub 学习助手",
       "version": "0.7.0",
       "description": "双语课程研习工作区：导入课程字幕/网页、时间轴双语精读、结构化笔记、术语表、间隔重复闪卡与实时同传观察窗。",
       "logo": "./assets/logo.svg",
       "mcpServers": "./mcp_config.json",
       "keywords": ["livedub", "learning", "bilingual", "subtitles", "notes", "flashcards"],
       "category": "Productivity",
       "suggestedPrompts": [
         "打开 LiveDub 学习面板",
         "导入这门课的字幕并生成章节笔记：https://...",
         "查看当前直播同传状态和最近字幕"
       ]
     }
     ```
   - `mcp_config.json`:
     ```json
     {
       "mcpServers": {
         "livedub": {
           "command": "node",
           "args": ["${PLUGIN_ROOT}/backend/server.mjs", "--data-dir", "${PLUGIN_DATA}"]
         }
       }
     }
     ```
3. **CLI & Environment Overrides**:
   - `backend/server.mjs` accepts `--data-dir <path>` or `--data_dir=<path>`, falling back to `process.env.LIVEDUB_PLUGIN_DATA` or `${PLUGIN_ROOT}/.data` (only for local dev outside Antigravity).
   - `process.env.LIVEDUB_STUDY_HTML`: if set and readable, `resources/read` for `ui://livedub/study.html` reads from that path on every request (no-cache) to support instant UI iteration without re-staging. Otherwise reads `${PLUGIN_ROOT}/ui/study.html` (or repo `plugins/agy/ui/study.html`).

---

## 2. Persistent Data Schemas in `${PLUGIN_DATA}`

All state lives on disk inside `${PLUGIN_DATA}` as UTF-8 JSON (and exported Markdown files). The UI MUST NOT use `localStorage`, `sessionStorage`, `indexedDB`, or cookies, because MCP App iframes run on ephemeral/unique origins.

### 2.1 Persistence & Security Invariants

1. **Atomic Writes**: Every write creates a sibling temp file `<target>.tmp-<pid>-<random>` in the same directory, writes UTF-8 with mode `0o600`, and atomically `fs.renameSync`s over `<target>`. Directories are created with `0o700`.
2. **Serialized Queues**: All read-modify-write operations on a file share a per-file Promise queue (`Map<filePath, Promise>`) inside `store.mjs` so concurrent `app_save_note` / `manage_study_notes` calls cannot interleave or clobber updates.
3. **Identifier & Path Safety**:
   - `courseId`, `noteId`, `cardId` MUST match `SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/` and must not be `.` or `..` or contain `..`.
   - Any resolved file path under `${PLUGIN_DATA}` MUST verify `resolved.startsWith(path.resolve(dataDir) + path.sep)`.
4. **No Secrets**: Provider API keys are never written to `${PLUGIN_DATA}`.
5. **Layout under `${PLUGIN_DATA}`**:
   ```text
   ${PLUGIN_DATA}/
   ├── settings.json
   ├── glossary.json
   ├── courses/
   │   └── <courseId>.json
   ├── notes/
   │   └── <courseId>.json
   ├── flashcards/
   │   └── <courseId>.json
   └── exports/
       └── <safeTitle>-<YYYY-MM-DD>.md
   ```

### 2.2 Exact JSON Schemas

#### A. `courses/<courseId>.json`

```json
{
  "version": 1,
  "id": "cs229-lec01",
  "title": "CS229 Lecture 1 - Gradient Descent",
  "source": "https://example.edu/cs229/lec01.vtt",
  "sourceType": "url",
  "url": "https://example.edu/cs229/lec01.vtt",
  "langFrom": "en",
  "langTo": "zh",
  "createdAt": "2026-12-07T12:00:00.000Z",
  "updatedAt": "2026-12-07T12:00:00.000Z",
  "durationMs": 3600000,
  "chapters": [
    {
      "id": "ch-1",
      "title": "第 1 节 (00:00 - 08:15)",
      "startMs": 0,
      "endMs": 495000,
      "summary": "Optional chapter summary"
    }
  ],
  "cues": [
    {
      "id": "cue-0001",
      "t0Ms": 1200,
      "t1Ms": 4800,
      "src": "Welcome to CS229 machine learning.",
      "dst": "欢迎来到 CS229 机器学习课程。",
      "ocr": "Slide 1: Linear Regression"
    }
  ]
}
```

Field constraints:
- `sourceType`: `"url" | "file" | "manual" | "live"` (exact enum).
- `url`: optional string (`http(s)` URL when `sourceType === "url"` or `"live"`).
- `durationMs`: optional non-negative integer; defaults to `max(cue.t1Ms)` if cues are present.
- `chapters`: sorted ascending by `startMs`; `endMs >= startMs`; `summary` optional string (`<= 2000` chars).
- `cues`: sorted ascending by `t0Ms`; `t1Ms >= t0Ms >= 0`; `src` and `dst` strings (at least one non-empty); `ocr` optional string (`<= 2000` chars).

#### B. `notes/<courseId>.json`

```json
{
  "version": 1,
  "courseId": "cs229-lec01",
  "updatedAt": "2026-12-07T12:05:00.000Z",
  "notes": [
    {
      "id": "note-1733573100000-a1b2",
      "courseId": "cs229-lec01",
      "tMs": 124500,
      "title": "Batch vs Stochastic Gradient Descent",
      "body": "核心区别在于每次参数更新使用全量样本还是单个/小批量样本。",
      "quotes": [
        {
          "t0Ms": 120000,
          "t1Ms": 126000,
          "src": "Stochastic gradient descent updates parameters per example.",
          "dst": "随机梯度下降针对每个样本更新一次参数。"
        }
      ],
      "tags": ["optimization", "core"],
      "kind": "note",
      "createdAt": "2026-12-07T12:05:00.000Z",
      "updatedAt": "2026-12-07T12:05:00.000Z"
    }
  ]
}
```

Field constraints:
- `tMs`: non-negative integer (`>= 0`, default `0`).
- `title`: optional string (`<= 200` chars).
- `body`: Markdown string (`1..204800` bytes / `<= 200 KiB`).
- `quotes`: array (max `20` items) of `{ t0Ms, t1Ms, src, dst }`.
- `tags`: array (max `20` items) of trimmed non-empty strings (`<= 48` chars each).
- `kind`: `"note" | "outline" | "quick" | "visual" | "quiz"` (default `"note"`).

#### C. `glossary.json`

```json
{
  "version": 1,
  "updatedAt": "2026-12-07T12:00:00.000Z",
  "global": [
    { "src": "gradient descent", "dst": "梯度下降", "note": "一阶迭代优化算法" }
  ],
  "byCourse": {
    "cs229-lec01": [
      { "src": "design matrix", "dst": "设计矩阵", "note": "X ∈ R^{m×n}" }
    ]
  }
}
```

Field constraints:
- `src`, `dst`: non-empty trimmed strings (`1..120` chars). `note`: optional string (`<= 240` chars).
- Deduplication key within each scope (`global` or `byCourse[courseId]`): `src.toLowerCase()` (case-insensitive upsert replaces existing entry; preserves insertion order unless removed).
- Max terms: `1000` in `global`, `500` per course.

#### D. `flashcards/<courseId>.json`

```json
{
  "version": 1,
  "courseId": "cs229-lec01",
  "updatedAt": "2026-12-07T12:10:00.000Z",
  "cards": [
    {
      "id": "card-1733573400000-c3d4",
      "front": "为什么学习率 (learning rate) 过大会导致不收敛？",
      "back": "步长过大越过极小值点，导致损失函数震荡甚至发散。",
      "cueId": "cue-0042",
      "tMs": 245000,
      "box": 1,
      "nextReviewAt": "2026-12-07T12:20:00.000Z",
      "lastResult": "again",
      "updatedAt": "2026-12-07T12:10:00.000Z"
    }
  ]
}
```

Leitner Scheduling Rules (`rating ∈ {"again", "good", "easy"}`):
- `box`: integer in `[1, 5]`. New cards initialize with `box = 1`, `nextReviewAt = now`.
- Interval schedule by target `box`:
  - `box 1`: `10 minutes` (for `"again"`: reset `box = 1`, `nextReviewAt = now + 10m`)
  - `box 2`: `1 day`
  - `box 3`: `3 days`
  - `box 4`: `7 days`
  - `box 5`: `21 days`
- Transition on `review`:
  - `"again"` -> `nextBox = 1`, interval `10m`
  - `"good"` -> `nextBox = Math.min(5, card.box + 1)`, interval for `nextBox`
  - `"easy"` -> `nextBox = Math.min(5, card.box + 2)`, interval for `nextBox`
- `lastResult`: `"again" | "good" | "easy"`.

#### E. `settings.json`

```json
{
  "version": 1,
  "updatedAt": "2026-12-07T12:00:00.000Z",
  "theme": "auto",
  "langFrom": "en",
  "langTo": "zh",
  "engineUrl": "http://127.0.0.1:8787",
  "obsidian": {
    "enabled": false,
    "dir": "",
    "assetsSubdir": "livedub-assets",
    "autoExport": false
  }
}
```

Field validation (strict whitelist):
- `theme`: `"auto" | "dark" | "light"` (default `"auto"`).
- `langFrom`, `langTo`: non-empty BCP-47 short tag `/^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})?$/` (defaults `"en"`, `"zh"`).
- `engineUrl`: valid `http:` or `https:` URL whose hostname MUST be loopback (`127.0.0.1`, `localhost`, or `[::1]`) without username/password (default `"http://127.0.0.1:8787"`). Non-loopback URLs are rejected with `INVALID_INPUT` (prevents SSRF via settings patch).
- `obsidian.enabled`: boolean (default `false`).
- `obsidian.dir`: `""` or absolute path (supports leading `~/`, resolved via `os.homedir()`). Rejects `..` segments.
- `obsidian.assetsSubdir`: non-empty safe relative path where every `/`-separated segment matches `/^[A-Za-z0-9._-]+$/` and is not `.` or `..` (default `"livedub-assets"`).
- `obsidian.autoExport`: boolean (default `false`).

---

## 3. Exact MCP Resource & Tool Contracts

### 3.1 MCP Server Capabilities & Transport

- **Transport**: JSON-RPC 2.0 over `stdin`/`stdout` (one JSON object per `\n`-delimited line).
- **Supported Methods**:
  - `initialize`: negotiates protocol version (echoes client `protocolVersion` if supported, e.g. `"2025-03-26"` / `"2024-11-05"`), returns:
    ```json
    {
      "protocolVersion": "2025-03-26",
      "capabilities": {
        "tools": { "listChanged": false },
        "resources": { "subscribe": false, "listChanged": false }
      },
      "serverInfo": { "name": "livedub", "version": "0.7.0" }
    }
    ```
  - `notifications/initialized` (notification, no reply)
  - `ping` -> `{}`
  - `resources/list` -> `{ resources: [ ... ] }`
  - `resources/read` -> `{ contents: [ ... ] }`
  - `tools/list` -> `{ tools: [ ... ] }`
  - `tools/call` -> `CallToolResult`

### 3.2 Size Caps & Error Envelope

1. **Host Trajectory Cap**: `CallToolResult` stored on the trajectory step is capped at **1 MiB (`1,048,576` bytes)**.
2. **Model Tool Compactness Budget**: Every tool with `"model"` in `visibility` (`open_study_pane`, `import_course`, `get_lecture_context`, `manage_study_notes`, `manage_glossary`, `get_live_status`) MUST serialize its complete `CallToolResult` (`content` + `structuredContent`) within **<= 64 KiB (`65,536` bytes)** UTF-8.
   - Enforcement: `mcp-stdio.mjs` checks `Buffer.byteLength(JSON.stringify(result), 'utf8')`. If a model-visible response would exceed `65,536` bytes (e.g. long markdown export or large lecture context), the handler deterministically trims list items/body text and appends `"输出已按 64 KiB 上限截断，请在面板中分页查看完整内容。"` to `warnings` / `truncated: true`.
3. **Error Handling**:
   - JSON-RPC protocol errors (unknown method, unknown tool name, unknown resource URI, malformed JSON): standard JSON-RPC `error` (`-32700`, `-32601`, `-32602`).
   - Tool domain/validation/IO errors: return `CallToolResult` with `isError: true`:
     ```json
     {
       "isError": true,
       "content": [
         {
           "type": "text",
           "text": "{\"ok\":false,\"error\":{\"code\":\"COURSE_NOT_FOUND\",\"message\":\"课程不存在：cs999\",\"hint\":\"先调用 import_course 导入课程或 open_study_pane 查看已有课程。\"}}"
         }
       ],
       "structuredContent": {
         "ok": false,
         "error": {
           "code": "COURSE_NOT_FOUND",
           "message": "课程不存在：cs999",
           "hint": "先调用 import_course 导入课程或 open_study_pane 查看已有课程。"
         }
       }
     }
     ```
   - **Frozen Error Codes**:
     - `INVALID_INPUT` — missing/invalid schema field, bad ID format, invalid action, non-loopback `engineUrl`
     - `COURSE_NOT_FOUND` — `courses/<courseId>.json` does not exist
     - `NOTE_NOT_FOUND` — `noteId` not found in course notes
     - `CARD_NOT_FOUND` — `cardId` not found in course flashcards
     - `BLOCKED_URL` — SSRF / disallowed URL scheme or blocked host/IP from `engine/page/parse.mjs`
     - `PARSE_FAILED` — URL fetch failure, timeout, invalid SRT/VTT/JSONL, or empty cue extraction when required
     - `PATH_OUTSIDE_SANDBOX` — path traversal attempt or unreadable local file outside permitted path rules
     - `OBSIDIAN_NOT_CONFIGURED` — `export_obsidian` called while `settings.obsidian.enabled !== true` or `dir` invalid
     - `ENGINE_OFFLINE` — optional helper indicator (note: `get_live_status` and `app_poll_live` return `isError: false` with `engineOnline: false` / `online: false`!)
     - `IO_ERROR` — filesystem read/write failure

### 3.3 UI Resource Contract

- **URI**: `ui://livedub/study.html`
- **MIME Type**: `text/html;profile=mcp-app`
- **Metadata (`resources/list` & `resources/read`)**:
  ```json
  {
    "uri": "ui://livedub/study.html",
    "name": "LiveDub Study Workspace",
    "description": "Bilingual lecture reader, timeline notes, glossary, spaced-repetition flashcards, and live dub observer.",
    "mimeType": "text/html;profile=mcp-app",
    "_meta": {
      "ui": {
        "prefersBorder": false
      }
    }
  }
  ```
- **Size Limit**: HTML text MUST be non-empty and strictly `< 10 MiB` (`10,485,760` bytes).
- **No `connectDomains`**: `_meta.ui.csp` is omitted (uses host default `default-src 'none'` with inline script/style allowed).

---

### 3.4 Model + App Tools (`visibility: ["model", "app"]`)

All 6 tools include `_meta.ui.visibility: ["model", "app"]` (or omit `visibility`? Spec requires explicit `"visibility": ["model", "app"]` so intent is unambiguous).

#### 1. `open_study_pane`

Opens or updates the LiveDub study workspace UI in Antigravity's side pane (`aux_pane`) or global library (`global`).

- **`_meta`**:
  ```json
  {
    "ui": {
      "resourceUri": "ui://livedub/study.html",
      "visibility": ["model", "app"]
    },
    "com.google.antigravity/ui": {
      "entrypoints": [
        { "type": "aux_pane", "title": "LiveDub 学习" },
        { "type": "global", "title": "LiveDub 课程库" }
      ]
    }
  }
  ```
- **Input Schema** (ALL fields optional; `{}` MUST succeed for entrypoint launch):
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "tMs": { "type": "integer", "minimum": 0 },
      "tab": { "type": "string", "enum": ["cues", "notes", "cards", "glossary", "live"] }
    }
  }
  ```
- **Resolution Rules**:
  - If `courseId` is provided and does not exist -> `COURSE_NOT_FOUND`.
  - If `courseId` is omitted (`{}`): select the most recently updated course (`coursesSummary[0]?.id ?? null`).
  - `view`: `"study"` when `activeCourseId` is non-null, `"library"` when no courses exist yet.
  - `focusMs`: `tMs ?? 0`.
  - `tab`: `tab ?? "cues"`.
- **Output (`structuredContent`)** (`<= 64 KiB`):
  ```json
  {
    "ok": true,
    "view": "study",
    "activeCourseId": "cs229-lec01",
    "focusMs": 120000,
    "tab": "cues",
    "coursesSummary": [
      {
        "id": "cs229-lec01",
        "title": "CS229 Lecture 1",
        "sourceType": "url",
        "cueCount": 312,
        "chapterCount": 6,
        "noteCount": 4,
        "dueCardCount": 2,
        "updatedAt": "2026-12-07T12:05:00.000Z"
      }
    ],
    "stats": {
      "courseCount": 1,
      "totalNotes": 4,
      "totalGlossaryTerms": 15,
      "dueCards": 2
    }
  }
  ```
  `coursesSummary` is capped at the 50 most recently updated courses to keep `structuredContent` compact; full pagination if needed happens via `app_get_bootstrap`.

#### 2. `import_course`

Imports a lecture from a URL, local file path, or raw inline subtitle/session/text content, segments chapters, persists `courses/<courseId>.json`, and returns a compact summary.

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Input Schema**:
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["source"],
    "properties": {
      "source": { "type": "string", "minLength": 1, "maxLength": 2048 },
      "title": { "type": "string", "maxLength": 200 },
      "format": { "type": "string", "enum": ["auto", "url", "srt", "vtt", "jsonl", "text"], "default": "auto" },
      "content": { "type": "string", "maxLength": 5242880 },
      "langFrom": { "type": "string", "pattern": "^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})?$" },
      "langTo": { "type": "string", "pattern": "^[A-Za-z]{2,8}(-[A-Za-z0-9]{2,8})?$" }
    }
  }
  ```
- **Ingestion & Parsing Behavior**:
  1. **Format resolution (`format === "auto"`)**:
     - If `source` starts with `http://` or `https://` and `content` is absent -> `"url"`.
     - Else inspect `source` extension (`.srt` -> `"srt"`, `.vtt` -> `"vtt"`, `.jsonl`/`.ndjson` -> `"jsonl"`, `.txt`/`.md` -> `"text"`), or sniff `content` (`WEBVTT` -> `"vtt"`, `-->` -> `"srt"`, JSON lines -> `"jsonl"`, fallback `"text"`).
  2. **URL (`"url"`)**:
     - Calls `collectPage(source)` from `engine/page/parse.mjs` (enforces `http(s)` only, SSRF IP/DNS/metadata checks, 12s timeout, HTML/subtitle byte caps, YouTube/Bilibili/HTML track extraction).
     - Maps `PageParseError`: `blocked_url` / `invalid_url` -> `BLOCKED_URL` or `INVALID_INPUT`; `page_timeout` / `page_fetch_failed` -> `PARSE_FAILED`.
     - Selects primary track (`subtitles[0].cues`); merges any secondary translated track by matching `t0Ms` within `500ms` if present. Preserves `collectPage`'s `warning` (e.g. `CUE_CAP=200` truncation notice) in `warnings[]`.
     - Note: if `cueCount === 0`, if `videos.length > 0`, still persist a metadata course with `cues: []` and add a warning `"页面没有带时间轴的字幕，已保留视频来源元数据。"` so the user can still take timestamped notes or attach live dub; if both `cueCount === 0` and `videos.length === 0`, fail with `PARSE_FAILED`.
  3. **Local file vs inline `content`**:
     - If `content` is omitted and `source` is not `http(s)`: read local file at `path.resolve(source)` (reject null bytes, non-regular files, and files `> 5 MiB` with `INVALID_INPUT`).
     - **`srt` / `vtt`**: Use a backend parser reusing `cleanCueText` from `engine/page/parse.mjs` WITHOUT the `200`-cue web cap (cap at `10,000` cues for local/inline imports; warn if truncated above `10,000`). Supports optional bilingual double-line blocks or single-language cues (`src` populated, `dst` empty if single-language).
     - **`jsonl`**: First try `parseSessionJsonl(raw)` from `studio/session-parse.mjs` to ingest livedub live-recorded sessions (merging `segment` + `translation` by `id` into `{ t0Ms, t1Ms, src, dst }`, plus reading `meta.title`/`meta.url`/`meta.langFrom`/`meta.langTo`). If `segments.size === 0`, fall back to line-by-line `{ t0Ms, t1Ms, src, dst, ocr? }` objects.
     - **`text`**: Split by non-empty paragraphs/lines; synthesize monotonic timeline slices (`t0Ms = idx * 8000`, `t1Ms = (idx + 1) * 8000`) and emit warning `"纯文本导入无原始时间轴，已按每段 8 秒估算时间点。"`.
  4. **Chapter Auto-Segmentation**:
     - Given sorted `cues`:
       - Start a new chapter whenever the silence gap `cue.t0Ms - prevCue.t1Ms > 2500` **AND** current chapter duration `>= 60_000` ms (or current chapter has `>= 8` cues) to avoid over-fragmenting short pauses; OR when current chapter duration exceeds `300_000` ms (5 min fixed slice cap).
       - If no gaps `> 2500` ms exist (e.g. continuous speech or `text`), slice into fixed `300_000` ms (5-minute) chapters.
       - Default chapter title: `"第 <n> 节 (<MM:SS> - <MM:SS>)"`, `id: "ch-<n>"`.
  5. **Course ID & Upsert**:
     - Deterministic slug from `title` or `source` (`[a-z0-9-]`, max 48 chars) + `-` + 6-char SHA-256 hash of `source` (so re-importing the same URL/path updates the existing course cleanly while preserving notes/flashcards!).
- **Output (`structuredContent`)** (`<= 64 KiB`):
  ```json
  {
    "ok": true,
    "courseId": "cs229-lec01-a1b2c3",
    "title": "CS229 Lecture 1",
    "sourceType": "url",
    "cueCount": 184,
    "chapterCount": 5,
    "durationMs": 2950000,
    "warnings": []
  }
  ```

#### 3. `get_lecture_context`

Returns a compact bilingual context window around a timestamp or cue ID, plus matching chapter, nearby notes, and glossary terms hit in the window.

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Input Schema**:
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["courseId"],
    "properties": {
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "tMs": { "type": "integer", "minimum": 0 },
      "windowSec": { "type": "number", "minimum": 1, "maximum": 300, "default": 30 },
      "cueId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" }
    }
  }
  ```
- **Resolution Rules**:
  - If `cueId` is given, resolve anchor `anchorMs = cue.t0Ms` (error `INVALID_INPUT` if `cueId` not in course). Else `anchorMs = tMs ?? 0`.
  - Window: `[Math.max(0, anchorMs - windowSec * 1000 / 2), anchorMs + windowSec * 1000 / 2]` (if `tMs` is `0` and `cueId` omitted, `[0, windowSec * 1000]`).
  - Matching chapter: chapter where `startMs <= anchorMs <= endMs` (or nearest preceding).
  - Relevant notes: notes in `notes/<courseId>.json` whose `tMs` falls in `[winStart - 15000, winEnd + 15000]` (capped at 10).
  - Glossary hits: case-insensitive substring matches of `glossary.global` and `glossary.byCourse[courseId]` against concatenated `src` + `dst` text in the cue window.
- **Output (`structuredContent`)** (`<= 64 KiB`):
  ```json
  {
    "ok": true,
    "courseId": "cs229-lec01",
    "title": "CS229 Lecture 1",
    "anchorMs": 120000,
    "window": { "startMs": 105000, "endMs": 135000 },
    "chapter": { "id": "ch-1", "title": "第 1 节 (00:00 - 08:15)", "startMs": 0, "endMs": 495000 },
    "cues": [
      { "id": "cue-0020", "t0Ms": 118000, "t1Ms": 122000, "src": "...", "dst": "..." }
    ],
    "notes": [],
    "glossaryHits": [{ "src": "gradient descent", "dst": "梯度下降", "scope": "global" }],
    "truncated": false
  }
  ```

#### 4. `manage_study_notes`

Unified model+app tool for listing, searching, creating, updating, deleting, and exporting study notes.

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Input Schema**:
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["action"],
    "properties": {
      "action": {
        "type": "string",
        "enum": ["list", "search", "create", "update", "delete", "export_markdown", "export_obsidian"]
      },
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "noteId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "query": { "type": "string", "maxLength": 200 },
      "note": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "tMs": { "type": "integer", "minimum": 0 },
          "title": { "type": "string", "maxLength": 200 },
          "body": { "type": "string", "maxLength": 204800 },
          "quotes": {
            "type": "array",
            "maxItems": 20,
            "items": {
              "type": "object",
              "additionalProperties": false,
              "required": ["t0Ms", "t1Ms", "src", "dst"],
              "properties": {
                "t0Ms": { "type": "integer", "minimum": 0 },
                "t1Ms": { "type": "integer", "minimum": 0 },
                "src": { "type": "string", "maxLength": 1000 },
                "dst": { "type": "string", "maxLength": 1000 }
              }
            }
          },
          "tags": {
            "type": "array",
            "maxItems": 20,
            "items": { "type": "string", "minLength": 1, "maxLength": 48 }
          },
          "kind": { "type": "string", "enum": ["note", "outline", "quick", "visual", "quiz"] }
        }
      }
    }
  }
  ```
- **Action Semantics & Validation**:
  - `list`: `courseId` optional (if omitted, lists across all courses sorted by `updatedAt` desc, max 50 items; `body` preview truncated to 300 chars in model response if needed to fit 64 KiB).
  - `search`: `query` required (non-empty); case-insensitive match across `title`, `body`, `tags`, `quotes[].src/dst`; `courseId` optional; max 30 results.
  - `create`: `courseId` required (course must exist -> else `COURSE_NOT_FOUND`), `note.body` required (non-empty). Generates `id: "note-<ts>-<rand4>"`. If `settings.obsidian.enabled && settings.obsidian.autoExport`, triggers best-effort Obsidian export (errors recorded in result warning, never failing note save).
  - `update`: `courseId` and `noteId` required (`NOTE_NOT_FOUND` if missing), `note` patch required. Updates `updatedAt`.
  - `delete`: `courseId` and `noteId` required (`NOTE_NOT_FOUND` if missing).
  - `export_markdown`: `courseId` required. Writes Markdown with YAML front matter (`courseId`, `title`, `generatedBy: "livedub"`) + timestamped notes/quotes to `${PLUGIN_DATA}/exports/<safeTitle>-<YYYY-MM-DD>.md`. Returns `{ ok: true, action: "export_markdown", courseId, path, uri: "file://...", bytes, preview }` (`preview` truncated to <= 16 KiB so `CallToolResult <= 64 KiB`).
  - `export_obsidian`: `courseId` required. Validates `settings.obsidian.enabled === true` and valid `dir` (else `OBSIDIAN_NOT_CONFIGURED`). Writes `<dir>/<safeTitle>-<YYYY-MM-DD>.md` (with `source: livedub`, `tags: [livedub, video-notes]`) and updates `<dir>/livedub-notes-index.md` atomically, matching `engine/server.mjs` v0.6 vault conventions. Returns `{ ok: true, action: "export_obsidian", courseId, path, indexPath, bytes }`.

#### 5. `manage_glossary`

Reads or updates global and course-scoped terminology entries in `${PLUGIN_DATA}/glossary.json`.

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Input Schema**:
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["action"],
    "properties": {
      "action": { "type": "string", "enum": ["list", "upsert", "remove"] },
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "terms": {
        "type": "array",
        "maxItems": 100,
        "items": {
          "type": "object",
          "additionalProperties": false,
          "required": ["src", "dst"],
          "properties": {
            "src": { "type": "string", "minLength": 1, "maxLength": 120 },
            "dst": { "type": "string", "minLength": 1, "maxLength": 120 },
            "note": { "type": "string", "maxLength": 240 }
          }
        }
      },
      "removeSrc": {
        "type": "array",
        "maxItems": 100,
        "items": { "type": "string", "minLength": 1, "maxLength": 120 }
      }
    }
  }
  ```
- **Action Semantics**:
  - Target bucket: `byCourse[courseId]` if `courseId` is given; otherwise `global`.
  - `list`: returns `{ ok: true, action: "list", courseId: courseId ?? null, global: [...], courseTerms: [...], merged: [...] }` (if `courseId` omitted, `courseTerms: []`, `merged` = `global`; if `courseId` provided, `merged` overlays `courseTerms` over `global` by `src.toLowerCase()`).
  - `upsert`: requires non-empty `terms`; upserts by `src.toLowerCase()`. Returns `{ ok: true, action: "upsert", courseId: courseId ?? null, added, updated, totalInScope }`.
  - `remove`: requires non-empty `removeSrc`; deletes case-insensitively by `src`. Returns `{ ok: true, action: "remove", courseId: courseId ?? null, removed, totalInScope }`.

#### 6. `get_live_status`

Probes the optional local `livedub` HTTP engine (`settings.engineUrl`, default `http://127.0.0.1:8787`) via `engine-bridge.mjs` and summarizes active live-dub sessions and recent transcript/translation events.

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Input Schema**:
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "lastSec": { "type": "number", "minimum": 1, "maximum": 600, "default": 60 }
    }
  }
  ```
- **Output (`structuredContent`)** (`<= 64 KiB`, never throws when engine is offline):
  - When engine is offline / unreachable / times out (1200ms):
    ```json
    {
      "ok": true,
      "engineUrl": "http://127.0.0.1:8787",
      "engineOnline": false,
      "activeSessions": 0,
      "providers": null,
      "recentEvents": [],
      "hint": "LiveDub 实时引擎未运行（可运行 `npm start` 启动 127.0.0.1:8787）；离线学习/笔记/闪卡功能不受影响。"
    }
    ```
  - When engine is online:
    ```json
    {
      "ok": true,
      "engineUrl": "http://127.0.0.1:8787",
      "engineOnline": true,
      "version": "0.7.0",
      "activeSessions": 1,
      "providers": { "asr": "whisper-local", "translate": "deepseek", "tts": "minimax" },
      "latestSeq": 42,
      "recentEvents": [
        { "seq": 41, "ts": 1733573400000, "sessionId": "s_...", "type": "segment", "t0Ms": 12000, "t1Ms": 15200, "text": "..." },
        { "seq": 42, "ts": 1733573401100, "sessionId": "s_...", "type": "translation", "id": "seg-3", "text": "...", "final": true }
      ]
    }
    ```
    Filters `/api/live/events` to events within `now - lastSec * 1000`, capped at 100 events / 48 KiB.

---

### 3.5 App-Only Tools (`visibility: ["app"]`)

All 7 tools declare `_meta: { ui: { visibility: ["app"] } }`. Antigravity hides them from the model's tool list and permits only `study.html` (via `app.callServerTool()`) to invoke them.

#### 1. `app_get_bootstrap`

- **Input**: `{ courseId?: string }`
- **Output (`structuredContent`)**:
  ```json
  {
    "ok": true,
    "courses": [ /* all courses summary metadata, without cues[] */ ],
    "activeCourse": {
      "id": "...", "title": "...", "source": "...", "sourceType": "...", "url": "...",
      "langFrom": "en", "langTo": "zh", "durationMs": 3600000,
      "cueCount": 312, "chapters": [ /* ... */ ],
      "createdAt": "...", "updatedAt": "..."
    },
    "notes": [ /* all notes for activeCourseId, sorted by tMs asc */ ],
    "glossary": { "global": [...], "byCourse": { /* activeCourseId terms */ } },
    "flashcardsSummary": { "total": 12, "dueCount": 3, "boxCounts": { "1": 3, "2": 4, "3": 3, "4": 2, "5": 0 } },
    "settings": { /* full settings.json */ },
    "live": { "engineOnline": false, "activeSessions": 0, "latestSeq": 0 }
  }
  ```
  If `courseId` is omitted, defaults to the most recently updated course (or `activeCourse: null` if none). If `courseId` is given and missing -> `COURSE_NOT_FOUND`.

#### 2. `app_list_cues`

Paginates cues for large lectures without exceeding the 1 MiB limit or blocking UI rendering.

- **Input**: `{ courseId: string, offset?: integer (>=0, default 0), limit?: integer (1..200, default 50), query?: string }`
- **Behavior**: If `query` is non-empty, filters cues case-insensitively on `src`, `dst`, or `ocr` before slicing `[offset, offset + limit)`.
- **Output**:
  ```json
  {
    "ok": true,
    "courseId": "cs229-lec01",
    "total": 312,
    "offset": 0,
    "limit": 50,
    "items": [ { "id": "cue-0001", "t0Ms": 1200, "t1Ms": 4800, "src": "...", "dst": "...", "ocr": "..." } ]
  }
  ```

#### 3. `app_save_note`

Eagerly creates or updates a note as the user types/clicks Save (compensating for the absence of `ui/resource-teardown`).

- **Input**:
  ```json
  {
    "type": "object",
    "required": ["courseId", "note"],
    "properties": {
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "note": {
        "type": "object",
        "required": ["body"],
        "properties": {
          "id": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
          "tMs": { "type": "integer", "minimum": 0 },
          "title": { "type": "string", "maxLength": 200 },
          "body": { "type": "string", "minLength": 1, "maxLength": 204800 },
          "quotes": { "type": "array", "maxItems": 20 },
          "tags": { "type": "array", "maxItems": 20 },
          "kind": { "type": "string", "enum": ["note", "outline", "quick", "visual", "quiz"] }
        }
      }
    }
  }
  ```
- **Output**: `{ ok: true, note: { ...persistedNote }, created: boolean, obsidianWarning?: string }`

#### 4. `app_delete_note`

- **Input**: `{ courseId: string, noteId: string }`
- **Output**: `{ ok: true, deleted: true, noteId }` (returns `NOTE_NOT_FOUND` if absent).

#### 5. `app_save_settings`

- **Input**: `{ patch: { theme?, langFrom?, langTo?, engineUrl?, obsidian?: { enabled?, dir?, assetsSubdir?, autoExport? } } }`
- **Behavior**: Deep-merges validated whitelist fields onto existing `settings.json`, persists atomically, rejects unknown keys or non-loopback `engineUrl` with `INVALID_INPUT`.
- **Output**: `{ ok: true, settings: { ...updatedSettings } }`

#### 6. `app_manage_flashcards`

- **Input**:
  ```json
  {
    "type": "object",
    "required": ["action", "courseId"],
    "properties": {
      "action": { "type": "string", "enum": ["list", "upsert", "review", "delete"] },
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "card": {
        "type": "object",
        "properties": {
          "id": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
          "front": { "type": "string", "minLength": 1, "maxLength": 2000 },
          "back": { "type": "string", "minLength": 1, "maxLength": 8000 },
          "cueId": { "type": "string", "maxLength": 80 },
          "tMs": { "type": "integer", "minimum": 0 }
        }
      },
      "cardId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "rating": { "type": "string", "enum": ["again", "good", "easy"] }
    }
  }
  ```
- **Action Semantics**:
  - `list`: returns `{ ok: true, courseId, cards: [...], dueCount }` sorted by `nextReviewAt` asc.
  - `upsert`: creates new card (`id: "card-<ts>-<rand4>"`, `box: 1`, `nextReviewAt: now`) or updates `front`/`back`/`cueId`/`tMs` on existing `card.id`. Returns `{ ok: true, card, created }`.
  - `review`: requires `cardId` and `rating` (`"again" | "good" | "easy"`); applies Leitner box & `nextReviewAt` transition (§2.2.D). Returns `{ ok: true, card }`.
  - `delete`: requires `cardId` (`CARD_NOT_FOUND` if missing). Returns `{ ok: true, deleted: true, cardId }`.

#### 7. `app_poll_live`

- **Input**: `{ sinceSeq?: integer (>=0, default 0) }`
- **Behavior**: Calls `engine-bridge.mjs` -> `GET <engineUrl>/health` + `GET <engineUrl>/api/live/events?since=<sinceSeq>` with 1200ms timeout (slices to at most 100 events client-side if needed).
- **Output** (always `isError: false`):
  - Offline: `{ ok: true, online: false, latestSeq: sinceSeq, activeSessions: 0, events: [] }`
  - Online: `{ ok: true, online: true, latestSeq: <maxSeq>, activeSessions: <n>, providers: {...}, events: [...] }`

---

### 3.6 Engine Hardening Contract (`engine/server.mjs` — `GET /api/live/events` & CORS/SSRF)

To support live observer mode cleanly and securely without breaking existing WS/HTTP clients:
1. `engine/server.mjs` adds a bounded in-memory live event ring buffer on `state` (`cap = 200` entries, monotonic `seq`).
2. Whenever any active WS session emits `segment`, `translation` (`final === true`), `status`, or `visual-context` / `visual_context`, `state` appends a compact record:
   ```json
   {
     "seq": 42,
     "sessionId": "s_...",
     "type": "translation",
     "ts": 1733573401100,
     "payload": { "id": "seg-3", "text": "...", "final": true }
   }
   ```
   (Secrets and raw `dub` PCM audio buffers are NEVER placed in `liveEvents`.)
3. Route `GET /api/live/events` (and `HEAD`):
   - `allowedMethodsForPath('/api/live/events')` returns `['GET', 'HEAD']` (non-GET/HEAD returns `405`).
   - Query params: `since` (non-negative integer, default `0`).
   - Response `200`:
     ```json
     {
       "ok": true,
       "seq": 42,
       "sessions": 1,
       "events": [ /* items with item.seq > since */ ]
     }
     ```
   - `engine-bridge.mjs` treats `data.seq ?? data.latestSeq ?? sinceSeq` and `data.sessions ?? data.activeSessions ?? 0` defensively, and sends requests with NO `Origin` header (allowed directly by `engine/server.mjs` HTTP Origin hardening).
4. HTTP Origin / CORS hardening (`engine/server.mjs`): requests with a disallowed `Origin` header (including `Origin: null`) receive `403 { ok: false, error: "forbidden_origin" }` with no `Access-Control-Allow-Origin`; allowed origins (`chrome-extension://*`, `http(s)://127.0.0.1:*`, `http(s)://localhost:*`) are reflected with `Vary: Origin`; requests without an `Origin` header (Node MCP server, CLI, tests) are allowed without wildcard `*`.

---

## 4. Frontend UI & MCP Apps SDK Spec

### 4.1 Build & Bundle Pipeline (`plugins/agy/frontend/` -> `plugins/agy/ui/study.html`)

- **Isolation**: `plugins/agy/frontend/package.json` owns `"@modelcontextprotocol/ext-apps"` and `"esbuild"` (devDependency). Root `/Users/leo/livedub/package.json` remains untouched with zero dependencies.
- **Output Target**: `/Users/leo/livedub/plugins/agy/ui/study.html`
  - Produced by `esbuild` bundling `src/main.ts` (`--bundle --format=iife --minify`) and inlining JS + CSS into a clean HTML5 template (`plugins/agy/frontend/build.mjs`).
  - Hard constraints verified in automated tests:
    - Single self-contained HTML file (`< 10 MiB`, target `< 500 KiB`).
    - Zero external `<script src=...>`, `<link href=...>`, `@import url(...)`, or external `fetch`/`WebSocket` calls.
    - Zero occurrences of `localStorage`, `sessionStorage`, `indexedDB`, or `document.cookie`.

### 4.2 MCP Apps SDK Initialization & Lifecycle

`src/main.ts` MUST follow this exact initialization order:

```ts
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod'; // or lightweight schema object compatible with app.request

const app = new App({ name: 'LiveDub', version: '0.7.0' }, {});

// 1. Register ALL host push handlers BEFORE connect() so initial toolinput/toolresult are never missed
app.ontoolinput = ({ arguments: args }) => {
  setLoadingState(args);
};

app.ontoolresult = (result) => {
  handleToolResult(result?.structuredContent);
};

app.ontoolcancelled = () => {
  setCancelledState();
};

app.onhostcontextchanged = (ctx) => {
  applyThemeAndVariables(ctx);
};

// 2. Connect handshake (ui/initialize -> ui/notifications/initialized)
await app.connect();

// 3. Apply initial host context & inspect surface capabilities
const hostCtx = app.getHostContext();
if (hostCtx) applyThemeAndVariables(hostCtx);

const caps = app.getHostCapabilities() ?? {};
applyCapabilityGates({
  canMessage: Boolean(caps.message),
  canUpdateContext: Boolean(caps.updateModelContext),
  canOpenLink: Boolean(caps.openLinks),
});

// 4. Hydrate full sidebar/workspace via app-only tool (handles >1 MiB datasets safely)
await bootstrapFromServer();
```

**Eager Persistence Rule**: Antigravity does NOT send `ui/resource-teardown`. All mutations—saving/deleting notes (`app_save_note`, `app_delete_note`), editing settings (`app_save_settings`), upserting/reviewing flashcards (`app_manage_flashcards`), and updating glossary (`manage_glossary`)—MUST persist eagerly on commit/blur/debounced input (500ms) via `app.callServerTool()`.

### 4.3 Surface Capability Gating

Check `app.getHostCapabilities()` immediately after `app.connect()`:
- **`aux_pane` / `inline` surfaces**: `message` and `updateModelContext` are present -> show cue selection context pill actions and the 3 one-click study prompt buttons.
- **`global` sidebar surface** (no owning conversation): `message` and `updateModelContext` are absent -> hide (or visibly disable with `hidden` / `aria-disabled` and explanatory caption `"请在对话侧边栏打开以发送到对话"`) the `app.sendMessage` and `app.updateModelContext` controls so users never click dead buttons. All local tools (`app_get_bootstrap`, `app_list_cues`, `app_save_note`, `app_manage_flashcards`, `manage_glossary`, `app_save_settings`, `app_poll_live`) continue working normally.

### 4.4 Bidirectional Actions

1. **Cue Selection -> `app.updateModelContext()`** (ONLY on explicit user click/checkbox toggle—never automatically on scroll, bootstrap, or polling):
   - Selecting one or more cues highlights them and calls:
     ```ts
     await app.updateModelContext({
       content: [{
         type: 'text',
         text: formatSelectedCuesContext(course, selectedCues, matchedGlossary),
       }],
     });
     ```
   - Clicking "清除选中" clears UI selection and calls `await app.updateModelContext({ content: [] })`.
   - Format of context block:
     ```text
     [LiveDub 课程上下文]
     课程: <title> (<courseId>)
     时间段: <MM:SS> - <MM:SS>
     字幕片段:
     - [<MM:SS>] EN: <src> | ZH: <dst>
     相关术语: <src>=<dst>, ...
     ```
2. **One-Click Study Prompts (`app.sendMessage()`)**:
   - Gated on `caps.message`. Uses the currently selected cues (or active chapter/window around focus timestamp if none selected):
   - Three preset buttons:
     1. **「费曼精讲这段」**:
        Prompt: `"请用费曼学习法精讲当前课程片段（附核心直觉、易错点与类比）：\n\n<excerpt>"`
     2. **「生成代码练习」**:
        Prompt: `"请基于当前课程片段的核心概念，设计 1 个循序渐进的可运行代码练习（含题目要求、脚手架提示与参考解法）：\n\n<excerpt>"`
     3. **「出 3 道检测题」**:
        Prompt: `"请根据当前课程片段出 3 道概念检测题（含选择题与简答题），先不要直接给答案，等我作答后再批改：\n\n<excerpt>"`
3. **Open Exported Markdown in Antigravity Side Pane**:
   - Triggered by clicking "导出并打开 Markdown" (which calls `manage_study_notes({ action: "export_markdown", courseId })` to obtain `{ path, uri }`):
   - Calls Antigravity host extension safely:
     ```ts
     try {
       const res = await app.request(
         {
           method: 'com.google.antigravity/toggle-aux-pane',
           params: { tabType: 'fileView', uri },
         },
         ToggleAuxPaneResultSchema,
       );
       if (res?.isError) {
         showToast(`已导出到 ${path}（当前视图不支持侧栏打开文件）`, 'info');
       }
     } catch (err: any) {
       // Gracefully handle -32601 (method not found on non-Antigravity MCP hosts)
       showToast(`已导出 Markdown：${path}`, 'ok');
     }
     ```

### 4.5 Responsive Layout, Design Tokens & Accessibility

1. **Theme & Token Layering** ([docs/DESIGN.md](../DESIGN.md) jade/ink layered over MCP Host variables with explicit fallbacks):
   - Honor `settings.theme` (`"auto" | "dark" | "light"`): when `"auto"`, follow `hostContext.theme` via `applyDocumentTheme(ctx.theme)`. When `"dark"` or `"light"`, override `document.documentElement.dataset.theme`.
   - Call `applyHostStyleVariables(ctx.styles.variables)` on `connect()` and `onhostcontextchanged`.
   - CSS token mapping:
     ```css
     :root, [data-theme="light"] {
       --bg: var(--color-background-primary, #eef1f7);
       --surface-1: var(--color-background-secondary, rgba(255, 255, 255, 0.92));
       --surface-2: var(--color-background-primary, #ffffff);
       --surface-3: var(--color-background-tertiary, #f4f6fb);
       --border: var(--color-border-primary, rgba(15, 23, 42, 0.09));
       --border-strong: var(--color-border-secondary, rgba(15, 23, 42, 0.18));
       --text: var(--color-text-primary, #1d2635);
       --text-strong: var(--color-text-primary, #0b1220);
       --text-2: var(--color-text-secondary, #4b566b);
       --text-3: var(--color-text-tertiary, #6b7688);
       --accent: #0f9488;
       --accent-ink: #ffffff;
       --ok: var(--color-text-success, #0f9d75);
       --warn: var(--color-text-warning, #b45309);
       --err: var(--color-text-danger, #dc2626);
       --busy: var(--color-text-info, #2563eb);
       --sans: var(--font-sans, -apple-system, BlinkMacSystemFont, "PingFang SC", system-ui, sans-serif);
       --mono: "SF Mono", ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace;
     }

     [data-theme="dark"] {
       --bg: var(--color-background-primary, #07080d);
       --surface-1: var(--color-background-secondary, rgba(20, 23, 34, 0.88));
       --surface-2: var(--color-background-tertiary, rgba(28, 32, 46, 0.92));
       --surface-3: rgba(38, 44, 62, 0.92);
       --border: var(--color-border-primary, rgba(255, 255, 255, 0.08));
       --border-strong: var(--color-border-secondary, rgba(255, 255, 255, 0.16));
       --text: var(--color-text-primary, #e9ebf2);
       --text-strong: var(--color-text-primary, #f8fafc);
       --text-2: var(--color-text-secondary, #a8b0c3);
       --text-3: var(--color-text-tertiary, #7d8598);
       --accent: #5eead4;
       --accent-ink: #042f2b;
       --ok: var(--color-text-success, #34d399);
       --warn: var(--color-text-warning, #fbbf24);
       --err: var(--color-text-danger, #fb7185);
       --busy: var(--color-text-info, #60a5fa);
     }
     ```
2. **Responsive Breakpoints**:
   - **Narrow `aux_pane` / `inline` (`< 680px`)**: Single-column vertical stack:
     - Compact header (course selector dropdown + import modal button + settings gear + live status pill).
     - `role="tablist"` horizontal 5-tab bar: `字幕 (cues)` · `笔记 (notes)` · `闪卡 (cards)` · `术语 (glossary)` · `直播 (live)`.
     - Active `role="tabpanel"` scrollable body (with cue pagination "加载更多 / 上一页·下一页" and chapter jump chips).
     - Sticky bottom selection/prompt action bar (when `caps.message` or `caps.updateModelContext` is enabled and cues are selected).
   - **Wide `global` (`>= 680px`)**: Two-column layout:
     - Left rail (`260px`–`300px`): Course Library list (search filter, source badges, cue/note/due-card counts, "+ 导入课程" trigger).
     - Right stage (`1fr`): Active course header + `tablist` (`cues | notes | cards | glossary | live`) + workspace content.
3. **Accessibility Checklist**:
   - All buttons/tabs/inputs have `min-height: 32px` hit targets and `:focus-visible { outline: 2px solid color-mix(in oklab, var(--accent) 55%, transparent); outline-offset: 2px; }`.
   - Tab navigation implements full ARIA `role="tablist"` / `role="tab"` (`aria-selected`, `aria-controls`) / `role="tabpanel"` (`aria-labelledby`) with `ArrowLeft`/`ArrowRight`/`Home`/`End` keyboard support.
   - `prefers-reduced-motion: reduce` disables transitions/animations (`transition-duration: 0.01ms !important`).
   - Timestamps & numeric counters use `font-variant-numeric: tabular-nums`.
   - Status changes & toasts render inside an `aria-live="polite"` region with icon + color + text (never color alone).

---

## 5. TDD Acceptance Matrix (Red -> Green)

All suites use `node:test` + `node:assert/strict` (or `esbuild`/Node verification in `agy-frontend`), run offline with zero real API calls, and never bind port `8787`/`18765` in tests (ephemeral port `0` only).

### 5.1 `engine-hardening` (`tests/engine-hardening.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| EH-01 | `GET /api/live/events` returns `404` or wildcard CORS | Returns `200` JSON `{ ok: true, seq, sessions, events }` with `Cache-Control: no-store`; disallowed `Origin` -> `403 forbidden_origin`; allowed `Origin` reflected + `Vary: Origin`. |
| EH-02 | Emitted WS session events (`status`, `segment`, `translation` final, `visual-context`) are not queryable over HTTP | After WS session emits events, `GET /api/live/events?since=0` returns monotonic `seq` events; `?since=<k>` returns strictly `seq > k`. |
| EH-03 | Ring buffer unbounded or leaks `dub` PCM / secrets | Emitting >200 events caps buffer at `200`; `dub` PCM payloads and API keys never appear in `/api/live/events`. |
| EH-04 | IPv6 SSRF & WS/ASR bounds | `parse.mjs` blocks `fc00::/7`, `fe80::/10`, `::`, and hex/dotted `::ffff:*` mapped to blocked IPv4; `stream-cloud.mjs` bounds PCM buffer; `ws.mjs` catches `_parseFrame()` errors and enforces `maxPayload` across fragments. |
| EH-05 | Full existing engine regression | `npm run check` (`node scripts/lint.mjs && node --test tests/*.test.mjs`) passes 100% in any timezone. |

### 5.2 `agy-backend` (`tests/agy-backend.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| AB-01 | Zero-dep & syntax compliance | Root `package.json` has no `dependencies`/`devDependencies`; `plugins/agy/backend/*.mjs` contain zero external package imports and pass `node --check`. |
| AB-02 | MCP handshake & resource contract | `initialize` -> `tools/list` -> `resources/list` -> `resources/read("ui://livedub/study.html")` returns `mimeType: "text/html;profile=mcp-app"`, `_meta.ui.prefersBorder === false`, non-empty HTML `< 10 MiB`. |
| AB-03 | Visibility separation | Model-facing tool manifest exposes exactly the 6 model+app tools (`open_study_pane`, `import_course`, `get_lecture_context`, `manage_study_notes`, `manage_glossary`, `get_live_status`) and marks all 7 `app_*` tools `visibility: ["app"]`. |
| AB-04 | `open_study_pane` `{}` default & `_meta` | Calling `open_study_pane({})` with empty `${PLUGIN_DATA}` succeeds (`view: "library"`, `activeCourseId: null`); `_meta["com.google.antigravity/ui"].entrypoints` has `aux_pane` and `global`. |
| AB-05 | `import_course` multi-format & SSRF guard | Imports local `.srt` (>250 cues uncapped), `.vtt`, livedub `.jsonl` (via `session-parse.mjs`), raw `text`, and mocked HTTP URL (via `parse.mjs`), auto-segments chapters (`gap > 2500ms` / 5-min cap), and rejects `http://169.254.169.254/` or `file://` URL with `BLOCKED_URL`/`INVALID_INPUT`. |
| AB-06 | 64 KiB compact cap on model tools | `get_lecture_context` and `manage_study_notes` with oversized data truncate cleanly so serialized `CallToolResult` is `<= 65,536` bytes and `truncated: true` / warning is set. |
| AB-07 | Atomic notes, glossary & concurrent writes | Parallel `app_save_note` calls on the same `courseId` preserve all writes without JSON corruption; `manage_glossary` deduplicates case-insensitively across `global` and `byCourse`. |
| AB-08 | Markdown & Obsidian export contracts | `manage_study_notes({ action: "export_markdown" })` writes `${PLUGIN_DATA}/exports/*.md` and returns valid `file://` URI; `export_obsidian` returns `OBSIDIAN_NOT_CONFIGURED` when disabled and writes `<dir>/<title>-<date>.md` + `livedub-notes-index.md` when enabled. |
| AB-09 | Leitner flashcards & settings validation | `app_manage_flashcards` transitions `box` & `nextReviewAt` accurately for `again`/`good`/`easy`; `app_save_settings` rejects non-loopback `engineUrl` (`http://evil.com`) with `INVALID_INPUT`. |
| AB-10 | `engine-bridge` online & offline resilience | `get_live_status` & `app_poll_live` return `engineOnline: false` / `online: false` without error when engine is down, and stream `seq`-ordered events when a test HTTP engine is running. |

### 5.3 `agy-frontend` (`tests/agy-frontend.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| AF-01 | Single-file bundle invariants | `plugins/agy/ui/study.html` builds cleanly via `plugins/agy/frontend`, is `< 10 MiB`, contains zero external `<script src>` / `<link href>` / `http(s)://` script/style fetches, and zero `localStorage`/`indexedDB`/`document.cookie` usage. |
| AF-02 | Handler registration before `app.connect()` | Source/bundle unit test with mocked MCP host confirms `ontoolinput`, `ontoolresult`, `ontoolcancelled`, and `onhostcontextchanged` are bound before `connect()` is awaited. |
| AF-03 | Capability gating (`global` vs `aux_pane`) | When `getHostCapabilities()` omits `message` & `updateModelContext`, prompt & context-attach buttons are hidden/disabled; when present, they are interactive. |
| AF-04 | Bidirectional SDK actions | Selecting cues invokes `updateModelContext` only on user click; clicking 「费曼精讲这段」「生成代码练习」「出 3 道检测题」 invokes `sendMessage` with expected prompt; `toggle-aux-pane` catches `-32601` and `{ isError: true }` gracefully with toast fallback. |
| AF-05 | Theme & Accessibility | `onhostcontextchanged` triggers `applyDocumentTheme` & `applyHostStyleVariables`; DOM renders `role="tablist"`, `role="tab"`, `role="tabpanel"`, `aria-live="polite"`, `:focus-visible`, and `prefers-reduced-motion` rules. |

### 5.4 `E2E verification` (`tests/agy-e2e.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| E2E-01 | Isolated staging dry-run & install | Running `node scripts/install-agy-plugin.mjs --dest <tempDir>` produces a complete self-contained `${PLUGIN_ROOT}` with `plugin.json`, `mcp_config.json`, `assets/logo.svg`, `backend/`, `lib/`, `ui/study.html`. |
| E2E-02 | Real Stdio process lifecycle outside repo | Spawning `node <tempPluginRoot>/backend/server.mjs --data-dir <tempDataDir>` with `cwd: <tempDir>` (no access to repo path) completes MCP `initialize` -> `import_course` -> `open_study_pane` -> `app_get_bootstrap` -> `app_list_cues` -> `app_save_note` -> `manage_study_notes(export_markdown)` -> `app_manage_flashcards(upsert/review)`. |
| E2E-03 | Persistence across process restarts | Killing and respawning the staged Stdio MCP server with the same `<tempDataDir>` preserves imported courses, notes, glossary, flashcards, and settings. |
| E2E-04 | Live observer integration | Connecting the staged Stdio MCP server (via `app_save_settings` pointing to ephemeral test `engine/server.mjs` port) returns live `/api/live/events` via `get_live_status` and `app_poll_live`. |

---

## 6. v1.1 MCP & Multi-Skill Addendum

This addendum extends the frozen Phase 1 specification (§1–§5) with model-accessible flashcard management, dynamic MCP resources & URI templates, MCP prompts, frontend `resource_link` context hints, and the multi-skill suite + unified build/install pipeline. All §1–§5 invariants (zero root runtime dependencies, pure Node `>=22` ESM backend, `<= 64 KiB` model-visible `CallToolResult` cap, atomic `${PLUGIN_DATA}` persistence, and `visibility` separation) remain unchanged.

### 6.1 Model+App Tool #7: `manage_flashcards`

Exposes spaced-repetition flashcard CRUD, Leitner review, and cross-course due aggregation to both the model and the app. App-only `app_manage_flashcards` remains intact for UI compatibility.

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Size Budget**: Subject to `mcp-stdio.mjs` `<= 64 KiB` (`65,536` bytes) `CallToolResult` cap (including `'cards'` in `arrayKeys` and `'front'`/`'back'` string shrinking).
- **Input Schema**:
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["action"],
    "properties": {
      "action": { "type": "string", "enum": ["list", "due", "upsert", "review", "delete"] },
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "card": {
        "type": "object",
        "additionalProperties": false,
        "properties": {
          "id": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
          "front": { "type": "string", "minLength": 1, "maxLength": 2000 },
          "back": { "type": "string", "minLength": 1, "maxLength": 8000 },
          "cueId": { "type": "string", "maxLength": 80 },
          "tMs": { "type": "integer", "minimum": 0 }
        }
      },
      "cardId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "rating": { "type": "string", "enum": ["again", "good", "easy"] },
      "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 30 }
    }
  }
  ```
- **Action Semantics**:
  - `due`:
    - Validates `limit` (`1..100`, default `30`). A card is due when `nextReviewAt` is missing, unparseable, or `Date.parse(nextReviewAt) <= now`.
    - When `courseId` is omitted: aggregates due cards across **all** persisted courses, enriches each card with `courseId` and `courseTitle`, sorts ascending by `nextReviewAt`, and slices to `limit`. Returns `{ ok: true, action: "due", courseId: null, totalDue, cards }`.
    - When `courseId` is provided: validates `courseId` (`COURSE_NOT_FOUND` if missing), returns due cards for that course enriched with `courseId` and `courseTitle`, sorted ascending by `nextReviewAt` and capped by `limit`. Returns `{ ok: true, action: "due", courseId, totalDue, cards }`.
  - `list` / `upsert` / `review` / `delete`:
    - Require `courseId` (`INVALID_INPUT` via `ToolError` if omitted; `COURSE_NOT_FOUND` if missing).
    - Delegate to `store.manageFlashcards(...)` reusing `flashcards.mjs` Leitner box `1..5` logic (`again` -> box 1 / 10m; `good` -> `min(5, box+1)`; `easy` -> `min(5, box+2)`).
    - `list` respects `limit` (`1..100`, default `30`) and returns `{ ok: true, action: "list", courseId, total, dueCount, cards }`.
    - Invalid `card`, `cardId`, or `rating` throws `ToolError` (`INVALID_INPUT` / `CARD_NOT_FOUND`).

### 6.2 Dynamic MCP Resources & URI Templates (`plugins/agy/backend/resources.mjs`)

- **Capabilities**: `resources: { subscribe: false, listChanged: false }`.
- **`resources/templates/list`** returns `{ resourceTemplates: [...] }`:
  1. `{ "uriTemplate": "livedub://course/{courseId}/summary", "name": "Course Summary (Markdown)", "mimeType": "text/markdown" }`
  2. `{ "uriTemplate": "livedub://course/{courseId}/notes", "name": "Course Notes (Markdown)", "mimeType": "text/markdown" }`
- **`resources/list`** returns `{ resources: [...] }` containing:
  1. Static UI resource `ui://livedub/study.html` (`mimeType: "text/html;profile=mcp-app"`, `_meta: { ui: { prefersBorder: false } }`).
  2. Dynamic `livedub://course/<id>/summary` and `livedub://course/<id>/notes` (`mimeType: "text/markdown"`) for persisted courses, capped at the **50** most recently updated courses.
- **`resources/read`**:
  - `ui://livedub/study.html`: returns pre-built single-file HTML (`text/html;profile=mcp-app`, `_meta: { ui: { prefersBorder: false } }`).
  - `livedub://course/<id>/summary`: dynamically renders Markdown containing course metadata, study stats (cues, chapters, notes, flashcards total/due, course glossary count), and chapter timeline.
  - `livedub://course/<id>/notes`: dynamically renders full course Markdown using `buildCourseNotesMarkdown` from `notes-export.mjs`.
  - Missing/invalid `courseId` or unknown URI returns a JSON-RPC `-32602` (`Invalid params`) error.

### 6.3 MCP Prompts Capability (`plugins/agy/backend/prompts.mjs`)

- **Capabilities**: `initialize` advertises `capabilities.prompts: { listChanged: false }`.
- **`prompts/list`** returns `{ prompts: [...] }` with 4 prompts:
  1. `feynman_explain` — `arguments: [{ name: "courseId", required: true }, { name: "tMs", required: false }]`
  2. `code_along_exercise` — `arguments: [{ name: "courseId", required: true }, { name: "tMs", required: false }, { name: "language", required: false }]`
  3. `recall_quiz_3q` — `arguments: [{ name: "courseId", required: true }, { name: "tMs", required: false }]`
  4. `chapter_synthesis` — `arguments: [{ name: "courseId", required: true }, { name: "chapterId", required: false }]`
- **`prompts/get`**:
  - Validates prompt `name` (unknown prompt -> JSON-RPC `-32602`).
  - Validates `arguments.courseId` is present and resolves to an existing course in `store` (missing/invalid/missing course -> JSON-RPC `-32602`).
  - Validates optional `tMs` (non-negative integer if provided -> else `-32602`) and optional `chapterId` (must match a chapter in the course if provided -> else `-32602`).
  - Loads real lecture context, cues, chapter metadata, notes, and glossary hits from `store`, and returns `{ description, messages: [{ role: "user", content: { type: "text", text } }] }`.

### 6.4 Multi-Skill Suite, `resource_link`, & Unified Build/Install Pipeline

- **Skills (`plugins/agy/skills/<name>/SKILL.md`)**: 4 domain skills (`livedub-study`, `livedub-code-along`, `livedub-recall-review`, `livedub-live-companion`), referencing only model-visible tools (`open_study_pane`, `import_course`, `get_lecture_context`, `manage_study_notes`, `manage_glossary`, `manage_flashcards`, `get_live_status`) and `livedub://` resources (never `app_*` hidden tools).
- **Frontend `resource_link`**: When cues are selected in `study.html`, `app.updateModelContext()` emits both `{ type: "text", text }` and `{ type: "resource_link", uri: "livedub://course/<courseId>/summary", name: "<course.title> Summary", mimeType: "text/markdown" }`.
- **Build & Stage (`scripts/build-agy-plugin.mjs` & `scripts/install-agy-plugin.mjs`)**: Zero-dependency Node ESM build orchestrator supporting `--dest`, `--skip-frontend`, `--skip-tests`, `--check`, `--clean`, and `--help`.

### 6.5 v1.1 Backend Acceptance Matrix (`tests/agy-backend.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| AB-03 (v1.1) | Tool manifest has 6 model+app tools (13 total) | `tools/list` exposes exact 7 model+app tools (`open_study_pane`, `import_course`, `get_lecture_context`, `manage_study_notes`, `manage_glossary`, `manage_flashcards`, `get_live_status`) and 7 app-only tools (14 total). |
| AB-11 | `manage_flashcards` missing / cross-course `due` & 64 KiB cap | `manage_flashcards` supports `upsert`, `list`, `review` (Leitner box 1..5), `delete`, cross-course `due` aggregation sorted by `nextReviewAt` asc with `courseId`+`courseTitle`, course-scoped `due` (`COURSE_NOT_FOUND` if missing), and enforces `<= 65,536` bytes `CallToolResult`. |
| AB-12 | `resources/templates/list` and dynamic `livedub://` resources missing | `resources/templates/list` returns both URI templates; `resources/list` returns `ui://livedub/study.html` plus dynamic `summary` & `notes` for persisted courses; `resources/read` renders Markdown and returns `-32602` on missing course or invalid URI. |
| AB-13 | `capabilities.prompts`, `prompts/list`, `prompts/get` missing | `initialize` advertises `capabilities.prompts: { listChanged: false }`; `prompts/list` returns 4 prompts; `prompts/get` injects real course cues/chapter context for all 4 prompts and returns `-32602` for unknown prompt or missing course. |

---

## 7. v1.2 Deep Iteration Addendum

This addendum extends §1–§6 with live-to-course capture (`import_course` `format: "live"`), cross-library full-text search (`search_study_library`), app-side course & mastery management (`app_manage_course` + course `progress`), and a flashcards dynamic resource template (`livedub://course/{courseId}/flashcards`). All §1–§6 invariants (zero root runtime dependencies, zero external npm imports in `plugins/agy/backend/*.mjs`, `<= 64 KiB` model-visible `CallToolResult` cap, atomic `${PLUGIN_DATA}` persistence, and `visibility` separation) remain unchanged.

### 7.1 Live-to-Course Capture (`import_course` `format: "live"`)

Extends `import_course` (`plugins/agy/backend/importer.mjs` & `server.mjs`):

- **Schema Additions**:
  - `format`: `["auto", "url", "srt", "vtt", "jsonl", "text", "live"]` (default `"auto"`).
  - `lastSec`: optional `number` (`minimum: 1`, `maximum: 3600`) filtering recent live events from the running engine.
- **Trigger**: `format === "live"`, OR `source === "live"` with `format === "auto"`.
- **Behavior**:
  1. Probes `settings.engineUrl` via `probeLiveStatus(settings.engineUrl, { lastSec: args.lastSec ?? 3600, fetchImpl: options.fetch })`.
  2. If `!status.engineOnline`: throws `ToolError('ENGINE_OFFLINE', 'LiveDub 实时引擎未运行，无法保存直播字幕。', '先启动 LiveDub 引擎（npm start）并确认连接正常。')`.
  3. Pairs `segment` events (`id`, `t0Ms`, `t1Ms`, `text`) with matching final `translation` events (`id`, `text`, `final === true`) and attaches the nearest `visual-context` / `visual_context` OCR text (if present); sorts cues ascending by `t0Ms`.
  4. If 0 cues are parsed: throws `ToolError('PARSE_FAILED', '当前实时会话尚无已识别的字幕片段可保存。')`.
  5. Auto-segments chapters (`segmentChapters`), defaults omitted `title` to `"LiveDub 实时课程 <YYYY-MM-DD HH:mm>"`, includes a timestamp in the `courseId` seed when `source === "live"`, persists the course with `sourceType: "live"`, and returns the standard `import_course` summary (`ok: true`, `courseId`, `title`, `sourceType: "live"`, `cueCount`, `chapterCount`, `durationMs`, `warnings`).

### 7.2 Model+App Tool #8: `search_study_library`

- **`_meta`**: `{ "ui": { "visibility": ["model", "app"] } }`
- **Size Budget**: Subject to `mcp-stdio.mjs` `<= 64 KiB` (`65,536` bytes) `CallToolResult` cap (`'results'` added to `arrayKeys` in `enforceCallToolResultCap`).
- **Input Schema** (`additionalProperties: false`, `required: ["query"]`):
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["query"],
    "properties": {
      "query": { "type": "string", "minLength": 1, "maxLength": 200 },
      "scope": { "type": "string", "enum": ["all", "cues", "notes", "glossary", "cards"], "default": "all" },
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "limit": { "type": "integer", "minimum": 1, "maximum": 50, "default": 20 }
    }
  }
  ```
- **Behavior & Output**:
  - If `courseId` is provided, validates existence (`COURSE_NOT_FOUND` if missing) and restricts search to that course; otherwise searches all persisted courses (plus `glossary.global`).
  - Case-insensitive substring search across:
    - `cues`: `src`, `dst`, `ocr`
    - `notes`: `title`, `body`, `tags`, `quotes[].src` / `quotes[].dst`
    - `cards`: `front`, `back`
    - `glossary`: `src`, `dst`, `note`
  - Returns `{ ok: true, query, scope, totalHits, results: [{ type: "cue"|"note"|"card"|"glossary", courseId, courseTitle, id?, tMs?, title?, snippet, matchField }], truncated: false }`.

### 7.3 App-Only Tool #8: `app_manage_course` & Course Mastery Progress

- **`_meta`**: `{ "ui": { "visibility": ["app"] } }`
- **Input Schema** (`additionalProperties: false`, `required: ["action", "courseId"]`):
  ```json
  {
    "type": "object",
    "additionalProperties": false,
    "required": ["action", "courseId"],
    "properties": {
      "action": { "type": "string", "enum": ["rename", "delete", "update_chapter", "set_progress"] },
      "courseId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "title": { "type": "string", "minLength": 1, "maxLength": 200 },
      "chapterId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "summary": { "type": "string", "maxLength": 2000 },
      "completedChapterIds": {
        "type": "array",
        "maxItems": 500,
        "items": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" }
      },
      "lastCueId": { "type": "string", "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$" },
      "lastMs": { "type": "integer", "minimum": 0 }
    }
  }
  ```
- **Action Semantics**:
  - `rename`: validates non-empty trimmed `title` (`1..200`), updates `course.title` and `updatedAt` in `courses/<courseId>.json`; returns `{ ok: true, action: "rename", courseId, title }`.
  - `delete`: atomically deletes `courses/<courseId>.json`, `notes/<courseId>.json`, `flashcards/<courseId>.json`, and removes `glossary.byCourse[courseId]`; returns `{ ok: true, action: "delete", deleted: true, courseId }`.
  - `update_chapter`: requires `chapterId` (`INVALID_INPUT` if missing from `course.chapters`), updates chapter `title` (`1..200`) and/or `summary` (`<= 2000`); returns `{ ok: true, action: "update_chapter", courseId, chapter }`.
  - `set_progress`: updates `course.progress = { lastMs, lastCueId?, completedChapterIds, updatedAt }` where `completedChapterIds` is deduplicated and filtered to valid chapter IDs from `course.chapters`; persisted in `courses/<courseId>.json`; returns `{ ok: true, action: "set_progress", courseId, progress }`.
- **Summary & Bootstrap Exposure**:
  - `listCoursesSummary()` and `app_get_bootstrap`'s `activeCourse` both include `progress` and `completedChapterCount`.

### 7.4 Dynamic Resource Template #3: `livedub://course/{courseId}/flashcards`

- **`resources/templates/list`** adds:
  - `{ "uriTemplate": "livedub://course/{courseId}/flashcards", "name": "Course Flashcards (Markdown)", "mimeType": "text/markdown" }`
- **`resources/list`** emits `livedub://course/<id>/flashcards` (`mimeType: "text/markdown"`) alongside `summary` and `notes` for up to 50 recent courses.
- **`resources/read`** renders the Leitner flashcard deck (box summary + front/back cards) as `text/markdown`, returning `-32602` when `courseId` is invalid or missing.

### 7.5 v1.2 Backend Acceptance Matrix (`tests/agy-backend.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| AB-03 (v1.2) | Tool manifest has 14 tools (7+7) | `tools/list` exposes exact 8 model+app tools (`+ search_study_library`) and 8 app-only tools (`+ app_manage_course`), 16 total. |
| AB-12 (v1.2) | `resources/templates/list` has 2 templates | `resources/templates/list` returns 3 templates (`summary`, `notes`, `flashcards`). |
| AB-14 | `import_course` `format: "live"` missing | Live import pairs `segment` + final `translation` + nearest `visual-context`/`visual_context` OCR into `sourceType: "live"` course; offline engine -> `ENGINE_OFFLINE`, 0 segments -> `PARSE_FAILED`. |
| AB-15 | `search_study_library` missing | Searches across courses & scopes (`all`, `cues`, `notes`, `glossary`, `cards`), validates `COURSE_NOT_FOUND`, and enforces `<= 65,536` bytes `CallToolResult` cap. |
| AB-16 | `app_manage_course` missing | Supports `rename`, `update_chapter`, `set_progress` (persisted across reload and reflected in `listCoursesSummary`/`app_get_bootstrap`), and cascading `delete`. |
| AB-17 | `livedub://course/<id>/flashcards` resource missing | `resources/list` & `resources/read` serve Leitner flashcard deck Markdown and return `-32602` on missing course. |

---

## 8. v1.3 Optimization Addendum

This addendum extends §1–§7 with Anki-compatible UTF-8 TSV flashcard export across both model-visible and app-only flashcard tools, keeping all §1–§7 invariants intact (zero root runtime dependencies, zero external npm imports in `plugins/agy/backend/*.mjs`, `<= 64 KiB` model-visible `CallToolResult` cap, atomic `${PLUGIN_DATA}` persistence, and `visibility` separation).

### 8.1 Anki TSV Flashcard Export (`export_anki_tsv`)

Adds `action: "export_anki_tsv"` to BOTH **`manage_flashcards`** (`_meta.ui.visibility: ["model", "app"]`, `<= 64 KiB` `CallToolResult` cap) and **`app_manage_flashcards`** (`_meta.ui.visibility: ["app"]`):

- **Schema Additions**:
  - `manage_flashcards.inputSchema.properties.action.enum`: `["list", "due", "upsert", "review", "delete", "export_anki_tsv"]`
  - `app_manage_flashcards.inputSchema.properties.action.enum`: `["list", "upsert", "review", "delete", "export_anki_tsv"]`
- **Validation**:
  - Requires `courseId` (`INVALID_INPUT` if omitted or fails `SAFE_ID_RE`; `COURSE_NOT_FOUND` if `courses/<courseId>.json` does not exist).
- **Anki UTF-8 TSV Format (`buildAnkiFlashcardsTsv(course, cards)`)**:
  - **Header directives** (exact 3 lines):
    ```text
    #separator:tab
    #html:false
    #columns:Front	Back	Tags
    ```
  - **Data rows** (one line per card, sorted by `nextReviewAt` ascending; 0 data rows when the deck is empty):
    ```text
    <escapedFront>\t<escapedBack>\t<tags>
    ```
  - **Cell escaping (`#html:false` clean plain text)**:
    - Collapse `\r?\n` (and standalone `\r`) into ` ; ` and `\t` into a single space, then `.trim()`, ensuring every data row splits on `\t` into exact 3 columns with zero embedded tabs or newlines.
  - **Tags**:
    - Space-separated safe tag tokens: `livedub <courseSlug> box-<box>`, where `<courseSlug>` is sanitized to `[A-Za-z0-9._-]+` (derived from `course.id` / `course.title`, fallback `course`) and `<box>` is the card's Leitner box `1..5` (default `1`).
- **Atomic Persistence & Output (`exportAnkiTsv(store, courseId, date?)`)**:
  - Atomically writes UTF-8 TSV to `${PLUGIN_DATA}/exports/<safeTitle>-flashcards-<YYYY-MM-DD>.tsv` via `store.exportPath(...)` + `store.withFileLock(...)` + `store.atomicWriteText(...)` (or `store.writeExportFile` when supplied by a store adapter).
  - Returns:
    ```json
    {
      "ok": true,
      "action": "export_anki_tsv",
      "courseId": "cs229-lec01",
      "cardCount": 12,
      "path": "/path/to/exports/CS229 Lecture 1-flashcards-2026-12-07.tsv",
      "uri": "file:///path/to/exports/CS229%20Lecture%201-flashcards-2026-12-07.tsv",
      "bytes": 1420,
      "preview": "#separator:tab\n#html:false\n#columns:Front\tBack\tTags\n..."
    }
    ```
  - `preview` is capped `<= 16 KiB` (`16,384` bytes UTF-8) so `manage_flashcards` remains compact within the `<= 64 KiB` (`65,536` bytes) `CallToolResult` cap.

### 8.2 v1.3 Backend Acceptance Matrix (`tests/agy-backend.test.mjs`)

| ID | Red Test Case (Fail Before) | Green Verification Criteria |
|---|---|---|
| AB-18 | `export_anki_tsv` action missing on `manage_flashcards` / `app_manage_flashcards` | Both `manage_flashcards` and `app_manage_flashcards` export Anki UTF-8 TSV (`#separator:tab`, `#html:false`, `#columns:Front\tBack\tTags`), escape tabs/newlines so every row has exact 3 columns, persist `.tsv` atomically on disk with `file://` URI, cap `preview <= 16 KiB` and `CallToolResult <= 64 KiB`, handle empty decks (`cardCount: 0`), and return `COURSE_NOT_FOUND` when missing. |
