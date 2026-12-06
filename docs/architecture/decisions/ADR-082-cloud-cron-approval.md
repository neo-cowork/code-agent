# ADR-082：云端定时任务的审批往返

- 状态：**已接受**（方案 A，爸 2026-10-02 批，10-05 确认）
- 单号：N-CLOUD-CRON-APPROVAL-DESIGN
- 基线：`origin/main@a567f8513`（`a567f8513c60412a965ca692f14ddb96aad36219`）
- 相关：ADR-075（同一 run 上的停车与续跑）、[ADR-076](./ADR-076-execution-environment.md)（执行环境；N-CLOUD-ENV-ADR 在写，本单不改那个文件）、N-CLOUD-CRON-APPROVAL-PROBE（实测，写本 ADR 时证据档缺失）、N-CLOUD-CRON-APPROVAL-IMPL（拍板后的施工单，依赖本单）

```mermaid
sequenceDiagram
  participant Run as 云端 run
  participant API as cronapi
  participant Neo as Neo
  participant Bus as approvalParkEvents
  participant Card as 飞书卡片或手机

  alt 流还连着
    Run->>API: 停在同一 run，等审批
    API-->>Neo: SSE 帧 cron_approval
    Neo->>Bus: parked
    Note over Bus,Card: 飞书订阅 parked。手机读同一停车口里的待决请求
    Bus->>Card: 现有卡片
    Card->>Neo: 决议，带来源
    Neo->>API: POST /api/cron/approval
    API->>Run: 同一 run 继续
  else 离线补拉
    Neo->>API: 启动时先拉 runs，并按同一方式重拉未决审批
    API-->>Neo: 还停着的审批
    Neo->>Bus: parked
    Bus->>Card: 现有卡片
    Card->>Neo: 决议，带来源
    Neo->>API: POST /api/cron/approval
    API->>Run: 同一 run 继续
  end
```

## 术语

| 词 | 含义 |
|----|------|
| 窄门 | cronapi 对云端只暴露一份显式名单。名单里没有的方法进不去。禁止用前缀匹配把「像 cron 的名字」放进来 |
| 审批帧 | 云端 run 停住等人时，cronapi 转发给 Neo 的一条 SSE。事件名 `cron_approval`。载荷只有最小集那一行，不带会话正文 |
| 同一 run | 批准之后继续的是已经停着的那次云端 run。Neo 不再发一次 `cron.run`，也不新开一次 agentTurn |
| 离线补拉 | Neo 重新连上时，先把错过的运行记录拉回来，再用同一模式把还停着的审批拉回来，然后才听流 |
| 停车时限 | 现有无人值守停车的 24 小时兜底。云端审批沿用这一限，不另定一个数 |
| 待核 (部署侧) | 要网关或集群才能证实的行为。code-agent 与本机能打开的树都证不了 |

审批帧载荷最小集：jobId runId approvalId tool riskClass parkedAt

## 现状锚点

code-agent 各行在基线 `a567f8513` 上打开文件核对过。任务书里的约数有漂移，下表以打开后的行为准。

cronapi 各行由采集方在 `lobster-sealos@d184fad` 核对，不是本机打开的。

