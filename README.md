<div align="center">

<img src="docs/assets/banner.svg" alt="livedub banner" width="100%">

# livedub

**Antigravity (`agy`) MCP Learning Plugin & Local-First Bilingual Course Workspace**

18 MCP tools · 4 `livedub://` resources · 5 prompts · 4 skills · verified causal graph · Leitner flashcards · optional live-dub engine

[**简体中文**](README.zh-CN.md) · **English**

<a href="plugins/agy/plugin.json"><img src="https://img.shields.io/badge/MCP_App-Antigravity-22B896?style=flat-square" alt="Antigravity MCP App"></a>
<a href="plugins/agy/backend/server.mjs"><img src="https://img.shields.io/badge/MCP_Tools-18-0EA5E9?style=flat-square" alt="18 MCP tools"></a>
<a href="package.json"><img src="https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22+"></a>
<a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-0EA5E9?style=flat-square" alt="Zero runtime dependencies"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square" alt="License: MIT"></a>
<a href=".github/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat-square&logo=githubactions&logoColor=white" alt="CI workflow"></a>

</div>

> [!NOTE]
> **Current state.** `livedub` is packaged as a zero-dependency **Antigravity (`agy`) Stdio MCP tool + MCP App UI**
> (`plugins/agy/`) alongside an optional local simultaneous-interpretation engine (`engine/`, Chrome MV3 extension,
> Studio workbench, and macOS overlay). Full SDD specification:
> [`docs/specs/agy-learning-plugin.md`](docs/specs/agy-learning-plugin.md).

## ✨ What the MCP Tool Does

- **Zero-dependency Stdio MCP Backend (`plugins/agy/backend/`).** Exposes **18 tools** (`9` model+app + `9` app-only),
  **4 dynamic `livedub://` resource templates**, and **5 lecture-grounded MCP prompts** over standard JSON-RPC stdio,
  enforcing a deterministic `<= 64 KiB` serialized cap on all model-visible tool responses and persisting state
  atomically in `${PLUGIN_DATA}` (zero `localStorage`).
- **Evidence-Grounded Course Internal Causal Graph (`causal.mjs`).** Extracts 6 structured causal relation types
  (`motivates`, `derives`, `explains`, `contrasts`, `prerequisite`, `visual_prompts_speech`) via a 3-pass offline rule
  scanner (explicit connectives, cross-chapter terminology progression, and slide OCR) plus Agent synthesis.
  Backend strict validation verifies real `cueId`s, exact quote substrings, and timeline ordering before storing or
  exporting Mermaid diagrams.
- **Leitner Spaced Repetition & Anki TSV Export.** Review due cards in the UI or via chat (`again` / `good` / `easy`),
  convert any verified causal edge into a mechanism-focused flashcard in one click (`🃏 转深度闪卡`), and export
  clean UTF-8 `.tsv` decks (`#separator:tab`, `#html:false`) ready for Anki import.
- **Isolated Single-File MCP App UI (`ui://livedub/study.html`).** Built with `@modelcontextprotocol/ext-apps` +
  `zod` `^4.6.7` (`0` npm vulnerabilities) + `esbuild` (`~352 KiB`), running with zero `connectDomains` across both
  Antigravity `aux_pane` sidebars and `global` course-library views—complete with Global Library Search
  (`⌘/Ctrl+Shift+F`), chapter mastery tracking, `resource_link` context attachment, and `toggle-aux-pane` file opening.
- **Four Progressive-Disclosure Skills (`plugins/agy/skills/`).** `livedub-study`, `livedub-code-along`,
  `livedub-recall-review`, and `livedub-live-companion` (including live-session capture via `import_course format:"live"`).

## 🖼️ MCP App Screenshots

All screenshots below are captured directly from the built `plugins/agy/ui/study.html` bundle driven by the real
`plugins/agy/backend/server.mjs` MCP process (`node scripts/capture-agy-screenshots.mjs`):

| Global Workspace (`1280×800`, dark) · Bilingual Cues & Context Dock | Course Internal Causal Graph (`因果链` · Verified Quotes & Cross-Chapter) |
|---|---|
| ![agy cues dark](docs/assets/agy-study-cues-dark.png) | ![agy causal graph dark](docs/assets/agy-causal-graph-dark.png) |

| Causal Mechanism Flashcards · Flipped Review & Anki TSV Export | Global Library Search (`⌘/Ctrl+Shift+F` across Cues/Notes/Causal/Cards) |
|---|---|
| ![agy flashcards dark](docs/assets/agy-flashcards-dark.png) | ![agy search modal dark](docs/assets/agy-search-modal-dark.png) |

| Narrow Antigravity `aux_pane` Sidebar (`480×860`, light) |
|---|
| ![agy aux pane light](docs/assets/agy-aux-pane-light.png) |

## 🧠 MCP & Companion Architecture

