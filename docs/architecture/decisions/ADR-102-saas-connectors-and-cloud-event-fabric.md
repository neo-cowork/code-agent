# ADR-102：一线 SaaS 连接器体系与云端事件驱动织网

- 状态：**已接受**（2027-01-02 拍板：D1=A, D2=B, D3=A, D4=B 覆盖推荐 [一刀切强制 HMAC 验签], D5=B 覆盖推荐 [直接原生 Push：Gmail Pub/Sub + Graph Webhook], D6=B）
- 单号：`N-CONNECTOR-EVENT-FABRIC-ADR`（只定合同，不改执行代码）
- 基线：`origin/main@3553dabe`
- 相关：[ADR-042](./ADR-042-mcp-oauth-authorization.md)（远程 MCP OAuth，已接受）、[ADR-050](./ADR-050-mcp-secret-reference.md)（`secureref:` 凭据引用，已接受）、[ADR-051](./ADR-051-capability-center-connector-user-scope.md)（连接器用户级落点，已接受）、[ADR-066](./ADR-066-egress-domain-allowlist-and-secret-sentinel.md)（出网白名单，待拍板）、[ADR-081](./ADR-081-execution-environment.md)（执行环境一等对象，已接受）、[ADR-082](./ADR-082-cloud-cron-approval.md)（云端定时审批停车，已接受）、[ADR-085](./ADR-085-cloud-connector-auth.md)（云端连接器授权）、[ADR-087](./ADR-087-cloud-run-ledger.md)（云端 run 账本，已接受）、[ADR-089](./ADR-089-web-channels-desktop-only.md)（通道账号管理边界，已接受）

## 决策记录（2027-01-02 拍板）

- **D1 = A（按推荐）**：飞书读写 + Gmail/GDrive + Slack + Linear 先行，M365 第二批。
- **D2 = B（按推荐）**：先支持 BYO Client ID + 官方只读审过后再放开写 scope，同步推进官方 OAuth App 审核。
- **D3 = A（按推荐）**：云端事件触发（`trigger: 'event'`）与交互/cron 共用每用户在飞配额 2（事件优先级低于交互 `manual`）。
- **D4 = B（覆盖推荐）**：云端 Webhook 一刀切强制 HMAC 验签，不保留历史无签名订阅兼容期。
- **D5 = B（覆盖推荐）**：邮件类 SaaS 事件（Gmail / M365）直接采用原生 Push（Gmail Pub/Sub + Microsoft Graph Webhook Subscription），不走云端轮询过渡。
- **D6 = B（按推荐）**：保持原只读 `lark` 不变，新增/升级写工具集需显式二次确认开启并独立记入 `readOnlyTools` 之外。

---

## 1. 背景与现状锚点

2026–2027 年一线 cowork 产品（Claude Cowork、ChatGPT Work、Manus 2.0）已默认打通 Gmail / Google Drive / Microsoft 365 / Slack / Linear / Notion / CRM 等云端办公套件，并支持「云端事件驱动（Webhook / 邮件 / 通道消息到达即在云端自动唤醒执行，无需合盖前本机在线）」。

反观 Agent Neo 在 `origin/main@3553dabe` 的现状：