| # | 事实 | 锚点 |
|---|------|------|
| 1 | 显式白名单 `ALLOWED_METHODS` 是八项。第 20 行注释禁止前缀匹配 | `lobster-sealos/cronapi/server.mjs:ALLOWED_METHODS:22` |
| 2 | 只读子集 `READ_ONLY_METHODS` | `lobster-sealos/cronapi/server.mjs:READ_ONLY_METHODS:28` |
| 3 | `handleRpc` 拒绝未列入的方法。404 `method_not_allowed` 在第 227 行 | `lobster-sealos/cronapi/server.mjs:handleRpc:226` |
| 4 | `handleEvents` 从这一行开始。`event: cron` 在第 248 行写死 | `lobster-sealos/cronapi/server.mjs:handleEvents:240` |
| 5 | 路由正则是 `^\/api\/cron\/([a-z]+)$`。方法名 `cron.${m[1]}` 在第 276 行。`/api/cron/approval` 会映到 `cron.approval`，今天不在名单里就会 404 | `lobster-sealos/cronapi/server.mjs:/api/cron/:274` |
| 6 | 只有 `frame.event === 'cron'` 到达监听者。`onEvent` 在第 206 行 | `lobster-sealos/cronapi/server.mjs:frame.event:107`；`lobster-sealos/cronapi/server.mjs:onEvent:206` |
| 7 | README 的 `ALLOWED_METHODS` 在第 45 行。只有 cron 事件离开 pod 的那一行是 `README.md:47` | `lobster-sealos/cronapi/README.md:ALLOWED_METHODS:45`；`lobster-sealos/cronapi/README.md:only-cron-events:47` |
| 8 | 测试锁住：白名单外的方法一律 404 | `lobster-sealos/cronapi/server.test.mjs:白名单外的方法一律 404:63` |
| 9 | Neo 看到的运行记录没有审批字段，也没有预算字段 | `src/host/cron/cronApiClient.ts:CronApiRun:8` |
| 10 | 声明到云端的载荷是 `agentTurn` 或 `command`。函数体里没有 `maxRunBudget`，也没有审批字段 | `src/host/cron/cronApiClient.ts:actionToCronApiPayload:72` |
| 11 | 云端任务固定 `sessionTarget: 'isolated'` | `src/host/cron/cronApiClient.ts:sessionTarget:136` |
| 12 | 创建请求体是声明键加上上面的可变字段，仍然没有预算、没有审批 | `src/host/cron/cronApiClient.ts:buildCronApiAddParams:147` |
| 13 | 客户端类。实际打到的路径是 add、update、remove、list、run、`runs?scope=all`、`/api/cron/events` | `src/host/cron/cronApiClient.ts:CronApiClient:237` |
| 14 | 拉运行记录的方法是 `listRuns` | `src/host/cron/cronApiClient.ts:listRuns:281` |
| 15 | 每次连上流之前先 `listRuns()`，再打开 SSE | `src/host/cron/cronApiClient.ts:connectOnce:301` |
| 16 | 帧解析只认 `event: cron`。其它事件名直接丢掉 | `src/host/cron/cronApiClient.ts:parseEventFrame:366` |
| 17 | 云端运行时把帧投影成执行记录。文件里没有 approval，也没有 park | `src/host/cron/cronCloudRuntime.ts:CronCloudRuntime:48` |
| 18 | 投影只处理 started / finished，不处理审批 | `src/host/cron/cronCloudRuntime.ts:projectRun:199` |
| 19 | 云端地址和令牌来自设置 `cronCloud.baseUrl` / `cronCloud.token` | `src/host/cron/cronService.ts:cronCloud:120` |
| 20 | 设置里这两项是可选字符串。注释写明租户和凭据归属还没定 | `src/shared/contract/settings.ts:cronCloud:257` |
| 21 | 本地执行才套上单次美元闸。云端分支只调用 `cloudRuntime.runJob`，不套这道闸。这次调用返回后，本地执行记录被标成 completed，那是触发回执；云端 agent 的 started / finished 另由 SSE 投影 | `src/host/cron/cronService.ts:runsOn:706` |
| 22 | 函数本体在这一行。只有本地 agent 路径在 857 行调用它。云端分支在 706 行走 `runJob`，不会建这个会话 | `src/host/cron/cronService.ts:createCronAgentSession:1066` |
| 23 | 单次美元闸的调用点在本地 `sendMessage` 外面 | `src/host/cron/cronService.ts:runWithCronJobBudget:899` |
| 24 | 任务定义上的 `maxRunBudget` 只在本仓做数值校验，创建请求不把它带出本机 | `src/shared/contract/cron.ts:maxRunBudget:71` |
| 25 | 停车总线。事件名就是 `parked` 与 `resolved` | `src/host/agent/approvalParkEvents.ts:approvalParkEvents:31` |
| 26 | 飞书继电器订阅 `parked`。`start` 从 131 行开始。文件在通道目录，不在 `src/host/agent/` | `src/host/channels/feishu/approvalFeishuRelay.ts:parked:134` |
| 27 | `resolved` 的订阅在这一行 | `src/host/channels/feishu/approvalFeishuRelay.ts:resolved:137` |
| 28 | 没有 `sessionId` 就不发飞书卡片。`onParked` 从 146 行开始。收件箱仍可处理 | `src/host/channels/feishu/approvalFeishuRelay.ts:sessionId:154` |
| 29 | 进程级启动入口 | `src/host/channels/feishu/approvalFeishuRelay.ts:initApprovalFeishuRelay:296` |
| 30 | 飞书按钮在 `onCardAction`（200 行）里汇入现有裁决口 | `src/host/channels/feishu/approvalFeishuRelay.ts:resolveParkedApproval:251` |
| 31 | 停车裁决口。重复决议以台账更新行数为准，第二次作废 | `src/host/agent/orchestratorPermissions.ts:resolveParkedApproval:183` |
| 32 | 目录扩权进 `parkApproval`。`requestPermission` 从 315 行开始 | `src/host/agent/orchestratorPermissions.ts:parkApproval:337` |
| 33 | 无人值守与语音派走 `parkApproval`，并写入 `pending_approvals` | `src/host/agent/orchestratorPermissions.ts:parkApproval:374` |
| 34 | `parkApproval` 本体。超时用现有停车时限或旧的 60 秒终态 | `src/host/agent/orchestratorPermissions.ts:parkApproval:501` |
| 35 | 停车时限常量：24 小时。注释写明 cron 在这段时间内保持同一 run | `src/shared/constants/timeouts.ts:PARKED_APPROVAL:93` |
| 36 | 手机卡是本机待决请求的投影，类注释写在上一行 | `src/host/services/companion/CompanionApprovalService.ts:CompanionApprovalService:16` |
| 37 | 没有 `sessionId` 的请求，手机不展示卡片。判断在下一行 | `src/host/services/companion/CompanionApprovalService.ts:card:42` |
| 38 | 手机点允许或拒绝从这里进本机投递 | `src/host/services/companion/CompanionApprovalService.ts:respond:109` |
| 39 | 面板或 API 创建的任务可以没有源会话 | `src/host/cron/cronAutomationBridge.ts:readCronSourceSessionId:44` |

