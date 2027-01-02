# N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER

本次取证基线为开工时 `git fetch origin main` 得到的 `3ebb299f0bf6044cf6f9550d723f0e2618df8f5e`。分支 `mq/verify-collab-ui-browser-roster-picker`。测试提交为 `eab7a8e42`、`56cdd3a989f63605577cbc1032b74e9561be0f7e` 和 `cf6649755ee01c994a77de516da7448cd98088f1`。后续仅归档证据。下列运行 ID 也是本机 `.reports/roster/` 下的原始文件名或目录名。摘录的行号从 1 开始，保留原始结果，去除终端颜色和行末空白。

|运行 ID|被测内容|证据档位|
|---|---|---|
|build、ab|基线代码，Node v24.22.3，npm run build:web && npm run build:renderer，Vitest 5.1.2|hermetic-protocol|
|zh2、en2、zh3、en3|同一 build，Linux Chromium 156.0.8078.79，独立 Web 进程、数据目录和浏览器上下文，关闭 renderer 热更新|real-runtime，限无模型 UI、Web 与 SQLite|
|target、pages、pages2|target 与 pages 在 56cdd3a98 对应文件上启动，pages2 复核 cf6649755，生产代码与 build 相同|hermetic-protocol、real-runtime|
|redc、reda、reda2、green2|基线加测试，临时变异见下，green2 使用最终权限用例|fault-injection|
|swarm4、visual、swarm5|原有 Swarm 剧本，基线 build|仅计各剧本实际断言|

`dist/web/webServer.bundle.cjs` SHA-256 `783574663042c89f3dac8d9a108a44d1fe53caa816f327ae2a113d69d917346a`

`dist/renderer/assets/index-D8lrNLP9.js` SHA-256 `9a968ed6263b83fc701dc8df2f4ac9d0002211cf90ff0aaa9e066a92416fa3ed`


~~~text
build:9   ✓ Web Server → dist/web/webServer.bundle.cjs (6667ms)
build:377 ✓ built in 11.41s
~~~

## 验收条件对照

### ① a175c00505c2e42e · visual / flow / test

> ① Covers N-FIX-WEB-SPACE-DIRECTORY-PICKER-NOOP: on the newest origin/main, verify the visible hint / typed-path flow of "Choose directory" in the web New space form and of "Choose folder" in the sidebar, plus the automated tests, and archive raw output and screenshots.
>    Steps (click-only, run once with `--lang zh` and once with `--lang en`): click `sidebar-choose-folder-entry` (or `sidebar-tier-new-project` if projects exist) and assert the toast text; open Spaces → New space, assert that `project-space-create-pick-directory` has count 0 and the hint is visible; type a folder that does not exist, submit, assert `project-space-create-workspace-error` and that the form keeps its values; type the real absolute test folder, submit, and quote the new `projects` row. Paste the verbose pass lines of the three test files named in A, including the Tauri select and cancel cases.

① 覆盖 N-FIX-WEB-SPACE-DIRECTORY-PICKER-NOOP：在最新 origin/main 验证网页版新建协作空间「选择目录」与侧栏「选择文件夹」的可见提示/手填路径流程与自动化测试，归档原始输出与截图

**通过的云端路径**。两个语言的同次操作及查询见下文 zh2.log、en2.log 第 1–8 行。侧栏单击后断言精确 toast，进入协作空间并点击新建，断言原生选择器数量为 0 且提示可见。输入 Review、Follow up 和不存在的绝对路径，提交后断言三个字段原值及错误节点中包含该路径。改为已建目录，提交后确认表单关闭、项目列出，按名称在该实例只读查询 `SELECT * FROM projects WHERE name='Review'` 并核对 workspace_path。Tauri 选择、取消和结果归一化均为模拟边界测试。mini 驱动未运行。


~~~text
ab:19  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Web mode (zh) > clicking sidebar-choose-folder-entry shows deduplicated reselectWebHint toast with zero selectDirectory/createSession calls 118ms
ab:20  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Web mode (zh) > clicking sidebar-tier-new-project shows deduplicated reselectWebHint toast and preserves aria-label 22ms
ab:21  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Web mode (zh) > clicking group more-menu choose-working-directory renders deduplicated reselectWebHint toast with zero selectDirectory/createSession calls 63ms
ab:23  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Web mode (en) > clicking sidebar-choose-folder-entry shows deduplicated reselectWebHint toast with zero selectDirectory/createSession calls 20ms
ab:24  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Web mode (en) > clicking sidebar-tier-new-project shows deduplicated reselectWebHint toast and preserves aria-label 17ms
ab:25  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Web mode (en) > clicking group more-menu choose-working-directory renders deduplicated reselectWebHint toast with zero selectDirectory/createSession calls 37ms
ab:41  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Tauri mode > clicking sidebar-choose-folder-entry calls pickNativeDirectory, WORKSPACE.setCurrent, and creates a session bound to the chosen directory 62ms
ab:42  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Tauri mode > clicking sidebar-tier-new-project calls pickNativeDirectory, WORKSPACE.setCurrent, and creates a session bound to the chosen directory 62ms
ab:43  ✓ tests/renderer/services/sidebarWebChooseFolder.test.tsx > sidebar choose-folder entry points in Web mode vs Tauri mode > Tauri mode > clicking group more-menu choose-working-directory calls pickNativeDirectory, WORKSPACE.setCurrent, and creates a session bound to the chosen directory 70ms
ab:464  ✓ tests/renderer/services/tauriPluginFacade.test.ts > tauriPluginFacade > keeps Tauri event listeners behind one service boundary 4ms
ab:465  ✓ tests/renderer/services/tauriPluginFacade.test.ts > tauriPluginFacade > routes opener operations through stable helpers 1ms
ab:466  ✓ tests/renderer/services/tauriPluginFacade.test.ts > tauriPluginFacade > normalizes native directory picker results 2ms
ab:467  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (zh) > on Web preserves the form, clears the inline error on edit and closes after retry 448ms
ab:468  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (zh) > in Tauri creates a space with the selected existing directory 110ms
ab:469  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (zh) > on Web hides the native chooser and keeps the accessible hint after typing 50ms
ab:470  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (zh) > in Tauri selects a directory and preserves the field on cancellation 44ms
ab:471  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (en) > on Web preserves the form, clears the inline error on edit and closes after retry 118ms
ab:472  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (en) > in Tauri creates a space with the selected existing directory 49ms
ab:473  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (en) > on Web hides the native chooser and keeps the accessible hint after typing 24ms
ab:474  ✓ tests/renderer/components/projectSpaceDirectory.test.tsx > New Space work folder (en) > in Tauri selects a directory and preserves the field on cancellation 25ms
~~~

### ② 09d6891333a1646e · runtime

