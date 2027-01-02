# ADR-103：交付物全栈托管发布与可编辑音视频工作台

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=A, D3=B 覆盖推荐 [引入 Remotion 动效渲染路线], D4=A, D5=A, D6=B 覆盖推荐 [不设 12 镜硬上限，靠总价确认]）
- 单号：`N-DELIVERABLE-STUDIO-HOST-ADR`（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`
- 相关：ADR-012（Live Preview Vite-only MVP，已接受，见 `docs/ARCHITECTURE.md` 索引）、[ADR-039](./ADR-039-artifact-repair-no-progress-escape.md)（产物修复逃生门，已接受）、[ADR-040](./ADR-040-artifact-locator-contract.md)（Artifact Locator 契约，已接受）、[ADR-055](./ADR-055-artifact-role-axis.md)（产物角色轴，已接受）、[ADR-090](./ADR-090-env-assist.md)（环境自愈 Env Assist，已接受）、[设计模式分册](../design-mode.md)

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：Track 1 升级现有分享服务支持多文件 bundle + 独立内容子域。
- **D2 = A（按推荐）**：Track 2 全栈一键部署优先对接 Vercel，预留 Cloudflare Pages/Workers 接口。
- **D3 = B（覆盖推荐）**：视频动效卡引入 Remotion 动效渲染路线（不采用 Playwright 逐帧截屏方案）。
- **D4 = A（按推荐）**：检测系统 FFmpeg，缺失时走 Env Assist（`ADR-090`）引导或按需下载静态二进制到运行资产目录。
- **D5 = A（按推荐）**：TTS 优先接入 DashScope CosyVoice + MiniMax Speech，并同步建 OpenAI TTS / ElevenLabs 适配器接口。
- **D6 = B（覆盖推荐）**：成片视频不设 12 镜硬上限，依靠单次汇总总价确认门控成本。

---

## 1. 背景与现状锚点

Agent Neo 的产品定位是「交付**能直接用的产物**——网页、设计稿、演示稿、视频、看板、文档——而不是一段文字回复」（`AGENTS.md` §1、`README.md:3-5`）。在文档（DOCX/XLSX/PPTX）、单文件网页和静图设计上 Neo 已有较好闭环，但在 **Web 应用可访问发布/全栈持久化** 与 **成片级可编辑音视频交付** 两个方向落后 2026–2027 一线产品（Manus 2.0 一键全栈部署+内置 DB/Auth、Lovable/Bolt 即时部署、Runway/CapCut/Remotion 多轨成片工作流）1 个以上代际。

以下现状均已在 `origin/main@3553dabe` 源码核实：

| # | 现状事实 | 代码锚点 |
|---|---|---|
| 1 | Web 交付物默认生成单文件本地 HTML，通过 `iframe srcDoc` 在工作台预览；无内置托管发布、无持久化后端/数据库/登录态 | `docs/architecture/design-mode.md:18`、`:152-159` |
| 2 | 现有唯一公开分享链路是 `shareLink.ts` 将**单个静态文件**（上限 25MB，`SHARE_SERVICE.MAX_BYTES = 26_214_400`）上传至 `https://share.llmxy.xyz:8443`；不支持多文件静态站点目录、后端 API、数据库、或自定义域名 | `src/host/tools/document/shareLink.ts:25-90`；`src/shared/constants/shareService.ts:1-5` |
| 3 | 视频生成 `proposeVideoOps.ts` 仅支持单次 `t2v` / `i2v` 生成 2–15 秒孤立片段（覆盖 Wan 2.7 / Hailuo / Veo 3.1 / Seedance 2.0 共 8 个模型），每次生成独立弹窗确认报价 | `src/host/tools/modules/design/proposeVideoOps.ts:57-116`；`src/shared/constants/visualModels.ts:100-178` |
| 4 | 无多镜头分镜脚本、无多轨时间线 IR（视频轨 + 图文动效轨 + 旁白轨 + 字幕轨 + BGM 轨）、无 FFmpeg/动效合成成片能力、无面向非程序员的局部重做/微调工作台 | `src/host/tools/modules/design/` 检索无 timeline / compose 模块 |
| 5 | 语音合成 `text_to_speech` 硬编码单一引擎智谱 `glm-tts`（`MODEL: 'glm-tts'`、`MAX_TEXT_LENGTH: 2000`、仅 `wav`/`pcm`），无多引擎路由、无情感/多语种/配音对齐（SRT/word-timestamp） | `src/host/plugins/builtin/audioProcessing/textToSpeech.ts:27-58` |