云端运行时文件用 `approval` 与 `park` 检索，零命中。这与第 17、18 行一致。

## 已定

下面六条是 2026-09-30 编排已定的口径。写在这里的是定论。

1. 白名单继续逐项枚举。永远不改成前缀匹配。要放进窄门的名字必须单独出现在名单里，并有测试把形状锁住。
2. 推荐放宽的幅度就是两项，不多不少：转发一条新的 SSE，事件名 `cron_approval`；增加一个决议入口 `POST /api/cron/approval`。这两项进不进窄门，是下面那一处拍板。
3. 审批帧只带最小集那六个字段。不带会话正文、提示词、工具参数或文件内容。这是为了保住「只有 cron 事件离开 pod」：离开 pod 的仍然是 cron 事件，只是多一种事件名，载荷里没有会话内容。
4. Neo 把这条帧转成现有的 `parked` / `resolved`，复用飞书继电器和手机审批。不新做卡片格式。接法按现有代码，不另起一条通道：
   - `approvalId` 映射到停车事件的 `id`，`tool` 与 `riskClass` 原样映射。`jobId`、`runId` 和停车时刻留在停车记录里，供补拉和 POST 使用，不写进卡片文案。
   - 飞书与手机都要一个它们已经认得的 `sessionId`。有源会话就用 `readCronSourceSessionId`。飞书还要求这个会话是飞书或 Lark 通道会话，否则继电器按今天的规则不发卡片。
   - 手机不订阅停车总线，它读的是本机尚未解决的审批请求。帧必须进现有停车口（`pending_approvals` 加上内存里的待决请求），只 emit 一个没有会话的事件到不了手机。
   - 没有源会话的任务，收件箱仍是主入口。不为它们新做卡片，也不新开一轮 agent。
5. 离线补拉复用启动时先 `listRuns()` 再打开流的顺序。未决审批用同一次启动拉取补上，不依赖「流没断过」。读法：网关如果已经在 `cron.runs` 的响应里带上未决审批，就折进这次 `listRuns`，不增加第三项名单。网关今天不带的话，在同一个 `approval` 路径上用 GET 去读。这会不会变成名单上的第三项，取决于名单是按方法名还是按方法名加动词。本机打不开 cronapi，网关响应里有没有未决审批也看不到，两处都标待核 (部署侧)。推荐形态仍然是折进 `cron.runs`，避免第三项。
6. 拍板之后的施工单是 `N-CLOUD-CRON-APPROVAL-IMPL`，依赖本单。一行范围：Neo 的 `parseEventFrame` 学会 `cron_approval`，转成停车事件，并把决议 POST 回去；lobster-sealos 加上这两项显式入口和 `server.test.mjs` 用例，并做一次反向变异。本单不写那张施工单的任务书。

## 令牌能碰到什么

今天这份云端令牌只随定时任务进出。Neo 用它创建、修改、删除、列出、触发任务，拉运行记录，听 `event: cron`。客户端没有审批读，也没有决议写。采集方在 `lobster-sealos@d184fad` 核对：cronapi 名单是八个显式方法（get、list、status、add、update、remove、run、runs），写在 `server.mjs:ALLOWED_METHODS:22`，第 20 行注释禁止前缀匹配；未列入的方法 404。Neo 侧能证实的是上面这张调用表。