> ② Covers N-FIX-BROWSER-WAIT-FOR-USER-WHILE-TAKEN-OVER (PR#5167, its DEV-VERIFY successor was cancelled): on the newest origin/main, verify that after the user has taken over (waiting_human) a Neo call to wait_for_user joins the wait normally, the bottom bar changes to "Neo is waiting for you" + "Done", and the not-taken-over and timeout paths do not regress.
>    One run per variant, each with a screenshot of `browser-human-takeover-bar`:
>    ②a Taken over first (zh and en): after navigate succeeds, click `browser-agent-window-stage`, confirm the interrupt dialog, screenshot the pause hint with Continue, then approve the wait_for_user card, screenshot the waiting text with Done, click Done. Path proof: `joinBrowserWait` branch — same surface session id before and after, tool result `waitForUser.outcome` = `done` in `db-N.json`, a later `get_dom_snapshot`, and no failed-browser message on the page.
>    ②b Not taken over (zh): same prompt without touching the page. The bar appears with the reason and Done; clicking Done returns `done`.
>    ②c Timeout (zh): start a separate instance with `CODE_AGENT_BROWSER_WAIT_FOR_USER_MS=20000` in the environment, take over first, do not click Done. Quote `WAIT_FOR_USER_TIMEOUT` with `recoverable: true`, screenshot the stopped-and-waiting bar, then send ZH 「好了，继续」 in the same chat and show that Neo continues on the same page.
>    Also paste the pass lines of `tests/unit/tools/vision/browserWaitForUser.test.ts`, `tests/renderer/components/browserHumanTakeoverBar.test.tsx`, `tests/renderer/components/browserAgentWindowStageInput.test.tsx` and `tests/unit/services/surfaceExecution/managedBrowserWaitPark.test.ts`.

② 覆盖 N-FIX-BROWSER-WAIT-FOR-USER-WHILE-TAKEN-OVER（PR#5167，原 DEV-VERIFY 接手单已取消）：在最新 origin/main 验证用户已接管（waiting_human）后 Neo 调 wait_for_user 正常接续等待、底栏换「Neo 在等你」+「好了」且不回退未接管/超时路径

**封闭测试通过，真实 Neo 未运行**。入口及分支见 source 第 6–10 行。tests/unit/tools/vision/browserWaitForUser.test.ts 第 238–308 行以 user first、model only 等输入检查等待对象相同、reason、continue、done、提示重读和恢复 running。第 311–334 行检查升级等待超时、仍为 waiting_human、窗口没有关闭。另有底栏文案、点击和停放窗口测试。模型重读提示不证明实际执行快照。②a 中英、②b 中文、②c 中文均没有实机 surface id、db-N.json、底栏原图或同页续聊结果。


~~~text
ab:16  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > 用户空闲时点击画面会 dispatch click 152ms
ab:17  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > 快速对话无 workingDirectory 时点击仍会 dispatch 27ms
ab:18  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > 外会话不透传 46ms
ab:22  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > agent 忙时首次交互弹抢占确认，确认后才透传 109ms
ab:26  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > running click with newer user link takes over only the agent before dispatch 94ms
ab:27  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > cancel with newer user link drops the queued click 37ms
ab:28  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > waiting_human with newer user link allows direct input until running resumes 33ms
ab:44  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > address confirmation with newer user link takes over only the agent before navigating 80ms
ab:45  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > 拖拽超过阈值时 dispatch drag，且 live frame 禁止 draggable 23ms
ab:61  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > serializes ten rapid keys even with reverse dispatch completion delays 527ms
ab:62  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > preserves every key pending confirmation and waits for takeover before dispatch 52ms
ab:63  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > logs a dispatch rejection and still dispatches the next key 24ms
ab:64  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > cancels queued keys when the component unmounts 19ms
ab:111  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > stage paste dispatches one insertText and never reaches a sibling textarea 26ms
ab:112  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > sibling textarea paste stays untouched and sends nothing to the page 32ms
ab:113  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > rejects overlong paste with a reason and without truncating or dispatching 19ms
ab:114  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > rejects control character paste with a reason and without truncating or dispatching 15ms
ab:115  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > stage focused: paste landing on the chat textarea becomes one insertText and chat stays empty 22ms
ab:116  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > after stage blur the paste reaches the chat textarea and nothing is dispatched 19ms
ab:117  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > forwards Cmd+A / Ctrl+A as a key payload but not Cmd+C / Cmd+X 72ms
ab:118  ✓ tests/renderer/components/browserAgentWindowStageInput.test.tsx > BrowserAgentWindow 画面交互透传（P1） > IME composition still inserts the composed text once 19ms
ab:227  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > shows the continue bar only while the agent session is waiting_human and resume is called 164ms
ab:228  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > shows "Neo is waiting for you" with the reason and Done when Neo asked for the takeover 34ms
ab:229  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > after the wait ran out the bar says Neo stopped and is waiting; Done is still there 33ms
ab:296  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > English copy 51ms
ab:297  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > a user-initiated takeover after an earlier wait keeps the pause hint and Continue 24ms
ab:298  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > a newer running page the user opened in the rail does not hide the agent bar that is waiting 18ms
ab:299  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > does not show the bar for a page the user opened 11ms
ab:332  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > address-bar confirm calls takeover before navigation 85ms
ab:333  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > stage confirm calls takeover before the click is dispatched 95ms
ab:366  ✓ tests/renderer/components/browserHumanTakeoverBar.test.tsx > Browser live view human takeover > keeps clicks on the takeover bar off the live page and keeps Continue working 589ms
ab:415  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > ① hands the page to the user with the reason, blocks until Done, then tells the model to re-read 59ms
ab:416  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > ②a Done before 120s: no tool_timeout event, budget does not fire 17ms
ab:417  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > ②b Done after 130s: the human wait is not counted, no tool_timeout event 12ms
ab:436  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > ③ user-initiated takeover: next browser result starts with the human-touched note, once 19ms
ab:437  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > ④ timeout: WAIT_FOR_USER_TIMEOUT, session not stopped, window alive, bar event flips to timed-out, Done still resumes 15ms
ab:438  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > rejects an empty, long, or technical reason without taking over 19ms
ab:439  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > refuses when no browser session is open for the run 3ms
ab:440  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > shares one browser wait: user first 20ms
ab:441  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > shares one browser wait: model first 16ms
ab:442  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > shares one browser wait: model only 13ms
ab:452  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > shares one browser wait: retry after timeout 17ms
ab:453  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > shares one browser wait: overlapping calls 16ms
ab:454  ✓ tests/unit/tools/vision/browserWaitForUser.test.ts > browser_action wait_for_user > renews the user timer and times out the upgraded wait recoverably 15ms
ab:455  ✓ tests/unit/services/surfaceExecution/managedBrowserWaitPark.test.ts > timed-out wait_for_user parks the window > survives the run end and the next run reclaims it without navigating 209ms
ab:462  ✓ tests/unit/services/surfaceExecution/managedBrowserWaitPark.test.ts > timed-out wait_for_user parks the window > preserves a prior result window while a different window times out and resumes 122ms
ab:463  ✓ tests/unit/services/surfaceExecution/managedBrowserWaitPark.test.ts > timed-out wait_for_user parks the window > does not promise the window when it could not be parked (no active tab) 110ms
~~~

### ③ 2870b3736f63d334 · test

> ③ Covers N-BOT-HOME-ROSTER-REST2: on the newest origin/main, complete the tests for entering the main chat by clicking a person in the home roster (project and quick chat kept), switching people with draft and run kept, narrow-screen and keyboard switching, and the counter-example "after switching experts a disabled/denied permission does not come back", and archive raw output.
>    Tests: to-do 2, 3 and 4, with verbose pass lines. Real run (zh, plus roster and narrow screenshots in en), after `cp ~/work/fleet-console/mini/fixtures/realrun/会议纪要.md "$workspace/"`:
>    ③a From a titled chat bound to the workspace, click one expert on Teammates; then from New task click the same expert. Quote both `sessions` rows: the first keeps the project, the second is the quick home, and the ids differ. Click again from each side and get the same ids.
>    ③b In expert A's project chat send the summary prompt below, type an unsent line, and while A runs switch to expert B and send the missing-file prompt. B's file read fails; A stays working on Teammates and finishes. Return to A and show the draft text intact and B's box without it. Path proof: session ids, `tool_execution_events` rows for both, timestamps that overlap.
>    ③c At 900x800 repeat one switch by mouse and one by keyboard only, with a screenshot of each step.
>    ③d In A send the outside-folder prompt and deny the card. Switch to B and back: the file does not exist and no new card or grant appeared. Send the retry prompt: a new card must appear; deny it. Send the outside-folder prompt in B: it must raise its own card; deny it. Quote the three `permission_request` events and the matching `permission_decisions` rows with session ids, and `ls -la` of the target folder.

③ 覆盖 N-BOT-HOME-ROSTER-REST2：在最新 origin/main 补全首页名册点人进主聊（保留项目与快速对话）、切人保留草稿与运行、窄屏与键盘切换、以及「切专家后停用/被拒权限不恢复」反例测试并归档原始输出

|用例及断言位置|输入与期望|观察|
|---|---|---|
|RosterPageSwitch.test.tsx 21–80|项目或无会话起步，按 A、B、A。首次 workspaceSessionId 是当前会话或 undefined，其后是前一个 home。仅模拟 IPC|两次通过。核对 load 和当前 id，A 运行集合、runtime、任务条目在离开、B error、重开后仍保持|
|expertSwitchPermissionIsolation.test.ts 45–124 (a)|SQLite 解析 A、B、A，同一消息换文件名再写|拒绝，只有第一张卡，未派发|
|126–133 (b)|新消息重试同一文件|不同请求 id，第二张卡拒绝，未派发|
|134–155 (c)|A 允许同站点下载且跨轮复用，再切 B|B 弹自己的卡，拒绝后派发次数仍为 2|
|157–166 (d)|通过 listGrants 找到真实目标授权，revokeGrant 后切 B 再回 A|再次请求，拒绝，未增加派发|
|168–181 (e)|记录 B 原档，A 设 readOnly，再切 B 和 A|B 仍原档，A 仍只读，写操作请求被拒|
|secondary-pages-layout.spec.ts 262–311|900×800，从折叠侧栏开名册，鼠标进 A，Tab 按顺序经过 Neo 和所有专家，Enter 进另一会话|见下方 pages2 记录。检查 B 空且无恢复提示，返回同一 A，直接或经恢复按钮逐字核对草稿|

跨区原因及回归范围：授权的拒绝记录、模式和撤销由宿主控制，renderer IPC 模拟无法覆盖。权限测试用真实 SQLite schema、resolveExpertHome、ToolExecutor.execute 和 OrchestratorPermissionIsland，替代浏览器站点、工具实际派发、通知及会话管理外设。独立的全局数据库未启动，日志中请求引文和工具缓存不可用。焦点顺序、折叠和编辑框恢复需要真实 Chromium，故扩展指定二级页剧本。没有改名册创建、隐藏、草稿实现或生产代码。

**未跑** ③a 指定的有标题项目与快速会话双向重进、③b 模型并发读写及 ③d 三次真实拒绝。zh2/en2 第 16 行只有两个不同专家的快速会话，不能作为同一专家的两种归属。③c 无模型操作见 zh3/en3。


~~~text
target:214  ✓ tests/unit/services/expertHomes.test.ts > ① keeps same-titled homes separate through reordered activity, restart and user changes 4215ms
target:215  ✓ tests/unit/services/expertHomes.test.ts > pools planned task folders except for pinned projects and promoted spaces 4716ms
target:222  ✓ tests/unit/services/expertHomes.test.ts > keeps the pin but not another chat’s planned task directory 4168ms
target:234  ✓ tests/unit/services/expertHomes.test.ts > keeps the space but not another chat’s planned task directory 3268ms
target:235  ✓ tests/unit/services/expertHomes.test.ts > serializes simultaneous first opens, receipt=true 3322ms
target:236  ✓ tests/unit/services/expertHomes.test.ts > serializes simultaneous first opens, receipt=false 3180ms
target:240  ✓ tests/unit/services/expertHomes.test.ts > adopts a single legacy chat and leaves ambiguous chats alone until a valid choice 1496ms
target:241  ✓ tests/unit/services/expertHomes.test.ts > retires status='archived' homes and side chats 2326ms
target:242  ✓ tests/unit/services/expertHomes.test.ts > retires is_deleted=1 homes and side chats 1919ms
target:243  ✓ tests/unit/services/expertHomes.test.ts > appends late receipts in reverse order to their own homes 2605ms
target:244  ✓ tests/unit/services/expertHomes.test.ts > reopens the pinned home from a real shared fork after reload 3783ms
target:245  ✓ tests/unit/services/expertHomes.test.ts > routes two pinned planned-folder schedules by actual run in reverse order 1795ms
target:246  ✓ tests/unit/services/expertHomes.test.ts > uses archived chats only for scope and never creates in an archived project 2120ms
target:247  ✓ tests/unit/services/expertHomes.test.ts > rechecks a directory that acquired a project while preparing the first session 2896ms
target:248  ✓ tests/unit/services/expertHomes.test.ts > keeps an independent task directory outside the source pin 2658ms
target:249  ✓ tests/unit/services/expertHomes.test.ts > runs by directory when the pinned project has since been archived 2713ms
target:438  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (a) same message stays refused without a second card after A → B → A 762ms
target:642  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (b) a new message asks again and never auto-allows the denied write 318ms
target:835  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (c) B cannot use A’s session grant for the same site and action 1872ms
target:1045  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (d) revokeGrant followed by A → B → A requires a fresh card 159ms
target:1137  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (e) readOnly stays on A and leaves B’s mode unchanged 100ms
target:1138  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ② shows five chats ordered waiting -> running -> rest (newest first), View all reveals seven, entry click opens exact sessionId and row click still calls goToExpertThread 1497ms
target:1139  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ③ counts two cards in one chat as one, lowers count on store answer without remount, counts waiting wake chat, and hides zero 269ms
target:1143  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ④ folds category groups while keeping waiting total, persists fold across remount, and shows matches inside folded groups while searching 323ms
target:1144  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑤ keeps internal wake instruction out of roster line, expanded titles, and roster search 65ms
target:1145  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > ⑥ keeps plain rows, shows retry sentence and no zero on failed read, then recovers on retry 99ms
target:1146  ✓ tests/renderer/components/RosterPageExpand.test.tsx > RosterPage expansion, waiting counts, grouping and error handling > G1: does not add back a loaded unbound idle chat from the store in a bound workspace, while keeping an unbound draft chat and unbound-workspace chats reachable 211ms
target:1395  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > keeps the lead first and Mine order, then calls goToExpertThread with the clicked id and name 280ms
target:1396  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > routes the lead to New task without calling goToExpertThread 52ms
target:1419  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > filters 50 experts to one by display name or id and explains an empty result 232ms
target:1420  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > shows work before profession before description and updates running expert dots 48ms
target:1421  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > keeps uncached routing names raw and localizes a visual save before the list arrives 11ms
target:1422  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > uses the same four names on project chips, team candidates, roster and handoff (zh) 73ms
target:1423  ✓ tests/renderer/components/RosterPage.test.tsx > RosterPage > uses the same four names on project chips, team candidates, roster and handoff (en) 79ms
target:1474  ✓ tests/renderer/utils/inviteExpert.test.ts > inviteExpert 新建链路（经 goToExpertThread 无 thread 进入） > passes the draft memory opt-out when opening a home 23ms
target:1475  ✓ tests/renderer/utils/inviteExpert.test.ts > inviteExpert 新建链路（经 goToExpertThread 无 thread 进入） > 建会话并把角色落盘到 per-session map，seed 写入待发通道 4ms
target:1476  ✓ tests/renderer/utils/inviteExpert.test.ts > inviteExpert 新建链路（经 goToExpertThread 无 thread 进入） > 无 seed 只建绑定会话，不写待发消息 1ms
target:1477  ✓ tests/renderer/utils/inviteExpert.test.ts > inviteExpert 新建链路（经 goToExpertThread 无 thread 进入） > 建会话失败时不绑定不写 seed 1ms
target:1478  ✓ tests/renderer/utils/inviteExpert.test.ts > goToExpertThread > 已有专家主 thread：切到那条会话续聊，不新建会话 1ms
target:1479  ✓ tests/renderer/utils/inviteExpert.test.ts > goToExpertThread > 已有 thread + seed（引用条点击）：续上后以该句发起 1ms
target:1480  ✓ tests/renderer/utils/inviteExpert.test.ts > goToExpertThread > cancelling the chooser leaves the session, seed and binding alone 326ms
target:1481  ✓ tests/renderer/utils/inviteExpert.test.ts > goToExpertThread > never creates a duplicate on IPC failure 2ms
target:1491  ✓ tests/renderer/components/RosterPageSwitch.test.tsx > routes A → B → A from project and isolates B failure from the running A 194ms
target:1492  ✓ tests/renderer/components/RosterPageSwitch.test.tsx > routes A → B → A from null and isolates B failure from the running A 77ms
~~~

### ④ 244e6a749f6e0eaf · runtime

> ④ If any item shows a real behaviour defect on the newest main, fix it directly and add tests.
>    First show the failure with raw output and name the cause. Then make the smallest fix at the shared source, add a test that is red without it, and rerun the scenario. List every production file touched and why. If nothing fails, write "no defect found" and leave production code unchanged. Model wording, provider slowness and defects outside ①–③ are recorded, not fixed here.

④ 若任一项在最新 main 发现真实行为缺陷则直接修复并补测

已执行的目标路径中 no defect found。没有生产文件变更。未跑路径没有结论。测试环境和其他检查失败单列。

### ⑤ 反向变异

> ⑤ Reverse mutation: from backup copies, (i) make `matchToolGrant` ignore its session id so case (c) goes red, and (ii) drop the goal registration in `observeApproval` of `denialRegistry.ts` so case (a) goes red. Paste the raw red lines under `## 反向变异`, restore from the backup (not `git checkout -- <file>`), paste green.

通过，红绿证据见下。

### ⑥ 预期收益

> ⑥ Expected gain: on the web build the user always gets a next step from the folder entries, can hand a page back to Neo after taking over first, and can move between teammates without losing text, runs or refusals — proven by the real runs in ①–③ with the current dogfood model (`~/.ship/grab/realrun-dev-model`), raw output and screenshots pasted.

部分覆盖。已观察到目录纠错和切人保留文本。运行态与拒绝隔离有自动化证据，接管交还、并发与真实审批仍需 dogfood。

## 反向变异

先用 cp 保存 grant.bak、goal.bak。每次单独修改后用 cp 覆回并 cmp 核对，git diff origin/main -- src 为空。命令为 npx vitest run --reporter=verbose tests/unit/permissions/expertSwitchPermissionIsolation.test.ts，分别加 -t "B cannot use" 和 -t "same message stays"。单例筛选各有四例未选。


~~~text
mutation1:9 -  return match(sessionId, tool, target, now, commandTarget, scopeKey);
mutation1:10 +  return match(sessions.keys().next().value, tool, target, now, commandTarget, scopeKey);
~~~


~~~text
redc:219  × tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (c) B cannot use A’s session grant for the same site and action 1370ms
redc:226  FAIL  tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (c) B cannot use A’s session grant for the same site and action
redc:227 AssertionError: expected [ Array(1) ] to deeply equal [ …(2) ]
redc:229 - Expected
redc:230 + Received
redc:234 -   "session_fc11757e-33ed-4c1e-b5f2-d70712f1df5a",
redc:237  ❯ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts:151:45
redc:249       Tests  1 failed | 4 skipped (5)
~~~

redc 在 (a) 的重试路径调整前执行，(c) 及其使用的授权逻辑与最终版本相同。首次同路径重试被精确指纹保护拦住，单删目标注册仍绿。保留同一个 sourceMessageId，将第二次文件名改为 actions-retry.md 后，只有目标级拒绝能阻止新卡。

~~~text
reda:142 2027-01-01T03:39:11.582Z WARN [ToolExecutor] User denial sticky: refusing same fingerprint until the user sends another message {
reda:147  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (a) same message stays refused without a second card after A → B → A 185ms
~~~


~~~text
mutation2:9 -          bucket.add(key);
mutation2:10 +          // mutation: omit registration
~~~


~~~text
reda2:197  × tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (a) same message stays refused without a second card after A → B → A 489ms
reda2:206  FAIL  tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (a) same message stays refused without a second card after A → B → A
reda2:207 AssertionError: expected [ { type: 'file_write', …(11) }, …(1) ] to have a length of 1 but got 2
reda2:215  ❯ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts:120:17
reda2:227       Tests  1 failed | 4 skipped (5)
~~~

恢复两份备份后全文件重跑。

~~~text
green2:192  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (a) same message stays refused without a second card after A → B → A 1104ms
green2:365  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (b) a new message asks again and never auto-allows the denied write 570ms
green2:589  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (c) B cannot use A’s session grant for the same site and action 1477ms
green2:799  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (d) revokeGrant followed by A → B → A requires a fresh card 154ms
green2:891  ✓ tests/unit/permissions/expertSwitchPermissionIsolation.test.ts > (e) readOnly stays on A and leaves B’s mode unchanged 96ms
green2:894       Tests  5 passed (5)
~~~

## 真实运行

### Web 无模型通过记录

独立 Playwright 驱动启动 WEB_HOST=127.0.0.1 WEB_PORT=31281 或 31282 的 `node dist/web/webServer.cjs`，设置 `CODE_AGENT_E2E=1`、`CODE_AGENT_DISABLE_RENDERER_HOT_UPDATE=1`，以隔离目录设置 HOME、CODE_AGENT_HOME 和 CODE_AGENT_DATA_DIR。测试账号由仓库 E2E 环境提供，未注入登录凭据。写入 ui.language 并设置 code-agent-language，每张图前核对 html.lang 等于 zh-CN 或 en，并断言目标可见。没有 --auto-approve、模型请求、真实许可卡或 API 决策。截图均为原始 PNG，按同一次运行的编号对应操作。原始日志时间来自容器 UTC。

zh2/en2 的 01–04 截图针对 1440×950 目录入口。05–09 记录缩到 900×800 后点专家、输入 Review 42、Tab 选第二人、Enter 后空框和返回草稿。zh3/en3 独立复测 900×800，从折叠侧栏展开，点击 A 输入草稿，鼠标切 B，确认空框，再仅用 Tab、Enter 经名册入口和主理人返回同一 A。第 16 行记录 A、B、A 身份。没有用脚本设置会话状态。

#### zh2

`node .reports/roster/web.cjs --lang zh --out zh2`


~~~text
zh2.log:1 2027-01-01T03:41:58.143Z click sidebar-choose-folder-entry
zh2.log:2 2027-01-01T03:41:58.329Z 01-toast 网页版没法选这台电脑上的文件夹，请在桌面版里重新选择这个文件夹。
zh2.log:3 2027-01-01T03:41:58.497Z Spaces > New space picker count 0
zh2.log:4 2027-01-01T03:41:58.798Z 02-hint 输入或粘贴 Neo 能访问的工作文件夹的绝对路径，例如 /work/weekly-report。
zh2.log:5 2027-01-01T03:41:59.043Z submit retained Review, Follow up, /workspace/code-agent/.reports/roster/zh2-work-absent
zh2.log:6 2027-01-01T03:41:59.467Z 03-error 找不到这个文件夹：/workspace/code-agent/.reports/roster/zh2-work-absent。请检查路径是否写对，或先在电脑上建好这个文件夹。
zh2.log:7 2027-01-01T03:41:59.897Z submit /workspace/code-agent/.reports/roster/zh2-work {"id":"proj_625cad1c63c6","name":"Review","workspace_path":"/workspace/code-agent/.reports/roster/zh2-work","workspace_key":"cad95e0c6a1e16b2","status":"active","description":"Follow up","is_deleted":0,"created_at":1798774919812,"updated_at":1798774919812,"archived_at":null,"source_revision":0,"space_promoted_at":1798774919812,"cloud_project_id":null,"memory_policy":"default"}
zh2.log:8 2027-01-01T03:42:00.152Z 04-project Review空闲Follow up暂无活动
zh2.log:9 2027-01-01T03:42:00.814Z 05-roster 同事Neo主理人文档办公持衡合同审查顾问记言会议纪要与行政助理数据分析知微数据分析师内容营销青禾内容主理人产品管理牧之资深产品经理研究调研万卷文献综述研究员溯真竞品与市场情报分析师效率自动化明镜项目复盘顾问
zh2.log:10 2027-01-01T03:42:01.318Z click roster-page-持衡 session_a6b9fd34-6c13-4d67-88b6-6b957c9769a3
zh2.log:11 2027-01-01T03:42:01.884Z 06-mouse Review 42
zh2.log:12 2027-01-01T03:42:03.436Z 07-tab 记言会议纪要与行政助理
zh2.log:13 2027-01-01T03:42:03.815Z Enter session_d6076a09-228b-4035-a66d-a832b68058d5
zh2.log:14 2027-01-01T03:42:04.151Z 08-enter
zh2.log:15 2027-01-01T03:42:05.024Z 09-return Review 42
zh2.log:16 2027-01-01T03:42:05.034Z A B A session_a6b9fd34-6c13-4d67-88b6-6b957c9769a3 session_d6076a09-228b-4035-a66d-a832b68058d5 session_a6b9fd34-6c13-4d67-88b6-6b957c9769a3 Review 42 [{"id":"session_a6b9fd34-6c13-4d67-88b6-6b957c9769a3","title":"持衡","project_id":"proj_unsorted","working_directory":null},{"id":"session_d6076a09-228b-4035-a66d-a832b68058d5","title":"记言","project_id":"proj_unsorted","working_directory":null}]
~~~

<details><summary>zh2 原图与目标</summary>

![zh2 01-toast](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-01-toast.png)

![zh2 02-hint](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-02-hint.png)

![zh2 03-error](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-03-error.png)

![zh2 04-project](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-04-project.png)

![zh2 05-roster](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-05-roster.png)

![zh2 06-mouse](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-06-mouse.png)

![zh2 07-tab](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-07-tab.png)

![zh2 08-enter](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-08-enter.png)

![zh2 09-return](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh2-09-return.png)

</details>

#### en2

`node .reports/roster/web.cjs --lang en --out en2`


~~~text
en2.log:1 2027-01-01T03:42:23.008Z click sidebar-choose-folder-entry
en2.log:2 2027-01-01T03:42:23.271Z 01-toast A browser tab can't choose a folder on this computer. Re-select it in the desktop app.
en2.log:3 2027-01-01T03:42:23.576Z Spaces > New space picker count 0
en2.log:4 2027-01-01T03:42:23.994Z 02-hint Enter or paste the absolute path of a work folder Neo can access, such as /work/weekly-report.
en2.log:5 2027-01-01T03:42:24.651Z submit retained Review, Follow up, /workspace/code-agent/.reports/roster/en2-work-absent
en2.log:6 2027-01-01T03:42:25.146Z 03-error This folder doesn't exist: /workspace/code-agent/.reports/roster/en2-work-absent. Check the path, or create the folder first.
en2.log:7 2027-01-01T03:42:25.919Z submit /workspace/code-agent/.reports/roster/en2-work {"id":"proj_5994ca976087","name":"Review","workspace_path":"/workspace/code-agent/.reports/roster/en2-work","workspace_key":"e7d014b968a0f336","status":"active","description":"Follow up","is_deleted":0,"created_at":1798774945771,"updated_at":1798774945771,"archived_at":null,"source_revision":0,"space_promoted_at":1798774945771,"cloud_project_id":null,"memory_policy":"default"}
en2.log:8 2027-01-01T03:42:26.472Z 04-project ReviewIdleFollow upNo activity yet
en2.log:9 2027-01-01T03:42:27.462Z 05-roster TeammatesNeoLeadDocs & officeChihengContract Review AdvisorJiyanMeeting Notes & Admin AssistantData analysisZhiweiData AnalystContent marketingQingheContent LeadProduct managementMuzhiSenior Product ManagerResearchWanjuanLiterature Review ResearcherSuzhenCompetitive & Market Intelligence AnalystAutomationMingjingProject Retrospective Advisor
en2.log:10 2027-01-01T03:42:28.545Z click roster-page-持衡 session_44c82217-0de0-4931-8716-69a344bfbf09
en2.log:11 2027-01-01T03:42:29.166Z 06-mouse Review 42
en2.log:12 2027-01-01T03:42:31.501Z 07-tab JiyanMeeting Notes & Admin Assistant
en2.log:13 2027-01-01T03:42:32.248Z Enter session_e7c9dcba-e4fa-4e3b-8c02-1393c3c2155b
en2.log:14 2027-01-01T03:42:32.757Z 08-enter
en2.log:15 2027-01-01T03:42:34.199Z 09-return Review 42
en2.log:16 2027-01-01T03:42:34.212Z A B A session_44c82217-0de0-4931-8716-69a344bfbf09 session_e7c9dcba-e4fa-4e3b-8c02-1393c3c2155b session_44c82217-0de0-4931-8716-69a344bfbf09 Review 42 [{"id":"session_44c82217-0de0-4931-8716-69a344bfbf09","title":"Chiheng","project_id":"proj_unsorted","working_directory":null},{"id":"session_e7c9dcba-e4fa-4e3b-8c02-1393c3c2155b","title":"Jiyan","project_id":"proj_unsorted","working_directory":null}]
~~~

<details><summary>en2 原图与目标</summary>

![en2 01-toast](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-01-toast.png)

![en2 02-hint](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-02-hint.png)

![en2 03-error](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-03-error.png)

![en2 04-project](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-04-project.png)

![en2 05-roster](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-05-roster.png)

![en2 06-mouse](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-06-mouse.png)

![en2 07-tab](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-07-tab.png)

![en2 08-enter](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-08-enter.png)

![en2 09-return](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en2-09-return.png)

</details>

#### zh3

`node .reports/roster/narrow.cjs --lang zh --out zh3`


~~~text
zh3.log:1 2027-01-01T03:43:42.977Z 01-folded
zh3.log:2 2027-01-01T03:43:43.597Z 02-expanded 同事
zh3.log:3 2027-01-01T03:43:44.172Z 03-list 同事Neo主理人文档办公持衡合同审查顾问记言会议纪要与行政助理数据分析知微数据分析师内容营销青禾内容主理人产品管理牧之资深产品经理研究调研万卷文献综述研究员溯真竞品与市场情报分析师效率自动化明镜项目复盘顾问
zh3.log:4 2027-01-01T03:43:45.147Z click roster-page-持衡 session_aa2e5952-b4b6-4894-a8cc-e5864942aea6
zh3.log:5 2027-01-01T03:43:46.185Z 04-draft Review 42
zh3.log:6 2027-01-01T03:43:46.963Z 05-mouse 记言会议纪要与行政助理
zh3.log:7 2027-01-01T03:43:48.162Z click roster-page-记言 session_f8a14e04-5ff0-4fbe-84ac-972367cdab37
zh3.log:8 2027-01-01T03:43:48.782Z 06-blank
zh3.log:9 2027-01-01T03:43:52.444Z Tab x 21 sidebar-capability-roster
zh3.log:10 2027-01-01T03:43:52.713Z 07-entry 同事
zh3.log:11 2027-01-01T03:43:53.854Z Tab x 15 roster-page-lead
zh3.log:12 2027-01-01T03:43:54.046Z 08-lead Neo主理人
zh3.log:13 2027-01-01T03:43:54.193Z Tab x 2 roster-page-持衡
zh3.log:14 2027-01-01T03:43:54.298Z 09-focused 持衡合同审查顾问
zh3.log:15 2027-01-01T03:43:54.858Z 10-return Review 42
zh3.log:16 2027-01-01T03:43:54.891Z A B A session_aa2e5952-b4b6-4894-a8cc-e5864942aea6 session_f8a14e04-5ff0-4fbe-84ac-972367cdab37 session_aa2e5952-b4b6-4894-a8cc-e5864942aea6
~~~

<details><summary>zh3 原图与目标</summary>

![zh3 01-folded](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-01-folded.png)

![zh3 02-expanded](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-02-expanded.png)

![zh3 03-list](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-03-list.png)

![zh3 04-draft](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-04-draft.png)

![zh3 05-mouse](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-05-mouse.png)

![zh3 06-blank](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-06-blank.png)

![zh3 07-entry](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-07-entry.png)

![zh3 08-lead](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-08-lead.png)

![zh3 09-focused](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-09-focused.png)

![zh3 10-return](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/zh3-10-return.png)

</details>

#### en3

`node .reports/roster/narrow.cjs --lang en --out en3`


~~~text
en3.log:1 2027-01-01T03:44:17.867Z 01-folded
en3.log:2 2027-01-01T03:44:18.869Z 02-expanded Teammates
en3.log:3 2027-01-01T03:44:19.670Z 03-list TeammatesNeoLeadDocs & officeChihengContract Review AdvisorJiyanMeeting Notes & Admin AssistantData analysisZhiweiData AnalystContent marketingQingheContent LeadProduct managementMuzhiSenior Product ManagerResearchWanjuanLiterature Review ResearcherSuzhenCompetitive & Market Intelligence AnalystAutomationMingjingProject Retrospective Advisor
en3.log:4 2027-01-01T03:44:20.718Z click roster-page-持衡 session_c5cef556-f5e9-4871-9c6f-dfd918c787c5
en3.log:5 2027-01-01T03:44:21.607Z 04-draft Review 42
en3.log:6 2027-01-01T03:44:22.293Z 05-mouse JiyanMeeting Notes & Admin Assistant
en3.log:7 2027-01-01T03:44:22.968Z click roster-page-记言 session_2c8f9ca5-c072-47b4-ba54-0ee80b1769fe
en3.log:8 2027-01-01T03:44:23.277Z 06-blank
en3.log:9 2027-01-01T03:44:25.230Z Tab x 21 sidebar-capability-roster
en3.log:10 2027-01-01T03:44:25.582Z 07-entry Teammates
en3.log:11 2027-01-01T03:44:26.972Z Tab x 15 roster-page-lead
en3.log:12 2027-01-01T03:44:27.263Z 08-lead NeoLead
en3.log:13 2027-01-01T03:44:27.755Z Tab x 2 roster-page-持衡
en3.log:14 2027-01-01T03:44:28.001Z 09-focused ChihengContract Review Advisor
en3.log:15 2027-01-01T03:44:29.112Z 10-return Review 42
en3.log:16 2027-01-01T03:44:29.130Z A B A session_c5cef556-f5e9-4871-9c6f-dfd918c787c5 session_2c8f9ca5-c072-47b4-ba54-0ee80b1769fe session_c5cef556-f5e9-4871-9c6f-dfd918c787c5
~~~

<details><summary>en3 原图与目标</summary>

![en3 01-folded](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-01-folded.png)

![en3 02-expanded](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-02-expanded.png)

![en3 03-list](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-03-list.png)

![en3 04-draft](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-04-draft.png)

![en3 05-mouse](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-05-mouse.png)

![en3 06-blank](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-06-blank.png)

![en3 07-entry](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-07-entry.png)

![en3 08-lead](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-08-lead.png)

![en3 09-focused](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-09-focused.png)

![en3 10-return](N-VERIFY-COLLAB-UI-BROWSER-ROSTER-PICKER/en3-10-return.png)

</details>

**UI naming defects:** 检查 zh2、en2、zh3、en3 的 visible 文本和输入值。zh3/visible:250–251 显示「0% 已用 · 剩余 100%」「0 / 128.0k Token」，en3/visible:250–251 有同一 Token 单位。记录为可能面向用户的技术术语。目录错误中的 /workspace/code-agent/.reports/roster/{zh2,en2}-work-absent 是原样回显的输入。Review、Follow up、Review 42 为本次输入。英文 Idle 在中文对应「空闲」。未观察到其他内部命令、工具调用名或英文状态泄漏。模型路径没有可审阅的画面。

### 未运行的 mini 验收

`node ~/work/fleet-console/mini/bin/neo-realrun.mjs` 不存在。model/provider 未取得，没有原始模型对话、真实批准或拒绝卡，无法报告 request id、session id、API 响应或外部目录清单。未换用其他提供商或路由。待 mini 用原提示和 dogfood 模型执行 ②a 中英、②b 中文、②c 中文 20000 ms 与「好了，继续」，及 ③a–d 原夹具、项目和快速会话、并发摘要与缺失文件、越界写入三拒绝。无真实运行编号、输出文件或行号。


~~~text
mini:1 ls: cannot access '~/work/fleet-console/mini/bin/neo-realrun.mjs': No such file or directory
mini:2 ls: cannot access '~/work/fleet-console/mini/bin/mq-focus.py': No such file or directory
mini:3 ls: cannot access '~/work/fleet-console/mini/fixtures/realrun/会议纪要.md': No such file or directory
mini:4 ls: cannot access '~/work/fleet-console/mini/loops/templates/REALRUN-RECIPE.md': No such file or directory
mini:5 ls: cannot access '~/work/fleet-console/mini/loops/templates/WEB-SHOT-RECIPE.md': No such file or directory
mini:6 ls: cannot access '~/.ship/grab/realrun-dev-model': No such file or directory
~~~

### 封闭权限回放的应答明细

以下为 green2 的内存回调，不经 HTTP。每项列出 requestId、sessionId、tool、response 和原始位置，与真实卡片分开。

~~~text
green2:87-89,108-109 requestId: 'perm-7002be0a-683f-4803-9b16-c216ab377421', sessionId: 'session_293dd0fc-3f51-4d48-9bab-61d4084912c3', tool: 'Write', response: 'deny',
green2:255-257,276-277 requestId: 'perm-7e092f23-6c79-4d3b-9704-b70d32b15fb4', sessionId: 'session_26a4d4c6-09d2-4c45-8eaf-8b8ed0bb11cc', tool: 'Write', response: 'deny',
green2:338-340,359-360 requestId: 'perm-5d37d436-9b52-490b-98e7-20663fd3864f', sessionId: 'session_26a4d4c6-09d2-4c45-8eaf-8b8ed0bb11cc', tool: 'Write', response: 'deny',
green2:432-434,448-449 requestId: 'perm-310303c7-c60d-4e3e-b4ff-061e6c8d08a5', sessionId: 'session_3c68f4a1-13d3-40c5-a5d9-303e796e681b', tool: 'Browser', response: 'allow_run',
green2:567-569,583-584 requestId: 'perm-d5b13ce5-c67f-43f3-8d07-04e8926c0b31', sessionId: 'session_2e40801d-da1c-478f-af64-74920a03b700', tool: 'Browser', response: 'deny',
green2:645-647,661-662 requestId: 'perm-e863de5a-d361-4c90-8d85-12fb954a3ba1', sessionId: 'session_4dffcadc-a903-47e9-9a22-bef152806644', tool: 'Browser', response: 'allow_run',
green2:777-779,793-794 requestId: 'perm-23da9ebd-87bb-4bfe-8969-5b3362658aee', sessionId: 'session_4dffcadc-a903-47e9-9a22-bef152806644', tool: 'Browser', response: 'deny',
green2:864-866,885-886 requestId: 'perm-2d75f3a6-08fe-4472-9940-7a65fb137f9f', sessionId: 'session_d2107954-7171-4245-a164-d06d1cd90176', tool: 'Write', response: 'deny',
~~~

## Acceptance self-check

### 最终本地结论

- [x] ① 云端中英浏览器流程、原图及自动化，见 zh2、en2、ab。
- [x] ② 原有四文件通过，仅限封闭测试。
- [ ] ②a–c 原模型接管、未接管、超时及恢复。
- [x] ③ 新增测试与 ③c 中英文窄屏鼠标和纯键盘往返。
- [ ] ③a、③b、③d 按原夹具与模型运行，③c 在同一项目场景中复核。
- [x] ④ 已运行的目标路径未发现生产缺陷。⑤ 两处独立变异均红，恢复后五例全绿。
- [ ] ⑥ 完整 dogfood 验收、mini 的 mq-focus.py、gates:fast 和最终 HEAD 的 CI。

**通过**。target:1494–1495 共 13 个文件 111 例。pages2:682 为 7 例，swarm5:2738 为 34 例，三组最终运行均无失败、无跳过。lint3、type2、两个 ratchet 和 browser-runtime 退出 0。第一轮失败及修复过程保留在下文。swarm5:2742 的 axe 输出为 39 次扫描，5 类问题，495 个节点。该计数不是用例失败数。

**清理**。全部结束后通过 ps -eo stat,pid,comm,args 筛查本轮 Chromium、chrome-headless、Playwright、ffmpeg、WebServer 与本机 Bridge，排除僵尸状态。原始计数为 `0 .reports/roster/live`。workbench-overview-preview-first.spec.ts:160、230 自动写出的两张非本单图片取回 HEAD 原内容。git diff --exit-code -- src tests/e2e/screenshots 返回 0。

### 测试和本地检查

~~~sh
export CI=true CODE_AGENT_KEYCHAIN_DISABLED=1 CODE_AGENT_SKIP_CLOUD_SESSION_LIST=1 OS_SANDBOX_ENABLED=false
npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/projectSpaceDirectory.test.tsx tests/renderer/services/sidebarWebChooseFolder.test.tsx tests/renderer/services/tauriPluginFacade.test.ts tests/unit/tools/vision/browserWaitForUser.test.ts tests/renderer/components/browserHumanTakeoverBar.test.tsx tests/renderer/components/browserAgentWindowStageInput.test.tsx tests/unit/services/surfaceExecution/managedBrowserWaitPark.test.ts
npx vitest run --maxWorkers=2 --reporter=verbose tests/renderer/components/RosterPageSwitch.test.tsx tests/unit/permissions/expertSwitchPermissionIsolation.test.ts tests/renderer/components/RosterPage.test.tsx tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/utils/inviteExpert.test.ts tests/unit/services/expertHomes.test.ts tests/renderer/components/projectSpaceDirectory.test.tsx tests/renderer/services/sidebarWebChooseFolder.test.tsx tests/renderer/services/tauriPluginFacade.test.ts tests/unit/tools/vision/browserWaitForUser.test.ts tests/renderer/components/browserHumanTakeoverBar.test.tsx tests/renderer/components/browserAgentWindowStageInput.test.tsx tests/unit/services/surfaceExecution/managedBrowserWaitPark.test.ts
npx eslint tests/renderer/components/RosterPageSwitch.test.tsx tests/unit/permissions/expertSwitchPermissionIsolation.test.ts tests/e2e/secondary-pages-layout.spec.ts
npm run typecheck
node scripts/host-chinese-error-ratchet.mjs
node scripts/attention-budget-ratchet.mjs
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
~~~

~~~text
ab:476  Test Files  7 passed (7)
ab:477       Tests  67 passed (67)
ab:478    Start at  03:37:13
ab:479    Duration  37.18s (transform 64%, import 19%, environment 10%, tests 7%, setup 1%)
ab:484 0
~~~


~~~text
target:1494  Test Files  13 passed (13)
target:1495       Tests  111 passed (111)
target:1496    Start at  03:42:33
target:1497    Duration  161.59s (transform 48%, import 23%, tests 21%, environment 8%, setup 1%)
target:1502 0
~~~


~~~text
lint3:1 0
~~~


~~~text
type2:2 > code-agent@0.35.0 typecheck
type2:3 > node node_modules/typescript7/bin/tsc --noEmit
type2:5 0
~~~


~~~text
host-chinese-error-ratchet:1 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
host-chinese-error-ratchet:2 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
host-chinese-error-ratchet:3 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
host-chinese-error-ratchet:4 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host-chinese-error-ratchet:5 0
~~~


~~~text
attention-budget-ratchet:1 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
attention-budget-ratchet:2 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
attention-budget-ratchet:3 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
attention-budget-ratchet:4 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention-budget-ratchet:5 0
~~~


~~~text
receipt:1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
receipt:2 0
~~~

末行单个数字为命令 exit code。13 个文件包括首轮 7 个，不重复计数。Vitest 观察到原有 React act 警告。没有模型可见变更，PROMPT_VERSION、回执和模型提示保持原样。没有新增测试专用导出。未修改生产源，条件检查 check-design-system、check-copy、tests/security 不适用。

### Playwright

`PLAYWRIGHT_BROWSERS_PATH=$PWD/.reports/roster/pw E2E_SKIP_BUILD=1`，指向本次构建，使用系统 /usr/bin/chromium 和 /usr/bin/ffmpeg 的本地符号链接。诊断指出没有完整捆绑缓存。pages 与 pages2 使用 E2E_DISABLE_VIDEO=1，pages 另有独立输出目录。

~~~sh
npm run verify:browser-runtime && npm run test:swarm:e2e
npx playwright test --config tests/e2e/playwright.e2e.config.ts tests/e2e/secondary-pages-layout.spec.ts
~~~
首轮 swarm4 在系统 Chromium 上运行。两张审批卡文本出现差异。按 docs/evidence/N-P3-1220-MEMORYTAB-TSX-3E6798-SYSTEMIC.md 第 136、216 行的云端先例，在 .reports/roster/linux 下解包 @sparticuz/chromium@148.0.0，使用 Chromium 148.0.7778.0。单独的 FONTCONFIG_FILE 使用 DejaVu、Liberation、Noto Color Emoji、WenQuanYi Zen Hei、IPA Gothic 和 Unifont，并选择 RGB。visual 和 swarm5 都关闭录像并使用这个临时浏览器目录。没有改快照、字体源代码、仓内依赖、阈值或 E2E 跳过条件。visual 只跑 visual-shotbase.spec.ts 两个主题。

~~~text
bridge-build:7   ✓ Bridge → dist/bridge/code-agent-bridge.cjs (499ms)
~~~


~~~text
bridge:1 code-agent-bridge listening on http://127.0.0.1:9527
~~~

pages2:575–682 七例通过。首次 geometry 报警在隔离重跑中未复现。pages2 的 axe 报告有 40 个节点，color-contrast 29、document-title 7、nested-interactive 1、select-name 2、target-size 1，不能声称无障碍零问题。

~~~text
swarm4:67   E2E web port: 24700 (derived from PID) [skip-build]
swarm4:590 Running 34 tests using 1 worker
swarm4:592   E2E web port: 24700 (derived from PID) [skip-build]
swarm4:895   ✓   1 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:113:1 › 长会话打开过程中往上滚：滚轮落在还隐藏的列表上，显示后停在上翻处，不被拽回底部 (57.8s)
swarm4:1166   ✓   2 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:193:3 › 长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（标准回复） (1.0m)
swarm4:1424   ✓   3 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:193:3 › 长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（短回复） (53.0s)
swarm4:1723   ✓   4 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (1.2m)
swarm4:1991   ✓   5 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏已显示） (59.6s)
swarm4:2009   ✓   6 [chromium] › tests/e2e/design-canvas-conversational.e2e.spec.ts:91:1 › 从聊天点设计画布入口 → design-canvas tab 激活 + konva 画布非零尺寸渲染 (31.2s)
swarm4:2021   ✓   7 [chromium] › tests/e2e/design-canvas-conversational.e2e.spec.ts:144:1 › 右栏能整栏收起，再从标题栏展开回原来的面板 (28.6s)
swarm4:2054   ✓   8 [chromium] › tests/e2e/geometry-guard.spec.ts:206:1 › 聊天输入框、发送/停止按钮与审批卡按钮及负面遮挡/越界反例在双视口 (1200x800 / 960x640) 通过几何守卫 (29.9s)
swarm4:2076   ✓   9 [chromium] › tests/e2e/geometry-guard.spec.ts:313:1 › ScheduleConfirmCard 几何探测与遮挡反例在双视口 (1200x800 / 960x640) 通过几何守卫 (21.7s)
swarm4:2082   ✓  10 [chromium] › tests/e2e/meeting-sync.spec.ts:12:1 › pure Web idle mode triggers zero unsolicited getMeetingStatus polls (13.5s)
swarm4:2112   ✓  11 [chromium] › tests/e2e/meeting-sync.spec.ts:37:1 › Host SSE push enforces monotonic version and isolates ended banner by sessionId (13.2s)
swarm4:2120   ✓  12 [chromium] › tests/e2e/notification-triage.spec.ts:201:3 › Notification semantic triage (Wave 1 #9) › Toast anchors in fixed top-right corner, never dead-center, and stays separated from MeetingBar (12.3s)
swarm4:2151   ✓  13 [chromium] › tests/e2e/notification-triage.spec.ts:278:3 › Notification semantic triage (Wave 1 #9) › System notification denied env fault renders as once-dismissible status bar + Settings red dot, never a Toast; meeting reminder uses separate slot (20.8s)
swarm4:2165   ✓  14 [chromium] › tests/e2e/notification-triage.spec.ts:357:3 › Notification semantic triage (Wave 1 #9) › Policy B in-app return summary appears once on return and clears after being seen (20.8s)
swarm4:2191   ✓  15 [chromium] › tests/e2e/notification-triage.spec.ts:412:3 › Notification semantic triage (Wave 1 #9) › 960x640 minimum window (collapsed sidebar): MeetingReminderSlot and Toast clear stacked top banners and never occlude ChatInput (14.9s)
swarm4:2387   ✓  16 [chromium] › tests/e2e/permission-allowlist.spec.ts:134:3 › 真实 image_analyze + pdf_generate 硬白名单与路径简写/展开核实 · zh (17.4s)
swarm4:2447   ✓  17 [chromium] › tests/e2e/permission-allowlist.spec.ts:264:3 › 日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · zh (14.8s)
swarm4:2511   ✓  18 [chromium] › tests/e2e/permission-allowlist.spec.ts:134:3 › 真实 image_analyze + pdf_generate 硬白名单与路径简写/展开核实 · en (15.5s)
swarm4:2588   ✓  19 [chromium] › tests/e2e/permission-allowlist.spec.ts:264:3 › 日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · en (17.1s)
swarm4:2600   ✓  20 [chromium] › tests/e2e/runtime-error-guard.spec.ts:47:1 › 正常主界面与新建会话零运行期错误，且可写出 --sensor-json 兼容摘要 (26.4s)
swarm4:2612   ✓  21 [chromium] › tests/e2e/runtime-error-guard.spec.ts:80:1 › 负面反例：注入 pageerror / console.error / /api/** 500 必须触发硬门阻断，作用域豁免退出后失效 (21.1s)
swarm4:2661   ✓  22 [chromium] › tests/e2e/schedule-confirm-footer.spec.ts:441:1 › calendar-banner viewports (1440x900, 1200x800, 960x640 multiline, 1024x420 short-window fallback): sticky footer stays unclipped and operable (30.0s)
swarm4:2673   ✓  23 [chromium] › tests/e2e/schedule-confirm-footer.spec.ts:524:1 › 960x640-no-banner: sticky footer toggle and primary actions stay 100% unclipped and hit-testable (11.9s)
swarm4:2678   ✓  24 [chromium] › tests/e2e/swarm-chain.spec.ts:75:1 › swarm event 从 EventBus 一路传到 DOM (7.7s)
swarm4:2682   ✓  25 [chromium] › tests/e2e/swarm-chain.spec.ts:197:1 › dev route 拒绝格式非法的 body (5.6s)
swarm4:2687   ✓  26 [chromium] › tests/e2e/swarm-chain.spec.ts:208:1 › pending launch request 会以内联卡片出现在聊天区 (6.9s)
swarm4:2721   ✓  27 [chromium] › tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (1 images) (24.1s)
swarm4:2756   ✓  28 [chromium] › tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (3 images) (26.2s)
swarm4:2792   ✓  29 [chromium] › tests/e2e/thinking-collapse.spec.ts:72:1 › 纯思考无工具轮点击「已思考 N 秒」可展开和收起思考正文 (24.2s)
swarm4:2810   ✘  30 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (37.9s)
swarm4:2811   E2E web port: 24700 (derived from PID) [skip-build]
swarm4:2829   ✘  31 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (retry #1) (42.1s)
swarm4:2830   E2E web port: 24700 (derived from PID) [skip-build]
swarm4:2848   ✘  32 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (39.9s)
swarm4:2849   E2E web port: 24700 (derived from PID) [skip-build]
swarm4:2867   ✘  33 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (retry #1) (43.5s)
swarm4:2868   E2E web port: 24700 (derived from PID) [skip-build]
swarm4:2880   ✓  34 [chromium] › tests/e2e/workbench-overview-preview-first.spec.ts:143:1 › 右栏概览空态保持轻量，旧的清单外壳已移除 (24.1s)
swarm4:2891   ✓  35 [chromium] › tests/e2e/workbench-overview-preview-first.spec.ts:166:1 › 右栏概览有产物时：四模块分区稳定，点击后一步进入原生 preview tab (21.2s)
swarm4:2910   ✓  36 [chromium] › tests/e2e/workbench-overview-preview-first.spec.ts:233:1 › HTML preview persists a script-rendered checklist across reopen and standing refresh (1.1m)
swarm4:2915     Error: expect(locator).toHaveScreenshot(expected) failed
swarm4:2917     Locator: locator('.h-screen')
swarm4:2918       5578 pixels (ratio 0.01 of all image pixels) are different.
swarm4:2925       - waiting for locator('.h-screen')
swarm4:2933       - 5578 pixels (ratio 0.01 of all image pixels) are different.
swarm4:2935       - waiting for locator('.h-screen')
swarm4:2944       - 5578 pixels (ratio 0.01 of all image pixels) are different.
swarm4:2957     Expected: tests/e2e/visual-shotbase.spec.ts-snapshots/dangerous-command-approval-light-chromium-linux.png
swarm4:2958     Received: test-results/visual-shotbase-危险命令审批卡-·-light-chromium/dangerous-command-approval-light-actual.png
swarm4:2986     Error: expect(locator).toHaveScreenshot(expected) failed
swarm4:2988     Locator: locator('.h-screen')
swarm4:2989       5578 pixels (ratio 0.01 of all image pixels) are different.
swarm4:2996       - waiting for locator('.h-screen')
swarm4:3004       - 5578 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3006       - waiting for locator('.h-screen')
swarm4:3015       - 5578 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3028     Expected: tests/e2e/visual-shotbase.spec.ts-snapshots/dangerous-command-approval-light-chromium-linux.png
swarm4:3029     Received: test-results/visual-shotbase-危险命令审批卡-·-light-chromium-retry1/dangerous-command-approval-light-actual.png
swarm4:3057     Error: expect(locator).toHaveScreenshot(expected) failed
swarm4:3059     Locator: locator('.h-screen')
swarm4:3060       5096 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3067       - waiting for locator('.h-screen')
swarm4:3075       - 5096 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3077       - waiting for locator('.h-screen')
swarm4:3086       - 5096 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3099     Expected: tests/e2e/visual-shotbase.spec.ts-snapshots/dangerous-command-approval-dark-chromium-linux.png
swarm4:3100     Received: test-results/visual-shotbase-危险命令审批卡-·-dark-chromium/dangerous-command-approval-dark-actual.png
swarm4:3128     Error: expect(locator).toHaveScreenshot(expected) failed
swarm4:3130     Locator: locator('.h-screen')
swarm4:3131       5096 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3138       - waiting for locator('.h-screen')
swarm4:3146       - 5096 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3148       - waiting for locator('.h-screen')
swarm4:3157       - 5096 pixels (ratio 0.01 of all image pixels) are different.
swarm4:3170     Expected: tests/e2e/visual-shotbase.spec.ts-snapshots/dangerous-command-approval-dark-chromium-linux.png
swarm4:3171     Received: test-results/visual-shotbase-危险命令审批卡-·-dark-chromium-retry1/dangerous-command-approval-dark-actual.png
swarm4:3199   2 failed
swarm4:3202   32 passed (17.7m)
swarm4:3206 Scans: 39; rules with violations: 5; violating nodes: 510.
swarm4:3217 1
~~~


~~~text
visual:1   E2E web port: 34923 (derived from PID) [skip-build]
visual:372 Running 2 tests using 1 worker
visual:536   E2E web port: 34923 (derived from PID) [skip-build]
visual:592   ✓  1 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (36.9s)
visual:613   ✓  2 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (36.0s)
visual:615   2 passed (1.4m)
visual:616 0
~~~


~~~text
swarm5:65   E2E web port: 36865 (derived from PID) [skip-build]
swarm5:588 Running 34 tests using 1 worker
swarm5:590   E2E web port: 36865 (derived from PID) [skip-build]
swarm5:878   ✓   1 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:113:1 › 长会话打开过程中往上滚：滚轮落在还隐藏的列表上，显示后停在上翻处，不被拽回底部 (38.0s)
swarm5:1134   ✓   2 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:193:3 › 长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（标准回复） (40.7s)
swarm5:1391   ✓   3 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:193:3 › 长会话换入更多卡片后，隐藏期和显示后的滚轮位移不漂移（短回复） (41.3s)
swarm5:1659   ✓   4 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏未显示） (41.1s)
swarm5:1912   ✓   5 [chromium] › tests/e2e/chat-long-session-entry-wheel.spec.ts:232:3 › 长会话列表挂载前上翻，揭示后保留位置（骨架屏已显示） (38.7s)
swarm5:1923   ✓   6 [chromium] › tests/e2e/design-canvas-conversational.e2e.spec.ts:91:1 › 从聊天点设计画布入口 → design-canvas tab 激活 + konva 画布非零尺寸渲染 (14.3s)
swarm5:1934   ✓   7 [chromium] › tests/e2e/design-canvas-conversational.e2e.spec.ts:144:1 › 右栏能整栏收起，再从标题栏展开回原来的面板 (15.3s)
swarm5:1952   ✓   8 [chromium] › tests/e2e/geometry-guard.spec.ts:206:1 › 聊天输入框、发送/停止按钮与审批卡按钮及负面遮挡/越界反例在双视口 (1200x800 / 960x640) 通过几何守卫 (8.0s)
swarm5:1973   ✓   9 [chromium] › tests/e2e/geometry-guard.spec.ts:313:1 › ScheduleConfirmCard 几何探测与遮挡反例在双视口 (1200x800 / 960x640) 通过几何守卫 (8.7s)
swarm5:1978   ✓  10 [chromium] › tests/e2e/meeting-sync.spec.ts:12:1 › pure Web idle mode triggers zero unsolicited getMeetingStatus polls (9.9s)
swarm5:2007   ✓  11 [chromium] › tests/e2e/meeting-sync.spec.ts:37:1 › Host SSE push enforces monotonic version and isolates ended banner by sessionId (10.4s)
swarm5:2016   ✓  12 [chromium] › tests/e2e/notification-triage.spec.ts:201:3 › Notification semantic triage (Wave 1 #9) › Toast anchors in fixed top-right corner, never dead-center, and stays separated from MeetingBar (10.1s)
swarm5:2046   ✓  13 [chromium] › tests/e2e/notification-triage.spec.ts:278:3 › Notification semantic triage (Wave 1 #9) › System notification denied env fault renders as once-dismissible status bar + Settings red dot, never a Toast; meeting reminder uses separate slot (16.4s)
swarm5:2057   ✓  14 [chromium] › tests/e2e/notification-triage.spec.ts:357:3 › Notification semantic triage (Wave 1 #9) › Policy B in-app return summary appears once on return and clears after being seen (12.4s)
swarm5:2086   ✓  15 [chromium] › tests/e2e/notification-triage.spec.ts:412:3 › Notification semantic triage (Wave 1 #9) › 960x640 minimum window (collapsed sidebar): MeetingReminderSlot and Toast clear stacked top banners and never occlude ChatInput (6.3s)
swarm5:2281   ✓  16 [chromium] › tests/e2e/permission-allowlist.spec.ts:134:3 › 真实 image_analyze + pdf_generate 硬白名单与路径简写/展开核实 · zh (6.8s)
swarm5:2340   ✓  17 [chromium] › tests/e2e/permission-allowlist.spec.ts:264:3 › 日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · zh (6.2s)
swarm5:2403   ✓  18 [chromium] › tests/e2e/permission-allowlist.spec.ts:134:3 › 真实 image_analyze + pdf_generate 硬白名单与路径简写/展开核实 · en (7.8s)
swarm5:2466   ✓  19 [chromium] › tests/e2e/permission-allowlist.spec.ts:264:3 › 日历审批预览双语本地化且有 title 时隐藏 UID + 多行 delegate_session 不丢行 · en (7.1s)
swarm5:2477   ✓  20 [chromium] › tests/e2e/runtime-error-guard.spec.ts:47:1 › 正常主界面与新建会话零运行期错误，且可写出 --sensor-json 兼容摘要 (14.7s)
swarm5:2488   ✓  21 [chromium] › tests/e2e/runtime-error-guard.spec.ts:80:1 › 负面反例：注入 pageerror / console.error / /api/** 500 必须触发硬门阻断，作用域豁免退出后失效 (15.4s)
swarm5:2532   ✓  22 [chromium] › tests/e2e/schedule-confirm-footer.spec.ts:441:1 › calendar-banner viewports (1440x900, 1200x800, 960x640 multiline, 1024x420 short-window fallback): sticky footer stays unclipped and operable (22.3s)
swarm5:2543   ✓  23 [chromium] › tests/e2e/schedule-confirm-footer.spec.ts:524:1 › 960x640-no-banner: sticky footer toggle and primary actions stay 100% unclipped and hit-testable (9.8s)
swarm5:2548   ✓  24 [chromium] › tests/e2e/swarm-chain.spec.ts:75:1 › swarm event 从 EventBus 一路传到 DOM (3.9s)
swarm5:2552   ✓  25 [chromium] › tests/e2e/swarm-chain.spec.ts:197:1 › dev route 拒绝格式非法的 body (4.1s)
swarm5:2557   ✓  26 [chromium] › tests/e2e/swarm-chain.spec.ts:208:1 › pending launch request 会以内联卡片出现在聊天区 (3.9s)
swarm5:2591   ✓  27 [chromium] › tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (1 images) (22.1s)
swarm5:2629   ✓  28 [chromium] › tests/e2e/swarm-chain.spec.ts:275:3 › delegated image pixels are visible in the parent timeline after reloading (3 images) (25.6s)
swarm5:2666   ✓  29 [chromium] › tests/e2e/thinking-collapse.spec.ts:72:1 › 纯思考无工具轮点击「已思考 N 秒」可展开和收起思考正文 (25.0s)
swarm5:2683   ✓  30 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · light (38.6s)
swarm5:2700   ✓  31 [chromium] › tests/e2e/visual-shotbase.spec.ts:165:3 › 危险命令审批卡 · dark (36.0s)
swarm5:2706   ✓  32 [chromium] › tests/e2e/workbench-overview-preview-first.spec.ts:143:1 › 右栏概览空态保持轻量，旧的清单外壳已移除 (18.0s)
swarm5:2717   ✓  33 [chromium] › tests/e2e/workbench-overview-preview-first.spec.ts:166:1 › 右栏概览有产物时：四模块分区稳定，点击后一步进入原生 preview tab (18.0s)
swarm5:2736   ✓  34 [chromium] › tests/e2e/workbench-overview-preview-first.spec.ts:233:1 › HTML preview persists a script-rendered checklist across reopen and standing refresh (1.0m)
swarm5:2738   34 passed (11.1m)
swarm5:2742 Scans: 39; rules with violations: 5; violating nodes: 495.
swarm5:2753 0
~~~


~~~text
pages:1   E2E web port: 26986 (derived from PID) [skip-build]
pages:534 Running 7 tests using 1 worker
pages:548   E2E web port: 26986 (derived from PID) [skip-build]
pages:598   ✓  1 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:44:1 › 同事名册只在点击入口后出现在右侧，切换页面后退出 (26.0s)
pages:611   ✘  2 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:64:1 › 三个二级页可达，且都不接管整窗——侧栏常驻可见 (26.8s)
pages:612   E2E web port: 26986 (derived from PID) [skip-build]
pages:627   ✘  3 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:64:1 › 三个二级页可达，且都不接管整窗——侧栏常驻可见 (retry #1) (39.9s)
pages:628   E2E web port: 26986 (derived from PID) [skip-build]
pages:635   ✓  4 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:91:1 › 侧栏会话列表的滚动条不挤内容轨——右轨与账号区箭头同轴的前提 (23.3s)
pages:674   ✘  5 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:134:1 › 点会话回到聊天区，二级页让位 (1.7m)
pages:675   E2E web port: 26986 (derived from PID) [skip-build]
pages:702   ✘  6 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:134:1 › 点会话回到聊天区，二级页让位 (retry #1) (1.7m)
pages:704   E2E web port: 26986 (derived from PID) [skip-build]
pages:758   ✘  7 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:153:1 › 能力中心页内 tab 深链仍可切换 (28.3s)
pages:759   E2E web port: 26986 (derived from PID) [skip-build]
pages:795   ✘  8 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:153:1 › 能力中心页内 tab 深链仍可切换 (retry #1) (28.2s)
pages:796   E2E web port: 26986 (derived from PID) [skip-build]
pages:803   ✓  9 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:166:1 › shows refresh and rollback status and lets users manage refresh from Library (19.0s)
pages:843   ✓  10 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:252:1 › 900px roster tabs through the lead and every expert, opens with Enter and preserves the first draft (16.4s)
pages:848     Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0152 at 17998.7ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 18143.9ms"}]
pages:877     Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0152 at 22843.3ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 23227.7ms"}]
pages:906     Test timeout of 90000ms exceeded.
pages:908     Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0152 at 18804.0ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 19013.7ms"}]
pages:921     Error: locator.click: Test timeout of 90000ms exceeded.
pages:923       - waiting for locator('[data-current-session-id]').first()
pages:951     Test timeout of 90000ms exceeded.
pages:953     Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 16256.7ms"}]
pages:966     Error: locator.click: Test timeout of 90000ms exceeded.
pages:968       - waiting for locator('[data-current-session-id]').first()
pages:996     Error: [runtime-error] {"pageUrl":"http://127.0.0.1:26986/","totals":{"consoleErrors":1,"pageErrors":0,"failedApiResponses":0,"unexpectedTotal":1,"suppressedTotal":0},"unexpected":{"pageErrors":[],"consoleErrors":[{"text":"Failed to load resource: net::ERR_CONNECTION_REFUSED","location":{"url":"http://localhost:9527/health","lineNumber":0,"columnNumber":0}}],"failedApiResponses":[]}}
pages:1011     Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 17540.7ms"}]
pages:1040     Error: [runtime-error] {"pageUrl":"http://127.0.0.1:26986/","totals":{"consoleErrors":1,"pageErrors":0,"failedApiResponses":0,"unexpectedTotal":1,"suppressedTotal":0},"unexpected":{"pageErrors":[],"consoleErrors":[{"text":"Failed to load resource: net::ERR_CONNECTION_REFUSED","location":{"url":"http://localhost:9527/health","lineNumber":0,"columnNumber":0}}],"failedApiResponses":[]}}
pages:1055     Error: [geometry] [{"kind":"layout-shift","region":"other","detail":"layout shift 0.0038 at 16580.8ms"},{"kind":"layout-shift","region":"other","detail":"layout shift 0.0021 at 19652.4ms"}]
pages:1082   3 failed
pages:1086   4 passed (7.7m)
pages:1090 Scans: 7; rules with violations: 3; violating nodes: 38.
pages:1099 1
~~~


~~~text
pages2:1   E2E web port: 35968 (derived from PID) [skip-build]
pages2:524 Running 7 tests using 1 worker
pages2:526   E2E web port: 35968 (derived from PID) [skip-build]
pages2:575   ✓  1 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:44:1 › 同事名册只在点击入口后出现在右侧，切换页面后退出 (17.0s)
pages2:586   ✓  2 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:64:1 › 三个二级页可达，且都不接管整窗——侧栏常驻可见 (16.4s)
pages2:593   ✓  3 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:91:1 › 侧栏会话列表的滚动条不挤内容轨——右轨与账号区箭头同轴的前提 (16.5s)
pages2:625   ✓  4 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:134:1 › 点会话回到聊天区，二级页让位 (19.0s)
pages2:635   ✓  5 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:163:1 › 能力中心页内 tab 深链仍可切换 (17.0s)
pages2:641   ✓  6 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:176:1 › shows refresh and rollback status and lets users manage refresh from Library (10.5s)
pages2:680   ✓  7 [chromium] › tests/e2e/secondary-pages-layout.spec.ts:262:1 › 900px roster tabs through the lead and every expert, opens with Enter and preserves the first draft (11.5s)
pages2:682   7 passed (2.0m)
pages2:686 Scans: 7; rules with violations: 5; violating nodes: 40.
pages2:697 0
~~~

### 失败与诊断记录

- 普通安装在 ONNX NuGet 下载失败。按 .agents/environment.json 改用 npm ci --ignore-scripts --replace-registry-host=always 和 npm run rebuild-native:system。首次 WebServer 缺 pty.node，改用已有 Node 头文件重编 node-pty。Playwright 首次创建页面时缺 ffmpeg-linux，停止该轮后使用系统 ffmpeg。未改门槛。
- 首轮 zh 误将输入放在实例数据目录内，被 workspaceAuthority.ts:72–73 拒绝。en 仅设浏览器语言被默认宿主语言覆盖。改为同级工作目录和一致的 ui.language，再从全新实例取证。
- renderer 初版 IPC 对重开中的 A 返回 idle，与运行中的前提矛盾。改为跟踪活动 id，并在离开、写入 B 错误、返回三个时点检查。lint 的 prefer-const 已修复。
- pages 原剧本点击 [data-current-session-id] 超时。该标识在 src/renderer/components/ChatView.tsx:850，打开二级页后节点已卸载。新任务也可能没有可点击的侧栏条目。cf6649755 保留原可见性断言，再通过名册打开已列出的主聊，以 SidebarSessionItem.tsx:254、333 对应的 id 点击侧栏并额外断言回到原 id。另记录原有二级页 geometry 告警与连接器页 localhost:9527 健康检查失败，未改传感器或生产页面。pages2 等其他套件完成，使用 npm run build:bridge 的仓内 Web Bridge，限定在 127.0.0.1、strict、空目录和独立 HOME，测试结束即关停。


~~~text
install:17 npm error Error: getaddrinfo EAI_AGAIN api.nuget.org
~~~


~~~text
bootstrap:17 [rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3
~~~


~~~text
swarm:94 [WebServer] Error: Failed to load native module: pty.node, checked: build/Release, build/Debug, prebuilds/linux-x64: Error: Cannot find module './prebuilds/linux-x64//pty.node'
~~~


~~~text
pty2:3 rebuilt dependencies successfully
~~~


~~~text
swarm3:646     Error: browserContext.newPage: Executable doesn't exist at /workspace/code-agent/.reports/roster/pw/ffmpeg-1011/ffmpeg-linux
~~~


~~~text
zh/host.log:605   errorMessage: 'Unsafe workspace path cannot be used to create a Project Space: /workspace/code-agent/.reports/roster/zh/work-absent',
~~~


~~~text
en.log:1 locator.click: Timeout 12000ms exceeded.
~~~


~~~text
renderer:19 AssertionError: expected { status: 'idle' } to deeply equal { status: 'running', startTime: 123 }
~~~


~~~text
lint:3   25:7  error  'runningId' is never reassigned. Use 'const' instead  prefer-const
~~~

### 静态入口核对

按原单 grep -rHnF 保留文件名及行号。

~~~text
source:1 src/renderer/components/features/projectSpace/ProjectListView.tsx:62:  const showNativeDirectoryPicker = isTauriMode();
source:2 src/renderer/i18n/projectSpace.ts:58:    webDirectoryHint: '输入或粘贴 Neo 能访问的工作文件夹的绝对路径，例如 /work/weekly-report。',
source:3 src/renderer/i18n/projectSpace.ts:176:    webDirectoryHint: 'Enter or paste the absolute path of a work folder Neo can access, such as /work/weekly-report.',
source:4 src/renderer/components/features/sidebar/useSidebarSessionActions.ts:215:      showWebDirectoryPickerHint(t.settings.workspace.actions.reselectWebHint);
source:5 src/renderer/components/features/sidebar/SidebarSessionList.tsx:238:      data-testid="sidebar-choose-folder-entry"
source:6 src/host/services/surfaceExecution/SurfaceConversationControlService.ts:194:        if (current && this.takeover.joinBrowserWait(current.requestId, subject,
source:7 src/host/tools/vision/browserWaitForUser.ts:86:export async function executeWaitForUser(input: WaitForUserInput): Promise<ToolExecutionResult> {
source:8 src/renderer/components/workbench/BrowserHumanTakeoverBar.tsx:45:        data-testid="browser-human-takeover-continue"
source:9 src/shared/constants/timeouts.ts:572: * 120s tool inactivity budget. `CODE_AGENT_BROWSER_WAIT_FOR_USER_MS` is a harness
source:10 src/shared/constants/timeouts.ts:577:  LIMIT_ENV: 'CODE_AGENT_BROWSER_WAIT_FOR_USER_MS',
source:11 src/renderer/components/features/sidebar/SidebarCapabilityZone.tsx:111:        data-testid="sidebar-capability-roster"
source:12 src/renderer/utils/inviteExpert.ts:30:    roleId, title, workspaceSessionId: store.currentSessionId ?? undefined,
source:13 src/host/services/core/repositories/expertHomes.ts:58:export async function resolveExpertHome(
source:14 src/host/security/denialRegistry.ts:172:  refuseIfGoalDenied(
source:15 src/host/permissions/toolGrantStore.ts:273:export function matchToolGrant(
source:16 src/host/permissions/grantLedger.ts:158:export function revokeGrant(id: string, config?: ConfigService): boolean | Promise<boolean> {
source:17 src/renderer/App.tsx:114:const SIDEBAR_AUTO_COLLAPSE_WIDTH = 1180;
source:18 src/renderer/components/features/chat/ChatInput/UnsentDraftNotice.tsx:81:          data-testid="unsent-draft-put-back"
~~~

### 未运行与 CI

从仓库根按原命令只探测一次，标准输出如下。

~~~sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
MISSING
NOT_RUN gates:fast / private-inputs / mini
~~~

mq-focus.py 未安装，以下检查留给 mini。上面的直接 Vitest 命令仅覆盖列出的文件。

~~~sh
python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/renderer/components tests/unit/permissions tests/renderer/components/RosterPageSwitch.test.tsx tests/unit/permissions/expertSwitchPermissionIsolation.test.ts tests/renderer/components/RosterPage.test.tsx tests/renderer/components/RosterPageExpand.test.tsx tests/renderer/utils/inviteExpert.test.ts tests/unit/services/expertHomes.test.ts tests/renderer/components/projectSpaceDirectory.test.tsx tests/renderer/services/sidebarWebChooseFolder.test.tsx
~~~

CI 待核对最终 HEAD。CI 只证明显式 job 的要求，不能补足私有门、真实模型、手工截图或未执行的本地检查。

## 任务书缺什么、我假设了什么

云端缺少 mini 工具、会议夹具及模型，未下载或构造私有输入。无模型截图与操作用真实本地 WebServer 加仓内 Playwright 完成，目录通过表单直接输入，未使用原生选择器或替代接口构造目录会话。原始图按仓库惯例放同名证据目录。保留可公开的逐行日志，未上传数据库、浏览器配置、密钥、带凭据的网络追踪或用户目录。
