<div align="center">

<img src="docs/assets/banner.svg" alt="livedub banner" width="100%">

# livedub

**面向教学视频的本地优先实时同声传译。**

流式 ASR · 增量翻译 · 克隆音色配音 · 双语字幕 · 本地学习笔记

**简体中文** · [**English**](README.md)

<a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-22C55E?style=flat-square" alt="License: MIT"></a>
<a href="package.json"><img src="https://img.shields.io/badge/node-%E2%89%A522-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node.js 22+"></a>
<a href="package.json"><img src="https://img.shields.io/badge/runtime_deps-0-0EA5E9?style=flat-square" alt="Zero runtime dependencies"></a>
<a href="extension/README.md"><img src="https://img.shields.io/badge/Chrome-MV3-4285F4?style=flat-square&logo=googlechrome&logoColor=white" alt="Chrome MV3 extension"></a>
<a href="apps/macos/README.md"><img src="https://img.shields.io/badge/macOS-14%2B-111827?style=flat-square&logo=apple&logoColor=white" alt="macOS 14+"></a>
<a href=".github/workflows/ci.yml"><img src="https://img.shields.io/badge/CI-GitHub_Actions-2088FF?style=flat-square&logo=githubactions&logoColor=white" alt="CI workflow"></a>

</div>

> [!NOTE]
> **当前状态。** v0.8.0（2026-12-07）已包含 Node 引擎（含笔记与视觉 HTTP 模块化拆分）、
> Chrome MV3 扩展、本地工作台、macOS 悬浮窗、离线批处理、笔记与图文笔记链路，以及
> Antigravity（`agy`）MCP App 学习插件（`plugins/agy/`）。文中的延迟数字都来自本仓库的单机实测，
> 不是服务承诺。

## ✨ 特性

- **默认本地 ASR。** `whisper-server` 常驻加载 `large-v3-turbo-q5` 模型；不切到云端档时，声音不离开本机。
- **增量翻译。** 每个定稿语音段立即送入 OpenAI 兼容的流式 LLM；`translate.chain` 提供按顺序的 failover 列表。
- **子句级 TTS。** 长句按标点与长度切块，第一个稳定子句译完就开始合成，不等整句翻译结束。
- **克隆优先的音色处理。** 会话先收集至少 12s 讲师语音，按配置的克隆链（MiniMax → 火山）尝试；
  失败只记录一次原因，然后继续用预设音色同传。
- **双语字幕与原声压低。** 译文显示在原文下方；浏览器与工作台在配音播放时把原声降到 18%。
  macOS 悬浮窗无法静音系统音频，因此原声会与配音同时存在。
- **四种采集入口。** Chrome 扩展处理标签页声音，本地工作台处理文件与课程页，macOS 悬浮窗处理系统音频，
  批处理负责离线成片。
- **Antigravity（`agy`）学习插件。** 零依赖 Node ESM Stdio MCP 服务端（18 个工具含 Anki TSV 导出与带原句核验的**课程内部因果关系图谱**、
  4 类 `livedub://` Markdown 资源模板、5 个 MCP Prompts）、隔离构建的单文件 MCP App UI
  （`aux_pane` + `global`，支持 `⌘/Ctrl+Shift+F` 全局跨库搜索、「因果链」视图与一键转深度闪卡、Anki TSV 导出、实时双语配对视图、
  章节掌握进度与快捷键，零 npm 漏洞），以及 4 套学习 Skill（`livedub-study`、`livedub-code-along`、
  `livedub-recall-review`、`livedub-live-companion`），同时提供模块化 `engine/notes/service.mjs` 与 `engine/vision/http.mjs`、
  引擎 Origin/SSRF/WS/缓冲边界加固，以及工作台、扩展与 macOS `AVAudioUnitTimePitch` 端到端追赶倍速
  `rate` 对齐。
- **学习笔记。** 笔记包含视频时间戳、双语句对、截图与代码块，可导出 Markdown 与课程大纲；三端 UI 和 CLI
  都能记录。
- **图文笔记与章节。** 关键帧采样加本地 macOS Vision OCR（可选 VLM）生成图文笔记；章节模式按字幕停顿与
  画面变化分章，并维护一篇课程总览。
