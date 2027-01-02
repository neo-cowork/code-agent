# AGENTS.md — AI 工人的约束

> 本文件给在仓内开工的 AI 工人（Claude Code / Codex / GLM 等 CLI agent）读，是机器读的硬约束。
> 面向人的叙述在 `README.md`（产品）、`CLAUDE.md`（沟通与发版）、`docs/ARCHITECTURE.md`（架构索引）；两边互相引用、不重复。
> 每条断言带仓内出处（`路径` 或 `路径:行号`）；读到与代码不符的，以代码为准并报回给派单方，不要静默照抄本文。
> 无人值守队列（mini 工人机）派来的单：任务书末尾的「施工环境 / Build environment」段与本文件冲突时，以任务书为准（例如只 commit 不 push、不走 ship、不跑 gates:fast / gates:local）。

## 1. 这是什么产品

Agent Neo 是本地优先的人机协作（cowork）产品：用户给目标，Neo 编排 AI 执行、验证、整理，交付**能直接用的产物**——网页、设计稿、演示稿、视频、看板、文档——而不是一段文字回复（`README.md:3-5`）。它不是 IDE / AI 编程助手；用户默认是非程序员，工程黑话、命令行前提、裸报错栈不许直接怼到用户脸上。仓库代号 `code-agent` 是历史名，产品名 Agent Neo。

## 2. 技术栈与版本

版本一律以 `package.json` 与 `package-lock.json` 为准，不许凭记忆写版本号。查不到的两点：typecheck 走 typescript7（`npm:typescript@7` native preview，`package.json` 的 `typecheck` script）；包管理器只用 npm（`packageManager` 字段），别用 pnpm。新 provider / 模型 / 超时 / 价格只加在 `src/shared/constants/`，然后引用，见 §5 第 1 条。

## 3. 目录结构与职责