| # | 现状事实 | 代码锚点 |
|---|---|---|
| 1 | 原生连接器（Calendar / Mail / Reminders / Photos）全部走 AppleScript，仅 `platform === 'darwin'` 注册；Windows/Linux/云端完全不可用 | `src/host/connectors/registry.ts:18-41` |
| 2 | Google OAuth 仅覆盖 `google-calendar`（单个 `calendar.events` scope），源码注释明确禁止直接扩 scope 塞入 Gmail，且未建 Gmail / Drive 独立 descriptor | `src/host/connectors/oauth/googleCalendarOAuth.ts:3-29` |
| 3 | 内置 MCP 目录中飞书（`lark`）将 `LARK_TOOLS` 锁死在 6 个只读工具，且目录中缺少 Gmail / Google Drive / Microsoft 365 / Slack / Linear / CRM 等官方 OAuth 连接器 | `src/shared/constants/mcpCatalog.ts:275-306` |
| 4 | 入站通道插件仅内置 `http-api` / `feishu` / `lark` / `telegram`，缺少 Slack、Email-inbound、Microsoft Teams 等主流团队协作入口 | `src/host/channels/channelManager.ts:892-984` |
| 5 | 事件型触发源（`event` 调度）全量钉在本机：邮件源靠本机每 30–60s 轮询 Apple Mail（`CronMailPoller`），Webhook 靠云端中继排队再由在线桌面拉取；中继 v1 **不校验 HMAC 签名头**，仅靠 URL `?token=` 鉴权 | `src/host/cron/cronMailPoller.ts:1-13`；`docs/architecture/cron-webhook-relay.md:98-116` |
| 6 | `CloudCronScheduler` 显式拒绝所有 `event` 调度上云，直接抛 `CLOUD_CRON_EVENT_SCHEDULE_UNSUPPORTED`（原因：触发源在本机，上云永远等不到事件） | `src/host/services/cloudRun/cloudCronScheduler.ts:12-13`、`:32-35` |
| 7 | `ADR-087` 确立了四条云端触发（`manual`/`cron`/`channel`/`delegate`）统一过 `CloudRunLedger.admit`，但尚未为云端事件（`webhook` / `saas-event`）定义统一 `admit` 入口与签名校验合同 | `docs/architecture/decisions/ADR-087-cloud-run-ledger.md:70-86` |

---

## 2. 目标与架构图

1. **跨平台一线 SaaS 连接器体系**：打破 macOS AppleScript 绑定，基于现有 `ADR-042`（远程 MCP OAuth）+ `ADR-050/051`（`secureref:` 与用户级落点）建立标准化的 **SaaS 连接器接入框架**，按「读/写分离 + 最小权限 scope + 显式风险分级」分批交付一线办公套件。
2. **云端事件驱动织网（Cloud Event Fabric）**：解除「合盖就失联」瓶颈——让云端原生事件源（已验签 Webhook、云端通道、SaaS Push/Webhook/云端轮询）直接经由 `CloudRunLedger.admit` 触发云端执行；写副作用沿用 `ADR-082` 云端停车审批与外部副作用恢复护栏（防崩溃重放）。
3. **强制 Webhook 签名与抗注入边界**：把 `cron-webhook-relay` 从「URL token only」升级为支持标准 HMAC 验签 + 时间窗抗重放 + untrusted 定界块，确保外部事件不可伪造、不可直接注入指令。

```mermaid
flowchart LR
  subgraph Sources["外部 SaaS 与事件源"]
    GWS["Google Workspace (Gmail / Drive / Calendar)"]
    M365["Microsoft 365 (Graph Mail / Calendar / OneDrive)"]
    Slack["Slack / Feishu (读写分级)"]
    Tracker["Linear / GitHub / Sentry Webhooks"]
  end

  subgraph Auth["凭据与授权层 (ADR-042 / 050 / 051)"]
    OAuth["Per-Service OAuth Descriptors (最小 scope / 读写独立)"]
    Vault["SecureStorage + Cloud Short-Lived Token Broker (ADR-081)"]
  end

  subgraph Fabric["Cloud Event Fabric"]
    Verify["HMAC 验签 + 时间窗抗重放 + Schema 归一化"]
    Dedupe["幂等键去重 + 合批限频 (BoundedDedupe + Window)"]
    Ledger["CloudRunLedger.admit (ADR-087 账户配额与 FIFO)"]
  end

  subgraph Exec["执行与审批闭环"]
    CloudExec["Cloud Worker (isolated / session-bound)"]
    Park["ADR-082 停车审批 (桌面 / 手机 / 飞书)"]
  end

  Sources --> Verify --> Dedupe --> Ledger --> CloudExec
  OAuth --> Vault --> CloudExec
  CloudExec -->|"写操作 / 外部副作用"| Park
```