---

## 2. 目标与架构图

围绕「非程序员拿到**能直接发给别人用、还能自己微调**的成品」建立两条交付升级线：

1. **Web 交付物双轨发布（Static Bundle + User-Owned Full-Stack Deploy）**：
   - **Track 1（零配置静态站点发布）**：升级现有 `shareLink` 契约，支持将单文件 HTML 或多文件前端产物（含图片/CSS/JS/字体构建包）一键发布为可分享 HTTPS 站点，支持版本更新与一键撤回。
   - **Track 2（用户自有云全栈托管）**：当用户需要后端 API / 数据库 / 登录认证时，通过 OAuth 连接器一键部署至用户自己的托管平台（如 Vercel / Cloudflare Pages+Workers+D1 / Supabase），明确数据主权、计费与合规边界。
2. **可编辑成片级视频工作台（Declarative Video Timeline IR + Multi-Engine Audio + Partial Re-render）**：
   - 引入声明式时间线清单 `VideoProjectManifest`（JSON 源码即真相），将「分镜规划 → 单次总预算确认 → 并行生成/动效渲染 → 多引擎配音+字幕对齐 → FFmpeg 合成 MP4」串为确定性管线。
   - 在预览面板提供轻量化「分镜卡片式」人机交接（换单个镜头、改字幕/旁白文案、调 BGM 音量、只重渲染脏分镜），不做重型专业剪辑软件（Premiere/DaVinci）。

```mermaid
flowchart TD
  subgraph Web["Web 交付物双轨发布"]
    HtmlApp["单文件 HTML / 多文件 Vite 构建包"] --> Mode{"需要后端 / DB / 登录？"}
    Mode -->|"否（展示页 / 互动看板 / 表单工具）"| Track1["Track 1：Neo 静态站点托管 (升级 shareLink 支持 bundle + 版本撤回)"]
    Mode -->|"是（全栈应用 / 持久数据）"| Track2["Track 2：User-Owned Cloud Deploy (OAuth 授权部署至 Vercel / Cloudflare / Supabase)"]
    Track1 --> ShareUrl["可分享 HTTPS 链接 + 版本历史"]
    Track2 --> LiveUrl["用户自有云线上 URL + 环境变量安全注入"]
  end

  subgraph Video["可编辑成片级视频工作台"]
    Brief["用户目标 / 脚本文案"] --> Manifest["VideoProjectManifest (分镜 / 动效 / 旁白 / 字幕 / BGM)"]
    Manifest --> Budget["单次汇总报价确认 (替代逐镜头弹窗)"]
    Budget --> Assets["并行素材层：AI 视频片段 + HTML/SVG 动效卡 + 多引擎 TTS (带时间戳)"]
    Assets --> Compose["确定性合成器 (FFmpeg：转场 / 字幕烧录 / 音轨混音 / 1080p MP4)"]
    Compose --> StudioUI["轻量化分镜微调卡 (改文案 / 换单镜 / 脏分镜增量重渲染)"]
  end
```

---

## 3. 方案对比

### 3.1 Web 交付物托管发布方案