- **Obsidian 同步。** 把 Markdown、截图资产与索引导出到配置的 vault，笔记变更后 debounce 约 1s 自动同步。
- **零 npm 运行时依赖。** Node 引擎与浏览器端不引入第三方包；测试使用 `node:test`。

## 🧠 架构

```mermaid
flowchart LR
    subgraph capture["采集端"]
        EXT["Chrome 扩展\ntabCapture"]
        STUDIO["本地工作台\n本地视频 / 课程页"]
        MAC["macOS 悬浮窗\nScreenCaptureKit"]
        BATCH["批处理\nscripts/batch.mjs"]
    end

    subgraph engine["本地引擎 - 127.0.0.1:8787"]
        VAD["VAD 切分\n+ 滚动 partial"]
        ASR["ASR\nwhisper-server / stream-cloud"]
        MT["流式翻译\nfailover 链"]
        TTS["流式 TTS\n克隆优先，失败降级预设"]
        SCHED["配音调度\n+ 压音计划"]
        METRICS["指标\n会话事件"]
    end

    subgraph output["输出"]
        SUBS["双语字幕浮层"]
        DUB["中文配音"]
        FILES["SRT / 成片 MP4\nsession JSONL"]
        NOTES["本地笔记\ndata/notes"]
    end

    EXT -->|"16 kHz PCM over WS"| VAD
    STUDIO -->|"16 kHz PCM over WS"| VAD
    MAC -->|"16 kHz PCM over WS"| VAD
    BATCH --> VAD
    VAD --> ASR --> MT --> TTS --> SCHED
    ASR --> METRICS
    MT --> METRICS
    TTS --> METRICS
    MT --> SUBS
    SCHED --> DUB
    SCHED --> FILES
    SUBS --> NOTES
    METRICS --> NOTES
```

采集端通过本地 WebSocket（`/ws`）发送 16kHz 单声道 s16le PCM，每帧 100ms。引擎按会话维护毫秒时间轴，
执行 VAD 与 whisper、流式翻译和 TTS，并下发 `partial`、`segment`、`translation`、`dub`、`metrics`、
`error` 等事件。客户端按 `startMs` 排期播放配音，并在说话时压低原声。线协议见
[`docs/CONTRACTS.md`](docs/CONTRACTS.md)，模块划分与失败模式见
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)。

## 🚀 快速开始

**要求：** 主要平台是 macOS（Linux 只用于 CI 测试）；Node.js **≥ 22**；`ffmpeg` / `ffprobe`；
`whisper-server` 与一个 ggml 模型。macOS 悬浮窗需要 macOS 14+ 和 Swift 5.10 Command Line Tools。
翻译与 TTS 需要 provider 凭据。

```sh
git clone https://github.com/LeoLin990405/livedub.git
cd livedub
brew install ffmpeg whisper-cpp
mkdir -p models
curl -L -o models/ggml-large-v3-turbo-q5_0.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
npm run doctor          # 只读环境检查
npm start               # 引擎 + 工作台 http://127.0.0.1:8787/studio/
```

打开 `http://127.0.0.1:8787/studio/`，选择本地课程视频，或粘贴课程页与直接媒体地址。直接的
`mp4` / `webm` / `mp3` 会进播放器；课程页会解析标题、页面里可直接播放的媒体，以及带时间轴的字幕。

Chrome 扩展：打开 `chrome://extensions`，启用**开发者模式**，点**加载已解压的扩展程序**，选择
`extension/`。开始播放后点击 livedub 图标，再点开始——`tabCapture` 需要这次用户手势。macOS 悬浮窗：

```sh
bash scripts/build-macos.sh          # -> apps/macos/build/livedub.app
open apps/macos/build/livedub.app
```

离线批处理：`npm run batch` 会用真实管线跑 `demo/original.mp4`，产出 `demo/dubbed.mp4`、
`demo/bilingual.srt`、`demo/session.jsonl` 与 `demo/metrics.json`。

> [!TIP]
> Provider Key 会从 `~/.sayless/config.json`、`config/livedub.config.json` 的 `providers`，或
> `LIVEDUB_PROVIDER_<NAME>_API_KEY` 环境变量中只读读取。引擎不会写回 Key，也不会把 Key 打进日志。
> `npm run doctor --probe` 会做一次小样本真实探测。

