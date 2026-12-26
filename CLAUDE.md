# Agent Neo / Code Agent

Agent Neo 是产品名，`code-agent` 是仓库历史名。这个文件主要给本仓库里的开发协作工具读取，面向浏览者的入口见 `README.md` 和 `docs/architecture/repo-map.md`。

@AGENTS.md

## 项目语义

- **框架**: Tauri 2.x + React 19 + TypeScript

当我提到 'code agent'、'ai-code-agent' 或 'coda agent' 时，指的是本地项目 `code-agent`，产品名是 Agent Neo。

**Workbench 语义**：提到 "workbench" 指聊天主链路的能力工作台（`ConversationEnvelope` + `InlineWorkbenchBar` + Turn Timeline），与 `TaskPanel`（sidecar 深度控制面）职责分离。聊天能完成的动作不要求先打开 TaskPanel。详见 `docs/architecture/workbench.md`（ADR-011 Chat-Native Workbench，决策表见 docs/ARCHITECTURE.md）。

## 按需查阅
- 架构决策见 docs/ARCHITECTURE.md。私有 PRD、内部策略、wiki/ 和 raw/ 留在本地，使用 /wiki 时遵循当前工作区规范。
- 代码、测试、安全和性能细则见 .claude/rules/ 对应分册。验收与交付遵循 AGENTS.md 第 6 节，无人值守工人遵循任务书施工环境。
- 架构或产品决策通过 ADR 交负责人。实现、验证和证据整理由执行者完成。

## 调试指南
- 单测不能代替真机验收。按 .claude/rules/testing.md 排查降级、资源缺失和夹具偏差。

## 提交纪律
- 遵循 AGENTS.md 第 6 节，报告实际计数和证据档位。全量以 CI 为准，未跑全量须注明范围。
- 常用命令见 package.json 的 scripts。类型检查用 `npm run typecheck`，本机快门用 `npm run gates:fast`，队列工人按施工环境执行。

## 发版

发版、本地 dogfood 打包、Dev 测试包多槽（NEO_SLOT）、renderer 热更新、`.env` 读取顺序、本地数据库的完整流程在 `docs/dev/local-dev-reference.md`，要做这几件事时先读它。几条不能踩的线留在这里：

- 仅明确授权的发布者可推发版 tag（`git push origin v<version>`），签名、公证、上传都在 CI 的 `.github/workflows/release.yml`；不要本地 `cargo tauri build`。发布说明写 `docs/releases/v<version>.md`，文案规则见上面那份文档。
- 本地 dogfood 默认打 Dev 测试包（Agent Neo Dev.app），不碰生产 Agent Neo.app；构建、安装、启动只走 `scripts/run-dev-slot.sh`，新 worktree 先 `bash scripts/worktree-bootstrap.sh <树路径>`。
- `.env` 读取命中第一个就停：`~/.code-agent-dev/.env` 存在时不会回退读生产 `~/.code-agent/.env`，按本地参考文档将获准的开发凭据配置到目标 Dev 槽，禁止复制生产密钥。
- 本地数据库：`~/.code-agent/code-agent.db`。