---

## 3. 方案对比

### 3.1 SaaS 连接器实现形态

| 维度 | 方案 A：逐个手写内置 REST Connector（`src/host/connectors/`） | 方案 B：全面绑定第三方聚合 iPaaS（Composio / Pipedream） | 方案 C（推荐）：Remote-MCP 优先 + 一等 OAuth Provider Descriptor 混合架构 |
|---|---|---|---|
| 开发与维护成本 | 高（每家 SaaS 的分页、限流、API 版本演进都需自维护） | 低，但引入高额按调用计费、供应链风险与隐私合规隐患 | 中：官方已有高质量 Remote MCP 的（Linear / Notion / Sentry / GitHub / Slack 等）直连 Remote MCP + `ADR-042` OAuth；高频核心办公套件（Gmail / Google Drive / M365 / 飞书读写）提供受控一等工具契约 + 最小 scope |
| 读写权限边界控制 | 极强（精确到每个工具的 `replaySafety` 与审批级） | 弱（聚合层工具集粗粒度） | 强：无论内置还是 Remote MCP，统一走能力中心「只读预设 vs 读写升级」两档注册 |
| 跨端复用（桌面 + 云端） | 天然跨 macOS/Windows/Linux/Cloud | 依赖三方云 | 天然跨全平台，且与 `ADR-081` 云端短期令牌签发兼容 |

**推荐理由**：选 **方案 C**。严格遵守 `googleCalendarOAuth.ts:19-20` 的产品边界——**绝不**通过静默拉宽旧连接器 scope 来塞入 Gmail，而是按服务拆分独立 OAuth Descriptor（`google-gmail`、`google-drive`、`m365-graph`、`slack`、`linear`、`feishu-rw`），每个连接器默认以「只读」起手，写能力作为显式升级项进入审批与副作用护栏。

### 3.2 云端事件触发（解除 `CLOUD_CRON_EVENT_SCHEDULE_UNSUPPORTED`）

| 维度 | 方案 A：继续把所有 `event` 调度锁死在本机 | 方案 B：无条件放开所有 `event` 上云 | 方案 C（推荐）：按事件源分类路由——云端原生源直入 `CloudRunLedger.admit`，本机独占源保留本机 |
|---|---|---|---|
| 用户体验 | 笔记本合盖后 Webhook/邮件/Slack 自动化全部停摆 | Apple Mail 等本机源上云后会静默永远不触发（正是当前拦截原因） | Webhook / 飞书 / Slack / Gmail / M365 / Linear 可 7×24 云端运行；Apple Mail/Photos 明确标注「仅这台电脑」 |
| 配额与账本一致性 | 不经云端账本 | 容易绕过 ADR-087 每用户配额 2 | 新增 `trigger: 'event'` 统一经 `CloudRunLedger.admit`，受账户验证、配额 2、FIFO 队列、可靠终态全套约束 |

**推荐理由**：选 **方案 C**。既尊重 `cloudCronScheduler.ts:12-13` 的原始防呆设计（不把本机 Apple Mail 误放上云），又把真正的云端事件源解放为 7×24 云端自动化。

---

## 4. 核心合同与安全设计

### 4.1 第一波 SaaS 连接器范围与读写分级