```mermaid
flowchart LR
    subgraph agy["Antigravity Host"]
        AGENT["Chat Agent & 4 Skills\nlivedub-*"]
        VIEW["MCP App Webview\naux_pane / global"]
    end

    subgraph mcp["LiveDub Stdio MCP Server (Zero Deps)"]
        TOOLS["18 Tools\n9 Model+App · 9 App-Only"]
        RES["4 Resources & 5 Prompts\nlivedub://course/{id}/*"]
        CAUSAL["causal.mjs\nOffline scan + quote verify"]
        STORE["PluginStore (${PLUGIN_DATA})\ncourses · notes · causal · flashcards · exports"]
    end

    subgraph live["Optional Local Live Engine (127.0.0.1:8787)"]
        CAP["Chrome MV3 / Studio / macOS\n16 kHz PCM WebSocket"]
        PIPE["Whisper ASR · Streaming MT · TTS\nGET /api/live/events"]
    end

    AGENT <-->|"JSON-RPC stdio (<=64 KiB)"| TOOLS
    AGENT <--> RES
    VIEW <-->|"ext-apps postMessage\napp.callServerTool()"| TOOLS
    VIEW -->|"app.updateModelContext()\ncues + resource_link"| AGENT
    TOOLS --> CAUSAL --> STORE
    CAP --> PIPE
    TOOLS -. "import_course(live) / app_poll_live" .-> PIPE
```

## 🚀 Install & Configure in Antigravity

**Requirements:** Node.js **≥ 22** (zero `npm install` needed to stage or run the MCP server).

```sh
git clone https://github.com/LeoLin990405/livedub.git
cd livedub

# 1. Stage self-contained plugin into ~/.gemini/config/plugins/livedub/ and verify
node scripts/install-agy-plugin.mjs --clean --check

# (Optional) Rebuild plugins/agy/ui/study.html + run lint & AGY tests + clean-install
node scripts/build-agy-plugin.mjs --clean --check
```

For custom MCP clients (already included via [`plugins/agy/mcp_config.json`](plugins/agy/mcp_config.json)):

```json
{
  "mcpServers": {
    "livedub": {
      "command": "node",
      "args": ["./backend/server.mjs", "--data-dir", "${PLUGIN_DATA}"]
    }
  }
}
```

## 🧰 MCP Tools, Resources, Prompts & Skills

### Model + App Tools (9, `<= 64 KiB` capped)

| Tool | Purpose | Key Actions / Arguments |
|---|---|---|
| `open_study_pane` | Open/focus `aux_pane` or `global` library view (`ui://livedub/study.html`) | `courseId?`, `tMs?`, `tab?: cues\|notes\|causal\|cards\|glossary\|live` |
| `import_course` | Import lecture from URL, local SRT/VTT/JSONL/text, inline content, or live session | `source`, `format?: auto\|url\|srt\|vtt\|jsonl\|text\|live`, `lastSec?` |
| `get_lecture_context` | Fetch timestamp window (`src`/`dst`/`ocr`), chapter info, notes, and glossary hits | `courseId`, `tMs?`, `windowSec?`, `cueId?` |
| `manage_causal_graph` | Scan candidates, verify & upsert causal edges, export Mermaid, convert to flashcards | `action: list\|candidates\|upsert\|delete\|to_flashcard\|export_mermaid`, `strict?` |
| `manage_study_notes` | List, search, create, update, delete notes, export Markdown, or sync Obsidian vault | `action: list\|search\|create\|update\|delete\|export_markdown\|export_obsidian` |
| `manage_flashcards` | Manage Leitner cards, review (`again`/`good`/`easy`), aggregate due cards, export Anki TSV | `action: list\|due\|upsert\|review\|delete\|export_anki_tsv` |
| `manage_glossary` | Curate global and course-scoped bilingual terminology | `action: list\|upsert\|remove`, `courseId?`, `terms?` |
| `search_study_library` | Cross-course keyword search across cues, notes, causal links, cards, and glossary | `query`, `scope?: all\|cues\|notes\|causal\|cards\|glossary`, `limit?` |
| `get_live_status` | Probe local LiveDub HTTP engine health and recent real-time bilingual events | `lastSec?` |

### App-Only Tools (9, hidden from model context)

`app_get_bootstrap`, `app_list_cues`, `app_save_note`, `app_delete_note`, `app_save_settings`, `app_manage_flashcards`,
`app_poll_live`, `app_manage_course`, `app_manage_causal`.

### Dynamic Resources, Prompts & Skills

- **Resources (`4` templates):** `ui://livedub/study.html`, `livedub://course/{courseId}/summary`,
  `livedub://course/{courseId}/notes`, `livedub://course/{courseId}/flashcards`, and
  `livedub://course/{courseId}/causal` (Mermaid flowchart + timestamped bilingual evidence).
