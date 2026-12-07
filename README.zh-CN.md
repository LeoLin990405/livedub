<div align="center">

<img src="docs/assets/banner.svg" alt="livedub banner" width="100%">

# livedub

**适配 Antigravity（`agy`）的 MCP 学习插件与本地优先双语课程工作区**

18 个 MCP 工具 · 4 类 `livedub://` 动态资源 · 5 个 Prompt · 4 套 Skill · 原句核验课程因果图谱 · Leitner 闪卡 · 可选本地实时同传引擎

**简体中文** · [**English**](README.md)

<a href="plugins/agy/plugin.json"><img src="https://img.shields.io/badge/MCP_App-Antigravity-22B896?style=flat-square" alt="Antigravity MCP App"></a>
<a href="plugins/agy/backend/server.mjs"><img src="https://img.shields.io/badge/MCP_Tools-18-0EA5E9?style=flat-square" alt="18 MCP tools"></a>
<a href="package.json"><img src="https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22+"></a>
<a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-0EA5E9?style=flat-square" alt="Zero runtime dependencies"></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square" alt="License: MIT"></a>
<a href=".github/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat-square&logo=githubactions&logoColor=white" alt="CI workflow"></a>

</div>

> [!NOTE]
> **当前定位。** `livedub` 现已封装为零运行时依赖的 **Antigravity（`agy`）Stdio MCP 工具 + 单文件 MCP App 学习工作区**
> （`plugins/agy/`），并可按需搭配本机实时同传引擎（`engine/`、Chrome MV3 扩展、Studio 工作台与 macOS 悬浮窗）。
> 完整 SDD 设计规范见 [`docs/specs/agy-learning-plugin.md`](docs/specs/agy-learning-plugin.md)。

## ✨ 核心能力（Antigravity MCP 工具）

- **零依赖 Stdio MCP 后端（`plugins/agy/backend/`）。** 通过标准 JSON-RPC stdio 暴露 **18 个工具**（`9` 个模型+UI
  工具 + `9` 个仅 UI 工具）、**4 类 `livedub://` 动态 Markdown 资源模板**与 **5 个结合课程上下文的 Prompts**；所有模型
  可见工具强制 `<= 64 KiB` 序列化上限截断保护，数据原子持久化在 `${PLUGIN_DATA}`（不用 `localStorage`）。
- **带原句核验的课程内部因果图谱（`causal.mjs`）。** 支持 6 类知识因果边（`motivates` / `derives` / `explains` /
  `contrasts` / `prerequisite` / `visual_prompts_speech`）：先用纯离线三阶段规则扫描显式因果词、跨章节术语前置演进与
  画面 OCR 关联，再由 Agent 精炼语义；后端 `strict` 模式校验真实 `cueId`、`quote` 原文子串及方向性时间戳，支持导出
  Mermaid 流程图。
- **Leitner 间隔重复与 Anki TSV 导出。** 在面板或对话中进行间隔复习（`again` / `good` / `easy`），一键将任意因果链转为
  机制问答闪卡（`🃏 转深度闪卡`），并导出含 `#separator:tab` / `#html:false` 指令的 UTF-8 `.tsv` 直接导入 Anki。
- **隔离单文件 MCP App 前端（`ui://livedub/study.html`）。** 基于 `@modelcontextprotocol/ext-apps`、`zod` `^4.6.7`
  （`0` npm 漏洞）与 `esbuild` 构建（约 `352 KiB`），零 `connectDomains`，完美适配 Antigravity 窄侧栏（`aux_pane`）与
  全屏课程库（`global`）视图；内置全库跨课程搜索（`⌘/Ctrl+Shift+F`）、章节掌握进度条、`resource_link` 上下文附着与
  `toggle-aux-pane` 文件打开。
- **4 套渐进披露 Skills（`plugins/agy/skills/`）。** `livedub-study`、`livedub-code-along`、`livedub-recall-review` 与
  `livedub-live-companion`（支持 `import_course format:"live"` 将直播同传一键沉淀为永久课程）。

## 🖼️ MCP App 界面截图

以下截图均由 `node scripts/capture-agy-screenshots.mjs` 拉起真实 `plugins/agy/backend/server.mjs` 并驱动已构建的
`plugins/agy/ui/study.html` 在无头 Chrome 中高分实拍生成：

| 全局工作区（`1280×800`，暗色）· 双语精读与上下文底栏 | 课程内部因果图谱（`因果链` · 原句核验徽章与跨章标识） |
|---|---|
| ![agy cues dark](docs/assets/agy-study-cues-dark.png) | ![agy causal graph dark](docs/assets/agy-causal-graph-dark.png) |

| 因果机制闪卡复习（Leitner 盒 + Anki TSV 导出） | 全局跨库搜索弹窗（`⌘/Ctrl+Shift+F`，覆盖字幕/笔记/因果链/闪卡/术语） |
|---|---|
| ![agy flashcards dark](docs/assets/agy-flashcards-dark.png) | ![agy search modal dark](docs/assets/agy-search-modal-dark.png) |

| Antigravity 窄侧栏视图（`aux_pane` · `480×860`，亮色） |
|---|
| ![agy aux pane light](docs/assets/agy-aux-pane-light.png) |