| 连接器 | 接入形态 | 只读档（免审批可进无人值守） | 读写升级档（默认 `ask` + 外部副作用护栏） |
|---|---|---|---|
| `google-gmail` | 独立 OAuth Descriptor（`gmail.readonly` / `gmail.compose` 独立授权，不碰 `google-calendar`） | 搜索/读取邮件、线程摘要 | 创建草稿、标记标签（发送邮件单独高危确认） |
| `google-drive` | 独立 OAuth Descriptor（`drive.readonly` / `drive.file`） | 搜索/读取 Docs/Sheets/Slides/文件 | 仅限创建/修改本应用授权文件（`drive.file`，禁全盘写） |
| `feishu` / `lark` | 复用官方 `@larksuiteoapi/lark-mcp` + 区分 `readonly` 与 `readwrite` 两个 profile | 保持现有 6 个只读工具不变（零破坏） | 新增显式 opt-in 写工具集（写文档、多维表格写入、发消息），写工具不入 `readOnlyTools` |
| `slack` | OAuth + Remote MCP / Channel 插件双向打通 | 读频道历史、搜索消息、线程上下文 | 发消息/回复（入站支持云端 Channel 触发） |
| `linear` | Remote MCP（`ADR-042` OAuth）+ Webhook 事件源 | 读 Issue/Project/Cycle | 创建/更新 Issue、评论 |
| `m365` | Microsoft Graph OAuth（Mail / Calendar / OneDrive 独立 scope） | 读邮件、日程、文档 | 创建草稿、日程事件（满足 Windows 企业用户跨平台刚需） |

### 4.2 Webhook 强制验签与云端事件合同

1. **验签升级（覆盖 `cron-webhook-relay.md:98-99`）**：
   - 每个云端 Webhook 订阅必须绑定 `signaturePolicy`：支持主流标准验签器（`hmac-sha256` 通用、`github` `X-Hub-Signature-256`、`linear` `Linear-Signature`、`sentry` `Sentry-Hook-Signature`、`slack` `X-Slack-Signature` + 5 分钟时间窗、`feishu` 签名校验）。
   - `secret` 以只写方式存云端安全存储（与现有 hook token 同级，仅存密文/哈希，支持 rotate），验签失败返回 HTTP `401` 且不进入队列。
   - **兼容策略**：已存在的旧版 URL-token-only 订阅允许在迁移窗内继续运行并在 UI 显示「建议启用签名校验」提示，但**新建**云端事件型 Webhook 订阅若选用了已知 provider 模板则默认强制开启对应 HMAC 验签。
2. **统一云端 `admit` 合同**：
   - 扩展 `ADR-087` `CloudRunTrigger`：`manual | cron | channel | delegate | event`。
   - 幂等键：`clientMessageId = event:<jobId>:<deliveryId>`（防 Webhook 重试产生重复 run）。
   - 合批与限频：沿用本地 `CronEventTrigger` 的合批窗口、冷却时间与每小时上限，避免外部告警风暴打爆用户云端配额与 token 账单。
   - 载荷安全：事件体严格进入 untrusted 定界块，禁止事件载荷直接覆盖任务 prompt 或提升工具审批档位（遵守 `ADR-067` 防来源铸造原则）。
3. **云端凭据边界（衔接 `ADR-081`）**：
   - 桌面个人保险库长期 Refresh Token 不直接下发给云端执行容器；云端事件 run 由账户级 Token Broker 按 `jobId` 绑定的最小 scope 签发短期 Access Token（仅对绑定 `apiHosts` 有效，配合 `ADR-066` 出网哨兵）。

---

## 5. 待拍板决策（Decision Needed）

