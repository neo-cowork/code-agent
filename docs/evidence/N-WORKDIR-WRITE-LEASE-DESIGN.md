# N-WORKDIR-WRITE-LEASE-DESIGN

## 验收①

> ①核现状：活跃根 run 唯一索引按会话不按目录（idx_durable_runs_active_session @ migrations/durableRun.ts）、git worktree add 无仓库级锁、真实路径未约束，贴锚点 ②ADR 草稿：租约粒度与生命周期（崩溃/后台/取消）、副本 vs 拒绝的判据、Git 锁队列、realpath 约束、交还流程、侧栏展示 ③拆刀清单，每刀可独立合入 ④不做会话分身窗口、不画协作看板 ⑤预期收益：同一仓库开两条长活不再互相踩文件，用户在侧栏一眼看出哪条在副本、哪个分支

设计稿 `docs/design/2026-12-18-workdir-write-lease.md`，核对时 HEAD 与 origin/main 均为 `c33953739f268bc31f259b12a57116bdb3ae6f74`。只读查阅私档《2026-10-27-Neo各场景优化建议》第 13、31 行。

- 第 20–30 行列出主线锚点。用 `git grep -nE 'idx_durable_runs_active_session|worktree.{1,12}add' origin/main -- src/host` 定位，核对迁移第 26–29 行的 session_id 和根任务条件、agentWorktree.ts 第 521–525 行直接执行、295–302 行登记比对与 594–605 行外链。真实路径缺口限定为缺少全程副本内约束。
- 第 32–78 行为未编号 ADR 草稿。第 36 行起写占用与恢复，第 50 行起写分流，第 58 行起写仓库队列及路径边界，第 65 行起给侧栏示例与交还步骤。
- 第 80–91 行列出六刀和各自验收，明确排除分身窗口和协作看板。末刀用两条任务改同名文件检验预期收益，侧栏示例分别为「原文件夹 · 主分支」「副本 · 图表分支」。
- 反向变异不适用（纯设计文档）。未修改运行行为，无界面截图或实机测试，收益是实施后的验收目标。

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 docs/design/2026-12-18-workdir-write-lease.md | 91 +++++++++++++++++++++++++++
 docs/evidence/N-WORKDIR-WRITE-LEASE-DESIGN.md | 42 +++++++++++++
 2 files changed, 133 insertions(+)
```

## Siblings

按 `git grep -nE 'createAgentWorktree|worktree.{1,12}add|worktree.{1,12}(remove|move|prune)|--git-common-dir' origin/main -- src/host` 查同类路径。以下均为设计覆盖范围，本单不改代码。

- src/host/runtime/runRegistry.ts 的 start、startAuxiliary、startAuxiliaryDurableChild、startDurable、startExternalDurable 由第 1 刀按根任务统一准入或继承。
- src/host/agent 下 multiagentTools/spawnAgentWorktree.ts:37、parallelAgentRecoveryRefs.ts:44 和 src/host/tools/modules/multiagent/workflow.ts:615 都走 createAgentWorktree。第 2、3 刀覆盖创建、agentWorktree.ts:658/709/741/832 回收和 subagentToolRuntime.ts:45 附加根继承。
- src/host/tools/modules/shell/gitWorktree.ts:160/213/262 和 src/host/services/sessionFork/workspace/isolatedAnchorWorkspaceService.ts:421/691/802 另有建树、移动或删除入口，第 2 刀共用仓库队列。后者第 698 行已有登记校验，保留。
- src/host/services/skills/builtinSkillsData.ts:2956–2957 的脚本示例由第 3 刀限制执行环境。memory/projectMemoryKey.ts:62、services/core/repositories/sessionForkPublishedWorkspaceReader.ts:111、services/sessionFork/workspace/anchorEvidence.ts:544 读取仓库身份，属于入队前探测，不承担互斥。外部人工操作不受宿主队列控制，交还时重核。

## 任务书缺什么、我假设了什么

- 未指定脏目录基线，采用已提交版本，存在未提交改动先确认，不把第一条的现场带入副本。
- 未指定跨进程和失联接管规则，按同机共享协调、无法证明停写则拒绝处理。
- 分支技术名可能包含内部编号，侧栏用稳定且唯一的中文名称对应实际分支。
- 正文和施工环境分别指定证据位置，仓内留档并向队列证据追加同一轮内容。按施工环境只提交，不自行推送。

## Acceptance self-check

- [x] 验收① ①核现状：活跃根 run 唯一索引按会话不按目录: docs/design/2026-12-18-workdir-write-lease.md 第 20–91 行及本档范围核对

DONE