## 🧠 MCP 与伴学架构

```mermaid
flowchart LR
    subgraph agy["Antigravity 客户端宿主"]
        AGENT["对话 Agent & 4 套 Skills\nlivedub-*"]
        VIEW["MCP App Webview\naux_pane / global"]
    end

    subgraph mcp["LiveDub Stdio MCP 服务端（零依赖）"]
        TOOLS["18 个工具\n9 模型+UI · 9 仅 UI"]
        RES["4 类资源 & 5 Prompts\nlivedub://course/{id}/*"]
        CAUSAL["causal.mjs\n离线规则扫描 + 原句核验"]
        STORE["PluginStore (${PLUGIN_DATA})\ncourses · notes · causal · flashcards · exports"]
    end

    subgraph live["可选本地同传引擎（127.0.0.1:8787）"]
        CAP["Chrome MV3 / Studio / macOS\n16 kHz PCM WebSocket"]
        PIPE["Whisper ASR · 流式翻译 · TTS\nGET /api/live/events"]
    end

    AGENT <-->|"JSON-RPC stdio (<=64 KiB)"| TOOLS
    AGENT <--> RES
    VIEW <-->|"ext-apps postMessage\napp.callServerTool()"| TOOLS
    VIEW -->|"app.updateModelContext()\n字幕摘录 + resource_link"| AGENT
    TOOLS --> CAUSAL --> STORE
    CAP --> PIPE
    TOOLS -. "import_course(live) / app_poll_live" .-> PIPE
```

## 🚀 在 Antigravity 中安装与配置

**运行要求：** Node.js **≥ 22**（安装与运行 MCP 服务端均无需执行 `npm install`）。

```sh
git clone https://github.com/LeoLin990405/livedub.git
cd livedub

# 1. 一键打包安装自包含插件到 ~/.gemini/config/plugins/livedub/ 并校验完整性
node scripts/install-agy-plugin.mjs --clean --check

# （可选）修改前端后全量重新构建 UI + 运行单测 + 安装校验
node scripts/build-agy-plugin.mjs --clean --check
```

若需手动接入支持 MCP 的通用客户端（插件内置配置见 [`plugins/agy/mcp_config.json`](plugins/agy/mcp_config.json)）：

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

## 🧰 MCP 工具、资源、Prompts 与 Skills 清单

### 模型可见工具（9 个，`<= 64 KiB` 上限）

| 工具名 | 用途 | 关键参数 / Actions |
|---|---|---|
| `open_study_pane` | 打开或聚焦 `aux_pane` / `global` 学习面板（`ui://livedub/study.html`） | `courseId?`、`tMs?`、`tab?: cues\|notes\|causal\|cards\|glossary\|live` |
| `import_course` | 从课程网页 URL、本地 SRT/VTT/JSONL/文本或实时同传流导入课程 | `source`、`format?: auto\|url\|srt\|vtt\|jsonl\|text\|live`、`lastSec?` |
| `get_lecture_context` | 按时间戳读取双语字幕窗口（含 OCR）、所属章节、旧笔记与命中术语 | `courseId`、`tMs?`、`windowSec?`、`cueId?` |
| `manage_causal_graph` | 扫描离线因果候选、原句核验入库、导出 Mermaid 或将因果链转为闪卡 | `action: list\|candidates\|upsert\|delete\|to_flashcard\|export_mermaid`、`strict?` |
| `manage_study_notes` | 检索、读写课程笔记，导出 Markdown 或同步至 Obsidian Vault | `action: list\|search\|create\|update\|delete\|export_markdown\|export_obsidian` |
| `manage_flashcards` | 管理 Leitner 闪卡、跨课查询到期卡片、提交复习评分或导出 Anki TSV | `action: list\|due\|upsert\|review\|delete\|export_anki_tsv` |
| `manage_glossary` | 维护全局或课程级双语专业术语译法 | `action: list\|upsert\|remove`、`courseId?`、`terms?` |
| `search_study_library` | 跨课程或单课全文检索字幕、笔记、因果链、闪卡与术语 | `query`、`scope?: all\|cues\|notes\|causal\|cards\|glossary`、`limit?` |
| `get_live_status` | 探测本地 LiveDub 引擎在线状态并拉取最近实时双语字幕事件 | `lastSec?` |

### 仅 UI 内部工具（9 个，对模型上下文隐藏）

`app_get_bootstrap`、`app_list_cues`、`app_save_note`、`app_delete_note`、`app_save_settings`、`app_manage_flashcards`、
`app_poll_live`、`app_manage_course`、`app_manage_causal`。

### 动态资源、Prompts 与 Skills

- **资源（`4` 类模板）：** `ui://livedub/study.html`、`livedub://course/{courseId}/summary`、
  `livedub://course/{courseId}/notes`、`livedub://course/{courseId}/flashcards` 与
  `livedub://course/{courseId}/causal`（Mermaid 图谱 + 带时间戳原文证据）。
- **Prompts（`5` 个）：** `feynman_explain`、`code_along_exercise`、`recall_quiz_3q`、`chapter_synthesis`、
  `extract_causal_graph`。
