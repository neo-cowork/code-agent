# Agent Neo 威胁模型与安全原则（SECURITY.md）

> 本文件定义 Agent Neo 的信任边界、必须守住的安全红线，以及**不需要过度保守的正常操作范围**，供开发者与 AI 工人在实现和审查时对齐安全判断。
> 编码级凭据与代理细则见 `.claude/rules/security.md`，派生数据脱敏见 `docs/architecture/sensitive-data-guard.md`，高风险变更路径见根目录 `RISK-PATHS`。

## 1. 信任边界

系统以用户本机设备为中心，区分以下边界（`docs/ARCHITECTURE.md` §4）：

| 边界主体 | 信任等级 | 约束要点 |
|---|---|---|
| Agent Neo 进程（Tauri 壳 + 本地 `webServer` + SQLite） | 核心受信边界 | 凭据仅由 `SecureStorage` 按目的读取；本地 SQLite 存原文用于回放与搜索 |
| 外部 CLI 引擎 / 本机 MCP 子进程 / 浏览器与系统应用 | 同机非等价受信 | 即使运行在同一设备，也不自动继承 Neo 全部内部权限与密钥 |
| 远端模型 Provider / 远端 MCP / 飞书等连接器 / 云端控制面 | 外部不可控边界 | 仅发送任务所需上下文或已脱敏/元数据载荷；默认按外发面审查 |
| 网页 DOM / 外部文档 / 渠道入站消息 / 工具返回值 | **不可信输入** | 默认按潜在 Prompt Injection 与恶意内容处理，不得越权触发写操作或放宽授权 |

## 2. 必须守住的安全红线（不可放宽）

1. **敏感步骤结构性交回（ADR-088）**
   - 在屏幕控制（`mcp__cua-driver__*`）与浏览器接管路径上，**密码、验证码（2FA/OTP/CAPTCHA）、支付**永远不代执行，命中即交回用户亲手完成（`docs/architecture/sensitive-step-handback.md`）。
   - 被键入的敏感文本、按键内容与 `AXValue` 不得进入权限请求载荷、停车预览、通知、日志或审批台账。
2. **默认收紧，不自动放宽权限**
   - `getShellSafetyMode()` 全平台默认 `strict`（`src/host/security/commandSafety.ts`），禁止改回宽松默认。
   - Codex 沙箱与交叉验证默认关闭，仅由显式环境变量启用（`.claude/rules/security.md`）。
   - 严禁以「让流程跑通」为由把 deny 改 allow、扩大白名单、自动记住高危授权或从数据形态推断用户同意（`AGENTS.md` §5、`REVIEW.md`）。
3. **凭据与隐私零外泄**
   - API Key、token、私钥、真实姓名、绝对家目录路径不进源码、diff、日志、截图文件名、测试夹具和发布包（`scripts/release-security-scan.mjs`）。
   - 派生记忆、知识库采集、渠道入站、活动快照、导出与遥测等外发/派生面必须经过 `src/host/security/sensitiveDataGuard.ts` 及对应隐私防火墙脱敏（`docs/architecture/sensitive-data-guard.md`）。
4. **本地进程与通信隔离**
   - Bridge / Relay / 本地 Web 服务必须校验鉴权与来源，拒绝未授权跨站访问；发布包禁止夹带源码映射、开发资料与 `.env` 文件。

## 3. 非威胁范围（避免过度保守）

明确下列场景属于**正常预期行为**，不要因过度保守而无故拦截、降级或制造冗余弹窗：

- **用户已授权工作区内的常规读写与构建**：在受信任项目目录内读取代码、生成产物、运行项目测试与构建脚本属于核心工作流；不需要对每条只读查询或普通项目文件编辑加额外拦截。
- **本机原始会话落 SQLite**：本机 SQLite 保留会话原文用于搜索、回退和回放是既定架构；脱敏边界在派生面和外发面，不要擅自把本机主库原文抹花（`docs/architecture/sensitive-data-guard.md`）。
- **界面元素的公开元数据（label / role / appName）**：在交回卡和日志中展示「应用名 + 控件标签」（如「密码输入框」）是合法且必需的界面元信息，不等同于泄漏密码值本身。
- **Dev 槽与隔离工作树的本地验证**：按 `docs/dev/local-dev-reference.md` 使用 `scripts/run-dev-slot.sh` 与独立 `NEO_SLOT` 启动测试包是标准验证路径，不与生产数据混用。

## 4. 高风险路径与人工审批

触及根目录 `RISK-PATHS` 中任一路径（包括 `src/host/security/*`、`src/host/permissions/*`、`src/host/sandbox/*`、`src/shared/security/*`、`src/host/tools/permissionClassifier.ts`、`src/host/tools/toolExecutor.ts`、`src/renderer/components/PermissionDialog/*`、`src-tauri/permissions/*`、自动更新、CI 门禁工作流以及 `RISK-PATHS` / `REVIEW.md` 等审查规则文件）均判定为 `high` 风险档，必须经过独立审查与人工风险签字后方可合入。
