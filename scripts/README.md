# 脚本目录约定

`scripts/` 同时服务开发、构建、发布、验收和运维。根层保留稳定入口与历史兼容文件，新增脚本优先进入明确子目录。

| 目录 | 用途 |
|------|------|
| `nightly/` | 按私档 cases 执行夜跑、采证、生成离线验收包与回写缺陷 |
| `acceptance/` | 真实 App、浏览器、外部服务和产物闭环验收（含 `acceptance/windows-realrun/` Windows 已安装包 GUI 取证入口，用法见 `docs/testing/windows-gui-realrun.md`） |
| `ci/` | GitHub Actions 和本地都可运行的轻量治理门 |
| `perf/` | 性能基线、浏览器 harness 和长会话烟测 |
| `security/`、`pii/` | 安全扫描、敏感信息和 PII 工具链 |
| `observability/` | 监控、dashboard 和 telemetry 运维脚本 |
| `lib/` | 多个脚本复用的无副作用模块 |
| `runtime-assets/` | 按需下载组件的构建输入（如编译、签名 whisper-cli），产物交给根层 `build-runtime-assets.mjs` 打包 |
| `claude-e2e/` | Claude Code 专属兼容验收 |
| `neo-drive/` | 按元素操作、按状态等待地驱动 Neo（无头/真机）的验收工具与基准场景，用法见 `docs/testing/neo-drive.md` |

## 根层文件保留条件

根层脚本至少满足一项：

- 被 `package.json`、Tauri 配置或多个 workflow 作为稳定入口直接调用；
- 是跨域构建、发布或验证的总编排器；
- 为兼容已发布命令保留固定路径。

`gen-native-dep-manifest.mjs` 是 package scripts 与 macOS x64 / Windows 构建 workflow 共用的
原生依赖清单稳定入口；其共享 Tauri 资源映射放在 `lib/tauri-resource-path.mjs`。
`verify-native-manifest.mjs` 是 macOS / Windows 发版门共用的清单与原生文件闭包校验入口。

当前模型注意力固定开销由 `attention-budget-ratchet.mjs` 与同目录显式基线文件共同守门，
经 `gates:local` 调用；任何提额都要在基线理由中留下产品决策。

Renderer 英文计数文案由 `i18n-plural-ratchet.mjs` 守门，作为 package scripts 与
`gates:local` 共用的稳定入口，禁止 `(s)` 和未走 plural pair 的硬复数。

Neo 用户旅程 React commitCount 由 `perf-journey-ratchet.mjs` 与同目录显式基线守门：
PR 时 `gates:fast` 按路径各占 1 个文件槽（共享产品路径只挂最敏感的那条旅程），合入 main 后 swarm-ci 全量复跑。计数上升红、下降绿；收紧基线是手工 `node scripts/perf-journey-ratchet.mjs --tighten`（只降不升）。CI 任务有意留在裸 `ubuntu-24.04` runner 上运行，不进容器（Playwright 容器内 Chromium 在 `long-session` 读出 14 vs 基线 13，见 PR #3330）。脚本输出的 `commit-trace` 与 `environment` 行记录逐次提交与运行环境，后续若再评估容器化须先据此比对差异。

一次性迁移、局部调试和新验收脚本不要继续平铺到根层。迁移已有脚本时先保留薄兼容入口，确认 package scripts、workflow 和文档引用全部切换后再删除。

## 命名

- `check-*`：静态检查或治理门，失败应返回非零退出码。
- `verify-*`：验证构建产物、部署或运行合同。
- `*-smoke`：最小可运行链路。
- `build-*`：生成本地或发布产物。
- `release-*` / `publish-*`：正式发布链路，必须可诊断并保持 fail-closed。

仓库结构本身由 `scripts/ci/check-repository-structure.mjs` 校验。

## 文档漂移检查

运行 `npm run check:repository-structure`。同一个入口由 [仓库结构工作流](../.github/workflows/repository-structure.yml) 在每个指向 main 的 PR 和每次 main 推送时调用，无人值守分支也会执行。检查只读工作树，无需网络或模型。遇到错误会列出文件、行号或缺失的模块名，修正后重跑同一命令。

- 新增、删除或改名 `src/host` 一级目录时，在[源码地图](../docs/architecture/source-map.md)里同步维护对应表格行。
- [检查脚本](ci/documentation-drift.mjs) 扫描根 README、架构总览、架构目录直属 Markdown、手机端和内部评测包 README。它检查行内相对链接的目标和带反引号的仓库源码路径。引用源码请用仓库相对路径，引用包内文件可用相对链接。
- 对容易过期的数值，直接用声明片段作为链接文字，如 [`DEFAULT_SPAWN_DEPTH: 3`](../src/shared/constants/agent.ts)。在受检页面中，这种链接会核对目标 TypeScript 文件里的单行数值属性或导出常量。改值时一起核对上下文、单位与测试。
- 代码围栏、历史决策子目录、外部网址、页内锚点和自然语言结论不做自动比对。涉及权限、恢复、交付状态变化时，仍需对照执行分支与界面更新说明。诊断先看[任务指南](../docs/architecture/using-neo.md)。