## 🗂️ 入口与档位

| 入口 | 启动方式 | 负责什么 |
|---|---|---|
| **Chrome 扩展**（MV3） | `npm start` + 加载 `extension/` | 任意标签页的声音；`tabCapture` 需要点击；iframe/WebAudio 播放器也能压原声 |
| **本地工作台** | `npm start` → `/studio/` | 本地视频、直接媒体地址、带时间轴字幕的课程页、回放、SRT 导出 |
| **macOS 悬浮窗** | `bash scripts/build-macos.sh` | 通过 ScreenCaptureKit 抓系统音频（显示器混音），置顶双语浮层与中文配音 |
| **离线批处理** | `npm run batch` | 烧录双语字幕、混入配音，输出 SRT/JSONL/metrics |
| **笔记 CLI** | `npm run note -- "..."` | 记录带时间戳的快捷笔记；引擎离线时写入 `data/notes/` |
| **Antigravity (`agy`) 插件** | `node scripts/install-agy-plugin.mjs --clean --check` | MCP App 学习工作区（`aux_pane` + `global`）、18 个 MCP 工具、4 类 `livedub://` 模板、5 个 Prompts、4 套 Skills、课程因果图谱+闪卡闭环、直播转存课程 |

| 档位 | 命令 | ASR 后端 | 仓库实测 e2e |
|---|---|---|---|
| **质量档**（默认） | `npm start` / `npm run batch` | 本地 `whisper-server`，`large-v3-turbo-q5` | ~3.0 s |
| **快速档** | `npm run start:fast` / `npm run batch:fast` | 本地 whisper `small` | ~2.4 s |
| **云端档** | `npm run start:cloud` / `npm run batch:cloud` | `stream-cloud`，失败降级本地 whisper | 音频上传；见下方说明 |

> [!WARNING]
> 云端档会把音频发到远端 ASR 服务。`docs/MEASUREMENTS.md` 里的约 2.2–2.4s 数字来自更早的 MiniMax
> `asr-1.0` 整段上传 provider，不是当前 `stream-cloud` 链路的结果。

## 🎙️ Provider 与声音克隆

| 环节 | 默认 | 仓库内可选 | 说明 |
|---|---|---|---|
| **ASR** | 本地 `whisper-server`（`large-v3-turbo-q5`） | whisper `small`、`stream-cloud`、`minimax-cloud`、`mock` | 云端档会上传音频；连接失败时降级本地 whisper |
| **翻译** | `deepseek`（`deepseek-flash`） | `minimax`、`mimo-plan`、`zai`、`ark-plan` | OpenAI 兼容流式；按 `translate.chain` 顺序 failover |
| **TTS** | MiniMax `speech-2.8-hd` | `macos-say`、`mock` | PCM 流式，带 warmup 与 LRU 缓存 |
| **声音克隆** | 先 MiniMax clone，再火山 v3 | 预设音色 | MiniMax Token Plan 返回 2061；火山需要豆包语音 UUID Key |

配置优先级与完整 provider 说明见 [`docs/PROVIDERS.md`](docs/PROVIDERS.md)。克隆模式为 `clone-first`：
套餐允许就克隆，不允许也继续用预设音色同传。克隆失败每个会话只记录一次原因，不会逐句重试。

## 📝 笔记、章节与画面上下文

笔记落在 `data/notes/`；`/api/notes` 只在 `127.0.0.1` 提供。工作台按 `N` 新建笔记，扩展用
`Alt+Shift+N`，macOS 悬浮窗用 `⌥N`，CLI 用 `npm run note -- "..."`。

- **带时间戳的引用。** 笔记保存 `t0Ms` / `t1Ms` 与原文、译文；点击笔记会 seek 回对应画面。
- **图文笔记。** 每 6s 采样关键帧，用 64×36 灰度差异去重（最多 24 帧），本地 macOS Vision OCR
  （tesseract 仅英文兜底），再和字幕一起总结。可选 VLM 默认关闭，单帧约 20–30s。
- **章节模式。** 字幕间隙超过 2.5s 或画面变化会把课程切成 20–180s 的章节（最多 30 章），逐章生成
  图文笔记，并维护带时间锚点的课程总览。
