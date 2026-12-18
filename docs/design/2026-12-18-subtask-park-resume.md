让后台登记表限时保留原来的子任务的执行现场，确认辅助功能或屏幕录制已允许后自动接着做，子任务始终不进入持久停车状态。

```text
普通聊天委派 ──→ 后台执行 ──→ 电脑操作因缺权限受阻
     │                            │
     │                 登记等待，保留执行现场，停止推理
     │                            ↓
原对话显示一张卡 ←────────── 按权限只读检查
     │                            ├─ 已允许 → 原任务重新观察、继续 → 结果回原对话
     └─ 点允许或去设置 ─→ 补查一次 ├─ 拒绝、到期 → 说明缺哪一步，结束等待
                                  └─ 停止、重启 → 收口，迟到的授权无效
```

## 一次普通聊天

用户说「帮我看看屏幕上这张表，找出重复的订单」。主对话把事交出去后可以继续聊天。需要看屏幕时，原对话和后台任务详情显示同一等待事实。父任务查询进度也得到等待原因和期限，不能把委派成功当成交付。

| 时机 | 对话中看见的内容 | 操作 |
|---|---|---|
| 缺屏幕录制 | 我要看屏幕上的表格。允许录制屏幕后，我会接着找重复的订单。 | 允许录制屏幕 |
| 还需辅助功能 | 我要滚动表格才能看到剩下的订单。允许使用辅助功能后，我会接着查。 | 允许使用辅助功能 |
| 系统需要手动开启 | 请在系统设置里打开「辅助功能」，打开后我会接着查。 | 打开系统设置 |
| 已确认且执行方接手 | 已允许，我正在接着查。 | 收起按钮 |
| 明确拒绝或跳过 | 这次没看屏幕。你可以把表格发到这里，我再帮你查。 | 收起按钮 |
| 等待到期 | 还没确认能看屏幕，这次先停在这里。你可以把表格发到这里。 | 收起按钮 |
| 用户停止或应用重启 | 已停止查找。 ／ 应用重新打开后，查找已中断。 | 收起按钮 |

表中是该请求的示例。通用卡只用本地化的动作和权限名称，缺少可信任务描述时用「允许录制屏幕后，我会接着做」。剩余时间按实际截止时间显示。成功以返回重复订单或明确的核查结果为准。与日历卡相同，允许后无需再点继续、重发问题或保持对话在前台。

## 现有断点

以下路径以仓根为准，基线为 `origin/main` 的 `c33953739f26`。

- 日历可从 `askCalendarFromClick`、`settleCalendarGranted` @ `src/host/permissions/envAssist/calendarGrant.ts` 收卡。根任务由 `envBlockForToolFailure` @ `src/host/agent/runtime/envBlockedTurn.ts` 识别阻塞，`armEnvResumeOnPark` @ `src/host/runtime/envResumeWaiter.ts` 等待真实状态。收卡和恢复执行是两件事。
- 根任务的电脑权限走 `publishToolEnvAssistNoticeOrPark` @ `src/host/agent/runtime/helperEnvBlock.ts`。`isQuotaWaitParkableRun` @ `src/host/runtime/quotaWaitParkability.ts` 要求持久所有者、无父任务的信封和原生恢复描述符。有 `envelope.parentRunId` 就返回假。放开这里也会影响额度等待，且无法凭空造出子任务恢复入口。
- `runBackgroundSubagent` @ `src/host/tools/modules/multiagent/spawnAgent.ts` 传入独立取消信号和后台身份。`SubagentExecutor` @ `src/host/agent/subagentExecutor.ts` 在工具返回后直接调用 `publishEnvAssistToolNotice`，随后记录失败、拼入模型输入。它绕过了根任务的停车入口。`classifyEnvBlocker` @ `src/host/permissions/envAssist/classify.ts` 给助手权限卡的默认续做方式是手动。此时即便卡片消失，原执行方也可能早已结束。
- `BackgroundSubagentRegistry.beginDurable` @ `src/host/agent/backgroundSubagentRegistry.ts` 把父运行号记为血缘。后台账本跟踪启动和进度，重启按中断结算。不能把父运行号当作子任务续跑地址。

## 架构决策草案

状态为 **草稿·待拍板**。沿用 ADR-090 的单卡、被动确认和写操作保护。新增一种进程内的有限等待，持久账本仍只负责记录执行事实和终态。

| 方案 | 授权后谁继续 | 父轮次已结束时 | 代价与取舍 |
|---|---|---|---|
| 采用后台登记表托管等待 | 原来的子任务在原调用边界醒来 | 已独立交接的任务仍有接收结果的会话 | 保留内存和执行名额，设硬期限，重启明确报中断 |
| 电脑控制工具回前台主 run | 根任务可复用已有停车与恢复 | 已委派后才发现需要看屏幕，须重新建立前台轮次并交回上下文 | 预先路由难覆盖中途发现的需要。中途移交要重建工具范围、审批、已做步骤和预算，可能重复操作，还会占住聊天。故不选 |
| 直接允许子任务持久停车 | 需要新增子任务检查点和恢复器 | 现有启动恢复会按中断处理 | 仅改判据会让等待没有接手者，且会牵连其他阻塞类型，排除 |