- **Prompts (`5`):** `feynman_explain`, `code_along_exercise`, `recall_quiz_3q`, `chapter_synthesis`,
  and `extract_causal_graph`.
- **Skills (`4`):** [`livedub-study`](plugins/agy/skills/livedub-study/SKILL.md),
  [`livedub-code-along`](plugins/agy/skills/livedub-code-along/SKILL.md),
  [`livedub-recall-review`](plugins/agy/skills/livedub-recall-review/SKILL.md), and
  [`livedub-live-companion`](plugins/agy/skills/livedub-live-companion/SKILL.md).

## 🎙️ Optional Live Simultaneous-Interpretation Companion

`livedub` also includes a full local live-dubbing engine (`127.0.0.1:8787`) that pairs seamlessly with the Antigravity
MCP plugin (`get_live_status` and `import_course format:"live"`):

- **Capture surfaces:** Chrome MV3 extension (`extension/`, `tabCapture` + Shadow DOM subtitles + audio ducking), local
  Studio workbench (`studio/`, `npm start` → `/studio/`), macOS floating overlay (`apps/macos/`,
  `bash scripts/build-macos.sh`, ScreenCaptureKit + `AVAudioUnitTimePitch` catch-up `rate`), and offline batch runner
  (`npm run batch`).
- **Providers & voice cloning:** Local `whisper-server` (`large-v3-turbo-q5` / `small`) or `stream-cloud` ASR,
  OpenAI-compatible failover `translate.chain` (`deepseek`, `minimax`, `mimo-plan`, `zai`, `ark-plan`), and `clone-first`
  TTS (`minimax`, Volcengine v3, `macos-say`) falling back cleanly to a preset voice when cloning is unavailable.
- **Additional companion guides:** [`docs/usage.md`](docs/usage.md) (full gallery & Obsidian setup),
  [`docs/CONTRACTS.md`](docs/CONTRACTS.md), [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md),
  [`docs/PROVIDERS.md`](docs/PROVIDERS.md), and [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md).

## 📁 Repository Layout

| Path | Contents |
|---|---|
| `plugins/agy/` | Antigravity MCP plugin: zero-dep stdio MCP server (`backend/`), isolated UI (`frontend/` → `ui/study.html`), 4 skills (`skills/`) |
| `scripts/` | `install-agy-plugin`, `build-agy-plugin`, `capture-agy-screenshots`, `lint`, `doctor`, `batch`, `note`, macOS/OCR build |
| `tests/` | `node:test` suites: `agy-*` backend/frontend/skills/E2E suites, engine hardening, studio, extension, macOS, vision |
| `engine/` | Local live engine: protocol, session pipeline, ASR, segmenter, translation, TTS, modular `notes/service.mjs` & `vision/http.mjs` |
| `studio/` | Local workbench (`index.html` / `app.mjs`, zero build step) with player, notes workspace, command palette & replay |
| `extension/` | Chrome MV3 extension (`tabCapture`, offscreen audio, bilingual overlay, popup, quick notes) |
| `apps/macos/` | Swift menu-bar app & floating overlay (ScreenCaptureKit, AVFoundation, AppKit) |
| `docs/` | `specs/agy-learning-plugin.md`, `usage.md`, `CONTRACTS.md`, `ARCHITECTURE.md`, `PROVIDERS.md`, `ROADMAP.md`, `assets/` |
| `config/`, `demo/` | Default/fast/cloud configs and synthetic lecture assets (`bilingual.srt`, `session.jsonl`, `original.mp4`) |

## 🛠️ Development & Verification

```sh
npm run lint                                  # syntax check across all JS/ESM files
npm test                                      # offline node:test suites (backend, UI node:vm, E2E, engine)
npm run check                                 # lint + full offline tests
node scripts/capture-agy-screenshots.mjs      # regenerate docs/assets/agy-*.png via Chrome headless + real MCP
```

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs syntax checks + all offline suites on Node 22 & 24,
secret/path leak scans, contract-doc checks, and `bash scripts/build-macos.sh --check`.

## 🧭 Security, Privacy & Limits

- **Local-first storage & `0` runtime npm deps.** All MCP plugin data lives in `${PLUGIN_DATA}`; HTTP companion endpoints
  enforce an `Origin` allowlist (`403` on disallowed origins), page parsing blocks IPv4/IPv6 SSRF ranges, and no API
  keys are stored or logged by `livedub`.
- **Optional live engine boundaries.** macOS ScreenCaptureKit cannot mute system audio (dub plays alongside original;
  ducking applies in browser/Studio); cloud ASR or VLM captions send audio/frames only when explicitly enabled.

## 📄 License & Attribution

[MITNC-1.0 (`LicenseRef-MITNC-1.0`)](LICENSE) © 2026 livedub contributors. Compatible provider keys can be read read-only from
`~/.sayless/config.json`; `sayless` is an independent project and not affiliated with livedub.