- **Obsidian 同步。** 配置 `notes.obsidian` 的 vault 目录、`assetsSubdir` 与 `autoExport`；笔记导出为
  Markdown、截图资产与 `livedub-notes-index.md`。
- **翻译用画面上下文。** 开启后工作台或 macOS 端每 8–10s 推送一次 OCR 文本；引擎保留最近 120s 的一条，
  只作为术语/语境参考注入。

| 本地工作台（v0.7 暗色） | 成片：中文配音 + 烧录双语字幕 |
|---|---|
| ![studio](docs/assets/ui-dark-home.png) | ![dubbed](docs/assets/demo-bilingual-subtitled.png) |

| 笔记工作区 | 命令面板（`⌘K`） |
|---|---|
| ![notes](docs/assets/ui-notes-workspace.png) | ![command palette](docs/assets/ui-command-palette.png) |

| Chrome 字幕浮层 | macOS 悬浮窗 |
|---|---|
| ![extension overlay](docs/assets/ui-extension-overlay.png) | ![macOS overlay](docs/assets/ui-macos-overlay.png) |

完整截图、笔记工作流、Obsidian 示例与排障表见 [`docs/usage.md`](docs/usage.md)。详细文档（docs/*）
以中文为主；新增的 `docs/usage.md` 目前为英文。

## 🧩 Antigravity (`agy`) 学习插件

采用前后端物理隔离的 Antigravity 客户端伴学工作区（完整 SDD 规范见
[`docs/specs/agy-learning-plugin.md`](docs/specs/agy-learning-plugin.md)）：

- **零依赖 Stdio MCP 后端（`plugins/agy/backend/`）。** 提供 `9` 个模型+UI 工具（`open_study_pane`、
  支持 `format: "live"` 直播转存的 `import_course`、`get_lecture_context`、`manage_study_notes`、
  `manage_glossary`、`manage_flashcards`、`get_live_status`、`search_study_library`、`manage_causal_graph`
  支持纯离线规则候选、原句证据校验、转闪卡与 Mermaid 导出，序列化结果严格 `<= 64 KiB`）、`9` 个仅 UI
  工具（`app_get_bootstrap`、`app_list_cues`、`app_save_note`、`app_delete_note`、`app_save_settings`、
  `app_manage_flashcards`、`app_poll_live`、`app_manage_course`、`app_manage_causal`）、`4` 类动态
  `livedub://course/{courseId}/summary`、`/notes`、`/flashcards` 与 `/causal` Markdown 资源模板，
  以及 `5` 个结合课程上下文的 MCP Prompts（`feynman_explain`、`code_along_exercise`、`recall_quiz_3q`、
  `chapter_synthesis`、`extract_causal_graph`）；全部状态原子持久化在 `${PLUGIN_DATA}`（不用 `localStorage`）。
- **隔离单文件 MCP App 前端（`plugins/agy/frontend/` → `plugins/agy/ui/study.html`）。** 基于
  `@modelcontextprotocol/ext-apps`、`zod` `^4.6.7`（0 npm 漏洞）与 `esbuild` 独立打包（根
  `package.json` 仍保持零依赖），零 `connectDomains`（UI↔后端全部走 `app.callServerTool()`），
  勾选字幕通过 `app.updateModelContext()` 同时附着字幕摘录与 `resource_link` 上下文标签，并支持
  **「因果链」视图**（纯离线 3 阶段规则扫描、一键采纳入库、原句证据核验徽章、跨章筛选、点击因/果节点跳转
  双语字幕原位、Mermaid `.md` 导出与一键 `🃏 转深度闪卡`）、全局跨库搜索弹窗（`🔍 搜索` /
  `⌘/Ctrl+Shift+F`，覆盖字幕/笔记/因果链/闪卡/术语并一键跳转）、闪卡页「导出 Anki (TSV)」
  （含 `toggle-aux-pane` 回退提示）、直播双语配对卡片、一键「保存直播为课程」与「问 Agent 刚才讲了什么」、
  章节掌握进度条与完成切换、课程内联重命名与两步确认删除、笔记时间戳点击跳回字幕，以及键盘快捷键
  （闪卡页 `Space`/`Enter`/`1`/`2`/`3`、字幕页 `/` 或 `⌘/Ctrl+K` 聚焦搜索）。
- **4 套渐进式学习 Skill（`plugins/agy/skills/`）。** `livedub-study`（课程导入、跨库检索、课程因果图谱
  提炼与核验、费曼精讲、笔记与 Obsidian）、`livedub-code-along`（3 步工作区代码练习）、
  `livedub-recall-review`（Leitner 间隔复习、`flashcards` 资源与 3 题检验）、
  `livedub-live-companion`（通过 `GET /api/live/events` 实时同传伴学、术语固化与 `import_course`
  `format: "live"` 直播转课程）。

```sh
# 直接安装预构建自包含插件到 ~/.gemini/config/plugins/livedub/（无需安装 npm 依赖）
node scripts/install-agy-plugin.mjs --clean --check

# 修改前端后一键打包 UI + 跑测试 + 干净安装与校验
node scripts/build-agy-plugin.mjs --clean --check
```

## 📊 实测延迟

| 环节 | 质量档（默认） | 快速档 | 云端档（MiniMax `asr-1.0` 两次 run） |
|---|---|---|---|
| ASR 出字 | 1837 ms | 922 ms | 954 / 1124 ms |
| 翻译首字 | 802 ms | 890 ms | 797 / 1213 ms |
| TTS 首包 | 253 ms | 313 ms | 243 / 219 ms |
| **端到端** | **3001 ms** | **2389 ms** | **2204 / 2385 ms** |

中位数来自 [`docs/MEASUREMENTS.md`](docs/MEASUREMENTS.md)：52.7s 合成英文公开课，12 句，按 1× 实时喂入，
Apple M2 / 16GB。质量档与快速档各一轮干净数据，云端档两轮。同一文档说明，网络与负载会让结果有
±10–20% 的波动。

## 📁 仓库结构

| 路径 | 内容 |
|---|---|
| `engine/` | Node 引擎：协议、会话管线、ASR、切分器、翻译、TTS、音色、调度、模块化 `notes/service.mjs` 与 `vision/http.mjs`、WebSocket 服务 |
| `studio/` | 本地工作台（HTML/JS，无构建步骤）：播放器、字幕舞台、笔记工作区、回放 |
| `extension/` | Chrome MV3 扩展：抓声、offscreen 音频、字幕浮层、popup、笔记 |
| `apps/macos/` | Swift 菜单栏 App 与悬浮窗（ScreenCaptureKit、AVFoundation、AppKit） |
| `plugins/agy/` | Antigravity 学习插件：零依赖 MCP 后端、隔离前端构建、4 套 Skills、`ui/study.html` |
| `scripts/` | `doctor`、`batch`、demo 生成、笔记 CLI、macOS/OCR 构建、`build-agy-plugin`、`install-agy-plugin` |
| `tests/` | `node:test` 套件：单元、mock 端到端、引擎加固与 `agy-*` 插件测试集 |
| `config/` | 基础配置，以及 `livedub.fast.json`、`livedub.cloud.json` 档位覆盖 |
| `docs/` | 契约、架构、实测、provider、笔记、设计、路线图、使用参考、`specs/` |
| `demo/` | 合成英文示例与真实管线产物（MP4、SRT、JSONL、metrics） |
| `data/` | 生成的笔记与导出；已 gitignore |
| `LICENSE`、`CHANGELOG.md` | MIT 许可证文本与版本记录 |

项目主页：[github.com/LeoLin990405/livedub](https://github.com/LeoLin990405/livedub) ·
Release：[GitHub Releases](https://github.com/LeoLin990405/livedub/releases)。

## 🛠️ 开发

```sh
npm run doctor          # 只读环境体检
npm test                # 离线 node:test 套件
npm run lint            # 所有 JS 的语法检查
npm run check           # lint + tests

LIVEDUB_INTEGRATION=1 node --test tests/asr.test.mjs
LIVEDUB_INTEGRATION=1 node --test tests/tts.test.mjs
```

CI 配置 [`.github/workflows/ci.yml`](.github/workflows/ci.yml) 在 Node 22 与 24 上跑 lint 和离线单测，
另做非致命的 doctor 探测、契约文档存在性检查、基础密钥扫描，以及 macOS Swift 构建检查。运行时与测试都
没有 npm 依赖。需要真实 whisper 或真实 provider 的集成测试默认跳过。

## 🧭 范围、限制与路线图

livedub 是面向教学视频的本地工具。它不提供账号体系、云存储或 DRM 处理，也不声明生产级多用户能力。

- **平台。** 主要平台是 macOS。桌面悬浮窗需要 macOS 14+；Linux CI 只跑测试，无法验证 tab 抓音、
  系统音频采集或 `say` 兜底。
- **标签页抓音。** Chrome `tabCapture` 需要用户手势，无法自动化；受 DRM 保护的页面可能抓不到声音。
- **系统音频。** ScreenCaptureKit 不能静音系统原声，所以 macOS 悬浮窗的配音会与原声同时播放。
  压音只在浏览器与工作台端提供。
- **声音克隆。** 克隆取决于 TTS 套餐是否支持。MiniMax Token Plan 返回 2061 并降级预设音色；
  火山需要豆包语音 UUID Key，不是方舟 Ark Key。
- **云端 ASR。** 云端档会把音频上传给 provider；本地 whisper 则让音频留在本机。画面上下文与 VLM
  可能把 OCR 文本或截图发给配置的云端 provider。
- **字幕 partial。** ASR partial 默认关闭；仓库的 A/B 实测显示开启后端到端约 +0.8s，因为 partial
  推理会占用 whisper 串行队列。
- **延迟。** 上表是一台机器、一段 52.7s 素材的中位数。对整节长课没有「稳定低于 2 秒」的承诺；
  弱网时建议关闭配音，只保留字幕。
- **笔记同步与本地安全。** Obsidian 同步是单向导出；除非用户把 `data/notes/` 放进自己的同步盘，笔记只在本机。
  HTTP `/api/*` 与 `/health` 校验 `Origin` 白名单（非白名单返回 `403`），网页解析拦截 IPv4/IPv6
  SSRF 网段，`stream-cloud` 对 PCM 缓冲设滑动窗口上限，通过只读 `GET /api/live/events` 暴露实时事件环，
  `engine/notes/service.mjs` 模块化承载笔记 HTTP 服务逻辑，且配音调度会将追赶倍速 `rate` 透传到
  工作台、Chrome 扩展 `playbackRate` 与 macOS `AVAudioUnitTimePitch` 端到端生效。

路线图：

- [ ] 在 macOS 上通过虚拟声卡实现桌面级压音
- [ ] 继续降低端到端延迟，但不承诺固定上限
- [ ] 上架 Chrome Web Store，提供签名/公证的 Homebrew Cask
- [ ] 改进术语表导入与公式/代码处理
- [ ] 增加 Obsidian/Notion 双向同步与多设备笔记
- [ ] 在 macOS CI runner 上建立真机延迟回归基线

## 🤝 参与贡献

欢迎 Issue 与 Pull Request。提交前请：

1. 运行 `npm test`、`npm run lint` 和 `npm run check`；
2. 不要提交 API Key、个人路径、模型权重或 `demo/tmp/` 中间产物；
3. 跨模块接口变化时同步更新 [`docs/CONTRACTS.md`](docs/CONTRACTS.md)。

代码约定见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。安全问题请按 [`SECURITY.md`](SECURITY.md) 私下报告，
不要开公开 Issue。

如果 livedub 对你有帮助，欢迎点个 ⭐。

## 📄 许可证与署名

livedub 使用 [MIT License](LICENSE)，版权归 livedub contributors（2026）。仓库不含 NOTICE 文件。
引擎只读复用 `~/.sayless/config.json` 中的 provider 凭据；sayless 是独立的本地语音引擎项目，
与本项目无隶属关系。whisper ggml 模型权重与第三方媒体不随仓库分发；demo 媒体为合成素材。

## ⭐ Star 历史

<div align="center">

<a href="https://star-history.com/#LeoLin990405/livedub&Date">
  <img src="https://api.star-history.com/svg?repos=LeoLin990405/livedub&type=Date" alt="Star history" width="640">
</a>

</div>