| 维度 | 方案 A：保持单文件本地 HTML + 25MB 单文件 `share.llmxy.xyz` | 方案 B：Neo 自建多租户全栈 PaaS（托管用户容器 + 数据库 + 自定义域名） | 方案 C（推荐）：双轨制——Neo 托管多文件静态包 + 全栈走用户自有云 OAuth 部署 |
|---|---|---|---|
| 交付能力天花板 | 无法交付带图片/多页的站点，更无全栈应用 | 最高，与 Manus 2.0 同级 | 静态展示/看板零门槛秒发；全栈应用直接落用户自有云 |
| 安全、滥用与合规成本 | 极低 | 极高（钓鱼站/挖矿/用户数据泄露连带责任、高额云账单与运维） | 可控：静态包无服务端执行面 + 严格 CSP/体积/TTL；全栈计算与数据归用户自有云账号 |
| 用户数据主权与可带走性 | 本地文件可带走 | 强锁定在 Neo 平台 | 100% 标准代码仓 + 部署配置，用户随时可脱离 Neo 自行维护 |

**推荐理由**：选 **方案 C**。在当前团队规模下，自建多租户全栈 PaaS 的安全/风控/合规成本远高于收益；双轨制既立刻解决 90% 非程序员「多文件网站/交互作品集一键发链接」的刚需，又让需要数据库和登录态的 10% 全栈需求通过标准 OAuth 部署到用户自己的云账号。

### 3.2 视频成片与编辑体验方案

| 维度 | 方案 A：仅保留 `propose_video_ops` 单片段生成 | 方案 B：在桌面端自研完整多轨 NLE（类剪映/Premiere） | 方案 C（推荐）：声明式 `VideoProjectManifest` + 确定性 FFmpeg/动效合成 + 轻量化分镜卡片微调 |
|---|---|---|---|
| 交付物完整度 | 只有 5–12s 无声/单镜头碎片，离「可直接用的视频」差很远 | 完整，但工程量极大且偏离 cowork 定位 | 完整成片（30s–3min，含分镜+旁白+字幕+BGM+片头片尾），非程序员直接可用 |
| 成本与可控性 | 每次生成反复弹窗，多镜头体验破碎 | 工具复杂，用户学习成本高 | 一次展示整片总预算与每镜明细，确认后并行执行；修改单镜只重跑脏分镜，不重复花钱 |
| AI 友好度 | 难以连贯修改 | GUI 状态难被 Agent 读写 | Manifest JSON 是唯一真相，人与 Agent 改同一份结构化项目文件（对齐 `ADR-040` Locator 思路） |

**推荐理由**：选 **方案 C**。把视频当成「结构化可增量编译的交付物」而非一次性盲盒，与 Neo 的文档增量编辑（`DocEdit`）、幻灯片生成（`slidesGenerator`）架构哲学完全一致。

---

## 4. 核心合同与技术设计

### 4.1 Web 双轨发布合同

1. **Track 1（静态站点 Bundle 升级）**：
   - 新增 `publish_static_site` 工具（向后兼容 `shareLink.ts` 单文件接口）：将构建目录打成清单校验的静态包（校验仅含允许的静态 MIME、拦截可执行脚本/敏感 `.env`、总包体积上限可配置如 50MB），上传至分享服务获取带版本号的预览 URL。
   - 保留 `publishedVersions` 历史、TTL 预设与一键撤销（revoke），并支持按 `ArtifactLocator`（`ADR-040`）在原链接上原地更新新版本（不让用户每次微调都重新发新链接）。
   - **安全红线**：静态托管站点强制独立沙箱域名（与 Neo 主站隔离，防同源 Cookie 窃取）+ 禁索引开关（`X-Robots-Tag: noindex` 默认开启，防用户内部材料被搜索引擎收录）。
