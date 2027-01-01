# N-FIX-E2E-NIGHTLY-F10-20270101：F10 夜跑失败定位与 neohorse-1.6-flash 登记

日期：2027-01-01。夜跑基线：`eae109018`。

## 结论

F10 第 3 步「读回复。」第 3 次失败属于**模型分支**：夜跑被测模型 `neohorse-1.5-flash-preview`
在运行途中被中继下架。这次夜跑失败不是产品改坏了这条路径，也不是脚本落后于界面改动。

换用 1.6 复跑时另外发现一个**判题脚本缺陷**（与下架无关）：回复答对了峰值，旁注里某区自己的
月份比较被判成「说错峰值」。两件事分开修：模型下架靠登记替代模型（产品），误判靠收窄判题规则（脚本）。

夜跑修复类型：修产品、修脚本

## 三次尝试与下架时刻（UTC）

| 尝试 | 会话创建 | 事件流末条时间戳 | 结果 | 与 14:17:52 的关系 |
|---|---|---|---|---|
| 1 | 14:15:49 | 14:16:41 | 通过 | 之前结束 |
| 2 | 14:16:50 | 14:17:27 | 通过 | 之前结束 |
| 3 | 14:17:38 | 14:17:52 | 失败 | 后台任务的模型调用撞上下架 |

- 第 3 次事件流里有 `error` 事件：`code: RUN_FAILED`、`httpStatus: 400`、模型 `neohorse-1.5-flash-preview`。
- 服务日志自 14:17:52 起出现 HTTP 400 `MODEL_CALL_FAILED`。
- 截图：前台已读到 `q1-sales.xlsx`，交给后台任务后界面显示「运行失败」卡。
- 三次结果不一致的原因是时间点落在下架前后，与时序竞态、隔离残留、机器负载无关。

## 兼容开关决定（`neohorse-1.6-flash`）

探针直连中继 `/v1/chat/completions`，脱敏请求与响应存于工单产物目录
`~/work/out/N-FIX-E2E-NIGHTLY-F10-20270101/probe/`（不入库）。

| 开关 / 名单 | 探针文件 | 观察 | 决定 |
|---|---|---|---|
| `thinkingOffViaReasoningEffort` | `c-thinking-disabled-{1,2,3}`、`c-disabled-effort-none-{1,2,3}` | 单发 `thinking.type=disabled` 仍有 163 / 114 / 147 推理 token；加 `reasoning_effort:"none"` 后为 0 | 加 |
| `QUICK_LANE_NO_REASONING_EFFORT_MODELS` | `q-short16-disabled-{1,2,3}`、`q-short16-none-{1,2,3}` | 16 token 预算下只关 thinking：正文空、`finish=length`；加 none 后正常回答 | 加 |
| `CUSTOM_NO_REASONING_EFFORT_MODELS` | `d-effort-{high-1,max,minimal,low,medium,xhigh}` | high / max / minimal 回 400；low / medium / xhigh 回 200 | 加 |
| `QUICK_LANE_THINKING_OFF_MODELS` | `c-effort-none-no-thinking-field-{1,2,3}`、`q-short16-disabled-*` | `thinking` 字段对推理无影响，单发 none 即为 0 推理 | 不加 |
| `singleSystemMessage` | `b-two-system-{1,2,3}`、`b-two-system-interleaved`、`b-two-system-stream-large-{1,2,3}` | 两条 system 指令都被遵守（含流式、带工具、约 1 万 token） | 不加 |
| `describeThinkTags` | `g2-*`（同题各 6 次，带与不带该提示） | 缺陷复现，但带提示没有改善（见下） | 不加 |
| 工具调用 / 图片 | `e-tool-call*`、`f-image-{1,2}` | 工具往返正常；红蓝图识别正确 | `MODEL_FEATURES` = tool、vision、reasoning |

`thinking` 档位保持 `{ kind: 'none' }`（与 1.5 相同）：主链路不发 `reasoning_effort`，避免 `high` 触发 400。

## 已知限制（本单未解决）

1. 用户消息含字面 `<think>` / `</think>` 时，1.6 的回复常常为空、从半句开始或混入推理文字。
   中继把输出里第一个闭合标签之前的内容当作推理。现有 `describeThinkTags` 提示对 1.6 无改善
   （`g2-*`），所以没有挂。需要另开单决定处理办法（例如发送前改写标签）。