一级目录导览见 `docs/architecture/repo-map.md`，`src/host` 领域归属见 `src/host/README.md`，分层见 [HLD 目录结构](docs/ARCHITECTURE.md#目录结构)。

三端入口：

| 端 | 入口 | 说明 |
|---|---|---|
| 桌面 | `src-tauri/src/main.rs` | Rust 壳启动内嵌 webServer，加载 `http://localhost:8180`（`src-tauri/tauri.conf.json:8`） |
| Web / 服务 | `src/web/webServer.ts` | HTTP/SSE server；构建产物 `dist/web/webServer.cjs` 是 `package.json:7` 的 main |
| Renderer | `src/renderer/index.tsx` | Vite root 固定 `src/renderer`（`vite.config.ts:75`） |
| CLI | `src/cli/index.ts` | bin `code-agent` / `neo` → `dist/cli/index.cjs`（`package.json:8-11`） |

## 4. 前后端规范

- **边界**：业务逻辑只在 `src/host/`；`src/renderer/` 做呈现与交互；跨端共享的类型、常量、协议一律放 `src/shared/`（[HLD 目录结构](docs/ARCHITECTURE.md#目录结构)）。改 `src/shared/**`、`src/web/webServer.ts`、`src/host/platform/**` 这类协议文件时两端必须对称（`REVIEW.md:12`）。
- **IPC 消费**：通道与签名真源是 `src/shared/ipc/handlers.ts`（`IpcInvokeHandlers`）与 `src/shared/ipc/channels.ts`；领域通道「一个领域一个通道、action 参数分发」（`src/shared/ipc/domains.ts:10,13`）。renderer 统一走 `src/renderer/services/ipcService.ts`（window bridge 的类型安全封装）或 `src/renderer/services/typedInvoke.ts`（dev 态带 schema 校验），不各自手拼 fetch。Skill 域的范例是 `src/renderer/services/invokeSkillIPC.ts`：只读路径 `invokeSkillIPC`（失败吞为 undefined）、动作路径 `invokeSkillIPCOrThrow`（必须把真因抛给 UI）。
- **store**：Zustand，一域一 store，全在 `src/renderer/stores/`（清单 `docs/architecture/frontend.md:380` 起；范例 `src/renderer/stores/appStore.ts`）。跨组件状态进 store，不散落组件；store 里引用常量走 `@shared/constants`（`src/renderer/stores/appStore.ts:21-26` 的 import 是范例）。
- **i18n（文案不许硬编码）**：renderer 用户可见文案一律进 `src/renderer/i18n/`（按域拆 zh/en 文件，`src/renderer/i18n/index.ts` 聚合），组件里不写裸中文串。文案 lint 门是 `scripts/check-copy.mjs`：营销压力词（轻松/一键/只需/立即体验）与错误省略号基线为 0；工程黑话走逐词棘轮上限（`JARGON_WORD_CEILINGS`，未列出的词上限 0），任一词计数超上限即判失败、`process.exit(1)`——存量按上限封顶，只拦新增违规。host 错误不许新增裸中文文案——用稳定 code，由 renderer i18n 翻译（`scripts/host-chinese-error-ratchet.mjs`）。
- **用户面术语**：叫「插件」，不叫「能力包」（范例 `src/renderer/i18n/capabilityHub.ts:9` `tabPlugins: '插件'`）。host 存量错误串里还有旧词（`src/host/plugins/pluginRegistry.ts:189` 起），那是待清存量不是先例，新文案不许沿用。
- **密钥**：API key 不进源文件与 diff；桌面端存系统钥匙串（keytar，`package.json:223`）。密钥与脱敏细则见 `.claude/rules/security.md`。

## 5. 禁改边界

每条先写为什么。触碰前先读对应出处。

1. **常量唯一源**：provider/模型默认值、API 端点、超时、价格、上下文窗口、目录名、降级链等禁止在业务代码写字面量——多处维护必漂移（价格表错一次就是计费事故）。全量对照表见 `.claude/rules/typescript.md`「禁止硬编码」，机器门 `scripts/check-hardcoded-models.sh`。
2. **DB 时间戳**：写 `updated_at` 的方法必须支持可选时间戳参数，禁止直接 `Date.now()`——云端同步必须保留远端原始时间戳（`.claude/rules/typescript.md`，`REVIEW.md:19` 是审查项）。
3. **shell 安全档**：`getShellSafetyMode()` 全平台默认 `strict`（`src/host/security/commandSafety.ts:52`），lenient 只剩环境变量显式开启——不许加回平台分支默认；该默认被 `tests/security/commandSafety.test.ts` 钉死。
4. **棘轮与基线只降不升**：knip / eslint / host-chinese-error / check-copy / tsc-tests 等基线数字（如 `scripts/knip-ratchet-baseline.json`）调大 = 让门变瞎，ai-review 判 Important（`REVIEW.md:23`）。
5. **不许削弱既有检查**：删或放宽 `expect`、加 `skip`/`only`、断言改恒真、改别的单立下的验收断言 → Important（`REVIEW.md:23`）。
6. **未上线模块不加 legacy / fallback / 兼容分支**（`REVIEW.md:26`）。
7. **审批/沙箱/权限改动不许放宽默认**：deny 改 allow、加白名单、跳过确认、扩大可写路径 → Important（`REVIEW.md:18`）。Codex 沙箱与交叉验证默认关闭，仅环境变量显式启用（`.claude/rules/security.md`）。
8. **不落敏感信息**：凭据、token、真名、绝对家目录路径不进 diff、测试夹具、快照、截图文件名、证据档（`REVIEW.md:17`）；公开文档里用户路径以 `~` 代替。
9. **新模块只导出真有人 import 的形式**：不顺手 `export default`、不塞进 barrel 再导出——无消费方就是 dead export，knip 棘轮必报（`REVIEW.md:25`）。
10. **熔断不碰**：`~/.ship/disabled` 是用户紧急刹车，存在时自动化全停，不许删除或绕过。

## 6. 门与提交纪律

- **验收范围**：验收通过就进入授权交付，额外改进另列。无新失败、变更或疑点不重复可选检查。下列本机门和 PR 门照常执行。无人值守队列见文首，按施工环境只提交不推送，不在 mini 启动全仓门。
- **专项验证**：UI 改动核真实界面，协议与共享类型核调用双方，安全、计费及协议等高风险变更保留独立多模型审查。按需读 `.claude/rules/testing.md`，尤其是危险评测隔离和浏览器进程回收。
- **提交前**：按功能点核对 git diff --check、--stat 和实际差异，包含暂存区。只提交本单文件。

- **本机门**：交付前 `npm run gates:fast`（`scripts/gates-fast.mjs`，人工定义快子集；预算两层：每格硬上限 + 整跑 170 秒上限，见 `scripts/lib/gates-fast-policy.json`，常态 30–80 秒，产出绑定 HEAD/tree 的 JSON 回执落 `.reports/gates-fast/`；`ship pr` 在 push 前会自己再跑一遍并核回执，回执不绑当前 HEAD、有 gate `failed`、超 180 秒都拒）。`npm run typecheck` 交付前跑一次且必过，中途按需；改动文件的单测 `npx vitest run <文件>` 必跑。全量 43 格 `npm run gates:local`（`scripts/gates-local.mjs`）保留为显式诊断入口，**不再是交付前置**——全量权威门是 PR 上的 CI（ADR-064 过渡，2026-09-06）。汇报贴快门那行「✓ gates:fast passed required local preflight … receipt=<id>」。
- **PR 门**：GitHub Actions，`.github/workflows/swarm-ci.yml`（smoke + full，merge gate），另有 provider-symmetry、repository-structure 等专项工作流（`.github/workflows/`）。改了代码的 PR 由另一家模型按 `REVIEW.md` 审（ai-review 提交状态，一条 Important 就拒合；分歧走 `--dispute` / `--arbitrate`，不许打地鼠）。纯文档改动 ship 自动标 docs-only 不进审查（`REVIEW.md:42`）。PR 描述必填测试证据与档位勾选（`.github/PULL_REQUEST_TEMPLATE.md`）。
- **迭代审计与防循环熔断**：
  - **终审基线冻结（Frozen Golden Suite）**：进入终审收口时冻结已通过的回归基线集。终审仅对「冻结基线失败」与「相对父提交/`origin/main` 的新增回归（`new_regressions > 0`）」一票否决；审计新造、改动前后两版均原本未覆盖的长尾边角统一降级为 `Known Limitation / Follow-up`（与 `REVIEW.md`「新保护不完备但不比基线差 → Nit」同口径），不阻塞放行。
  - **收敛 vs 振荡双指标熔断**（不按纯轮次一刀切）：正常收敛（缺陷数严格下降且 `new_regressions == 0`）不拦截；仅命中任一振荡/低效信号时熔断：① 同模块连续 2 轮出现 `new_regressions > 0`（修 A 破 B）；② 连续 2 轮冻结基线全绿但仍因审计新造长尾被拒（移动球门）；③ 同模块连续 3 轮脱离实机验证只做纯词法/正则补丁。
  - **分级处置**：熔断后默认先「止损封板 + 记录 `Known Limitation` + 切回实机验证」；仅当主路径高频缺陷仍压不住时，才升级架构改造或人工拍板。
- **ship 硬规**：推分支、开 PR、合并 main 一律走机器级命令 `ship`（`ship --help` 看全量）。串行合并队列 = 无冲突 + CI 全绿 + 不落后 main（落后自动 update-branch 重验，最多 3 轮）。门失败时禁止放行，先诊断并按项目上限修复复验，禁止手工 `git push origin main`、`gh pr merge`、`--force` 类绕过；同因连挂 2 次转人工。
- **汇报格式**：测试证词后加一行 `证据档位：<档位组合>`，四档定义在 `docs/testing-evidence-classes.md`；只有 static-contract + hermetic-protocol 时不许说「已验证」。汇报写清实际跑了哪些测试和计数（通过 / 失败 / 跳过）；本机没跑全量就直说，全量以 PR 上的 CI 为准。
- **多 agent 并行**：认领前 `git fetch origin`，工作分支基于 `origin/main` 新建；更新本地 main 只允许 `git merge --ff-only origin/main`，拒绝 ff 说明本地 main 已脏，另起分支不要 forward-fix。push 后在交接里写明 `git rev-parse HEAD` 的 sha，接力以 sha 对齐。PR 验收绑定被测 HEAD，合并后验收绑定目标主线基线及包含它的构建，发版核对发布版本与制品，逐层核对产物指纹；禁止拿本地残留构建、renderer 热更新缓存、旧安装包下验证结论。
- **桌面包启动红线**：禁止直接 exec `*.app/Contents/MacOS/code-agent-tauri`——沙箱里拿不到 WindowServer，`_RegisterApplication` abort 必崩（2026-09-25 实录）。构建+安装+启动只走 `scripts/run-dev-slot.sh`；`open` 被沙箱拦就把启动交回用户终端。细则见 `docs/dev/local-dev-reference.md`「本地 dogfood 打包」。

## 7. 按任务需要查

环境：

- 新 worktree 先 `bash scripts/worktree-bootstrap.sh <树路径>`：node_modules、sidecar 二进制都是 gitignored，缺了 vitest/tsc 会假红。`node -v` >= 24（`package.json:381`）。

碰到对应的改动再读，不用每单通读：

- 产品定位与产品取舍原则：`docs/PRODUCT.md`
- 威胁模型与安全红线：`docs/SECURITY.md`（编码级凭据与代理细则见 `.claude/rules/security.md`）
- 写或改 TypeScript：`.claude/rules/typescript.md`（末尾有硬编码 grep 自检）
- 写或改测试：`.claude/rules/testing.md`
- 性能相关：`.claude/rules/performance.md`
- 发版、本地打包、Dev 槽：`docs/dev/local-dev-reference.md`

模块级验收清单（改动对应子目录非纯文档/纯单测代码时按对应清单实测，非 Claude 工人按路径显式查阅）：

| 改动路径 | 模块验收清单 |
|---|---|
| `src-tauri/` | `src-tauri/.claude/skills/verify/SKILL.md` |
| `packages/mobile/` | `packages/mobile/.claude/skills/verify/SKILL.md` |
| `packages/bridge/` | `packages/bridge/.claude/skills/verify/SKILL.md` |
| `packages/relay/` | `packages/relay/.claude/skills/verify/SKILL.md` |
| `extension/` | `extension/.claude/skills/verify/SKILL.md` |
| `src/cli/` | `src/cli/.claude/skills/verify/SKILL.md` |

提交前：

- 动了用户可见文案跑 `node scripts/check-copy.mjs`。
- `git diff --check`，再用 `git diff --stat` 核对改动范围，行数异常的逐行看。
- 每完成一个功能点就提交，不积攒。
- 不按纯轮次一刀切：正常收敛（缺陷数严格下降且 `new_regressions == 0`）继续收口；同因连续 2 轮修复失败或命中 §6 振荡熔断信号时，先止损封板、记录 `Known Limitation` 并切回实机验证，主路径仍压不住再升级架构改造或人工拍板。

## 8. 云端沙箱（Antigravity Remote Agents / Codex Cloud / Grok Build）施工补充

本节仅适用于在 Linux 云端容器中执行的异步任务；与本机 macOS / mini 无人值守队列差异如下：

- **环境初始化**：Node >= 24（云端容器若默认 Node 22 且预装 `/opt/nvm`，先 `nvm install 24.15.0` 并更新 `/opt/nvm/current` 软链）+ `npm`（禁止 `pnpm`）。冷启动依赖与 Playwright 浏览器安装命令见 `.agents/environment.json`：含 `--replace-registry-host=registry.npmmirror.com`（只替换 lockfile 中的 `npmmirror` 主机以避免 npm 12 触发 `EALLOWREMOTE`，**禁止使用 `always`**，否则会把 `file:packages/internal/exceljs-unzipper` 等本地路径误改写为 `https://registry.npmjs.org/...` 导致 `E404`）、`npm rebuild node-pty`（`node-pty` 无 Linux prebuild，供 PTY 单测与 Playwright `webServer` 使用）及 `npm run rebuild-native:system`。
- **环境变量与密钥**：常规开发、单测、静态门、快照回放与无头 Playwright E2E 均**无需外部 LLM API Key**；Linux 无头容器设置 `CI=true`、`CODE_AGENT_KEYCHAIN_DISABLED=1`、`CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1`、`OS_SANDBOX_ENABLED=false`。禁止向云端沙箱注入 Apple/Tauri 签名、OSS、Supabase/Vercel 生产发版密钥。
- **云端负责范围**：Web / Host / Renderer / CLI / `vercel-api` 的编译、类型检查、单测、门禁与 **Playwright E2E**（`npm run verify:browser-runtime`、`npm run test:swarm:e2e` 及对应 `test:e2e:*`）。**不处理** `src-tauri/` 打包签名与 macOS 原生能力（Computer Use、Dev 槽、Mail/Calendar/Reminders），涉及此类条款在 PR 说明中标明待本机验收。
- **强制验证闭环**：提 PR 前必须在云端跑通 `npm run typecheck`、改动涉及的 `npx vitest run <目标>`、受影响的 Playwright E2E（若改动涉及 UI/交互）以及 `npm run gates:fast`（云端不受 mini 16G 限制，不再跳过快门；若云端容器未挂载私有输入仓导致 `gates:fast` 在 `inputs` 格红灯，不许修改或绕过 `gates:fast`，改为逐格跑完其余非私有快门并在 PR/汇报中如实注明，全量以 PR CI 为准）。失败允许自动修复最多 2 轮；超限则停止提 PR 并汇总原始报错。
- **分支与合并红线**：从 `origin/main` 拉取新分支作业，只允许推送功能分支并创建 PR，**严禁直接推送或合并 `main`**；禁止把任何密钥、Token 或个人绝对路径写入仓库或提交记录。