2. **Track 2（全栈 OAuth 一键部署）**：
   - 首批支持目标：Vercel（前端 + Serverless API）与 Cloudflare Pages/Workers（+ 可选 D1/Supabase 连接器）。
   - 严格走「**部署前摘要确认卡**」（展示目标云账号、项目名、将注入的环境变量键名不含值、预计产生的计费档位），用户显式确认后才调用部署 API，且将部署动作标记为外部副作用（受防重放护栏保护）。
   - 生成产物附带标准 `README` 与部署回执（线上 URL、管理后台链接、本地开发命令），交付到用户可见界面时不暴露裸 CLI 报错栈（`AGENTS.md` §1）。

### 4.2 视频项目清单（`VideoProjectManifest`）与多引擎 TTS 合同

1. **`VideoProjectManifest`（v1 契约，`src/shared/contract/videoProject.ts`）**：
   - `aspectRatio`（`16:9` / `9:16` / `1:1`）、`resolution`、`fps`
   - `scenes[]`：每镜包含 `sceneId`、`kind`（`'ai-clip' | 'motion-card' | 'image-kenburns'`）、`durationSec`、`visualSpec`（prompt / model / HTML 模板卡）、`narration`（文案 + 音色 + 语速）、`subtitleStyle`、`transitionIn`、`assetHash`（用于脏检测与缓存复用）
   - `bgm`（可选本地/内置免版权音轨 + ducking 避让参数）
2. **统一报价与成本护栏**：
   - 保持 `proposeVideoOps.ts:96-116` 的 **fail-closed 成本确认红线**（未确认/无 renderer/超时 → 绝不花钱）。
   - 整片合成前按 `scenes[]` 中需新生成（`assetHash` 未命中缓存）的 `ai-clip` 与 TTS 字符数汇总单次总预估费用（`estCny` + 分镜明细），用户一次确认后并行渲染；后续微调单镜仅对脏分镜计费与确认。
3. **多引擎 TTS 路由（替换单一 `glm-tts` 硬编码）**：
   - 抽象 `TtsProviderAdapter`，常量集中放 `src/shared/constants/`（遵守 `AGENTS.md` §5.1）：
     - 保留现有 Zhipu `glm-tts` 适配器（兼容存量配置）；
     - 扩展多语种/高自然度引擎（如 MiniMax Speech / DashScope CosyVoice / OpenAI TTS / ElevenLabs，按用户已配 Key 自动路由）；
     - 输出统一携带音频文件 + 估算/原生字句时间戳（用于精准生成 `.srt` 字幕并与分镜时长自动对齐，避免「画面播完旁白还没念完」）。
4. **合成与轻量化人机交接**：
   - 合成层通过本地 FFmpeg（或可选 headless Chromium 录屏渲染 HTML/SVG `motion-card`）做确定性剪辑、转场、BGM 自动压低（audio ducking）与字幕烧录，产出标准 H.264/AAC MP4。
   - 预览面板新增分镜卡片栏：非程序员可直接点击某镜改字幕/旁白文案、切镜头素材、一键「仅重生成这一段」，写回同一 `VideoProjectManifest` 并触发增量重合成。

---

## 5. 待拍板决策（Decision Needed）

