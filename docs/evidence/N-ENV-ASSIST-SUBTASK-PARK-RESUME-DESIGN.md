# N-ENV-ASSIST-SUBTASK-PARK-RESUME-DESIGN

## 验收①

> ①设计稿：后台子任务也能停车、授权后续跑，给出不破坏「子任务不停车防任务凭空死掉」这条规则的方案（quotaWaitParkability.ts envelope.parentRunId 现直接返回 false），对比「电脑控制工具回前台主 run」方案并写明为何不选 ②列出改动点、风险与验收方式 ③设计评审通过后拆施工单 ④预期收益：普通聊天里点允许后自动接着做，和日历卡一致

设计稿见 `docs/design/2026-12-18-subtask-park-resume.md`。开工时 HEAD 和 origin/main 均为 `c33953739f268bc31f259b12a57116bdb3ae6f74`，以下为该基线静态核对。

- ①「现有断点」「架构决策草案」对照前台移交，保留 `src/host/runtime/quotaWaitParkability.ts` 的父标记否决。后台持有未结算执行现场，明确处理父先退、超时、停止、重启。
- ②「施工落点与验收」逐行对应符号、路径、失败风险及可观察断言。
- ③末节列五张施工单、依赖和交付条件。待设计评审，未建单。
- ④「一次普通聊天」及末节前的真机收单路径，以同一任务自动继续、原对话返回实际结果为成功条件。日历参照 `src/host/permissions/envAssist/calendarGrant.ts`。本次只交设计，未实施、未声称授权真机通过。

反向变异不适用，纯设计文档。证据档位为 static-contract。未改界面，中英文截图和运行测试均不适用。

## Siblings

- `grep -rn 'isQuotaWaitParkableRun' src/host` 找到根工具 helperEnvBlock、envBlockedTurn、runtimeMissingTurn、模型 nativeModelCheckpoint、quotaWaitTurn 和 modelEnvBlockedTurn。全部保持现有停车判据，额度、安装、登录和断网不纳入后台授权等待。
- `grep -rn 'publishEnvAssistToolNotice(' src/host` 找到 subagentExecutor 和 helperEnvBlock 两条消费路径。前者覆盖普通聊天后台委派，后者保留根任务行为。共享 toolNotice 分离两类卡。classify 中主应用截屏和辅助功能属于另一权限主体，排除。
- `grep -rnE 'getBackgroundSubagentRegistry|\.adopt\(' src/host/agent src/host/tools/modules/multiagent` 核对 spawnAgent 的后台启动和两种工具别名。spawnAgentForegroundBackground 的中途转后台、workflow 的托管执行不凭登记状态自动纳入，缺少本方案要求的明确委派身份。collectAgent 与后台行展示同步读取等待进度。

## 任务书缺什么、我假设了什么

- 未给超时及重启策略，采用现有两分钟常量，两项共用窗口，重启只报告中断。
- 未区分父轮次结束和整树取消，按独立后台交接是否完成判断所有权，显式停止始终优先。
- 未列具体竞品档案文件，依据任务书、ADR-090 和基线源码，无外部竞品断言。
- 任务书同时指定仓内与队列证据路径，仓内保留验收记录，队列文件追加自检结果。按施工环境只提交，不自行推送。

## 变更范围

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 docs/design/2026-12-18-subtask-park-resume.md      | 87 ++++++++++++++++++++++
 .../N-ENV-ASSIST-SUBTASK-PARK-RESUME-DESIGN.md     | 43 +++++++++++
 2 files changed, 130 insertions(+)
```

## Acceptance self-check

- [x] 验收① 设计稿：后台子任务也能停车、授权后续跑: docs/design/2026-12-18-subtask-park-resume.md「架构决策草案」「施工落点与验收」「评审通过后拆施工单」

DONE