放宽成 A 之后，同一枚令牌还能读到审批元数据（最小集，没有会话正文），并能替一次已经停着的动作提交决议。拿到令牌的人可以批准那次停车，让云端 run 把正在等的动作做完。动作本身可能是写文件、跑命令或访问网络，停在那里就是因为它过不了现有审批。

推荐把下面四条和 A 绑在一起。少一条，就不该放宽。

| 缓解 | 做什么 | 理由 |
|---|---|---|
| 一次性随机数 | 每个审批一个随机数，绑在 `approvalId` 与 `runId` 上。POST 没有这个数就拒绝。用过即废 | 偷到令牌还不等于能批。没有这次停车发出去的数，决议不成立 |
| 过期 | 与停车时限对齐，24 小时。过期后的 POST 拒绝，这次 run 按拒绝收口 | 停着的审批不能无限期被批 |
| 幂等 | 同一个 `approvalId` 第一次决议生效。重复 POST 返回同一结果，不执行第二次 | 飞书重推、手机重试、补拉重放都不能让动作跑两遍 |
| 来源记账 | 决议写明飞书、手机或本机界面。超时记成超时，不记成真人 | 事后要能看出是谁批的 |

这四条是 A 的做法，不是另一处拍板。B 或 C 不放宽窄门，令牌的能力维持今天这样。

## 语义

批准：云端继续同一次 run。Neo 不调用 `runJob`，不新声明一次 agentTurn。网关是否真的按同一个 `runId` 接着跑，两仓都证不了，标待核 (部署侧)。设计要求是这一条；证不了的部分留在部署侧，不改成「再跑一遍」。

超时：沿用 `PARKED_APPROVAL`（24 小时）。普通无人值守走的是这档兜底，不是旧的 60 秒终态。到点按拒绝收口。网关侧要不要自己计这 24 小时，标待核 (部署侧)。本机到点就不再 POST 允许。

人不在本机界面：飞书或手机把同一次审批做完，来源按真实入口记账。进程还在时，这就是现有继电器和手机投影已经在做的事，云端帧接进同一口即可。

本机进程不在：现有飞书点击和手机 `approval.respond` 都终结在本机 Neo。进程不在，卡片没有接收方，POST 也发不出去，云端 run 只能继续停着，直到本机按离线补拉把未决审批拉回来。网关有没有一条不经本机的审批入口，本机没有 `~/.zagent/openclaw`，cronapi 也没打开，标待核 (部署侧)。

来源：POST 里带飞书、手机或本机界面。今天的裁决口不记录这个来源；手机把设备号记在自己的决定上，飞书成功点击也不把「飞书」写进运行记录。`CronApiRun` 没有来源字段。IMPL 在 POST 和本机投影里写上来源。网关是否把来源落进云端 run 记录，标待核 (部署侧)。记账必须真实：飞书点的不能写成手机，超时不能写成人。

## PROBE 三种结果

写本 ADR 时，`N-CLOUD-CRON-APPROVAL-PROBE` 的证据档不存在，任务书旁边也没有副本。文件不是 BLOCKED，也不是 INVALID，就是缺失。三种处置都写在下面。实测支持的一支：**待 PROBE 证据**。三支都还不能勾。

| 实测结果 | 处置 |
|---|---|
| 被拒 | A 仍是让云端审批成立的那条路。只有拍板拒绝放宽时，B 或 C 才临时顶上 |
| 静默放行 | 危险。B 立刻成为过渡防线：云端任务禁止走要审批的动作，创建时告警。直到 A 落地再撤掉这道禁令 |
| 卡死，或静默拒绝而且窄门不能放宽 | C。这次 run 以摘要结束，说明有一件事要人批；人再手工触发一版已经批过的任务。不放宽窄门，也不续上同一次 run |

`maxRunBudget`：本仓已经能看的结论是不传。`actionToCronApiPayload` 与 `buildCronApiAddParams` 的请求体都没有这个字段；本地执行才用 `runWithCronJobBudget`，云端执行不套它。含义是：云端 agentTurn 在本机这道单次美元闸外面。共享的无人值守预算池也包在本机这次 `sendMessage` 上，云端那次模型调用看不到它。云端 `cron.get` 回读里有没有这个字段，是 PROBE 的活体结论，**待 PROBE 证据**。

## Decision needed [安全边界]

