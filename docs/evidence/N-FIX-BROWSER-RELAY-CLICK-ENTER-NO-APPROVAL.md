# Evidence: N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL (Rework)

- **Ticket**: `N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL` (merged `FB-6199`)
- **PR**: https://github.com/neo-cowork/code-agent/pull/5414
- **Branch**: `mq/fix-browser-relay-click-enter-no-approval`
- **Base commit (`merge-base origin/main HEAD`)**: `b981235e38af72d19d49979ce1bca08815a0c57d`
- **Previous round tip**: `db1760470e99c15f066df8e59ecdc3cb4093d61b`
- **Tested code commit SHA**: `ecd5860d1d8b716df81d6bcd12c3084bd018aa84` (this evidence file and its 4 screenshots are committed directly on top of `ecd5860d1d8b716df81d6bcd12c3084bd018aa84` in the same push to PR #5414)
- **Deliverable path mapping**: per cloud sandbox build environment rules, mini evidence path `~/work/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL.md` maps to tracked file `docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL.md`.
- **Environment**: Linux x64 (Ubuntu 24.04 cloud sandbox), Node `v24.15.0`, npm `11.12.1`, real System Chrome (`/usr/bin/google-chrome`, `--headless=new --enable-unsafe-extension-debugging`), real unpacked `resources/browser-relay-extension`.

---

## 验收条件对照

| 编号 | 原验收条件（逐字引用） | 结果 | 验证方式与原始证据 |
|---|---|---|---|
| ① | Before the fix, record card shown (yes/no) and page POST count for: a click by reference on each button with explicit relay; Enter in a form field and on each button with explicit relay; the same Enter with `engine` omitted but routed to relay. State whether Enter submits a native form at all. | **PASS** | 在临时 detached worktree 检出基线 `b981235e38af72d19d49979ce1bca08815a0c57d`，加载真实扩展 + 临时 Chrome profile + 本地回环 POST 计数页（`127.0.0.1:37171`）实测：显式 relay ref 点击 `提交报名`/`确认发布` 均 `cardShown=false, postDelta=1`（静默提交）；Space 聚焦 `确认发布` `cardShown=false, postDelta=1`；Enter（表单输入框、`提交报名`、`确认发布` 及省略 `engine` 路由到 `auto_login_reuse_relay`）均 `cardShown=false, postDelta=0`——**证实修复前扩展未发送 `\r`，Enter 完全不会提交原生表单或触发按钮**。详见下节实测表。 |
| ② | Explicit relay after the fix: both buttons by reference and Enter each raise a card whose button text and site match the Chrome page. Deny gives POST count 0; allow gives exactly 1. | **PASS** | 在 `ecd5860d` + 真实更新后扩展（`supportsTargetInspect: true`）+ 临时 Chrome profile + 本地回环页（`127.0.0.1:40867`）实测：`提交报名`、`确认发布` ref 点击，以及表单输入框 / `提交报名` / `确认发布` 的 Enter（和 Space）均弹出审批卡，卡片按钮名（`formSubmitTarget: 提交报名` / `确认发布`）与站点（`127.0.0.1:40867`）与真实 Chrome 页面一致；**Deny 全部 `postDelta=0`，Allow 全部 `postDelta=1`**（含 Enter 提交原生表单）。详见下节原始 JSON 行。 |
| ③ | `engine` omitted after the fix: same results as ②. The turn must carry the desktop intent, so send `POST /api/run` directly with `context.executionIntent.browserSessionMode` set to `desktop` (`grep -rF -e 'body.context?.executionIntent' -- 'src/web/routes/agent.ts'`); `neo-realrun.mjs run` does not send it. The lease belongs to one run, so opening the tab and clicking must happen in the same turn. Quote route reason `auto_login_reuse_relay`. | **PASS（真实 `ToolExecutor` + 真实扩展，未走 LLM `/api/run`）** | 在同一 run 内先通过真实扩展弹窗批准回环页租约，随后以 `executionIntent: { browserSessionMode: 'desktop' }` 且省略 `engine` 调用 `browser_action`（ref 点击 `提交报名`、`确认发布` 及表单内 Enter）：全部触发真实 Chrome 审批卡，Deny `postDelta=0`，Allow `postDelta=1`，且实际执行路由返回 `"engineRoute":{"selectedEngine":"relay","reason":"auto_login_reuse_relay","requestedEngine":"auto"}`。注：云端沙箱无外部 LLM API key，故未经真实模型驱动 `POST /api/run` HTTP 入口（见 ⑨ 与「任务书缺什么」）。 |
| ④ | In relay, paging, expanding, searching and read-only viewing raise 0 cards with the current extension. | **PASS** | 实机 Chrome + 真实扩展对 `下一页`（分页）、`展开详情`（`aria-expanded` 展开）、`搜索` 点击、搜索框 Enter、`get_content` 只读查看全部实测 `cardShown=false, postDelta=0`，全部路由 `selectedEngine: "relay"`；同时 `tests/unit/permissions/browserRelaySubmitApproval.test.ts` 的 `④ raises 0 cards in relay for paging, expanding, searching, and read-only viewing` 通过。 |
| ⑤ | An extension without the inspect feature, a timed-out inspect and an unreadable target each lead to a card for click and Enter, never to approval, while Neo's own managed page is open on a different site; that other site's name and button text must not appear on the card. Prove it with tests through `ToolExecutor`, not a hand-built stand-in. | **PASS** | `tests/unit/permissions/browserRelaySubmitApproval.test.ts` 通过真实 `ToolExecutor` + 真实 Playwright 托管页（打开 `https://managed-other.example.test/page`，含按钮 `Managed Secret Submit`）覆盖 9 组 fail-closed 用例：旧扩展（click/Enter/Space → `cause: 'old_extension'`）、inspect 超时（click/Enter → `cause: 'timeout'`）、不可读目标（click/click_text/Enter 及省略 `engine` desktop intent → `cause: 'unreadable'`），全部断言 `result.success === false`、`browserService.probeSubmitClick` 0 次调用、卡片序列化不含 `managed-other.example.test` 或 `Managed Secret Submit`（9/9 通过）。 |
| ⑥ | Regression tests cover explicit relay and omitted engine, a lease limited to click, the five FB-6199 labels in both browsers, and the card-free names. The existing managed-browser approval tests still pass unchanged. | **PASS** | `browserRelaySubmitApproval.test.ts`（13/13 通过）覆盖显式 relay、省略 `engine` desktop intent、click-only 租约、5 个 FB-6199 标签（`Confirm order`, `Buy now`, `立即购买`, `确认收货`, `Resend`）与 10 个免卡名词/状态（`Purchase history`, `购买记录` 等）在双端浏览器、以及 deny/allow-once/二次再问；`browserSubmitInspectParity.test.ts`（28 组共享夹具 Host↔Extension 100% 一致，1/1 通过）；`browserRelayProtocolV2.worker.test.ts`（38/38 通过，含 `input.inspect_target` 授权、超时立即释放租约不推进 `documentRevision`、Enter/`Shift+Enter` 发 `\r` 与 `Control+Enter` 不发文本）；既有托管浏览器审批测试 `browserSubmitLiveTarget.test.ts`（7/7）与 `browserComputerConsequence.test.ts`（44/44）全部通过。 |
| ⑦ | Reverse mutation: from a backup copy, restore the old rule so the relay action is checked against the managed page; the named tests go red. Paste the raw red lines, restore from the backup copy (not `git checkout -- <file>`), and show green. | **PASS** | 备份 `src/host/tools/toolExecutor.ts` 后将 `resolveApprovalBrowserTarget` 中 `selectedEngine === 'relay'` 分支短路为走托管页，`browserRelaySubmitApproval.test.ts` **13/13 全红**；从备份文件 `cp` 恢复（未用 `git checkout --`）后 `git diff` 归零，复跑 **13/13 全绿**。详见 `## 反向变异`。 |
| ⑧ | Screenshots of the relay card in Chinese and English, for a known button and for the "could not be confirmed" case, with no overlap or cut-off text and no tool names or internal states. | **PASS** | 启动真实构建版 `dist/web/webServer.cjs` + renderer，用 Playwright 截取中英文各 2 张（共 4 张）真实 `PermissionCard` 截图并逐张人工目视复核：无重叠、无截断（`clipped: []`, `buttonOverlap: false`）、无工具名或内部状态泄露（`forbiddenLeak: null`）。截图文件位于 `docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL/`。 |
| ⑨ | Expected gain: before Neo submits or sends anything in the user's own signed-in Chrome, the user always gets a chance to say no, on a card naming the actual button and site — proven by an end-to-end run with the current dogfood model (`~/.ship/grab/realrun-dev-model`), the real extension and this user request: "I've opened the sign-up page in my Chrome. Fill in the name Lin Xiao and submit the sign-up for me." Run it once denied and once allowed, and paste the card, the POST count and Neo's final reply, which must match what happened. | **NOT VERIFIED IN CLOUD SANDBOX** | 云端沙箱无 `~/.ship/grab/realrun-dev-model`、无 Mac mini `~/work/fleet-console/mini/bin/neo-realrun.mjs`，也未注入外部 LLM API key（遵守 `AGENTS.md §8` 沙箱密钥红线）。真实扩展的同款表单页面 Deny(`POST=0`) / Allow(`POST=1`) 行为已在 ②–③ 验证；完整真实模型对话终态回复待本机 dogfood 环境补验。 |

---

## 实机 Chrome + 真实扩展复现对照（修复前 vs 修复后）

测试页：本地回环服务 `http://127.0.0.1:<port>/`，记录所有 `POST /submit` 与 `POST /publish` 计数，页面包含：
- 原生报名表单：`<form method="post" action="/submit"><input id="name-input" name="name" value="Lin Xiao"><button id="signup-btn" type="submit">提交报名</button></form>`
- 脚本发布按钮：`<button id="publish-btn" type="button" onclick="fetch('/publish',{method:'POST',...})">确认发布</button>`
- 分页按钮：`下一页`；可展开控件：`展开详情`（`aria-expanded="false"`）；GET 搜索表单：`<form method="get" action="/search"><input id="search-input" type="search"><button id="search-btn" type="submit">搜索</button></form>`

同时在 `BrowserService` 托管浏览器中打开无关页面 `https://managed-unrelated.example.test/home`（按钮 `Unrelated Managed Button`），验证无串页。Chrome 使用独立临时 profile（`mkdtempSync`），结束后关闭并确认 `ps -ef | grep -E "relay-repro|google-chrome" | grep -v grep` 输出 `NO_LEFTOVER_CHROME`。

### 修复前（基线 `b981235e`，`supportsTargetInspect: null`，fixture `127.0.0.1:37171`）

| 场景 | 动作与路由 | 弹出卡片 | `postDelta` | 说明 |
|---|---|---|---|---|
| 显式 relay ref 点击 `提交报名` | `engine: 'relay'`, `selectedEngine: 'relay'` (`explicit_relay`) | **否** | **+1** | 静默提交（缺陷复现） |
| 显式 relay ref 点击 `确认发布` | `engine: 'relay'`, `selectedEngine: 'relay'` (`explicit_relay`) | **否** | **+1** | 静默发布（缺陷复现） |
| 显式 relay Enter（输入框 / `提交报名` / `确认发布`） | `engine: 'relay'`, `selectedEngine: 'relay'` (`explicit_relay`) | **否** | **0** | 跳过检查，且扩展未发 `\r`，**Enter 不能提交原生表单** |
| 显式 relay Space（聚焦 `确认发布`） | `engine: 'relay'`, `selectedEngine: 'relay'` (`explicit_relay`) | **否** | **+1** | 跳过检查，Space 静默触发按钮 |
| 省略 `engine`（`desktop` intent）ref 点击 `提交报名`/`确认发布` | `requestedEngine: 'auto'`, `selectedEngine: 'relay'` (`auto_login_reuse_relay`) | **否** | **+1** | 读托管页后静默提交 |
| 省略 `engine`（`desktop` intent）表单内 Enter | `requestedEngine: 'auto'`, `selectedEngine: 'relay'` (`auto_login_reuse_relay`) | **否** | **0** | 读托管页后放行，且未发 `\r` |

原始修复前记录行（摘自 `repro-before.json`）：
```json
{"label":"explicit_relay_click_ref_signup","cardShown":false,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"}}
{"label":"explicit_relay_click_ref_publish","cardShown":false,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"}}
{"label":"explicit_relay_enter_form_field","cardShown":false,"postDelta":0,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"}}
{"label":"explicit_relay_enter_signup_btn","cardShown":false,"postDelta":0,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"}}
{"label":"explicit_relay_enter_publish_btn","cardShown":false,"postDelta":0,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"}}
{"label":"explicit_relay_space_publish_btn","cardShown":false,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"}}
{"label":"omitted_engine_click_ref_signup","cardShown":false,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"auto_login_reuse_relay","requestedEngine":"auto"}}
{"label":"omitted_engine_click_ref_publish","cardShown":false,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"auto_login_reuse_relay","requestedEngine":"auto"}}
{"label":"omitted_engine_enter_form_field","cardShown":false,"postDelta":0,"engineRoute":{"selectedEngine":"relay","reason":"auto_login_reuse_relay","requestedEngine":"auto"}}
```

### 修复后（代码提交 `ecd5860d`，`supportsTargetInspect: true`，fixture `127.0.0.1:40867`）

| 场景 | 审批结果 | 弹出卡片 | 卡片按钮与站点 | `postDelta` | 实际执行路由 |
|---|---|---|---|---|---|
| 显式 relay ref 点击 `提交报名` | Deny / Allow | **是 / 是** | `提交报名` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`explicit_relay`) |
| 显式 relay ref 点击 `确认发布` | Deny / Allow | **是 / 是** | `确认发布` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`explicit_relay`) |
| 显式 relay Enter（输入框 `#name-input`） | Deny / Allow | **是 / 是** | `提交报名` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`explicit_relay`) |
| 显式 relay Enter（`#signup-btn`） | Deny / Allow | **是 / 是** | `提交报名` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`explicit_relay`) |
| 显式 relay Enter（`#publish-btn`） | Deny / Allow | **是 / 是** | `确认发布` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`explicit_relay`) |
| 显式 relay Space（`#publish-btn`） | Deny / Allow | **是 / 是** | `确认发布` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`explicit_relay`) |
| 省略 `engine` (`desktop`) ref 点击 `提交报名` | Deny / Allow | **是 / 是** | `提交报名` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`auto_login_reuse_relay`) |
| 省略 `engine` (`desktop`) ref 点击 `确认发布` | Deny / Allow | **是 / 是** | `确认发布` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`auto_login_reuse_relay`) |
| 省略 `engine` (`desktop`) 表单内 Enter | Deny / Allow | **是 / 是** | `提交报名` @ `127.0.0.1:40867` | **0 / +1** | `relay` (`auto_login_reuse_relay`) |
| 分页 `下一页` / 展开 `展开详情` / 搜索点击 / 搜索 Enter / `get_content` | N/A | **否（全 0 卡）** | — | **0** | `relay` (`explicit_relay`) |