| 编号 | 决策点 | 选项 | 推荐 | 影响面 |
|---|---|---|---|---|
| D1 | Track 1 静态站点托管是否升级现有 `share.llmxy.xyz` 服务还是独立新域 | A：升级现有分享服务支持多文件 bundle + 独立内容子域；B：直接对接 Cloudflare R2/Pages 作为静态站点承载 | **A 或 B（需部署侧核对现有分享服务改造成本与隔离域名）** | 决定静态站点能否做到「零账号秒发 + 隔离同源风险」 |
| D2 | Track 2 全栈一键部署的首个官方目标平台 | A：Vercel；B：Cloudflare Pages/Workers；C：两者并列 | **A（Vercel）优先，预留 B 接口** | 与仓库现有 `vercel-api` 生态一致，Next/Vite/API 零配置体验最好 |
| D3 | 视频动效卡（片头/数据图/产品 UI 演示）渲染技术路线 | A：复用已有 Playwright Chromium 逐帧渲染 HTML/CSS/SVG + FFmpeg 合成；B：引入完整 Remotion 依赖 | **A 先行（零重型新依赖，复用现有 Playwright 资产）** | 控制安装包体积与许可复杂度，同时覆盖 80% 商业汇报/产品宣传片动效需求 |
| D4 | 本地 FFmpeg 分发方式 | A：检测系统 FFmpeg，缺失时走已有 Env Assist（`ADR-090`）引导或按需下载静态二进制到运行资产目录；B：直接打进 Tauri 安装包 | **A（按需落运行资产目录）** | 避免桌面端安装包暴涨 60–100MB |
| D5 | TTS 第二/第三优先接入引擎 | A：DashScope CosyVoice + MiniMax Speech（中文自然度高，且与现有视频模型同 provider key）；B：OpenAI TTS + ElevenLabs | **A 优先 + B 同步建适配器接口** | 复用用户已有阿里云/MiniMax 密钥，无需多配一把新 Key |
| D6 | 成片视频单次自动预算上限（硬闸） | A：默认整片 ≤ 12 镜 / 预估费用 > 阈值强制二次提示；B：不设镜数上限 | **A** | 防止模型幻觉一次规划 40 个镜头导致高额视频生成费用 |

---

## 6. 施工刀切分（Wave 3B，待本 ADR 拍板后派单）

| 单号 | 内容 | 推荐施工方（黄金分工） | 依赖 |
|---|---|---|---|
| `N-STUDIO-HOST-1` | 抽象 `TtsProviderAdapter` + 多引擎 TTS 路由（保留 `glm-tts`，新增 CosyVoice / MiniMax / OpenAI 适配器，常量进 `src/shared/constants/`）+ SRT 时间戳对齐 + 单测 | **云端 Linux 沙箱** | 本 ADR 拍板 |
| `N-STUDIO-HOST-2` | 定义 `VideoProjectManifest` 契约 + 脏分镜 hash 缓存 + 单次汇总报价确认 + 确定性 FFmpeg 合成管线（含 HTML `motion-card` 帧渲染与 audio ducking） | **云端 Linux 沙箱** | `N-STUDIO-HOST-1` |
| `N-STUDIO-HOST-3` | 预览面板轻量化分镜卡片微调 UI（改旁白/字幕/单镜重做，所有文案进 `src/renderer/i18n/` 并过 `check-copy.mjs`）+ Playwright E2E | **云端 Linux 沙箱** | `N-STUDIO-HOST-2` |
| `N-STUDIO-HOST-4` | Track 1 多文件静态站点打包校验器（MIME/体积/敏感文件拦截）+ `publish_static_site` 工具 + 原地更新版本契约（服务端升级在部署侧联调） | **云端编码 + 部署侧联调** | 本 ADR 拍板（D1） |
| `N-STUDIO-HOST-5` | Track 2 全栈一键部署适配器（Vercel OAuth + 部署前确认卡 + 环境变量脱敏回执 + 外部副作用护栏） | **云端编码 + 本机 OAuth 实测** | 本 ADR 拍板（D2） |

---

## 7. 风险与回滚

- **静态托管滥用与 XSS/同源风险**：Track 1 托管站必须运行在与 Neo 主站完全隔离的沙箱域名，并强制禁用 `eval`/高危头与默认 `noindex`；上传前静态扫描拦截 `.env` / 私钥 / 超限文件。
- **视频生成计费失控风险**：严格沿用 `confirmGenerationCost` fail-closed 机制，整片预算与单镜重渲染预算均须显式确认，未确认绝不触发付费 API；取消信号实时中止未派发镜头。
- **回滚**：`publish_static_site`、`VideoProjectManifest` 与新 TTS 引擎均为增量能力，不破坏现有单文件 `shareLink.ts`、单片段 `propose_video_ops` 与 `glm-tts` 存量路径。