是否放宽云端窄门。放宽的话只加两项：转发 `event: cron_approval`，以及 `POST /api/cron/approval`。

推荐 **A**。

- **A。** 加上面这两项，并带上「令牌能碰到什么」里的四条缓解。云端 run 可以停住，本机用现有卡片问人，批准后再续上同一次 run。代价：令牌从「只能动定时任务」变成「还能读审批元数据、还能提交决议」。缓解不齐就不要放。网关能不能按同一 `runId` 续跑，仍是待核 (部署侧)；这一条证不了之前，IMPL 可以先把帧和 POST 接上，但不能宣称续跑已经在集群上证实。
- **B。** 不放宽。云端任务不得使用要审批的动作。在 `actionToCronApiPayload` 交给云端的提示里写明，并在创建云端任务时告警。审批只留在本机。代价：云端任务遇到要人拿主意的步骤做不完；人得到本机去做。静默放行一旦被 PROBE 证实，B 要立刻顶上，不等拍板的空窗把危险动作放出去。
- **C。** 不放宽，改成一问一答。这次 run 正常结束，摘要写明要人批准什么。人再手工触发一版已经批过的任务。代价：续不上同一次 run。停之前已经发生的副作用还在，第二次是新的 run，可能重复劳动。窄门加不了、或者云端只会卡死时，用 C，避免永远停在 `started`。

## 非目标

- 本单不改代码。
- 不部署集群。只有爸明确要求时才部署。
- 不改飞书卡片的格式。

## 施工单

`N-CLOUD-CRON-APPROVAL-IMPL` 依赖本单。范围就一行：Neo 的 `parseEventFrame` 学会新帧并转成停车事件、把决议 POST 回去；lobster-sealos 加上 `event: cron_approval` 与 `POST /api/cron/approval` 以及对应的 `server.test.mjs` 用例；做一次反向变异。

## 部署侧实测与真实接口表（N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE）

本节基于 `neo-cloud` 线上只读静态核对与受控探针实测（OpenClaw `2026.9.4`，路径 `/usr/local/lib/node_modules/openclaw`；`cronapi` 路径 `/home/neocloud/cronapi/server.mjs`；默认模型 `agnes/agnes-3.0-flash`；完整证据档见 `~/work/evidence/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE.md`，原始落盘见 `~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/`）。

### 实测发现与出处