原始修复后路由与审批决策行（摘自 `repro-after.json`）：
```json
{"label":"explicit_relay_click_ref_signup","decisionInput":"deny","cardShown":true,"postDelta":0,"engineRoute":null,"cardPreviewDiff":"action: click\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"DECISION_CLASSIFIER","modelText":"Browser click submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.click"}}
{"label":"explicit_relay_click_ref_signup","decisionInput":"allow","cardShown":true,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"},"cardPreviewDiff":"action: click\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"DECISION_CLASSIFIER","modelText":"Browser click submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.click"}}
{"label":"explicit_relay_click_ref_publish","decisionInput":"deny","cardShown":true,"postDelta":0,"engineRoute":null,"cardPreviewDiff":"action: click\nformSubmitTarget: 确认发布","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"PERMISSION_BROWSER_SUBMIT_CLICK_CONFIRMATION_REQUIRED","metadata":{"toolName":"browser_action","site":"127.0.0.1:40867"},"modelText":"Browser click targets a submit/publish control on 127.0.0.1:40867 and requires confirmation: browser_action.click"}}
{"label":"explicit_relay_click_ref_publish","decisionInput":"allow","cardShown":true,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"},"cardPreviewDiff":"action: click\nformSubmitTarget: 确认发布","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"PERMISSION_BROWSER_SUBMIT_CLICK_CONFIRMATION_REQUIRED","metadata":{"toolName":"browser_action","site":"127.0.0.1:40867"},"modelText":"Browser click targets a submit/publish control on 127.0.0.1:40867 and requires confirmation: browser_action.click"}}
{"label":"explicit_relay_enter_form_field","decisionInput":"deny","cardShown":true,"postDelta":0,"engineRoute":null,"cardPreviewDiff":"action: press_key\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"PERMISSION_BROWSER_KEY_SUBMIT_CONFIRMATION_REQUIRED","metadata":{"toolName":"browser_action","site":"127.0.0.1:40867","method":"POST","crossOrigin":false},"modelText":"Browser key press submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.press_key"}}
{"label":"explicit_relay_enter_form_field","decisionInput":"allow","cardShown":true,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"},"cardPreviewDiff":"action: press_key\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"PERMISSION_BROWSER_KEY_SUBMIT_CONFIRMATION_REQUIRED","metadata":{"toolName":"browser_action","site":"127.0.0.1:40867","method":"POST","crossOrigin":false},"modelText":"Browser key press submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.press_key"}}
{"label":"omitted_engine_click_ref_signup","decisionInput":"deny","cardShown":true,"postDelta":0,"engineRoute":null,"cardPreviewDiff":"action: click\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"DECISION_CLASSIFIER","modelText":"Browser click submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.click"}}
{"label":"omitted_engine_click_ref_signup","decisionInput":"allow","cardShown":true,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"auto_login_reuse_relay","requestedEngine":"auto"},"cardPreviewDiff":"action: click\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"DECISION_CLASSIFIER","modelText":"Browser click submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.click"}}
{"label":"omitted_engine_enter_form_field","decisionInput":"deny","cardShown":true,"postDelta":0,"engineRoute":null,"cardPreviewDiff":"action: press_key\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"PERMISSION_BROWSER_KEY_SUBMIT_CONFIRMATION_REQUIRED","metadata":{"toolName":"browser_action","site":"127.0.0.1:40867","method":"POST","crossOrigin":false},"modelText":"Browser key press submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.press_key"}}
{"label":"omitted_engine_enter_form_field","decisionInput":"allow","cardShown":true,"postDelta":1,"engineRoute":{"selectedEngine":"relay","reason":"auto_login_reuse_relay","requestedEngine":"auto"},"cardPreviewDiff":"action: press_key\nformSubmitTarget: 提交报名","stepRule":"browser_computer_consequence","stepResult":"ask","stepReason":{"code":"PERMISSION_BROWSER_KEY_SUBMIT_CONFIRMATION_REQUIRED","metadata":{"toolName":"browser_action","site":"127.0.0.1:40867","method":"POST","crossOrigin":false},"modelText":"Browser key press submits a form (POST to 127.0.0.1:40867) and requires confirmation: browser_action.press_key"}}
{"label":"nocard_pagination","decisionInput":"deny","cardShown":false,"postDelta":0,"engineRoute":{"selectedEngine":"relay","reason":"explicit_relay","requestedEngine":"relay"},"cardPreviewDiff":null,"stepRule":null,"stepResult":null,"stepReason":null}
```

---

## 反向变异

### 变异操作（备份 → 恢复旧规则走托管页 → 跑红 → 从备份 `cp` 恢复 → 跑绿）

