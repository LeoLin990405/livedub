# Roadmap

## 已实现（v0.8）

- **Unreleased（`96f9307`）**：**课程内部因果关系图谱（Course Causal Graph）**——
  MCP 扩展至 `18` 个工具（`manage_causal_graph` + `app_manage_causal`）、`4` 类 `livedub://` 资源模板
  （`/causal`）与 `5` 个 Prompts（`extract_causal_graph`）；纯离线三阶段规则候选扫描（显式因果连接词 +
  跨章节前置演进 + 画面 OCR）+ 严格原句/时间戳/方向核验（`strict` 模式拒收编造原句）+ Mermaid `.md`
  导出 + UI「因果链」标签页及一键「`🃏 转深度闪卡`」闭环。
- **v0.8**：**Antigravity（`agy`）学习插件（MCP App + 4 Skills）与引擎加固重构**——
  `16` 工具（后于 `96f9307` 扩至 `18` 工具）零依赖 Stdio MCP Server、动态 `livedub://` 资源模板、Prompts、
  4 套渐进披露 Skills，以及隔离单文件 MCP App UI（课程库、时间轴双语精读、Leitner 间隔重复闪卡、
  Anki TSV 导出、全库搜索 `🔍`、`import_course format:"live"` 直播转永久课程）；
  Web 工作台 / Chrome 扩展 / macOS `AVAudioUnitTimePitch` 三端配音追赶倍速 `plan.rate` 对齐；
  HTTP Origin/CORS 白名单、IPv6 SSRF 防护、云端流式 ASR 有界缓冲、WS 分片上限、`engine/notes/service.mjs` 与 `engine/vision/http.mjs` 模块化拆分、视觉术语 TTL 精确过期与依赖 0 漏洞清零。
- **v0.7**：**三端统一设计语言（jade/ink）**——工作台命令面板（⌘K）与双栏笔记工作区、Chrome 扩展浮层/面板/popup 重设计、macOS `NSVisualEffectView` 悬浮窗与即时生效设置窗口、可访问性提升。

- 本地实时同传引擎：VAD 切分、滚动 partial、子句级 TTS、调度/压音、失败隔离；
- Chrome MV3 扩展：tabCapture 抓声、Shadow DOM 双语字幕浮层、中文配音、原声 ducking；
- 本地工作台：本地视频实时同传、延迟 HUD、术语表、音色模式、SRT 导出；
- 离线批处理：真实管线跑视频 → 双语 SRT + 配音 + 烧录字幕 mp4 + session 回放流；
- 克隆优先 / preset 降级的音色管理；MiniMax 克隆适配器（受套餐限制自动降级）；
- 零依赖测试（mock 端到端）+ doctor 环境体检。
- v0.2：翻译流式 × TTS 重叠、TTS 预热/LRU 缓存/可中断、快速档（small ASR e2e ~2.4s）、
  成片时轴修正、ASR partial/推测收句的 A/B 结论（默认关闭）、工作台主题/字幕预设/快捷键/延迟趋势/JSONL 导出、
  扩展全屏浮层/SRT 导出/断连引导、服务端会话上限与优雅退出、MIT 开源与 GitHub Actions CI。
- 课程处理拆成三件事，可以一起做：翻译（视频语音仍按勾选顺序做备胎；已有字幕让每个模型都翻，再按多数合并）、笔记、口播和画面的因果。多个模型一起用在字幕翻译、笔记要点和因果用词上。实时同传不等所有模型。
- 课程页解析：工作台粘贴课程页后，本地引擎读取标题、页面里的直接视频，以及带时间轴的字幕。YouTube / B 站只取字幕，不取加密流。还没有同传句子时，这些字幕可以交给「已有字幕」。
- v0.6：**章节图文笔记**（字幕停顿+画面切换自动分章 → 逐章笔记 + 课程总览；笔记单列口播与画面的因果关系）、
  **画面 OCR 作为翻译上下文**（WS visual-context，TTL/去重/仅参考）、**Obsidian 目录自动同步**（Markdown+assets+index）。
- v0.5：**视频画面理解 → 图文笔记**：关键帧采样（画面差异去重）+ 本地 macOS Vision OCR（serve 常驻）
  + 可选 VLM 画面语义理解 + 音频字幕综合总结；扩展/macOS 快捷笔记与 CLI 自动附带画面文字。
- v0.4：**学习笔记**（Notes API + 工作台笔记抽屉/Markdown 预览/截图/代码块/大纲/导出/画中画 +
  扩展 `Alt+Shift+N` + macOS `⌥N` 全局快捷笔记 + CLI），笔记只落本机、可导出 Obsidian。
- 听感：下一句翻译在上一句 TTS 结束前就开始，配音仍按句序播出；画面 OCR 只抽取短术语写入会话术语表（开场窗口内的转写和画面术语会学习进去，不再把整段 OCR 塞进翻译 prompt）；草稿翻译复用有次数上限；云端档是一条流式 ASR（边收边出 partial），失败后同一会话降级本地 whisper。
- v0.3：**云端 ASR 档**（MiniMax asr-1.0 仍保留为整段上传 provider；云端档现为流式识别 + 本地降级）、
  **火山引擎 TTS + 声音复刻 v3**（真正音色克隆，需豆包语音 UUID Key）、
  **macOS 桌面悬浮窗**（ScreenCaptureKit + NSPanel 字幕 + 配音）、扩展**全局限定压音**（iframe/WebAudio）+
  **裸 video 全屏包装**、工作台本地/云端 ASR 切换 + `/api/settings`、CI 增加 macOS 构建 job。

## 下一阶段（按优先级）

1. **桌面级压音 / 虚拟声卡（macOS）**
   - App 端接入虚拟音频设备（BlackHole 等）或 ScreenCaptureKit + 独立回放总线，实现「原声压低 + 配音」而非并存；
   - 系统级 mute 原声、字幕置顶与多屏/全屏 App 适配。
2. **更低延迟**
   - 继续压质量档/快速档的端到端延迟。不承诺 10 分钟课稳定低于 2 秒。流式识别、草稿复用和句间翻译重叠已经接上。
3. **发布渠道**
   - Chrome Web Store 上架（需账号/审核）、Homebrew Cask 提供 macOS App、签名 + notarize、自动构建 Release 资产；
   - 自动更新（Sparkle）。
4. **教学质量**
   - 课程术语表的导入体验（开场窗口自动学习已经会写入会话术语表）；
   - 公式/代码段落识别：不翻译、保留原样并标注；平台原生字幕重叠避让策略。
5. **发布与同步**
   - Obsidian/Notion 双向同步（当前为单向 Markdown/assets + Anki TSV 导出）、多设备笔记同步；
   - 基于章节掌握度与闪卡遗忘曲线的跨端提醒联动（单机 Leitner 闪卡已在 Antigravity 学习插件落地）。

6. **工程**
   - 真机回归基线（RTF / e2e 分位数 CI 阈值，macOS runner 上跑夜间 integration）；
   - 多会话并发体验（桌面端 + 浏览器端同时使用）。

## 明确不做

- 不做云端账号体系与订阅（本地优先）；
- 不内置任何 DRM 破解；
- 不把用户音频/字幕默认上传或持久化（`privacy.*` 显式关闭）。