1. **同一 run 停车与续跑在网关侧已证实成立（方案 A 可行）**：连接一个声明 `operator.approvals` scope 与 `caps: ["exec-approvals"]` 的客户端后（实验 A），隔离 `agentTurn` 任务中的网关 `exec` 调用发出 `exec.approval.requested` 并原地挂起；挂起等待 131 秒（超过 2 分钟）期间，`GET /api/cron/runs?scope=all` 始终无该次运行的 `finished` 记录（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-runs-wait-t128s.raw.json`）；随后调用 `exec.approval.resolve` 传入 `allow-once`，**同一个调度 `runId`（`manual:40b0f8a3-80ac-4027-931c-6f40793a5b9a:1795927922221:14`）与同一个会话 `sessionId`（`5d07a55e-0aa8-4993-ad92-565bcf1b49aa`）** 继续执行完毕并返回 `date -u` 输出（`status: "ok"`，`durationMs: 138582`，见 `~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-runs-after-allow-once.raw.json`）。重复一次传入 `deny`，同样在**同一 `runId` / `sessionId`** 上收到 `user-denied` 并收口（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA2-runs-after-deny.raw.json`）。断开审批客户端后触发同一任务（实验 B），网关走 `no-approval-route` 当场拒绝（`durationMs: 4396`，报错 `exec denied: Automation runs cannot wait for interactive exec approval.`，见 `~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expB-runs-finished.raw.json`、`dist/approval-shared-ouR8XZ--.mjs:354-355`、`dist/bash-tools-Cb_Bzn6B.mjs:349-361`）。
2. **`scheduledToolPolicy` 只有两个模式，不是审批开关**：`normalizeCronScheduledToolPolicy`（`dist/scheduled-tool-policy-BmXCl8U3.mjs:105-116`）与 `CronScheduledToolPolicySchema`（`dist/src-7tzZ8j12.mjs:3537-3545`）仅闭合定义了 `{ version: 1, mode: "trusted" }` 与 `{ version: 1, mode: "account", ownerSessionKey, ownerAccountId }` 两种模式，仅记录创建者归属（`dist/agent-tools-DXxcrXNI.mjs:179-206`），且不在 `CronAddParamsSchema`（`dist/src-7tzZ8j12.mjs:4002-4016`）公开入参中（手工传入返回 400 `unexpected property 'scheduledToolPolicy'`，见 `~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/check0a-add-scheduledToolPolicy.raw.json`）。
3. **公开 `cron.add` 没有单任务 `exec` 审批开关，生产强约束需配网关策略**：`normalizeCronToolsAllowExecTarget`（`dist/scheduled-tool-policy-BmXCl8U3.mjs:28-35`）虽支持 `{ version: 1, host: "gateway", ask: "always" }`，但 `CronAddParamsSchema`（`dist/src-7tzZ8j12.mjs:4002-4016`）与 `cronAgentTurnPayloadSchema`（`dist/src-7tzZ8j12.mjs:3392-3405`）均为 `closedObject`（`additionalProperties: false`，`dist/closed-object-DGvQfpTV.mjs:4-8`），顶层或 `payload` 传入 `toolsAllowExecTarget` 均被 400 拒绝（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/check0a-add-top-execTarget.raw.json`、`check0a-add-payload-execTarget.raw.json`）；服务端仅从带签名的进程内 `agentRuntimeIdentity` 读取该限制，对 `cronapi` 这类 operator WS 客户端一律清空（`dist/cron-BVhE33Jg.mjs:306-337, 1094`；`dist/jobs-tool-policy-CXd2i20u.mjs:93-103`）。当前 `neo-cloud` 的 `~/.openclaw/openclaw.json` 未设 `tools.exec`、`exec_approvals_config` 默认为空，有效策略为 `security: "full", ask: "off"`（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/static-11-exact-mechanics.txt:251-288`），普通提示词下的 `exec` 直接静默放行（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/check0b-runs-finished.raw.json`；实验 A/B 借助 `exec` 工具自身 schema 的 `host: "gateway", ask: "always"` 入参走入同一条网关审批链路，`dist/bash-tools.schemas-Db9_GPjR.mjs:39-40`、`dist/bash-tools-Cb_Bzn6B.mjs:4064-4067`）。因此方案 A 要在不依赖模型自觉传参的前提下强制停车，部署侧须把网关默认 `exec` 策略改为 `tools.exec.mode: "ask"`（即 `security: "allowlist", ask: "on-miss"`）或 `tools.exec.ask: "always"`（写入 `~/.openclaw/openclaw.json` 或通过 `openclaw approvals set --gateway` 更新 `exec_approvals_config.defaults`）。
4. **双层运行号对照、默认 30 分钟超时与离线补拉实情**：
   - 隔离运行执行器将 `const runId = params.cronSession.sessionEntry.sessionId` 传给 `registerCronRunExecSource` 与工具上下文（`dist/run-executor.runtime-DoxH_JIo.mjs:198, 220, 238`），因此 `exec.approval.requested` 中的 `payload.request.runId` 是当次运行的会话 UUID（如 `5d07a55e-…`），对应 `cron.runs` 终态记录里的 `entry.sessionId`；而 `cron.run` 返回及 `cron.runs` 的 `entry.runId` 是调度排队号（如 `manual:<jobId>:<ts>:<seq>`），`event: cron` 的 `started` 帧则只含 `jobId` 与 `runAtMs`（`dist/service-BkxNyEgF.mjs:4682-4687`，`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-cron-events-during-wait.raw.sse`）。Neo 投影与对账时须知审批帧的 `runId` 对齐 `cron.runs` 的 `sessionId`。
   - 网关默认审批超时 `DEFAULT_EXEC_APPROVAL_TIMEOUT_MS = 1800000`（30 分钟，`dist/exec-approvals-core-BZ3ECkXD.mjs:98`、`dist/exec-approval-B_XATmxA.mjs:167`），实测 `expiresAtMs - createdAtMs = 1800000`（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json`），短于本机 24 小时 `PARKED_APPROVAL`，应以 `expiresAt` 为准。
   - 等待期间 `GET /api/cron/runs?scope=all` 不含未决审批（`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-runs-wait-t15s.raw.json`），而网关 `exec.approval.list` 返回当前可见未决审批数组（`dist/approval-shared-ouR8XZ--.mjs:78-92`，`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-approval-list-t15s.raw.json`），故离线补拉无法折进 `cron.runs`，须由 `GET /api/cron/approval` 调 `exec.approval.list` 过滤 `request.cronExecutionSource?.jobId` 提供。

### `cron_approval` SSE 帧字段表