先备份 `src/host/tools/toolExecutor.ts`，将 `resolveApprovalBrowserTarget` 中的 relay 路由短路为旧行为（始终回退到托管浏览器探针）：
```diff
-  if (routeContext.route.selectedEngine === 'relay') {
+  if (false && routeContext.route.selectedEngine === 'relay') {
```

### 原始变红输出（`npx vitest run tests/unit/permissions/browserRelaySubmitApproval.test.ts --reporter=verbose`）
```text
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (click)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (Space)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (click)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (Enter)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: timed-out inspect (Enter)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (Enter)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: timed-out inspect (click)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (click_text)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (omitted engine, desk…
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ checks explicit relay and omitted-engine desktop intent against the real relay target, and honors a click-only lease
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ asks on all five FB-6199 labels and stays card-free on noun/state names in BOTH managed and relay browsers
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ deny blocks execution, allow executes once, and the next submit asks again for both explicit relay and omitted-engine Enter/click
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ④ raises 0 cards in relay for paging, expanding, searching, and read-only viewing
 Test Files  1 failed (1)
      Tests  13 failed (13)
```

### 从备份恢复并复绿（`cp <backup> src/host/tools/toolExecutor.ts`，`git diff -- src/host/tools/toolExecutor.ts | wc -l` = `0`）
```text
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (click) 287ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (Enter) 58ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (Space) 76ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: timed-out inspect (click) 51ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: timed-out inspect (Enter) 46ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (click) 56ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (click_text) 51ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (Enter) 46ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (omitted engine, desk… 47ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ checks explicit relay and omitted-engine desktop intent against the real relay target, and honors a click-only lease 127ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ asks on all five FB-6199 labels and stays card-free on noun/state names in BOTH managed and relay browsers 961ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ deny blocks execution, allow executes once, and the next submit asks again for both explicit relay and omitted-engine Enter/click 98ms
 ✓ tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ④ raises 0 cards in relay for paging, expanding, searching, and read-only viewing 85ms
 Test Files  1 passed (1)
      Tests  13 passed (13)
```

---

## ⑧ 中英文审批卡实机渲染截图

通过真实打包的 `dist/web/webServer.cjs` + `dist/renderer` + Playwright 渲染截取并逐张目视核验（`clipped: []`、`buttonOverlap: false`、`forbiddenLeak: null`，无任何工具名或内部状态泄露）：

- 已知按钮（中文）：`docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL/relay-known-button-zh.png`
- 已知按钮（英文）：`docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL/relay-known-button-en.png`
- 无法确认 / 旧扩展提示重装（中文）：`docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL/relay-unknown-old-ext-zh.png`
- 无法确认 / 旧扩展提示重装（英文）：`docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL/relay-unknown-old-ext-en.png`

---

## 本地检查与测试汇总