2. 夜跑的模型切换不在本单范围：本单只登记模型。夜跑仍按其进程环境与价格门选模型，
   价格门只放行零价模型，按量付费的 1.6 会被它拒绝。需要负责人另行改夜跑配置与价格门。
3. `scripts/acceptance/handoff.eval.ts` 仍要求 1.5 的 id，未改。
4. `neohorse-1.5-flash-preview` 的登记原样保留（已保存的用户设置会引用它）。

## 跨泳道说明与回归范围

本泳道归属 `scripts/`、`.github/`、`tests/scripts/`、`tests/security/`。修复必须落在
`src/shared/constants` 与 `src/host/model`，因为夜跑要换用的模型在产品里没有任何登记
（上下文窗口、输出上限、显示名、价格、兼容开关）。返工轮经任务书放行，另改
`scripts/e2e-core/attachmentFlow.ts` 的峰值判定与它的单测。

回归范围：`tests/unit/model`、显示名、模型目录、价格基线、力度档基线、F10 脚本单测、`tests/scripts`。
另改了清单外的 `tests/unit/agent/effortControls.golden{,.test}.ts`：任何新注册模型都必须录入该基线。

## 验证方式

在同一提交上连跑两轮：

```bash
NEO_REALRUN_PROVIDER=xiaomi XIAOMI_MODEL=neohorse-1.6-flash npm run test:e2e:core -- --only F10 --out <轮次目录>
```

## 返工前实跑结果（代码提交 `d497679153`）

| 轮次 | 尝试 1 / 2 / 3 | 计入验收 |
|---|---|---|
| 第 1 轮 | 通过 / **失败** / 通过 | 是（失败） |
| 诊断轮 | 通过 / 通过 / 通过 | 否（失败原因没有修复提交，不能重新起算） |

**验收②「连续两轮 3/3」未达成。**

第 1 轮第 2 次的回复是正确的（华东 3 月 150,000；合计 405,000 / 310,000 / 234,000），
但 `scripts/e2e-core/attachmentFlow.ts` 的 `salesAnswerProblem` 把后文括号里的
「除华北 2 月 11 万略高于 3 月 10.2 万」当成了峰值回答。把同一条真实回复喂给第 3 步：
原文判失败，仅删掉这个括号即通过。当时判题脚本不在可改范围内，返工轮修复如下。

## 返工 r1：判题缺陷修复（提交 `5b7a7a3c31`）

峰值判定在给「最好 / 最高」点名区域和月份时，跳过同时满足下列条件的分句：

- 分句自身没有排名词，也不是紧跟在「是 / 为 / 的 / ：」后面的回答；
- 整个分句是认得的写法（两个月比高低、比某月回落多少、唯一回落或上涨的区域、除某区外），
  方向、写出来的金额和差额都对得上销售表；
- 去掉它之后，句子里仍写着月份和区域（或「各区 / 三个区域」）。

金额核对、各区合计归属、串区检查、读表证据、审批核对、原题、3 次尝试和套件成员都没有改。

| 检查 | 结果 |
|---|---|
| 修复前跑新增用例 | 11 失败 / 898 通过 |
| 修复后 `e2eCoreAttachmentFlow.test.ts` | 913 通过 |
| 还原判题脚本（反向变异） | 12 失败 / 901 通过，恢复后全绿 |
| 第 1 轮 `db-6.json` 原样回放第 3 步 | 修复前判失败，修复后通过 |
| `tests/scripts` + 该单测（mq-focus） | 2677 通过 / 11 跳过 |

### 第二处误判：月份区间（提交 `dcaf8be072`）

在 `5bde45721c` 上第 1 轮 3/3，第 2 轮 2/3，按规则计数作废重来。第 2 轮第 3 次的回复同样正确，
「华东在三个区域里领先最多，且 1 月到 3 月逐月上涨」被取了区间开头的 1 月。
修法：带「逐月 / 持续」类词、方向对得上销售表的区间分句不参与点名；区域没写明时只认同一句前文唯一点到的那个。

| 检查 | 结果 |
|---|---|
| 修复前跑区间用例 | 6 失败 / 919 通过 |
| 修复后 | 925 通过 |
| 两处修复一起还原（反向变异） | 18 失败 / 907 通过，恢复后 925 通过 |
| 两次失败的 DB dump 回放第 3 步 | 修复前均判失败，修复后均通过 |
| `tests/scripts` + 该单测（mq-focus） | 2689 通过 / 11 跳过 |

判题仍是按词面规则，换一种没见过的措辞还可能误判；这一点留作已知限制。