| 字段 | 类型 | 网关事件来源或 `cronapi` 签发规则 | 代码与实测证据出处 |
|---|---|---|---|
| `jobId` | `string` | 取自 `exec.approval.requested` 的 `payload.request.cronExecutionSource.jobId`（为空表示非 cron 任务发起的审批，`cronapi` 不转发为 `cron_approval`） | `dist/exec-approval-B_XATmxA.mjs:244-248, 287`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json` |
| `runId` | `string` | 取自 `payload.request.runId`（值为隔离运行会话 UUID `sessionId`，与 `cron.runs` 终态行的 `sessionId` 一致） | `dist/run-executor.runtime-DoxH_JIo.mjs:198, 220`；`dist/exec-approval-B_XATmxA.mjs:281`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json`、`expA1-runs-after-allow-once.raw.json` |
| `approvalId` | `string` | 取自 `payload.id` | `dist/approval-shared-ouR8XZ--.mjs:237-244`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json` |
| `tool` | `string` | 取自 `payload.approvalKind`（实测为 `"exec"`；不外发 `payload.request.command` 或 `cwd`） | `dist/exec-approval-B_XATmxA.mjs:329, 341`；`dist/approval-shared-ouR8XZ--.mjs:237-240`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json` |
| `riskClass` | `string` | **`cronapi` 必须自行签发（cronapi must mint）**：网关事件无顶层 `riskClass` 字符串（仅有 `payload.request.commandAnalysis.riskKinds` 数组，实测 `date -u` 为 `[]`）；由 `cronapi` 签发稳定等级（如默认 `"high"`）供本机停车事件消费 | `dist/exec-approval-B_XATmxA.mjs:270`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json`；`src/host/agent/approvalParkEvents.ts:12-17` |
| `parkedAt` | `number` | 取自 `payload.createdAtMs`（毫秒时间戳） | `dist/approval-shared-ouR8XZ--.mjs:237-244`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json` |
| `nonce` | `string` | **`cronapi` 必须自行签发（cronapi must mint）**：网关事件无 `nonce`；`cronapi` 按 `approvalId` 生成高熵一次性随机数并绑定 `(approvalId, runId, expiresAt)` 存入内存台账（离线补拉同一未决 `approvalId` 复用同一未消费 `nonce`） | `dist/approval-shared-ouR8XZ--.mjs:237-245`；`dist/src-7tzZ8j12.mjs:4411-4419`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json` |
| `expiresAt` | `number` | 取自 `payload.expiresAtMs`（毫秒时间戳，默认 `createdAtMs + 1800000`） | `dist/exec-approvals-core-BZ3ECkXD.mjs:98`；`dist/exec-approval-B_XATmxA.mjs:167`；`dist/approval-shared-ouR8XZ--.mjs:243`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-requested-event.raw.json` |

### `POST /api/cron/approval` 请求体字段与网关方法映射表

网关 `ExecApprovalResolveParamsSchema` 为 `closedObject({ id, decision, reviewer?, grantExpiresInDays? })`（`additionalProperties: false`），多传未定义属性直接报 `INVALID_REQUEST`；因此 `cronapi` 本地核销 `runId`、`nonce`、`source` 后，只将 `{ id, decision }` 发往网关 `exec.approval.resolve`（或 `{ id, kind: "exec", decision }` 发往 `approval.resolve`）。