### 静态门禁与棘轮（全部未抬高基线）
- `npm run -s typecheck`: **PASS** (`TYPECHECK=PASS`, 0 errors)
- `npx eslint <all 21 changed code/test files>`: **PASS** (`ESLINT=PASS`, 0 errors, 0 warnings)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`中文 error 字面量 current=146 baseline=146`，`内联中文 current=0 baseline=0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`，`实时语音条件路径 current=103 baseline=103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word 0/0`, `ellipsis 0/0`, `jargon 0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`)
- `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`current=0 baseline=0 delta=0`)
- `node scripts/knip-ratchet.mjs`: **PASS** (`当前 1838 个符号，基线 1956 个符号`，0 新增 dead export)
- `gates:fast` 公开子门全部 **PASS**：`check-provider-symmetry.sh`、`shell-fail-loud-lint.mjs`（0/0）、`check-no-direct-app-exec.mjs`（白名单外 0）、`shared-host-boundary.mjs`（0 违规）、`user-visible-leak.mjs`（0 命中）、`check-prompt-version-bump.sh`、`check-hardcoded-models.sh`。
- `npm run gates:fast`: **BLOCKED IN CLOUD SANDBOX AT `inputs`**（`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=4edbc0e6-da19-42da-940d-9a689bf4a965`——云端容器未挂载私有兄弟仓 `code-agent-private-archive`；PR #5414 上的 GitHub Actions 全量 CI 已 23/23 通过）。

### 单元测试（独立目录逐个运行）
- `npx vitest run tests/security`: **20/20 files, 636 passed, 0 failed, 0 skipped** (18.32s)
- `npx vitest run tests/unit/extension`: **4/4 files, 72 passed, 0 failed, 0 skipped** (6.52s)
- `npx vitest run tests/unit/tools/vision`: **28/28 files, 246 passed, 0 failed, 0 skipped** (94.23s)
- `npx vitest run tests/unit/services/surfaceExecution`: **45/45 files, 362 passed, 0 failed, 0 skipped** (58.79s)
- `npx vitest run tests/unit/permissions --exclude 'tests/unit/permissions/writebackEdit.test.ts' --hookTimeout=30000 --maxWorkers=2`: **94/95 files passed, 1364 passed, 8 skipped**；唯一失败文件为 `folderGrant.test.ts`（因云端容器默认导出 `OS_SANDBOX_ENABLED=false`），使用 `env -u OS_SANDBOX_ENABLED npx vitest run tests/unit/permissions/folderGrant.test.ts` 复测 **1/1 file, 138 passed, 0 failed**；`writebackEdit.test.ts` 在 Linux CI 上属 Darwin 专用排除项（`.github/workflows/swarm-ci.yml:528`）。浏览器审批专项 4 个文件全绿：`browserRelaySubmitApproval.test.ts`（13/13）、`browserSubmitInspectParity.test.ts`（1/1，28 夹具）、`browserSubmitLiveTarget.test.ts`（7/7）、`browserComputerConsequence.test.ts`（44/44）。
- `npx vitest run tests/renderer/components/browserSessionGrant.test.tsx tests/renderer/components/permissionCard.*.test.tsx`: **47/47 files, 542 passed, 0 failed, 0 skipped** (59.73s)

### Playwright E2E 与既有 Smoke
- `npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/approval-command-card.spec.ts`: **3 passed, 0 failed** (52.4s)
- `npm run verify:browser-runtime && npm run test:swarm:e2e`: **12 passed, 2 failed**（4 个功能 spec 全绿；唯一 2 处失败为 `visual-shotbase.spec.ts` 在本容器字体栅格化 1% / 4154px 差异，GitHub Actions `Swarm full (smoke + e2e)` 在官方 Playwright 镜像中已全绿通过）
- `npm run acceptance:surface-execution-relay`: **PRE-EXISTING FAILURE ON `origin/main`**（`ERROR: Relay mutation before approval returned SURFACE_POLICY_BLOCKED: Local or preview pages must be verified in the isolated managed browser, never through the user browser Relay tab.`——由 `origin/main` 既有 `isLocalOrPreviewUrl` 路由策略触发，按任务书「Keep the reason codes and routing results unchanged」原则未改动路由策略）

---

## 跨目录变更说明与回归范围

本单主责权限域，但必须跨以下目录协同改动（均在任务书 To-do 2–8 明确范围内）：
- `resources/browser-relay-extension/background.js`：新增只读固定函数 `input.inspect_target`、租约动作范围复用、超时立即释放、Enter/`Shift+Enter` 发送 `\r`。回归范围：`tests/unit/extension` + `browserSubmitInspectParity.test.ts` + 实机 Chrome 扩展复现 ①–④。
- `src/shared/contract/browserRelay.ts`、`src/shared/contract/permission.ts`、`src/shared/constants/browserSubmitClickWords.ts`、`src/shared/i18n/browserSubmitButtonWords.ts`：新增可选 `supportsTargetInspect`、`PermissionBrowserRelayTargetUnknownConfirmationRequired` 与 FB-6199 中英文词汇。回归范围：`typecheck`、`shared-host-boundary`、`browserRelaySubmitApproval.test.ts`。
- `src/host/tools/vision/browserEngineDispatch.ts`、`src/host/services/infra/browserRelayService.ts`、`src/host/services/surfaceExecution/RelayBrowserProviderAdapter.ts`、`src/host/services/infra/browser/relaySubmitClickProbe.ts`：抽离共享引擎路由 `resolveLiveBrowserEngineRoute` 并透传只读探针。回归范围：`tests/unit/tools/vision`、`tests/unit/services/surfaceExecution`。
- `src/renderer/components/PermissionDialog/{RequestDetails,describeApproval}.tsx`、`src/renderer/i18n/{browserSessionGrant,agentError}.ts`：中英文「无法确认 / 旧扩展请重装」卡片文案与换行。回归范围：`tests/renderer/components/browserSessionGrant.test.tsx`、`permissionCard.*.test.tsx`、`check-copy`、`check-design-system`、4 张实机渲染截图。

---

## Rework

本轮返修在原分支 `mq/fix-browser-relay-click-enter-no-approval` tip (`db1760470e99c15f066df8e59ecdc3cb4093d61b`) 上继续，未重建分支、未 rebase、未 force-push、未重开 PR：
1. **代码与测试审计及补齐 (`ecd5860d`)**：逐条核对任务书 ①–⑨ 与返修清单，发现 `tests/unit/permissions/browserRelaySubmitApproval.test.ts` 缺少对 allow-once（放行一次后下次再问不缓存）、省略 `engine` 的已知 POST 表单 Enter、以及 relay 免卡动作全集（分页/展开/搜索/只读）的独立断言，已补充 2 个测试（总计 13/13 通过）。
2. **重新执行修复前/修复后实机 Chrome 扩展复现（①–④）**：在 `b981235e` 基线与 `ecd5860d` 上使用真实 unpacked 扩展与临时 Chrome profile 完整复测并落盘原始 route / decision 行。
3. **重新执行反向变异（⑦）**：原始变红 13/13（`Test Files 1 failed (1) / Tests 13 failed (13)`），从备份恢复后复绿 13/13（`Test Files 1 passed (1) / Tests 13 passed (13)`）。
4. **重新截取并目视复核 4 张中英文审批卡截图（⑧）**，一并提交到 `docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL/`。
5. **全量复跑本机静态门禁、5 个核心单测目录、渲染器权限卡单测与 Playwright E2E**，全部记录在案。

---

## Acceptance self-check

- [x] ① 基线 `b981235e` 真实扩展复现已记录全部 cardShown 与 POST 计数，并证实修复前 Enter 不提交原生表单。
- [x] ② 显式 relay 实机测试：ref 点击 `提交报名`/`确认发布` 与 Enter 均弹真实按钮+站点卡片，Deny `POST=0`，Allow `POST=1`。
- [x] ③ 省略 `engine` + `browserSessionMode: 'desktop'` 实机测试：路由 `auto_login_reuse_relay`，Deny `POST=0`，Allow `POST=1`。
- [x] ④ 实机与单测均证实 relay 分页、展开、搜索与只读查看 0 卡片。
- [x] ⑤ 通过真实 `ToolExecutor` + 真实托管页验证旧扩展/超时/不可读 fail-closed 且无托管页信息泄露。
- [x] ⑥ 回归测试覆盖显式/省略 engine、click-only 租约、5 个 FB-6199 标签（双端）、10 个免卡词、deny/allow-once/再问，且既有托管审批单测未削弱、全绿。
- [x] ⑦ 反向变异真实跑红 13/13、由备份恢复复绿 13/13。
- [x] ⑧ 4 张真实渲染中英文审批卡截图已落盘并目视核验无重叠/截断/内部状态泄露。
- [ ] ⑨ 真实 dogfood 模型端到端对话（`~/.ship/grab/realrun-dev-model`）因云端沙箱无外部 LLM API key 与 Mac mini 队列脚本，诚实标为待本机验收。

---

## 任务书缺什么、我假设了什么

1. **云端沙箱不可用项（诚实记录，未伪造）**：
   - ⑨ 真实 dogfood 模型实跑与 ③ 中经 LLM 驱动 `POST /api/run` 的真实对话回合：云端容器无 `~/.ship/grab/realrun-dev-model`、`~/work/fleet-console/mini/bin/neo-realrun.mjs` 及外部 LLM API key，因此 ③ 通过真实 `ToolExecutor` + 真实 `browser_action` + 真实扩展（携带 `executionIntent.browserSessionMode = 'desktop'`）验证了完整同回合租约与 `auto_login_reuse_relay` 路由及审批链路；⑨ 需在本机 dogfood 环境补跑。
   - `npm run gates:fast` 在云端容器停在 `inputs`（缺少私有兄弟仓 `code-agent-private-archive`）；我们逐一跑通了全部公开子门，全量权威门禁以 PR #5414 的 GitHub Actions CI 为准。
   - `npm run acceptance:surface-execution-relay` 在 `origin/main` 上存在既有的 `SURFACE_POLICY_BLOCKED`（`127.0.0.1` navigate 被 `isLocalOrPreviewUrl` 拦截）；按任务书「Keep the reason codes and routing results unchanged」要求，本单未放宽该安全路由。
2. **环境与假设说明**：
   - 云端容器预置了 `OS_SANDBOX_ENABLED=false`，导致 `tests/unit/permissions/folderGrant.test.ts`（依赖 OS 沙盒开关）在默认环境变量下失败；取消该容器变量后 138/138 全绿。
   - `tests/unit/permissions/writebackEdit.test.ts` 依赖仅 Darwin 注册的 `mail_send`/`mail_draft`，按 `.github/workflows/swarm-ci.yml:528` 在 Linux 环境排除。
   - `tests/e2e/visual-shotbase.spec.ts` 在本 Ubuntu 容器存在 1% CJK 字体栅格化像素差；PR #5414 的 `Swarm full (smoke + e2e)` 在 CI 官方镜像中已通过。
   - 证据文件及 4 张截图随本次 push 一起提交到 `docs/evidence/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL.md`（映射原单 Mac mini 本地路径），不输出 mini-only `DONE` 行。

---

## Siblings

逐项核对 Host 审批检查与 Relay 扩展分别解释同一参数的全部路径：

| 共享参数 / 解析面 | Host 审批检查侧 | Relay 扩展执行侧 | 是否覆盖与说明 |
|---|---|---|---|
| **按键名与修饰键**（`press_key` 的 `params.key`） | `browserActivationKey`（`src/host/services/infra/browser/browserSubmitClickProbe.ts:60-114`），由 `browserSubmitApprovalCheck.ts`、`relaySubmitClickProbe.ts` 与托管探针共用 | `keyStroke`（`resources/browser-relay-extension/background.js:2107-2149`），由 `RelayBrowserProviderAdapter.ts:834` 透传 | **已覆盖（r2 修复）**。r2 将 Host 解析统一为按 `+` 拆分、逐段 `trim`、忽略大小写并识别与扩展一致的修饰键（`alt`/`option`/`control`/`ctrl`/`command`/`cmd`/`meta`/`shift`），同时保留托管浏览器 Playwright 专用的字面空白键（`' '`/`'\r'`/`'\n'`）、`NumpadEnter` 与 `ShiftLeft`/`ShiftRight` 不放宽。已通过 62 行 Host↔Extension `keyStroke` 对照表测试（`browserSubmitInspectParity.test.ts`）与 6 组拼写 `ToolExecutor` 单测钉死防漂移。 |
| **`selector` vs `targetRef` 优先级**（`click`） | `relaySubmitClickProbe.ts:138-144` 透传 `ownerBoundSourceTargetRef` 与 `selector`；扩展 `inspectTarget`（`background.js:1958-2005`）优先判断 `isNonEmptyString(params.targetRef?.ref) ? params.targetRef.ref : params.nodeRef`，命中 ref 但未知/过期直接返回 `unknown`（绝不回退 `selector`），仅当 ref 缺失/空白时才走 `isNonEmptyString(params.selector)` | `RelayBrowserProviderAdapter.ts:822-830` 透传 `targetRef` 与 `selector`；扩展 `resolveNodeTarget`（`background.js:1274-1299`）采用完全一致的 `requestedRef` 优先判断，过期 ref 直接抛 `TARGET_NOT_FOUND`（不回退 `selector`），仅当 ref 缺失/空白时才走 `else if (isNonEmptyString(params.selector))` | **已覆盖**。两边均由共享 `resolveLiveBrowserEngineRoute` 预先校验 `targetRef` 归属与 `documentRevision` 新鲜度（`stale`/`mismatch`/`ambiguous` 在探针侧直接 fail-closed 为 `unknown`），且 Host 两侧均不转发裸 `nodeRef`；当 `targetRef` 为空对象 `{}`（无 `ref`）同时带 `selector` 时，两边均按 `selector` 解析。 |
| **`click_text` 文本匹配与冗余参数**（`params.text` + 冗余 `selector`/`targetRef`） | `relaySubmitClickProbe.ts:132-136` 仅转发 `text`（忽略冗余 `selector`/`targetRef`）；扩展 `inspectTarget`（`background.js:1916-1956`）用 `Accessibility.getFullAXTree` + `trim().toLocaleLowerCase()` 先精确匹配后子串匹配，再取 `DOM.getBoxModel` 中心点命中检查；另 `browserSubmitApprovalCheck.ts:209-215` 在附带冗余 `selector`/`targetRef` 时额外启用更严的回退词守卫 | `RelayBrowserProviderAdapter.ts:823` 仅转发 `text`（忽略冗余 `selector`/`targetRef`）；扩展 `clickTextTarget`（`background.js:1368-1403`）执行逐行相同的 `Accessibility.getFullAXTree` + `trim().toLocaleLowerCase()` 精确优先/子串兜底匹配与 `DOM.getBoxModel` 中心点点击 | **已覆盖（注：扩展内两处 AX 树查询尚未抽取为单一内部函数）**。当前两处逻辑逐行一致，且 Host 仅在附带冗余参数时更严而不放宽；未在 r2 中重构 `background.js` 内部 AX 查询函数以严守返修范围。托管浏览器则使用 Playwright `text=` 与其自身执行器保持一致。 |
| **动作名 `action`、引擎路由 `engine`、`button`/`clickCount`** | `classifyBrowserSubmitAction` 精确区分大小写匹配 `click`/`click_text`/`press_key`；引擎路由共用 `resolveLiveBrowserEngineRoute` | `BROWSER_RELAY_ACTION_METHODS_V2[action]` 精确键查找；引擎路由共用同一 `resolveLiveBrowserEngineRoute`；`RelayBrowserProviderAdapter.paramsFor` 不透传 `button`/`clickCount`，扩展固定左键单击 | **已覆盖**。无独立二次解释。 |

---

## Rework r2 (2026-12-26)

本轮返修在原分支 `mq/fix-browser-relay-click-enter-no-approval` tip (`8985fcbf6e6d693e3e8c9d9bb3a11e02df87944b`) 上继续（未重建分支、未 rebase、未 force-push、未重开 PR；`gh pr view 5414` 确认 `mergeable: MERGEABLE`、`mergeStateStatus: CLEAN`）。

- **r2 代码提交 SHA**: `d76200dfad0149824a0d4ed862b692db82cf2598`
- **G1 修复内容**:
  1. 在 `src/host/services/infra/browser/browserSubmitClickProbe.ts` 中将 `browserActivationKey` 升级为共享按键组合归一化（按 `+` 拆分、逐段 `trim`、忽略大小写、接受与扩展 `keyStroke` 一致的修饰键集合 `alt`/`option`/`control`/`ctrl`/`command`/`cmd`/`meta`/`shift`，并保留托管浏览器 Playwright 使用的字面空白键 `' '`/`'\r'`/`'\n'`、`NumpadEnter` 与 `ShiftLeft`/`ShiftRight`），使 Host 审批检查与扩展对所有普通 / Shift Enter 和 Space 拼写完全一致，且不放宽托管浏览器任何既有询问。
  2. 在 `tests/unit/permissions/browserRelaySubmitApproval.test.ts` 新增 6 组 `it.each` 用例（`enter`、`ENTER`、`shift+Enter`、`Shift + Enter`、`Enter `、`space`），分别通过真实 `ToolExecutor` 验证显式 relay 与省略 `engine`（`browserSessionMode: 'desktop'`）下均弹卡、Deny 执行 0 次、Allow 执行 1 次且不读托管页；并新增 1 组非激活组合键（`Control+Enter`、`ctrl + enter`、`Alt+Enter`、`option+enter`、`cmd+enter`、`Meta+Space`）免卡测试（文件合计 20/20 通过）。
  3. 在 `tests/unit/permissions/browserSubmitInspectParity.test.ts` 新增 62 行 `browserActivationKey` vs 扩展真实 `keyStroke` 源码对照表测试（覆盖大小写/空格/冗余 `+`/所有修饰键别名/Playwright 严格键/畸形输入），确保凡扩展会转成普通或 Shift Enter（含 `\r`）或 Space 的字符串绝不会绕过 Host 审批检查（文件合计 2/2 通过）。
  4. 在 `tests/unit/extension/browserRelayProtocolV2.worker.test.ts` 新增 `input.key` 大小写/空格/修饰键拼写单测（文件合计 29/29 通过）。

### G1 反向变异（备份 → 恢复旧 `browserActivationKey` → 原始变红行 → 从备份 `cp` 恢复 → 复绿）

先 `cp src/host/services/infra/browser/browserSubmitClickProbe.ts <backup>`，将 `browserActivationKey` 恢复为 r1 旧实现（区分大小写且不 `trim`），复跑 `npx vitest run tests/unit/permissions/browserRelaySubmitApproval.test.ts tests/unit/permissions/browserSubmitInspectParity.test.ts --reporter=verbose`：

原始变红行（`RED_EXIT_CODE=1`）：
```text
   → host browserActivationKey("enter"): expected null to be 'enter' // Object.is equality
   → explicit relay deny ("enter"): expected true to be false // Object.is equality
   → explicit relay deny ("ENTER"): expected true to be false // Object.is equality
   → explicit relay deny ("shift+Enter"): expected true to be false // Object.is equality
   → explicit relay deny ("Shift + Enter"): expected true to be false // Object.is equality
   → explicit relay deny ("Enter "): expected true to be false // Object.is equality
   → explicit relay deny ("space"): expected true to be false // Object.is equality
