# N-PRIVATE-READ-OUTBOUND-ASK

[设计稿](../design/2026-12-18-private-read-outbound-ask.md) 对照 origin/main 的 c33953739f268bc31f259b12a57116bdb3ae6f74，开工时与 HEAD 一致。用 git grep -n 在该引用定位，工作树逐段核读。仅设计，反向变异不适用，未改运行代码、未跑产品测试或拍摄界面。

## 验收①

> 方案列全 Neo 的外发面（web_fetch、http_request、bash、browser、computer、MCP、连接器写操作），逐个定怎么判、怎么拦

设计 §3 表列出七面和额外出口，分别落到实际请求、命令包装、浏览器分派、桌面驱动、服务调用及连接器执行前。入口 tools/toolExecutor.ts:659 与最终分派 :2912 两层核对，未知动作不默认放行。§1 单列 FB-2001 的读取选项。

## 验收②

> 方案定清四个依赖：与 N-PERM-CONNECTOR-RW 共用读写清单；bash 接 resolveSandboxNetworkPolicy；污点能从消息恢复并穿透子代理；无人值守走现成停车审批

设计 §2 复用 connectorToolAccess.ts 和宿主目录，消息来源与持久任务组取并集。§3 对照 bash.ts:513,667,809 三处，只有实际封闭才能免问。§4 对照 orchestratorPermissions.ts:614,689,879,988、parkedApprovalHydration.ts:132–151、parkedApprovalResume.ts:404,431，明确只读捷径、草稿降级、重启和重复批准的处置。

## 验收③

> 方案用真实会话估算确认卡频率，给出不泛滥的白名单口径；写明与 ADR-066 的关系

首条查询在本机只读执行，原始计数如下。

```text
sqlite3 -readonly ~/.code-agent-dev/code-agent.db 'select count(*) from sessions;'
3163
```

再用 Python sqlite3 以 mode=ro 连接同库，未取消息正文。按下列查询关联调用、最早成功结果和仍在库的会话，只在内存分组。

```sql
WITH r AS (
 SELECT session_id s,j.value->>'toolCallId' i,min(messages.timestamp) t
 FROM messages JOIN sessions ON sessions.id=messages.session_id,json_each(tool_results) j
 WHERE j.value->>'success'=1 GROUP BY 1,2
)
SELECT session_id,messages.timestamp,j.value->>'name',j.value->>'$.arguments.action',r.t
FROM messages JOIN sessions ON sessions.id=messages.session_id,json_each(tool_calls) j
LEFT JOIN r ON r.s=session_id AND r.i=j.value->>'id' ORDER BY timestamp;
```

9,290 次调用，1,661 个会话。取 mail、calendar、reminders、meeting_records 中动作非空且非 get_status、结果时间不早于调用的最早成功时间，314 个会话。只算严格晚于此时的调用，含可能被拒的尝试，不按结果成功筛外发。原始分组输出依次为涉及会话数、候选数和每会话候选次数分布。

```text
57 103 Counter({1: 33, 2: 11, 3: 9, 6: 2, 5: 1, 4: 1})
81 168 Counter({1: 46, 2: 15, 3: 10, 4: 3, 5: 2, 9: 2, 7: 2, 8: 1})
```

提醒增删改 22+9+7，日历增删改 18+15+7，邮件草稿和发送 8+1，创建会议 1，合计 88。MCPUnified 6 和 mcp__ 前缀 9，共 15。Browser、browser_action、computer_use、WebFetch、WebSearch、http_request 在此切片为零。第二行加 Bash 65。未按隐藏状态去重，未模拟旧卡重合、同毫秒顺序、别名漏记、无结果读取或跨任务传播。§4 给两种情景和精确允许条件，§1 对照 ADR-066 的待决状态和分工。

## 验收④

> 按上述方案拆成可施工子单，每张带反向变异要求

§5 列 A 至 I 九单，逐单写前置依赖、施工落点、变异及应失败的断言。未创建工单。

## 验收⑤

> 预期收益：注入内容不能把用户的私密数据经网址或工具带出去

§1、§3、§5 I 的验收场景要求恶意邮件经编码查询、重定向或其他工具外传时，批准前受控接收端零命中；更换目标和内容后旧许可无效。属于预期收益，尚无实现或运行证明。

## Siblings

以 git grep -n 查 fetchDocument、callTool、resolveSandboxNetworkPolicy、isUnattendedAllowedReadOnlyTool、peerOriginForcesConfirmation、dispatchLedgerToolApproval 和工具注册名。统一抓取与旧抓取、搜索和截图、浏览器直调与托管、桌面驱动与服务重试、终端写入、草稿同步和事件回复均纳入 §3；嵌套执行、预授权与恢复执行纳入 §3–4。cron/cronPermissionDenied.ts:66 的只读归类不得作为放行依据。原有记忆、遮盖和同伴来源保护见 §2，独立保留。

## 任务书缺什么、我假设了什么

- 未指定采样窗口，取第一开发槽现存全库，按可关联成功读取估算，命令实际隔离未知故分两档。
- 未指定允许清单初值，取空；无法限制的动作拒绝，既有推理通道限原用途。
- 两处证据路径均保留，仓内文件与队列追加档同文。按施工环境仅提交，不自行推送。
- 私档借鉴清单第 2 项可读，参考 [nanoMuse 的说明](https://github.com/nano-muse/nanoMuse/blob/main/docs/sentinel.md) 的会话来源与强制确认思路，未复制代码。

## 待拍板

先询问模式是否对每个账号每类资料首次读取单独询问，建议是。决策前保留现有读取规则，不影响已批准的外发要求。

## 范围核对

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 .../design/2026-12-18-private-read-outbound-ask.md | 84 +++++++++++++++++++
 docs/evidence/N-PRIVATE-READ-OUTBOUND-ASK.md       | 94 ++++++++++++++++++++++
 2 files changed, 178 insertions(+)
```

## Acceptance self-check
- [x] 验收① 方案列全 Neo 的外发面: 设计 §3 表及验收①
- [x] 验收② 方案定清四个依赖: 设计 §2–4 及验收②
- [x] 验收③ 方案用真实会话估算确认卡频率: 验收③ 查询及设计 §1、§4
- [x] 验收④ 按上述方案拆成可施工子单: 设计 §5 A 至 I
- [x] 验收⑤ 预期收益: 设计 §1、§3、§5 I 的零泄露判据

DONE
