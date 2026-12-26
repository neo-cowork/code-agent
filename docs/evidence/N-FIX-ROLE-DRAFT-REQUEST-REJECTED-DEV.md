# 建专家请求被拒的回归测试与安装包复核

## 验收①
父会话首轮在 create-role 命中后报参数拒绝，rawMsgShapes 为 system, user, system, system。旧包缺少 #4954。该形状与 NeoHorse 重复 system 兼容问题一致。修复包首发成功，单次实跑无法排除上游间歇性拒绝的其他原因。

## 验收②
提交 6f1cf5ea5497ba5846462ef63e8c082293e35e28 在 tests/unit/model/aiSdkAdapterVendorBody.test.ts 经 buildVendorCompatSettings 覆盖原句和用户输入后的两条 system。停用 withSingleSystemMessageCompat 后断言失败，恢复后通过。前轮指定子集 1256 通过，0 失败，0 跳过。本轮仅更新证据。

## 验收③
历史槽 Dev 8 复核及候选槽 Dev 1 只读检查如下。

~~~text
Dev 8
  "commit": "6c925d1bda70425355dc768369da3268da703854",
  "dirty": false,
git merge-base --is-ancestor 751b481764 6c925d1bda70425355dc768369da3268da703854 exit=1
git merge-base --is-ancestor 0eeb16a7d1 6c925d1bda70425355dc768369da3268da703854 exit=0
models.default = xiaomi
Dev 1
  "commit": "9aa43191f6747ccd1014b55f9862c37989134a7a",
  "dirty": false,
git merge-base --is-ancestor 751b481764 9aa43191f6747ccd1014b55f9862c37989134a7a exit=0
git merge-base --is-ancestor 0eeb16a7d1 9aa43191f6747ccd1014b55f9862c37989134a7a exit=0
models.default = xiaomi
~~~

调度方指定 Dev 1 复验。该槽无其他任务租约，已在后台运行，8181 健康检查通过。未改模型、配置或租约。

## 验收④
2026-12-19 23:31:15 UTC 在普通空白对话仅发送一次「帮我建一个每天早上看日历、告诉我今天安排的专家」。会话 `session_1797723062054_9c3ad17b` 于 23:31:19.802 UTC 命中 `Natural-language create-role route fired`。默认 xiaomi / neohorse-1.5-flash-preview 推理失败日志 0 条。共享浏览器正连接其他槽，使用独立 neo-drive 浏览器，未另发预检问候。

## 验收⑤
同一轮内回答了唤醒时间和播报范围两个问题，选择 08:30 和「只要今天的清单」。只读查询显示 propose_role 一次（begin 和 complete 各一行，成功），schedule_task 零行。

## 验收⑥
页面有一张「今日安排播报员」草稿卡，显示「确认创建」，无定时任务确认卡。未点击创建。另见「自动规则」提示「2 个出错」，同会话有两条 Hook 超时日志。未见模型失败卡。

## 验收⑦
未开启自动批准，未出现或批准权限卡。系统按已有 pre-approved 规则处理 list_experts 和 propose_role。

## 验收⑧
首次请求在同一会话内生成草稿，无需重试或切换模型。用户仍需回答两个澄清问题。没有创建专家或测试首次唤醒。

证据档位：static-contract + hermetic-protocol + fault-injection + real-runtime

- ~/work/evidence/N-FIX-ROLE-DRAFT-REQUEST-REJECTED-DEV.md
- ~/work/out/N-FIX-ROLE-DRAFT-REQUEST-REJECTED-DEV/dev1.jsonl
- ~/work/out/N-FIX-ROLE-DRAFT-REQUEST-REJECTED-DEV/dev1-db.log
- ~/work/out/N-FIX-ROLE-DRAFT-REQUEST-REJECTED-DEV/shots/draft.png