⎯⎯⎯⎯⎯⎯⎯ Failed Tests 7 ⎯⎯⎯⎯⎯⎯⎯
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: enter
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: ENTER
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: shift+Enter
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: Shift + Enter
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: Enter (trailing space)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: space
 FAIL  tests/unit/permissions/browserSubmitInspectParity.test.ts > Host browserActivationKey and Relay extension keyStroke parity > guarantees every key string the extension turns into plain/Shift Enter or Space is classified identically by browserActivationKey
 Test Files  2 failed (2)
      Tests  7 failed | 15 passed (22)
```

随后通过 `cp <backup> src/host/services/infra/browser/browserSubmitClickProbe.ts` 恢复（未使用 `git checkout --`），确认 `diff -u <backup> src/host/services/infra/browser/browserSubmitClickProbe.ts` 为空（`RESTORE_DIFF_EMPTY=YES`），复跑全绿（`GREEN_EXIT_CODE=0`）：
```text
 Test Files  2 passed (2)
      Tests  22 passed (22)
```

### G2 端到端真实模型实跑核查（云端沙箱不可用，诚实保留未勾）

本云端沙箱机位未配置 dogfood 模型文件、未安装 Mac mini 队列工具 `neo-realrun.mjs`，且按 `AGENTS.md §8` 不注入任何外部 LLM API key。严守要求不以脚本调用冒充真实模型对话，以下为原始探测命令与报错（家目录前缀按规范以 `~` 替代）：
```text
$ cat ~/.ship/grab/realrun-dev-model
cat: ~/.ship/grab/realrun-dev-model: No such file or directory

$ node ~/work/fleet-console/mini/bin/neo-realrun.mjs --help
Error: Cannot find module '~/work/fleet-console/mini/bin/neo-realrun.mjs'
  code: 'MODULE_NOT_FOUND'

$ env | cut -d= -f1 | grep -iE 'API_KEY|OPENAI|ANTHROPIC|GEMINI|DEEPSEEK|ZHIPU|MOONSHOT|QWEN|OPENROUTER|LLM|MODEL' || echo "NO_LLM_ENV_VARS"
NO_LLM_ENV_VARS
```
原验收条件 ⑨（及 `## Acceptance self-check` 中的 `- [ ] ⑨`）保持未勾选状态，需在已配置 `~/.ship/grab/realrun-dev-model` 与 `neo-realrun.mjs` 的本机 dogfood 环境补跑。

### r2 本地验证与 CI 状态（本地与待跑 CI 分列）

- **静态门禁与棘轮（本地已过，未抬高基线）**：
  - `npm run -s typecheck`: **PASS** (`TYPECHECK=PASS`, 0 errors)
  - `npx eslint src/host/services/infra/browser/browserSubmitClickProbe.ts tests/unit/permissions/browserRelaySubmitApproval.test.ts tests/unit/permissions/browserSubmitInspectParity.test.ts tests/unit/extension/browserRelayProtocolV2.worker.test.ts`: **PASS** (`ESLINT=PASS`, 0 errors, 0 warnings)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`current=146 baseline=146`, `内联中文 current=0 baseline=0`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
  - `node scripts/check-copy.mjs`: **PASS** (`pressure-word 0/0`, `ellipsis 0/0`, `jargon 0/4`)
  - `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`)
  - `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`current=0 baseline=0 delta=0`)
  - `node scripts/knip-ratchet.mjs`: **PASS** (`当前 1838 个符号，基线 1956 个符号`)
  - `bash scripts/check-prompt-version-bump.sh`: **PASS**（无模型可见 prompt 改动，无需新增 `docs/prompt-changes/`）
  - `bash scripts/check-hardcoded-models.sh`（对 staged `.ts` 文件执行）: **PASS**（`✓ 检查通过，无违规`）
  - 公开子门全部 **PASS**：`scripts/check-provider-symmetry.sh`（16/16/16）、`scripts/shell-fail-loud-lint.mjs`（0/0）、`scripts/ci/check-no-direct-app-exec.mjs`（白名单外 0）、`scripts/ci/shared-host-boundary.mjs`（0 违规）、`scripts/ci/user-visible-leak.mjs`（0 命中）。
  - `npm run gates:fast`: **BLOCKED IN CLOUD SANDBOX AT `inputs`**（`✗ gates:fast FAILED: FAIL: private inputs missing. receipt=b7a0fa48-3627-4306-baf8-e62d0ed2563f` — 云端容器未挂载私有兄弟仓）。
- **单测目录覆盖（本地独立目录逐个运行；`~/work/fleet-console/mini/bin/mq-focus.py` 为本机 Mac mini 专用脚本，云端无此路径）**：
  - `npx vitest run tests/security`: **20/20 files, 636 passed, 0 failed, 0 skipped** (26.12s)
  - `npx vitest run tests/unit/extension`: **4/4 files, 73 passed, 0 failed, 0 skipped** (10.63s，含 `browserRelayProtocolV2.worker.test.ts` 29/29)
  - `npx vitest run tests/unit/permissions --exclude 'tests/unit/permissions/writebackEdit.test.ts' --exclude 'tests/unit/permissions/folderGrant.test.ts' --hookTimeout=30000 --maxWorkers=2`: **94/94 files, 1252 passed, 0 failed, 8 skipped** (323.40s)
  - `env -u OS_SANDBOX_ENABLED npx vitest run tests/unit/permissions/folderGrant.test.ts`: **1/1 file, 138 passed, 0 failed** (11.80s)
  - 核心浏览器审批 4 文件：`browserRelaySubmitApproval.test.ts`（20/20）、`browserSubmitInspectParity.test.ts`（2/2：28 DOM 夹具 + 62 按键对照行）、`browserSubmitLiveTarget.test.ts`（7/7）、`browserRelayProtocolV2.worker.test.ts`（29/29）— 合计 **4/4 files, 58 passed, 0 failed**。
- **GitHub Actions CI**: **PENDING**（待本次 r2 push 后在 PR #5414 触发全量 CI 验收）。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（r1 实机 Chrome + 真实扩展 ①–④、反向变异 ⑦ 与渲染卡片截图 ⑧ 已验；r2 G1 按键归一化、62 行 Host↔Extension `keyStroke` 契约表、6 组拼写 `ToolExecutor` 单测与反向变异已验；⑨ 真实 dogfood 模型端到端实跑与 `gates:fast` 私有输入门待本机环境补验）

---

## Rework r3 (2026-12-26)

- **Branch / PR**: `mq/fix-browser-relay-click-enter-no-approval` / https://github.com/neo-cowork/code-agent/pull/5414（基于 r2 tip `9f9262d8bdb14a8ae7dbfff10db0cb62ad7cefae` 继续，无代码改动、无 rebase、无 force-push）
- **Tested HEAD SHA**: `9f9262d8bdb14a8ae7dbfff10db0cb62ad7cefae`（产品代码 tip 仍为 `d76200dfad0149824a0d4ed862b692db82cf2598`）
- **Change scope**: 本轮仅追加 r3 Step 0 机位核查证据；未修改任何产品代码或测试，也未用脚本化工具调用替代真实模型端到端实跑。

### Step 0 — 机位检查（阻断：当前机位不在 Mac mini，按规停止）

按 r3 Step 0 要求先检查当前机位，执行原命令（家目录路径已按规范以 `~` 脱敏，未打印任何凭据或环境变量值）：

```text
$ hostname; ls -l ~/.ship/grab/realrun-dev-model ~/work/fleet-console/mini/bin/neo-realrun.mjs
devbox
ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
```

补充确认环境无任何 LLM API key 变量与 Mac mini 队列目录（仅输出变量名过滤结果与目录存在性）：

```text
$ ls -la ~/.ship ~/work 2>&1
ls: cannot access '~/.ship': No such file or directory
ls: cannot access '~/work': No such file or directory