### 谁持有等待

1. 仅接普通聊天明确委派、已登记且可取消的本机后台任务。用 `context.events.backgroundDurableAgentId` 与登记表核对会话、父血缘、活跃实例及账本启动成功，不能依赖可能继承的 `executionRunId`。限定 `isHelperEnvBlocker` @ `src/host/permissions/envAssist/EnvBlockedError.ts` 的两对类和目标。无所有者、无可用设置入口、已终止或无法确定权限主体时保留原失败路径，明确说明未完成，不承诺续做。
2. 在分类后、发卡及写入模型结果前，登记表创建一次性等待对象。键由会话、后台任务、原调用、权限目标和随机代次组成。对象持有唤醒回调、取消订阅、截止时刻和清理函数。原执行循环在这里等待，原完成承诺保持未决。账本维持 `running` 和心跳，新增独立的等待进度字段，记录原因、期限和代次，不保存屏幕、参数、审批凭据或回调。登记或写卡失败要撤销等待并返回可见失败，禁止无限等。
3. 卡是等待的视图。给通知增加可选后台等待摘要，包含代次、数量、最近期限和展示阶段。每个会话同一助手权限共用一张后台卡，卡号独立生成。现有 `publishEnvAssistNotice` 会把同类同目标的未决卡改指向新运行，须在查找和更新时区分根卡与后台卡，沿用同一写队列串行化。后台卡保留稳定身份，每次成员变化递增版本并广播，动作校验卡号与代次，登记表保存成员集合，逐个过期或取消，最后一个退出才收卡。根卡沿用原逻辑。禁止挪用 `parkedToolCallId`、覆盖父运行号或让前端指定恢复对象。
4. 卡片落地即补探，之后按 `ENV_RESUME_POLL_INTERVAL_MS` 每秒被动检查，点击返回、窗口回焦也触发合并补探。仅真实点击能请求系统授权。检查助手自身对应权限，打开设置、点击成功、主应用有权限均不算通过。探针不可用或暂时为假时继续等，明确拒绝、跳过立即结束。助手一次请求未生效时按既有设置引导处理，不反复弹窗。
5. 从首次阻塞起按 `ENV_RESUME_TIMEOUT_MS` 给该后台任务总计最多两分钟的等待窗口，两项权限共用截止时间。已有更早的强制截止优先。只冻结该子任务的空闲检测和可暂停执行计时，不影响同会话其他任务。独立到期器不依赖探针返回，休眠恢复先查时限。期间不推理、不占电脑操作锁、不结束目录租用。每个任务每种权限最多自动唤醒一次，再遇同一拒绝就明确报告未完成。

### 授权与结束只结算一次

- 点击、轮询、取消和到期走同一个登记表入口。按代次检查成员仍活跃、信号未取消、时间未到、同一会话仍有效。同步从等待转为接手中，只有赢家能解除等待。接手前再查取消和权限，清除定时器及监听，恢复计时。迟到回包、旧卡和重复点击无效。卡片动作回包不能绕过登记表直接宣布已继续。
- 沿用 `src/host/app/nativeRecoveryHost.ts` 中 `refusedHelper` 的恢复思路。能证明执行前被拒时，原调用只结算一次，告诉模型权限已恢复、上一步未执行，让原循环自动重新观察并完成剩余步骤。未证实未执行的点击、输入或提交先核对结果，无法核对就停下说明，禁止自动重放。使旧坐标和窗口目标失效，重新经过应用授权、工具范围、预算与审批。系统授权不代替操作同意。并发成员各自重新竞争电脑控制权，取得后重读当前窗口。
- 父轮次正常返回或委派交接后退出，子任务由登记表继续托管。父轮次仍在时只展示等待进度，不发完成通知。结束后经原完成队列回到原会话，忙时排队，空闲再唤醒。父失败且未完成交接、显式取消任务树、用户停止或会话删除，先撤销等待再触发取消，删除的会话不重建。已交接后父轮次单独失败且没有取消任务树，按独立后台任务处理。
- 拒绝、超时或失去执行现场时，执行方带已完成部分和遗漏原因走原失败结算，避免模型再次请求相同权限。停止走原取消结算。所有出口在清理块释放成员、计时和工作目录，只有原完成链发一次终态。进程崩溃由启动恢复把遗留运行记为中断或已停止，按代次使残卡失效。即便卡与进度只写成功一边，也按活跃登记表对账。重启后不自动操作电脑。

## 施工落点与验收

下表中的新增符号均为提案。每行给出对应风险和能判失败的检查。