- **Skills（`4` 套）：** [`livedub-study`](plugins/agy/skills/livedub-study/SKILL.md)、
  [`livedub-code-along`](plugins/agy/skills/livedub-code-along/SKILL.md)、
  [`livedub-recall-review`](plugins/agy/skills/livedub-recall-review/SKILL.md)、
  [`livedub-live-companion`](plugins/agy/skills/livedub-live-companion/SKILL.md)。

## 🎙️ 可选本地实时同传引擎（直播伴学源）

当你在看未提供字幕的外语视频或直播课时，可在本机同时启动同传引擎（`127.0.0.1:8787`），由 MCP 插件通过
`get_live_status` 与 `import_course format:"live"` 无缝接管：

- **采集入口：** Chrome MV3 扩展（`extension/`，`tabCapture` + 双语浮层 + 原声压低至 18%）、本地工作台（`studio/`，
  `npm start` → `/studio/`）、macOS 桌面悬浮窗（`apps/macos/`，`bash scripts/build-macos.sh`，ScreenCaptureKit +
  `AVAudioUnitTimePitch` 追赶倍速对齐）与离线批处理（`npm run batch`）。
- **模型与音色链路：** 默认本机 `whisper-server`（`large-v3-turbo-q5` / `small`）或云端流式 `stream-cloud` ASR；
  OpenAI 兼容多模型 `translate.chain` failover（`deepseek` / `minimax` / `mimo-plan` / `zai` / `ark-plan`）；TTS 采用
  `clone-first` 克隆优先策略（MiniMax / 火山 v3 / `macos-say`），套餐受限时自动降级为预设音色继续同传。
- **扩展文档与实测：** 更多本地工作台截图、Obsidian 配置与延迟数据见 [`docs/usage.md`](docs/usage.md)、
  [`docs/CONTRACTS.md`](docs/CONTRACTS.md)、[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)、
  [`docs/PROVIDERS.md`](docs/PROVIDERS.md) 与 [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md)。

## 📁 仓库结构

| 路径 | 说明 |
|---|---|
| `plugins/agy/` | Antigravity 学习插件：零依赖 MCP 后端（`backend/`）、隔离前端（`frontend/` → `ui/study.html`）、4 套 Skills |
| `scripts/` | `install-agy-plugin`、`build-agy-plugin`、`capture-agy-screenshots`、`lint`、`doctor`、`batch`、`note`、macOS/OCR 构建 |
| `tests/` | `node:test` 套件：`agy-*` 后端/前端/Skills/E2E、引擎加固、工作台、扩展、macOS、视觉测试 |
| `engine/` | 本地同传引擎：协议、会话管线、ASR、切分器、翻译、TTS、模块化 `notes/service.mjs` 与 `vision/http.mjs` |
| `studio/` | 本地工作台（无构建步骤）：视频/课程页解析、笔记工作区、命令面板（`⌘K`）与会话回放 |
| `extension/` | Chrome MV3 扩展：`tabCapture`、offscreen 音频、Shadow DOM 双语字幕、popup、快捷笔记 |
| `apps/macos/` | Swift 菜单栏 App 与悬浮窗（ScreenCaptureKit、AVFoundation、AppKit） |
| `docs/` | `specs/agy-learning-plugin.md`、`usage.md`、`CONTRACTS.md`、`ARCHITECTURE.md`、`PROVIDERS.md`、`ROADMAP.md`、`assets/` |
| `config/`、`demo/` | 基础/快速/云端档配置与合成英文示例素材（`bilingual.srt`、`session.jsonl`、`original.mp4`） |

## 🛠️ 开发与测试

```sh
npm run lint                                  # 全仓库 JS/ESM 零依赖语法检查
npm test                                      # 离线 node:test 全量测试（含 MCP 服务端与 node:vm 启动验收）
npm run check                                 # lint + full tests
node scripts/capture-agy-screenshots.mjs      # 使用本机无头 Chrome + 真实 MCP 进程重拍 docs/assets/agy-*.png
```

GitHub Actions（[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）在 Node 22 与 24 上运行语法与全套离线单测、
密钥/本机路径泄漏扫描、契约文档校验与 `bash scripts/build-macos.sh --check`（Swift 编译与自检）。

## 🧭 安全、隐私与已知边界

- **本地优先 & 零运行时 npm 依赖。** MCP 插件数据全部落盘在 `${PLUGIN_DATA}`；同传引擎 HTTP 接口开启 `Origin` 白名单
  （非白名单返回 `403`），网页解析拦截 IPv4/IPv6 SSRF 私网地址，且不保存/不打印用户 API Key。
- **可选实时同传引擎边界。** macOS ScreenCaptureKit 无法静音系统原声（配音会与原声并存，压音仅在浏览器/工作台生效）；
  云端 ASR 或 VLM 画面理解仅在显式开启对应配置时才会向外上传片段。

## 📄 许可证与署名

[MIT License](LICENSE) © 2026 livedub contributors。引擎支持只读复用 `~/.sayless/config.json` 中的 provider 凭据；
`sayless` 为独立项目，与本项目无隶属关系。