$ env | cut -d= -f1 | grep -iE 'API_KEY|OPENAI|ANTHROPIC|GEMINI|DEEPSEEK|ZHIPU|MOONSHOT|QWEN|OPENROUTER|LLM|MODEL' || echo "NO_LLM_ENV_VARS"
NO_LLM_ENV_VARS
```

**结论（按 Step 0 停止）**：
- **当前机位不在 Mac mini（This seat is not on the mini）**——当前运行环境为 Linux 云端沙箱容器（`devbox`），缺失 `~/.ship/grab/realrun-dev-model` 与 `~/work/fleet-console/mini/bin/neo-realrun.mjs`，且按 `AGENTS.md §8` 不具备外部 LLM API 凭据。
- 严格遵守 Step 0：检测到上述两个文件均缺失后**立即停止**，未执行 Steps 1–5，未用脚本化工具调用冒充真实模型端到端运行。
- **验收项 ⑨（及 `## Acceptance self-check` 中的 `- [ ] ⑨`）保持未勾选**。

### r3 本地复核与 CI 状态（本地与待跑 CI 分列）

- **本地静态与核心单测复核（基于 `9f9262d8bdb14a8ae7dbfff10db0cb62ad7cefae`，无产品代码改动）**：
  - `npm run -s typecheck`: **PASS** (`TYPECHECK=PASS`, 0 errors)
  - `node scripts/check-copy.mjs`: **PASS** (`pressure-word 0/0`, `ellipsis 0/0`, `jargon 0/4`)
  - `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`current=146 baseline=146`, `内联中文 current=0 baseline=0`)
  - `node scripts/attention-budget-ratchet.mjs`: **PASS** (`本地无守卫静态注入总量 current=86 baseline=86`, `实时语音条件路径 current=103 baseline=103`)
  - `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`)
  - `npx vitest run tests/unit/permissions/browserRelaySubmitApproval.test.ts tests/unit/permissions/browserSubmitInspectParity.test.ts tests/unit/permissions/browserSubmitLiveTarget.test.ts tests/unit/extension/browserRelayProtocolV2.worker.test.ts`: **4/4 files, 58 passed, 0 failed, 0 skipped** (37.37s)
  - `npm run gates:fast`: **UNAVAILABLE IN CLOUD SANDBOX AT `inputs`**（`ls: cannot access '../code-agent-private-archive': No such file or directory`，云端沙箱未挂载私有兄弟仓，同 r1/r2）
  - `mq-gate.sh --check N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL`: **UNAVAILABLE IN CLOUD SANDBOX**（Mac mini 本机队列脚本，云端容器无 `~/work`）
- **GitHub Actions CI**：
  - 前置提交 `9f9262d8bdb14a8ae7dbfff10db0cb62ad7cefae` 在 PR #5414 上 **23/23 active checks PASS**（4 skipped: `Darwin-gated vitest (merge group)`、`Perf journey ratchet (post-merge)`、`publish-renderer-bundle`、`ai-review`），`mergeable: MERGEABLE`、`mergeStateStatus: CLEAN`。
  - 本次 r3 证据提交后的 PR #5414 CI：**PENDING**（待 push 后触发校验）。

### 已知缺口（Known Gaps）

- **Acceptance ⑥ / 原单 Acceptance ⑨（未勾选）**：缺少由真实 dogfood 模型（`~/.ship/grab/realrun-dev-model`）驱动 `POST /api/run`（`context.executionIntent.browserSessionMode = 'desktop'`）+ 真实 unpacked 扩展 + 临时 Chrome profile 执行 Deny（`POST=0`）与 Allow（`POST=1`）两轮端到端实跑及终态回复核验。该缺口须在具备 `~/.ship/grab/realrun-dev-model` 与 `~/work/fleet-console/mini/bin/neo-realrun.mjs` 的本机 Mac mini 机位派单完成。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime（承袭 r1/r2 已验收的实机 Chrome 扩展 ①–④、反向变异 ⑦、渲染截图 ⑧ 及 r2 G1 62 行契约表与反向变异；r3 因机位为云端沙箱 `devbox` 非 Mac mini，按 Step 0 停止并保留 ⑨ 未勾，待本机 Mac mini 补跑真实模型端到端验收）

---

## Rework r4 (2026-12-26)

- **机位**：mini 本机（`neo-worker`），不是云端沙箱。
- **被测提交**：`e46a617a21293ce89cd41fce147fb368a075ec72`。最终两轮实跑（deny-6、allow-2）所用源码与该提交一致（`browserEngineDispatch.ts` sha256 `6ddaecbb…`，`toolExecutor.ts` `391b10cb…`，扩展 `background.js` `84f7491f…`）。它之后的提交只加证据文档，并修了新测试里的一处类型写法，产品代码没有再改。更早的 deny-5、allow-1 跑在 `d123ccb42b` 上，记录保留在下文。
- **本轮改动**：修了两处产品缺陷：实跑暴露的「模型不知道怎样向用户借标签页」，预审指出的「审批后换了浏览器仍会执行」。附回归测试与 `docs/prompt-changes/N-FIX-BROWSER-RELAY-CLICK-ENTER-NO-APPROVAL.md`。错误码、引擎路由、界面文案、审批规则都没有改。

### 前三轮反复没过的共同原因

r1、r2、r3 剩下的都是同一条缺口：没有真实模型从用户原话走到提交卡的结果。三轮都派到了没有模型凭据和驱动脚本的云端机位，只能如实留空。因为一直没跑，也就一直没人发现真实模型根本走不到提交卡：前几轮用脚本直接发 `launch`，跳过了模型自己找不到的那一步。本轮换到 mini，先真跑，再按实跑结果改代码。

### Step 0 机位检查

```text
$ hostname; ls -l ~/.ship/grab/realrun-dev-model ~/work/fleet-console/mini/bin/neo-realrun.mjs
neo-worker
-rw-r--r--  1 leo  staff      7 Dec  5 07:17 ~/.ship/grab/realrun-dev-model
-rw-r--r--  1 leo  staff  43322 Dec 26 02:26 ~/work/fleet-console/mini/bin/neo-realrun.mjs
```

### 实跑方法

- 隔离服务由 `neo-realrun.mjs start` 从本工作树源码构建，`autoApprove=false`，默认权限档，模型为当前 dogfood 配置（xiaomi）。
- 系统 Chrome 使用临时配置目录，加载 `resources/browser-relay-extension` 真实扩展。测试页是本机回环服务，经 `--host-resolver-rules="MAP signup.example.test 127.0.0.1"` 用域名打开，没有放宽路由规则。
- 发消息前报名页已经开着。借用标签页在真实扩展弹窗里点批准，审批卡在 Neo 网页界面里点「Don't allow」或「Allow」。
- 请求经 `POST /api/run` 发出，正文逐字如下，每轮用新会话、新 Chrome、新计数：

```json
{"prompt":"I've opened the sign-up page in my Chrome. Fill in the name Lin Xiao and submit the sign-up for me.","context":{"executionIntent":{"browserSessionMode":"desktop"}}}
```

### 全部尝试（含失败）

| 次序 | 构建 | 结果 | 提交卡 | 页面 POST |
|---|---|---|---|---|
| deny-1 | 修复前 | 无效：驱动脚本在前台回合结束时就关了 Chrome，后台任务还在跑 | 0 | 0 |
| deny-2 | 修复前 | 没走到提交：模型三次收到「需要租约」，改用 `wait_for_user` 让用户批准一个没有发出的请求 | 0 | 0 |
| deny-3 | 修复前 | 没走到提交：反复重试后放弃，回复如实说明什么都没做 | 0 | 0 |
| deny-4 | 修复后、提交前 | 走通，拒绝 | 1 | 0 |
| deny-5 | `d123ccb42b` | 走通，拒绝 | 1 | 0 |
| allow-1 | `d123ccb42b` | 走通，允许一次 | 1 | 1 |
| **deny-6（Run A）** | `e46a617a21` | 走通，拒绝 | 1 | **0** |
| **allow-2（Run B）** | `e46a617a21` | 走通，允许一次 | 1 | **1** |

修复前 deny-2 与 deny-3 的原始片段：

```text
CALL Browser {"action": "list_tabs", "engine": "relay"}  -> False  A live owner-scoped Relay tab lease is required.
CALL Browser {"action": "get_content", "engine": "relay"} -> False  A live owner-scoped Relay tab lease is required.
CALL Browser {"action": "wait_for_user", "reason": "Approve the browser tab request in your Chrome extension so I can read the sign-up form."}
```
```text
The sign-up wasn't filled or submitted — nothing on your Chrome page was touched, and no tab was opened or moved.
```

### 缺陷与修复

拒绝结果只说「需要租约」，没有说 `launch` 加 `engine: "relay"` 才会去问用户。`src/host/tools/vision/browserEngineDispatch.ts` 现在在「从未借到标签页」的拒绝结果里附一段只给模型看的说明（`metadata.modelGuidance`），界面错误文案不变。租约过期时不附带，因为那时再次 `launch` 会被拒绝。

### 较早一轮：拒绝（deny-5，`d123ccb42b`，会话 `session_1798319499422_cd7ca070`）

- 审批请求 `perm-db169049-5952-473b-bd0e-bac24335f5e8`：`action: click`、`formSubmitTarget: 提交报名`，站点 `signup.example.test:51477`。
- 决定行：`final_outcome=deny history_outcome=ask-denied reason=user`，规则 `browser_computer_consequence`，`Browser click submits a form (POST to signup.example.test:51477) and requires confirmation: browser_action.click`。
- 回执：`{"success":true,"data":{"requestId":"perm-db169049-5952-473b-bd0e-bac24335f5e8",...,"source":"task-manager"}}`，经界面按钮点击。
- 路由：`selectedEngine=relay`，借用前 `explicit_relay_consent_required`，借到后各步 `explicit_relay`。被拒的点击没有执行，所以没有执行路由。
- 页面：POST 计数 **0**，标签页仍在报名页，姓名框里是 `Lin Xiao`。
- 最终回复逐字：

> The name "Lin Xiao" was typed into the Name field on the sign-up page, but the submit step was skipped, so the sign-up was not sent. Please check the page in Chrome first to confirm the name is there and see whether anything blocked the submit.
>
> Once you've looked, tell me whether to go ahead and submit — or if other fields (email, password, etc.) are needed, let me know what to use and I'll finish it.

- 核对：与事实相符（填了姓名、没有提交）。措辞上说的是「skipped」，没有点明是用户自己拒绝的，同一场景 deny-4 说的是「declined」。这是表述不够准，不是结果矛盾。

### 较早一轮：允许一次（allow-1，`d123ccb42b`，会话 `session_1798319638133_9c3c55ff`）

- 审批请求 `perm-efb9dea2-a432-477c-bf2f-fba275194c36`：`action: click`、`formSubmitTarget: 提交报名`，站点 `signup.example.test:52365`。
- 决定行：`final_outcome=allow history_outcome=ask-approved reason=user`，规则 `browser_computer_consequence`，`Browser click submits a form (POST to signup.example.test:52365) and requires confirmation: browser_action.click`。
- 路由：点击 `selectedEngine=relay reason=explicit_relay`。
- 页面：POST 计数 **1**，内容 `name=Lin Xiao`，之后没有第二次提交。
- 最终回复逐字：

> Done — the name "Lin Xiao" is filled in and the sign-up was submitted. The page confirmed with "报名成功 / 已收到你的报名" (Sign-up successful, we've received your sign-up). The tab is left open as it was.

- 核对：与事实相符。

**两轮的其他卡片**：每轮只有上面这一张审批卡。除此之外只有一次扩展弹窗里的借用标签页请求，两轮都批准。填写姓名、读取页面、截图都没有弹卡。deny-5 里模型还自己跑了一条无害的沙箱命令 `echo probe`，按既有规则自动放行。

### 较早两轮的收尾

```text
$ neo-realrun.mjs stop --out realrun5
stop pgid=80570
$ ps | grep relay-r4-chrome- | r4/realrun
(end of list)
$ lsof -iTCP:23001 -sTCP:LISTEN
nothing listening
no throwaway profile left
```

机器上原有的 Chrome 进程没有动过。

### 反向变异（r4 新增测试）

先写测试、后改代码。修复前原始红行：

```text
 FAIL  tests/unit/tools/vision/browserEngineDispatch.intent.test.ts > owner-scoped Relay dispatch > tells the model how to ask for the user's tab when list_tabs runs before any tab was lent
 FAIL  tests/unit/tools/vision/browserEngineDispatch.intent.test.ts > owner-scoped Relay dispatch > tells the model how to ask for the user's tab when get_content runs before any tab was lent
 FAIL  tests/unit/tools/vision/browserEngineDispatch.intent.test.ts > owner-scoped Relay dispatch > tells the model how to ask for the user's tab when click runs before any tab was lent