| 改动点（符号 @ 文件） | 风险 | 验收方式 |
|---|---|---|
| `runBackgroundSubagent` @ `src/host/tools/modules/multiagent/spawnAgent.ts`，`SubagentExecutor` @ `src/host/agent/subagentExecutor.ts`，`publishEnvAssistToolNotice` @ `src/host/permissions/envAssist/toolNotice.ts` | 发卡后仍把失败交回模型，或误停其他任务 | 从普通聊天委派入口分别制造两种助手拒绝。检查登记先于发卡、等待期间推理次数不变、未发终态。缺后台身份、普通截屏、登录、额度仍走原路，带父标记的停车判据仍为假 |
| `BackgroundSubagentRegistry.spawn / attachCompletion / cancelSession` @ `src/host/agent/backgroundSubagentRegistry.ts`，新增 `waitForHelperGrant` @ `src/host/agent/backgroundSubagentEnvWait.ts` | 重复执行、停止后复活、遗漏通知 | 双击和探针同时成功只接手一次。让父轮次先结束、让父任务树取消、删除会话、让写卡抛错，分别断言一次回传或取消，等待表归零 |
| `executeCollectAgent` @ `src/host/tools/modules/multiagent/collectAgent.ts`，`formatBackgroundSubagentRows` @ `src/host/tools/modules/commandCenter/backgroundSubagentTaskRows.ts` | 父任务误判卡死或完成 | 等待时查询立即返回缺少的权限与剩余时间，后台列表一致。授权接手后清除等待标记，完成后仍能收取结果 |
| `createSubagentCancellationLifecycle` @ `src/host/agent/subagentExecutorCancellation.ts`，`createTimedAbortController` @ `src/host/agent/shutdownProtocol.ts`，超时常量 @ `src/shared/constants/envResume.ts` | 空闲误杀或冻结其他任务 | 假钟跨过空闲阈值，旁路任务仍按时超时。探针挂死、两项连续缺失、到期同刻授权都不得越过总期限，清理后无轮询 |
| `BackgroundSubagentDurableLedger.noteProgress / finalize` @ `src/host/agent/backgroundSubagentDurableLedger.ts`，`createBackgroundSubagentRecoveryHandler` @ `src/host/runtime/durableRecoveryHandlers.ts`，`scheduleBackgroundSubagentIdleWake` @ `src/host/agent/backgroundSubagentIdleWake.ts` | 重启残卡、丢账或重复唤醒 | 等待中查账本心跳和进度，强杀后重启查一次中断、无可点残卡、无电脑调用。已停止的仍记停止。父忙转闲只投递一次 |
| `routes / settle` @ `src/host/ipc/envAssist.ipc.ts`，`cuaHelperProbe` @ `src/host/permissions/envAssist/probes/cuaHelperProbe.ts`，`publishEnvAssistNotice` @ `src/host/permissions/envAssist/toolNotice.ts` | 主体串用、旧卡误唤醒、不同任务互相覆盖 | 仅主应用允许时零唤醒。两个同会话成员共卡，取消其一后仅另一个继续。另会话和根卡不被改写。伪造卡号、代次、权限面板均拒绝，探针零弹窗 |
| `EnvAssistNotice` @ `src/shared/contract/envAssist.ts`，`EnvAssistNoticeSchema` @ `src/shared/contract/envAssistSchema.ts`，`EnvAssistSchemas` @ `src/shared/ipc/schemas/envAssist.ts`，`useEnvAssistStore` @ `src/renderer/stores/envAssistStore.ts`，`EnvAssistCard` @ `src/renderer/components/features/chat/EnvAssistCard.tsx`，文案 @ `src/renderer/i18n/envAssist.ts` | 缺字段、回包乱序或把允许误报为完成 | 校验两端协议往返和旧卡无新增字段。网页切会话再回来、刷新、折叠展开，检查文案、按钮和剩余时间。旧回包不能覆盖新终态 |
| `SubagentExecutor` @ `src/host/agent/subagentExecutor.ts`，复用 `src/host/tools/toolExecutor.ts` 的应用授权检查 | 重复提交或越权点击 | 切换窗口、撤回应用许可、模拟提交结果未知。检查先重新观察，旧坐标调用为零，未知提交不重放，审批照常拦截 |

真机收单用同一构建在普通聊天分别触发辅助功能、屏幕录制及依次缺两项的场景。保留授权前后原对话截图、后台账本和调用时间线，确认经过后台委派、每项一张卡、授权后原任务继续且交付可核对的结果，期间用户没有另发消息。再跑日历卡作对照，补拒绝、停止后再授权、超时三条反例。网页模拟只能证明状态流转，系统权限主体和真实授权回调须在安装包上确认。

## 评审通过后拆施工单（未建单）

1. **后台登记与限时等待**。实现登记、代次竞争、单任务计时和取消清理。交付假钟、并发、父先结束与取消测试，保持通用停车判据不变。
2. **接通电脑权限阻塞与安全续做**。依赖第 1 单。接入后台执行循环、助手探针与授权回调，交付两项权限、重复拒绝、未知写入和重新审批测试。
3. **原对话单卡与进度同步**。依赖第 1 单的等待契约。完成协议、合卡、任务详情与本地化，交付协议对称检查及切会话、并发和过期截图。
4. **重启收口和结果回传**。依赖第 1、3 单。接通账本、残卡对账和父会话通知，交付强杀重启、停止、父忙转闲的账本与通知计数。
5. **普通聊天真机回归**。依赖前四单。按上面的真机路径与日历对照验收，附构建提交、原对话截图、授权时间和最终产物，拒绝或超时后无迟到操作。