| 编号 | 决策点 | 选项 | 推荐 | 影响面 |
|---|---|---|---|---|
| D1 | 第一波连接器上线顺序 | A：飞书读写 + Gmail/GDrive + Slack + Linear 先行，M365 第二批；B：含 M365 全量同步开发 | **A** | 国内高频（飞书）+ 国际高频（Google/Slack/Linear）先闭环，减少 OAuth 应用审核阻塞 |
| D2 | Google / Microsoft OAuth 应用审核与 Client ID 归属 | A：Neo 官方申请生产级 OAuth App（含敏感 scope 审计）；B：先支持 BYO Client ID + 官方只读审过后再放开写 scope | **B 先行，同步推进 A 审核** | Google `gmail.*` 属于 Restricted Scope，需 CASA Tier-2 审计，B 可避免研发被审核周期卡死 |
| D3 | 云端事件触发（`trigger: 'event'`）的并发配额池 | A：与交互/cron 共用每用户在飞配额 2（ADR-081/087）；B：事件触发单开独立配额 1 | **A（共用配额 2，但事件优先级低于交互 `manual`）** | 遵守 ADR-081 已拍板配额红线，且不饿死用户前台对话 |
| D4 | 云端 Webhook 历史无签名订阅的退场策略 | A：新订阅默认要求验签，旧订阅保留兼容提示 90 天；B：一刀切强制验签 | **A** | 避免破坏现有 Sentry/Linear 用户已配置的 URL |
| D5 | 邮件类 SaaS 事件（Gmail / M365）云端监听方式 | A：云端增量轮询（按 HistoryId / DeltaLink，60s 级）；B：原生 Push（Gmail Pub/Sub + Graph Webhook Subscription） | **A 先行（单租户/轻量无 Pub/Sub 运维负担），架构预留 B 接口** | 复用既有 watermark + dedupe 模型，快速上线 |
| D6 | 飞书写权限的暴露方式 | A：在原 `lark` 条目内加勾选开关；B：保持原只读 `lark` 不变，新增/升级需显式二次确认开启写工具集并独立记入 `readOnlyTools` 之外 | **B** | 保证现有无人值守 cron 只读飞书行为零回归 |

---

## 6. 施工刀切分（Wave 3B，待本 ADR 拍板后派单）

| 单号 | 内容 | 推荐施工方（黄金分工） | 依赖 |
|---|---|---|---|
| `N-CONN-FABRIC-1` | Webhook HMAC 验签器集合（通用 HMAC-SHA256 + GitHub/Linear/Sentry/Slack/Feishu）+ 时间窗抗重放 + 完整单测 | **云端 Linux 沙箱** | 本 ADR 拍板 |
| `N-CONN-FABRIC-2` | `CloudRunLedger` / `CloudCronScheduler` 扩展 `trigger: 'event'` 准入合同（按事件源分类校验：云端源放行过 `admit`，本机源明确拦截）+ 单测 | **云端 Linux 沙箱** | 本 ADR 拍板、ADR-087 |
| `N-CONN-FABRIC-3` | 一等 OAuth Descriptor 扩展：`google-gmail`、`google-drive`（最小 scope 读写分离 + 独立测试，不改动 `google-calendar` 边界） | **云端编码 + 本机 OAuth 实测** | 本 ADR 拍板 |
| `N-CONN-FABRIC-4` | 飞书读写分级配置 + Slack 入站通道与连接器（含 `ChannelManager` 注册与 `mcpCatalog` 更新） | **云端编码 + 本机联调** | 本 ADR 拍板 |
| `N-CONN-FABRIC-5` | Linear / M365 Graph 连接器接入 + 能力中心 UI 读写分级标识与 i18n（过 `check-copy.mjs`） | **云端编码 + Playwright E2E** | `N-CONN-FABRIC-3` |
| `N-CONN-FABRIC-6` | 部署侧云端 Webhook Relay 验签上线 + Cloud Token Broker 集成（衔接 ADR-081/066） | **本机 + 部署侧集群** | `N-CONN-FABRIC-1`、`N-CONN-FABRIC-2`、ADR-081 |

---

## 7. 风险与回滚

- **OAuth Scope 过度授权风险**：任何新增 OAuth Descriptor 必须像 `googleCalendarOAuth.ts:21` 一样内置静态 `allowedScopes` 白名单并配单测锁死，防止运行时通过参数扩大权限。
- **Webhook 告警风暴与账单失控**：所有云端事件触发强制经过合批窗口、每小时运行上限和 `CloudRunLedger` 配额门，超限丢弃/合批并向用户发送摘要告警，禁止无限刷单。
- **回滚**：云端 `event` 调度准入受服务端特性开关保护，关闭即恢复 `CLOUD_CRON_EVENT_SCHEDULE_UNSUPPORTED` fail-closed 行为；各新增连接器在能力中心独立启停，不影响既有 macOS 原生连接器与只读飞书预设。