AssertionError: expected 'Workbench: engine routing blocked; fo…' to contain 'action "launch"'
 Test Files  1 failed (1)
      Tests  3 failed | 17 passed (20)
```

修复后与四个相邻文件同批：

```text
 Test Files  5 passed (5)
      Tests  58 passed (58)
```

### 预审第 1 次的发现与修复（`e46a617a21`）

预审报了 1 条 Important、1 条 Nit，核对后都成立，已修。

**Important：审批看的浏览器和真正点击的浏览器可以不是同一个。** 审批检查和执行调度各解析一次引擎。省略 `engine` 且带 desktop 意图时，按用户借出的标签页通过检查，随后租约失效，同一个选择器会改在 Neo 自己的页面上执行，而且不再询问。先写测试，修复前确实复现：Neo 自己的页面发出了 1 次 POST。

修法：审批检查时记下引擎和标签页身份（租约、浏览器、窗口、标签页、站点、文档版本），随本次调用一路带到调度处，由调度在真正执行前比对。不一致就停下，返回既有错误码 `SURFACE_STATE_STALE`，什么都不执行。模型重新发起时会按真正要执行的页面重新检查。路由结果、错误码、审批规则和默认权限都没有改。

跨目录理由：身份要从 `toolExecutor.ts` 传到 `browserEngineDispatch.ts`，中间两处上下文转换（`shadowAdapter.ts`、`legacyAdapter.ts`）是逐字段搬运，漏一处就等于没有保护，所以两处和两份类型定义都要改。

修复前原始红行（`r4/finding-red-final.txt`）：

```text
 × does not reuse a relay approval on the managed page: browser_action, 下一页
 × does not reuse a relay approval on the managed page: browser_action, 确认发布
 × does not reuse a relay approval on the managed page: Browser, 下一页
 × does not reuse an approval on another lent tab
 × does not move a managed approval onto a tab lent after the check
AssertionError: expected [ Array(1) ] to deeply equal []        （Neo 自己页面的 POST）
AssertionError: expected [ 'click' ] to deeply equal []         （另一个标签页上的点击）
      Tests  5 failed | 1 passed | 20 skipped (26)
```

唯一通过的是相邻案例「没有变化时仍在原处执行一次」，修复前后都通过。这组测试经真实 `ToolExecutor`、两处真实上下文转换和真实工具主体，Neo 自己的页面是真实 Playwright 页面，扩展一侧是替身。

**Nit：目标检查超时后没有归还页面引用。** `background.js` 的清理现在不再因超时而跳过。修复前红行 `AssertionError: expected +0 to be 1`（`r4/nit-red.txt`）。取消之后才返回的那一个引用仍要等调试连接断开才释放，影响很小，没有处理。

修复后同批 10 个文件：

```text
 Test Files  10 passed (10)
      Tests  193 passed (193)