| 请求体字段 | 类型 / 取值 | 映射的网关方法与参数 / `cronapi` 处理 | 代码与实测证据出处 |
|---|---|---|---|
| `approvalId` | `string` | 映射至网关 `exec.approval.resolve` 的 `params.id`（或 `approval.resolve` 的 `params.id` + `params.kind: "exec"`）；同决议重放幂等返回 `{ ok: true }`，冲突决议返回 `approval already resolved` | `dist/exec-approval-B_XATmxA.mjs:401-409`；`dist/src-7tzZ8j12.mjs:934-943, 4411-4419`；`dist/approval-shared-ouR8XZ--.mjs:381-387`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-resolve-allow-once.raw.json` |
| `runId` | `string` | `cronapi` 本地核对台账（或先调网关 `exec.approval.list` / `exec.approval.get`）确认与该 `approvalId` 的 `request.runId` 一致且 `request.cronExecutionSource.jobId` 非空；不透传进 `exec.approval.resolve` 的 `params` | `dist/src-7tzZ8j12.mjs:4411-4419`；`dist/closed-object-DGvQfpTV.mjs:4-8`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-approval-list-t15s.raw.json` |
| `nonce` | `string` | `cronapi` 本地校验与签发给该 `(approvalId, runId)` 的一次性随机数一致且 `Date.now() < expiresAt`，核销后作废（同 `approvalId` 同 `decision` 重试保持幂等）；不透传进 `exec.approval.resolve` 的 `params` | `dist/src-7tzZ8j12.mjs:4411-4419`；`dist/closed-object-DGvQfpTV.mjs:4-8`；本 ADR「令牌能碰到什么」 |
| `decision` | `'allow-once' \| 'deny'` | 映射至网关 `exec.approval.resolve` 的 `params.decision`（网关 schema 另含 `'allow-always'`，但 `ask === "always"` 时 `unavailableDecisions` 禁用 `'allow-always'`，单次续跑固定发 `'allow-once'` 或 `'deny'`） | `dist/src-7tzZ8j12.mjs:638-642, 4411-4419`；`dist/exec-approval-B_XATmxA.mjs:273-276, 434-437`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-ws-resolve-allow-once.raw.json`、`expA2-ws-resolve-deny.raw.json` |
| `source` | `'feishu' \| 'phone' \| 'local-ui'` | `cronapi` 校验枚举后记入代理侧决议审计日志与响应回执；**不映射**为网关 `params.reviewer`（网关 `reviewer` 触发服务端通道托管校验 `prepareApprovalChannelCustody`，非网关原生通道必拒） | `dist/src-7tzZ8j12.mjs:929-938, 4414`；`dist/approval-shared-ouR8XZ--.mjs:390-398, 450`；`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/ws-exec-approval-events.raw.jsonl` |

### 方案 A 所需的 `cronapi` 改动清单

1. **握手 `scopes`（`/home/neocloud/cronapi/server.mjs:123, 165`）**：`sendConnect` 的 `scopes` 增加 `'operator.approvals'`（与既有 `'operator.read'`, `'operator.write'`, `'operator.admin'` 并列），并在连接就绪检查同时断言 `operator.admin` 与 `operator.approvals`（网关事件订阅要求 `APPROVALS_SCOPE`，`dist/server-start-DzfvczE1.mjs:2962-2963`；跨设备待决记录可见性依赖 `operator.admin`，`dist/approval-shared-ouR8XZ--.mjs:55, 72`；实测握手回执见 `~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/ws-connect-ack.raw.json`）。
2. **握手 `caps`（`/home/neocloud/cronapi/server.mjs:166`）**：`caps: []` 改为 `caps: ['exec-approvals']`，使常驻 `cronapi` 被网关 `canDeliverApprovals` 识别为在线审批端（`dist/server-request-context-DeOF4Iu1.mjs:164-169`、`dist/client-info-5hij-UZJ.mjs:45`），防止无人值守任务落入实验 B 的 `no-approval-route` 秒拒。
3. **事件过滤与转发（`/home/neocloud/cronapi/server.mjs:107, 240-252`）**：第 107 行除 `frame.event === 'cron'` 外，新增接收 `exec.approval.requested` 与 `exec.approval.resolved`（实测未改前等待 131 秒期间 `/api/cron/events` 零审批帧，`~/work/out/N-CLOUD-CRON-APPROVAL-NEO-PARK-PROBE/expA1-cron-events-during-wait.raw.sse`）：仅当 `payload.request?.cronExecutionSource?.jobId` 存在时签发 `nonce` 并向 SSE 写出 `event: cron_approval`（脱敏至上表 8 个字段）；注意若网关全局开启审批而 `cronapi` 在线，非 cron 会话发起的 `exec.approval.requested`（`cronExecutionSource === null`）不应阻塞在无 UI 的 `cronapi` 上。Neo 客户端同步在现行 `parseStreamFrame`（`src/host/cron/cronApiClient.ts:498-520`，原 `parseEventFrame`）增加 `'cron_approval'` 解析分支。
4. **窄门白名单与路由（`/home/neocloud/cronapi/server.mjs:22-28, 122, 274-291`）**：保持逐项显式枚举（禁前缀匹配）。因网关方法名为 `exec.approval.resolve` 与 `exec.approval.list`（并非第 276 行自动拼接的 `cron.approval`），需在启动 `methods` 校验集合中显式列入 `'exec.approval.resolve'` 与 `'exec.approval.list'`，并在 `/api/cron/approval` 单独分流：`POST` 经台账校验后调 `exec.approval.resolve`，`GET` 调 `exec.approval.list` 过滤 `cronExecutionSource?.jobId` 后返回待决 `cron_approval` 列表供离线补拉。