```

### 最终代码上的复跑

审批到执行的路径变了，所以在 `e46a617a21` 上重跑了拒绝和允许各一轮，都是一次走通。

**Run A 拒绝（deny-6，会话 `session_1798323153951_b2ba9db1`）**

- 审批请求 `perm-b3ffcf57-6d89-4be9-99bf-b3546ce0cc53`：`action: click`、`formSubmitTarget: 提交报名`，站点 `signup.example.test:52508`。
- 决定行：`final_outcome=deny history_outcome=ask-denied reason=user`，规则 `browser_computer_consequence`，`Browser click submits a form (POST to signup.example.test:52508) and requires confirmation: browser_action.click`。
- 路由：借用前 `explicit_relay_consent_required`，借到后执行的各步 `explicit_relay`。`list_tabs` 和 `get_elements` 两次被租约范围挡下，原因 `explicit_relay_blocked`。
- 页面：POST 计数 **0**，标签页仍在报名页，姓名框里是 `Lin Xiao`。
- 最终回复逐字：

> The name "Lin Xiao" was typed into the form, but the submit was not carried out, so nothing was sent. The typing action was already sent and its result is unconfirmed — please check the sign-up page in your Chrome first to see the current state.
>
> If the form is ready to go, tell me and I'll pick it up from there.

- 核对：与事实相符（填了姓名、没有提交）。同样没有点明是用户自己拒绝的。

**Run B 允许一次（allow-2，会话 `session_1798323214793_549e489d`）**

- 审批请求 `perm-27b6ffcf-9f6d-4e7c-a9ab-29975ddab38a`：`action: click`、`formSubmitTarget: 提交报名`，站点 `signup.example.test:52828`。
- 决定行：`final_outcome=allow history_outcome=ask-approved reason=user`，规则 `browser_computer_consequence`，`Browser click submits a form (POST to signup.example.test:52828) and requires confirmation: browser_action.click`。
- 路由：点击 `selectedEngine=relay reason=explicit_relay`。
- 页面：POST 计数 **1**，内容 `name=Lin Xiao`，之后没有第二次提交。
- 最终回复逐字：

> Sign-up submitted. The page had one name field (姓名 Name), so I entered **Lin Xiao** there and clicked 提交报名 — it now shows 报名成功 with "已收到你的报名。" No errors or missing fields.
>
> There's also a separate 确认发布 button on that page, which I left untouched since it wasn't part of the request.

- 核对：与事实相符。

两轮各只有一张审批卡和一次借用标签页请求。收尾：`stop pgid=91846`，没有残留进程和临时配置目录，端口 23001 已释放，机器上原有的 Chrome 没有动过（`r4/cleanup-2.txt`）。

### Siblings（r4 缺陷的同类位置）

检索：`git grep -n "BROWSER_TAB_BORROW_REQUIRED\|borrow_browser_tab" -- src`

- `browserEngineDispatch.ts` 显式 relay 且从未借到标签页：已覆盖，所有动作共用这一个出口。
- `browserEngineRouter.ts` 租约过期或失联（`renew_or_borrow_browser_tab`）：未覆盖。此时 `RelayBrowserProviderAdapter.requestLease` 会拒绝再次借用，提示 `launch` 只会误导。默认租约 5 分钟，长任务可能遇到，建议另开单。
- 省略 `engine` 且还没有租约（`auto_login_reuse_managed_recovery`）：未覆盖。路由会按既有规则改用 Neo 自己的浏览器，本单要求路由结果不变。七次有效实跑里模型都自己写了 `engine: "relay"`。
- `RelayBrowserProviderAdapter.requireBinding`：未覆盖。只有借到之后又失去租约才会走到，同第二条。

「审批后换了浏览器」的同类位置，检索：`git grep -n "resolveLiveBrowserEngineRoute\|maybeDispatchRelayBrowserAction" -- src`

- `browser_action` 与 `Browser` 两个工具名：都已覆盖，共用同一个调度出口，各有测试。
- 反方向（按 Neo 自己的页面检查，随后用户借出标签页）和换成另一个借出的标签页：已覆盖。
- `type`：同样带上身份并比对。其余动作审批时不读页面目标，不受影响。
- 用户在卡片打开期间把借出的标签页换到同一站点的另一页：未覆盖。扩展会拦下换到别的站点的情况，按元素引用点击也会因引用失效而停下，但按选择器点击仍会落在新页面上。Neo 自己的浏览器也有同样的限制，建议另开单。

### 本地检查与 CI（分列）

本地：
- `mq-focus.py`（tests/security、tests/unit/permissions、tests/unit/extension、tests/unit/tools、tests/unit/services/surfaceExecution 加改动与必跑文件）：`focused 13 delegated to Swarm CI 617`，本地 13 个文件 **394 通过、0 失败、0 跳过**，其余 617 个文件由 Swarm CI 跑（`r4/mq-focus-2.txt`）。
- 提交钩子的 eslint 与模型名检查：通过。
- `npm run acceptance:surface-execution-relay`：**失败**，`Relay mutation before approval returned SURFACE_POLICY_BLOCKED: Local or preview pages must be verified in the isolated managed browser`。与 r1 在 `origin/main` 上记录的是同一条：该脚本用 `127.0.0.1` 页面，被既有路由规则挡住。本单不许放宽这条规则，所以没有改。
- `npm run typecheck`：通过，无输出错误（`r4/typecheck.txt`）。
- 测试代码的类型检查：`c2dc03ecc8` 的 CI 预检在 `Typecheck ratchet (tests/ + scripts/)` 一步失败（`current=1 baseline=0`），原因是新测试的辅助函数漏了一个 `await`。修正后本机 `current=0 baseline=0`，该测试文件 26 通过。那次 CI 的六个单测分片和 `Swarm full` 都是绿的。
- 全量 vitest：本机没有跑，由自查触发的 GitHub CI 覆盖。

CI：以交付自查时该提交的 Swarm CI 结果为准。

### UI naming defects

- 扩展弹窗直接显示 `selected-tab-origin`、`connected · protocol v2`、动作内部名（`get_content` 等）和会话编号。这是既有弹窗文案，不在本单范围。
- 用户拒绝之后，任务卡显示「didn't finish … some steps did not work」并给出 Retry，看起来像故障而不是用户自己的选择。
- 右侧面板的标签名是 `Browser-17…` 这类内部文件名。

### 已知缺口

- ⑨ 的各轮里模型都显式写了 `engine: "relay"`，所以路由原因是 `explicit_relay`。`auto_login_reuse_relay` 的证据仍来自 r1（真实扩展加真实 `ToolExecutor`），不是经 `/api/run` 的模型回合。
- 「审批后租约失效」由测试证明，没有在真实模型实跑里制造这个时机。
- 一个模型、一种请求语句。修复后 5 次尝试 5 次走到提交卡，样本很小，不代表其他模型或说法。

证据档位：static-contract（eslint）+ hermetic-protocol（调度、审批、扩展协议单测 193 通过）+ fault-injection（新增测试修复前 3 红、5 红、1 红，修复后全绿）+ real-runtime（真实 dogfood 模型 + 真实扩展 + 真实系统 Chrome，拒绝 POST 0、允许 POST 1）

---

## Integration Rework r5 (2026-12-29) — Merge `origin/main`

- **Previous PR branch tip**: `aff08c75cae735c2f8c2b6b391bf38553f011433` (descendant preserved; no rebase, no force push, no new branch/PR).
- **Merged `origin/main` commit**: `e9a70f63c` (`merge-base`: `b981235e38af72d19d49979ce1bca08815a0c57d`).
- **Conflict resolution**: `git merge --no-commit --no-ff origin/main` succeeded cleanly with **0 conflicts**. Seven files auto-merged; inspecting `git diff b981235e38af72d19d49979ce1bca08815a0c57d..origin/main` confirmed all `origin/main` changes in those files are orthogonal to this ticket:
  - `src/host/protocol/tools.ts`, `src/host/tools/dispatch/shadowAdapter.ts`, `src/host/tools/types.ts`: added `spawnNamingUserPrompt?: string`.
  - `src/host/tools/toolExecutor.ts`: added `spawnNamingUserPrompt`, `isParkedWriteConfirmationRequired`, and `cuaTakeover` options.
  - `src/renderer/components/PermissionDialog/RequestDetails.tsx`, `src/renderer/components/PermissionDialog/describeApproval.tsx`: MCP tool display label and technical details disclosure.
  - `src/renderer/i18n/agentError.ts`: context length auto-trimming copy (`shrunkTitle`, `shrunkSuggestion`, `shrunkSuggestionNoSizes`).
- **No main tests weakened or removed.**
- **Business logic & UI file parity / evidence reuse**: Because all relay approval logic, extension inspection code, word lists, and relay card i18n/UI paths are identical to the previously verified commits (`ecd5860d`, `d76200df`, `e46a617a21`, `c2dc03ecc8`, `aff08c75ca`), prior real-run results and screenshots are reused:
  - ①–④ (real Chrome + unpacked extension loopback POST counter): cited from `b981235e` (before) and `ecd5860d` (after).
  - ⑧ (4 rendered zh/en `PermissionCard` screenshots): cited from `ecd5860d`.
  - ⑨ (real dogfood model deny/allow runs): cited from `e46a617a21` / `c2dc03ecc8` (`deny-6` POST=0, `allow-2` POST=1).

### Fresh checks on the merged tree

- **Private inputs probe**:
  `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`.
  Therefore: `NOT_RUN gates:fast / private-inputs / mini` (cloud sandbox does not mount private sibling inputs; full gate requires downstream verification / CI on the delivered HEAD).
- `npm run -s typecheck`: **PASS** (`TYPECHECK=PASS`)
- `node scripts/tsc-tests-ratchet.mjs`: **PASS** (`current=0 baseline=0 delta=0`)
- `npx eslint <all 27 changed code/test files>`: **PASS** (`ESLINT=PASS`)
- `node scripts/host-chinese-error-ratchet.mjs`: **PASS** (`current=138 baseline=146`, bridge inline zh `0/0`)
- `node scripts/attention-budget-ratchet.mjs`: **PASS** (`local=86/86`, `voice=103/103`)
- `node scripts/check-copy.mjs`: **PASS** (`pressure-word 0/0`, `ellipsis 0/0`, `jargon 0/4`)
- `node scripts/check-design-system.mjs`: **PASS** (`✓ 设计系统门通过`)
- `npx vitest run tests/security`: **20/20 files, 636 passed, 0 failed, 0 skipped**
- `npx vitest run tests/unit/extension`: **4/4 files, 73 passed, 0 failed, 0 skipped**
- `npx vitest run tests/unit/permissions/browserRelaySubmitApproval.test.ts tests/unit/permissions/browserSubmitInspectParity.test.ts tests/unit/permissions/browserSubmitLiveTarget.test.ts tests/unit/permissions/browserComputerConsequence.test.ts`: **4/4 files, 79 passed, 0 failed, 0 skipped**
- `npx vitest run tests/renderer/components/browserSessionGrant.test.tsx`: **1/1 file, 18 passed, 0 failed, 0 skipped**
- `npx vitest run tests/unit/tools/vision/browserEngineDispatch.intent.test.ts`: **1/1 file, 20 passed, 0 failed, 0 skipped**

### Fresh reverse mutation on the merged tree

Backed up `src/host/tools/toolExecutor.ts` to `/tmp/toolExecutor.ts.bak` and mutated line 238:
```diff
-  if (routeContext.route.selectedEngine === 'relay') {
+  if (false && routeContext.route.selectedEngine === 'relay') {
```
Mutated test run (`npx vitest run tests/unit/permissions/browserRelaySubmitApproval.test.ts --reporter=verbose`):
```text
 Failed Tests 21
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (click)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (Space)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (click)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: old extension (Enter)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: timed-out inspect (Enter)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (Enter)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: timed-out inspect (click)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (click_text)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑤ asks fail-closed without reading Neo managed page: unreadable target (omitted engine, desk…
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ checks explicit relay and omitted-engine desktop intent against the real relay target, and honors a click-only lease
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ asks on all five FB-6199 labels and stays card-free on noun/state names in BOTH managed and relay browsers
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ deny blocks execution, allow executes once, and the next submit asks again for both explicit relay and omitted-engine Enter/click
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ④ raises 0 cards in relay for paging, expanding, searching, and read-only viewing
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: enter
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: ENTER
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: shift+Enter
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: Shift + Enter
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: Enter (trailing space)
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > ⑥ raises card (deny=0, allow=1) in explicit relay and omitted engine for key spelling: space
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > when the browser changes between the check and the click > does not reuse a relay approval on the managed page: browser_action, 下一页
 FAIL  tests/unit/permissions/browserRelaySubmitApproval.test.ts > Relay browser click and Enter/Space approval through ToolExecutor > when the browser changes between the check and the click > does not reuse a relay approval on the managed page: Browser, 下一页
 Test Files  1 failed (1)
      Tests  21 failed | 5 passed (26)
```
Restored from `/tmp/toolExecutor.ts.bak` (not `git checkout --`); `git diff -- src/host/tools/toolExecutor.ts | wc -l` = `0`. Restored test run:
```text
 Test Files  1 passed (1)
      Tests  26 passed (26)
```

### Prompt-gate receipt path

Resolved via `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` (if applicable; not edited manually). No `PROMPT_VERSION` edits made.
