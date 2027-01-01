# N-P3-1229-SRC-HOST-SERVICES-INFRA-3E071B-SYSTEMIC-WORK

## 验收条件对照

- f533bc425b0fea88 [①] visual,flow | "①合并的反馈 FB-2543、FB-6314 逐条对照现状，已不复现的写明（FB-6314 六条定时场景已由 #5419 修好），仍在的在共用处一次修掉：暂存后切换语言，窗尾汇总、只剩一条时的补发、重启补发的标题和正文都用当前界面语言，用户任务名保持原文，英文界面语音任务通知不再写死中文；混合类型或长任务名的汇总正文不超过四行，放不下时首行写明另有几条未列出，未完成等状态不丢；旧版落盘的暂存照常发出"
- 326a21f66c115eab [②] measure | "②预期收益：同一代码路径的 P3 一次修完、不再逐条立单，用户收到的汇总语言一致且知道还有几条没列出，用当前 dogfood 模型无头真跑的通知记录原文证明"

① Compare merged reports FB-2543 and FB-6314 with the current state one by one, and state what no longer reproduces (the six-scheduled case of FB-6314 was fixed by #5419). Fix what remains once, in the shared place: after a language switch while items are held, the title and body of the window-end digest, of the single remaining item and of the restart replay all use the current UI language; user task names stay verbatim; voice task notifications are no longer hardcoded Chinese in an English UI; a digest body with mixed kinds or long task names has at most four lines, and when it cannot fit, the first line states how many are not listed; unfinished and similar states are not lost; held items saved by the old version are still delivered.
   Verify in `notificationDigestLocale.test.ts` through the exported `notificationService` with the real budget and held file, one case per variant, in both switch directions: digest at window end, single item at window end, digest replay, single replay, voice done / needs-checking / failed in an English UI, six mixed items with the unfinished one held last, six long scheduled names, clipped rows that collide, a duplicate across a switch, and an old-format held file. Drive the scheduled cases through `notifyCronAgentExecution`. Assert the full title and body, not only the line count.

**① Host flow passed. Visual pending.** See B and G below. FB-2543 reproduced in both directions for all four exits (8/8 incorrect → 0/8). English voice had Chinese copy for 3/3 → 0/3. FB-6314 original six scheduled results with one unfinished already passed on main (#5419). Mixed and long-name overflow still reproduced. The native card and original image are unavailable on this Linux host. Target is one title and at most four body rows in the switched UI, including an omission hint when needed. Native visibility belongs to N-P3-1229-SRC-HOST-SERVICES-INFRA-3E071B-SYSTEMIC-NATIVE-REALRUN.

② Expected gain: P3 reports on the same code path are fixed once instead of ticket by ticket, and the digest a user receives is in one language and tells them how many are not listed — proven by the raw notification records of a headless real run with the current dogfood model (`~/.ship/grab/realrun-dev-model`), as described under Real runs.

**② Unrun on mini.** Controlled B/G readings per 15-minute simulated window, six held items after one opener, two language directions per input. Mixed rows 7 → 4, long scheduled rows 6 → 4. Omission count present in 0/4 → 4/4 digests. Each lists three of six. The controlled readings do not establish real model routing or wall-clock delivery.

③ Reverse mutation: restore the old `deliverDigest` text selection and the old layout one at a time. The named tests must go red. Paste the raw red lines under `## 反向变异`, then restore from a backup copy (not `git checkout -- <file>`) and show green.

**③ Passed.** M1 and M2 below, then G.

④ List every changed expectation in existing tests with its reason. Expected candidates: `folds 20 ordinary completions`, `counts hidden copies as well`, `appends an ellipsis only when the 320-character` in the scenario file; `preserves dotted helper names when only replayed`, `keeps rows distinct when fitting`, `accounts for every distinct helper` in the persistence file; `budgets the report wake and preserves six helper names under a long shared title` in the banner file. Change an expectation only where the four-line rule requires it. Tests for deduplication, unread marks and immediate delivery stay as they are.

**④ Changed digest bodies only.** Paths relative to tests/unit. Results in R.

- services/infra/notificationBudget.scenario.test.ts:119 folds 20 ordinary completions. Four rows use all available lines. Assert the first row and length instead of a fifth header.
- services/infra/notificationHeldPersist.test.ts:87 preserves dotted helper names when only replayed. All four distinct suffixes fit without the header.
- Same file:116 keeps rows distinct when fitting. All four long titles have the same first 37 columns, so display one clipped row and report three omitted. The existing English header template yields “1 notifications”.
- agent/backgroundSubagentCompletionBanner.test.ts:376 holds both helpers while the manual parent stays immediate (both orders), and :953 budgets both successful helpers once (both wake modes). The old helper rows exceed 38 columns. Shorten only the shared title, keeping both helper suffixes, exact counts and delivery assertions.
- Same file:437 budgets the report wake and preserves six helper names under a long shared title. Renamed to reflect counting six helpers. Three named rows and the three-omitted header replace seven lines.
- Unchanged candidates “counts hidden copies as well”, “appends an ellipsis only when the 320-character” and “accounts for every distinct helper” still apply. No dedupe, unread or immediate-delivery assertion changed.

## Raw test evidence

Run IDs are the log names below. Numbers refer to original stdout/stderr lines, retained here as excerpts. B and G rows show the case name alongside the raw JSON subset emitted by the test (title, body, sessions where present). Same run assertions compare the complete title and body and dry_run delivery. Node v24.22.3, Vitest 5.1.2 on Linux.

### B — failed baseline cases and prior passes

Fetched origin/main 8e6f23b708908177c4bf321951ed49ab6f7b8437 with only the new regression test from 551ed3d13. `npx vitest run tests/unit/services/infra/notificationDigestLocale.test.ts tests/unit/services/infra/notificationBudget.scenario.test.ts --reporter=verbose`. The 19 failures were the first eight switch cases per direction below plus three English voice cases. The legacy and malformed rows passed, as did the 16 existing scenario cases.

```text
base:5  switch to en > single window  {"title":"任务完成 - [定时] 周报","body":"定时任务已完成"}
base:11  switch to en > digest window  {"title":"2 more notifications","body":"2 notifications:\n任务完成 - [定时] 周报\n任务正在继续 - Plan","sessions":["周报","b"]}
base:17  switch to en > single replay  {"title":"任务完成 - [定时] 周报","body":"定时任务已完成"}
base:23  switch to en > digest replay  {"title":"2 more notifications","body":"2 notifications:\n任务完成 - [定时] 周报\n任务正在继续 - Plan","sessions":["周报","b"]}
base:29  switch to en > deduplicates across a switch  {"title":"2 more notifications","body":"2 notifications:\n任务完成 - [定时] 周报\nTask completed - [Schedule] 周报","sessions":["周报"]}
base:35  switch to en > six mixed results with unfinished last  {"title":"6 more notifications","body":"6 notifications:\n任务完成 - [定时] 周报\nNews\nPlan\n任务完成 - [定时] Report\n语音任务已结束 · 待核验 - A\n任务未完成 - [定时] 月报","sessions":["周报","role","Report","voice","月报"]}
base:41  switch to en > six long scheduled names  {"title":"6 more notifications","body":"华东区门店销售数据周度整理\n供应商合同到期情况逐项提醒\n新员工入职培训材料更新检查\n客户回访记录汇总与跟进建议\n办公用品库存盘点与补货清单\n年度财务审计工作计划与提醒","sessions":["华东区门店销售数据周度整理","供应商合同到期情况逐项提醒","新员工入职培训材料更新检查","客户回访记录汇总与跟进建议","办公用品库存盘点与补货清单","年度财务审计工作计划与提醒"]}
base:44  switch to en > counts clipped collisions  {"title":"2 more notifications","body":"2 notifications:\n任务完成 - [定时] 全全全全全全全全全全全全全全全全全全全全A\n任务完成 - [定时] 全全全全全全全全全全全全全全全全全全全全B","sessions":["全全全全全全全全全全全全全全全全全全全全A","全全全全全全全全全全全全全全全全全全全全B"]}
base:53  switch to en > replays legacy text  {"title":"原题","body":"Original"}
base:57  switch to en > replays malformed text  {"title":"原题","body":"Original"}
base:61  switch to zh > single window  {"title":"Task completed - [Schedule] 周报","body":"Scheduled task completed"}
base:67  switch to zh > digest window  {"title":"另有 2 条通知","body":"共 2 条通知：\nTask completed - [Schedule] 周报\nTask resuming - Plan","sessions":["周报","b"]}
base:73  switch to zh > single replay  {"title":"Task completed - [Schedule] 周报","body":"Scheduled task completed"}
base:180  switch to zh > digest replay  {"title":"另有 2 条通知","body":"共 2 条通知：\nTask completed - [Schedule] 周报\nTask resuming - Plan","sessions":["周报","b"]}
base:189  switch to zh > deduplicates across a switch  {"title":"另有 2 条通知","body":"共 2 条通知：\nTask completed - [Schedule] 周报\n任务完成 - [定时] 周报","sessions":["周报"]}
base:207  switch to zh > six mixed results with unfinished last  {"title":"另有 6 条通知","body":"共 6 条通知：\nTask completed - [Schedule] 周报\nNews\nPlan\nTask completed - [Schedule] Report\n语音任务已结束 · 待核验 - A\nTask incomplete - [Schedule] 月报","sessions":["周报","role","Report","voice","月报"]}
base:213  switch to zh > six long scheduled names  {"title":"另有 6 条通知","body":"华东区门店销售数据周度整理\n供应商合同到期情况逐项提醒\n新员工入职培训材料更新检查\n客户回访记录汇总与跟进建议\n办公用品库存盘点与补货清单\n年度财务审计工作计划与提醒","sessions":["华东区门店销售数据周度整理","供应商合同到期情况逐项提醒","新员工入职培训材料更新检查","客户回访记录汇总与跟进建议","办公用品库存盘点与补货清单","年度财务审计工作计划与提醒"]}
base:219  switch to zh > counts clipped collisions  {"title":"另有 2 条通知","body":"共 2 条通知：\nTask completed - [Schedule] 全全全全全全全全全全全全全全全全全全全全A\nTask completed - [Schedule] 全全全全全全全全全全全全全全全全全全全全B","sessions":["全全全全全全全全全全全全全全全全全全全全A","全全全全全全全全全全全全全全全全全全全全B"]}
base:225  switch to zh > replays legacy text  {"title":"原题","body":"Original"}
base:229  switch to zh > replays malformed text  {"title":"原题","body":"Original"}
base:233  English voice done  {"title":"语音任务完成 - 会议","body":"这件语音派出的任务在通话结束后完成了。"}
base:239  English voice unverified  {"title":"语音任务已结束 · 待核验 - 会议","body":"这件语音派出的任务在通话结束后跑完了，但没有留下产物，请你自己确认一下结果。"}
base:245  English voice failed  {"title":"语音任务失败 - 会议","body":"这件语音派出的任务在通话结束后失败了：中文原因"}
base:198   ✓ tests/unit/services/infra/notificationBudget.scenario.test.ts > notification budget one-hour replay > fits six scheduled results into four native rows without losing the unfinished status 8ms
base:791   Test Files  1 failed | 1 passed (2)
base:792        Tests  19 failed | 20 passed (39)
base:793     Start at  00:27:33
base:794     Duration  14.92s (tests 47%, transform 41%, import 11%)
```

## 反向变异

M1, M2 and G use a git archive of ffcef04562d3aac9152ff6360114d5c7ff9204e6 under an ignored scratch directory. Same service and layout on af986c4bf498c162b16840fe527bba05b43590ab. Each command starts with `npx vitest run tests/unit/services/infra/notificationDigestLocale.test.ts --hookTimeout=60000 --reporter=verbose`. Skips in negative controls reflect the name filter.

**M1** — back up notificationService.ts with cp. Replace only the digest mapping `copyFor(item, locale).title` with `item.title`. Run with `-t 'digest window|digest replay'`. Expected stale rows, observed four assertion failures.

```text
red1:6  {"title":"2 more notifications","body":"2 notifications:\n任务完成 - [定时] 周报\n任务正在继续 - Plan","sessions":["周报","b"]}
red1:8   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > digest window 30608ms
red1:9     → expected { …(8) } to match object { title: '2 more notifications', …(2) }
red1:13  {"title":"2 more notifications","body":"2 notifications:\n任务完成 - [定时] 周报\n任务正在继续 - Plan","sessions":["周报","b"]}
red1:15   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > digest replay 1688ms
red1:16     → expected { …(8) } to match object { title: '2 more notifications', …(2) }
red1:31  {"title":"另有 2 条通知","body":"共 2 条通知：\nTask completed - [Schedule] 周报\nTask resuming - Plan","sessions":["周报","b"]}
red1:33   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > digest window 2159ms
red1:34     → expected { …(8) } to match object { title: '另有 2 条通知', …(2) }
red1:38  {"title":"另有 2 条通知","body":"共 2 条通知：\nTask completed - [Schedule] 周报\nTask resuming - Plan","sessions":["周报","b"]}
red1:40   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > digest replay 922ms
red1:41     → expected { …(8) } to match object { title: '另有 2 条通知', …(2) }
red1:173   Test Files  1 failed (1)
red1:174        Tests  4 failed | 29 skipped (33)
red1:175     Start at  00:32:31
red1:176     Duration  45.79s (tests 81%, transform 16%, import 3%)
```

**M2** — restore with cp. Substitute the old compactScheduledDigest and old grouping through digest delivery from 198a13e9b, which already selects the current language. Run with `-t 'six mixed|six long|clipped collisions'`. Expected overflow and ambiguous rows, observed six assertion failures.

```text
red2:15  {"title":"6 more notifications","body":"6 notifications:\nTask completed - [Schedule] 周报\nNews\nPlan\nTask completed - [Schedule] Report\nVoice task ended · Needs checking - A\nTask incomplete - [Schedule] 月报","sessions":["周报","role","Report","voice","月报"]}
red2:17   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > six mixed results with unfinished last 9595ms
red2:18     → expected { …(8) } to match object { title: '6 more notifications', …(2) }
red2:21  {"title":"6 more notifications","body":"华东区门店销售数据周度整理\n供应商合同到期情况逐项提醒\n新员工入职培训材料更新检查\n客户回访记录汇总与跟进建议\n办公用品库存盘点与补货清单\n年度财务审计工作计划与提醒","sessions":["华东区门店销售数据周度整理","供应商合同到期情况逐项提醒","新员工入职培训材料更新检查","客户回访记录汇总与跟进建议","办公用品库存盘点与补货清单","年度财务审计工作计划与提醒"]}
red2:23   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > six long scheduled names 443ms
red2:24     → expected { …(8) } to match object { title: '6 more notifications', …(2) }
red2:27  {"title":"2 more notifications","body":"2 notifications:\nTask completed - [Schedule] 全全全全全全全全全全全全全全全全全全全全A\nTask completed - [Schedule] 全全全全全全全全全全全全全全全全全全全全B","sessions":["全全全全全全全全全全全全全全全全全全全全A","全全全全全全全全全全全全全全全全全全全全B"]}
red2:29   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > counts clipped collisions 769ms
red2:30     → expected { …(8) } to match object { title: '2 more notifications', …(2) }
red2:45  {"title":"另有 6 条通知","body":"共 6 条通知：\n任务完成 - [定时] 周报\nNews\nPlan\n任务完成 - [定时] Report\n语音任务已结束 · 待核验 - A\n任务未完成 - [定时] 月报","sessions":["周报","role","Report","voice","月报"]}
red2:47   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > six mixed results with unfinished last 436ms
red2:48     → expected { …(8) } to match object { title: '另有 6 条通知', …(2) }
red2:51  {"title":"另有 6 条通知","body":"华东区门店销售数据周度整理\n供应商合同到期情况逐项提醒\n新员工入职培训材料更新检查\n客户回访记录汇总与跟进建议\n办公用品库存盘点与补货清单\n年度财务审计工作计划与提醒","sessions":["华东区门店销售数据周度整理","供应商合同到期情况逐项提醒","新员工入职培训材料更新检查","客户回访记录汇总与跟进建议","办公用品库存盘点与补货清单","年度财务审计工作计划与提醒"]}
red2:53   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > six long scheduled names 231ms
red2:54     → expected { …(8) } to match object { title: '另有 6 条通知', …(2) }
red2:57  {"title":"另有 2 条通知","body":"共 2 条通知：\n任务完成 - [定时] 全全全全全全全全全全全全全全全全全全全全A\n任务完成 - [定时] 全全全全全全全全全全全全全全全全全全全全B","sessions":["全全全全全全全全全全全全全全全全全全全全A","全全全全全全全全全全全全全全全全全全全全B"]}
red2:59   × tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > counts clipped collisions 1258ms
red2:60     → expected { …(8) } to match object { title: '另有 2 条通知', …(2) }
red2:257   Test Files  1 failed (1)
red2:258        Tests  6 failed | 27 skipped (33)
red2:259     Start at  00:33:25
red2:260     Duration  20.90s (tests 68%, transform 26%, import 4%, setup 2%)
```

**G** — cp from the backup, cmp exit 0, then run without a filter. All 33 passed.

```text
green:11   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > digest window 460ms
green:22   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > digest replay 299ms
green:47   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > six mixed results with unfinished last 343ms
green:51   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > six long scheduled names 233ms
green:55   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to en > counts clipped collisions 167ms
green:71   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > digest window 144ms
green:82   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > digest replay 236ms
green:107   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > six mixed results with unfinished last 233ms
green:111   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > six long scheduled names 257ms
green:115   ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > switch to zh > counts clipped collisions 277ms
green:137   Test Files  1 passed (1)
green:138        Tests  33 passed (33)
green:139     Start at  00:33:49
green:140     Duration  27.16s (tests 91%, transform 6%, import 2%)
```

### G — passed flows and full observed text

Source `tests/unit/services/infra/notificationDigestLocale.test.ts` on ffcef0456. Lines 30–68 boot the singleton, create a real temporary store and call notifyCronAgentExecution. Lines 79–103 open the window, hold the specified items, verify disk count, switch UI language, then advance the actual budget timer or reload the module and replay. The assertion at 68 uses the expected text at 99–102. Lines 105–135 cover fixed and authored copy, 137–144 duplicate reports, 146–157 priority and original session order, 159–172 overflow and collisions, 174–183 old and malformed JSON, 185–193 English voice. Inputs and expectations are in the same test invocation as each output. No native image was captured.

```text
green:5  switch to en > single window  {"title":"Task completed - [Schedule] 周报","body":"Scheduled task completed"}
green:9  switch to en > digest window  {"title":"2 more notifications","body":"2 notifications:\nTask completed - [Schedule] 周报\nTask resuming - Plan","sessions":["周报","b"]}
green:13  switch to en > single replay  {"title":"Task completed - [Schedule] 周报","body":"Scheduled task completed"}
green:17  switch to en > digest replay  {"title":"2 more notifications","body":"2 notifications:\nTask completed - [Schedule] 周报\nTask resuming - Plan","sessions":["周报","b"]}
green:20  switch to en > renders unfinished host copy  {"title":"Task incomplete - [Schedule] 周报","body":"Scheduled task did not finish."}
green:24  switch to en > preserves a model summary and localizes duration  {"title":"Task completed - Notes","body":"已写好 Duration: 2 sec"}
green:28  switch to en > keeps plugin text unchanged  {"title":"更新","body":"New report"}
green:33  switch to en > localizes role wake fallback copy  {"title":"Notes","body":"The check is complete. Open the conversation to see the results."}
green:37  switch to en > localizes a held voice result  {"title":"Voice task completed - 会议","body":"This voice task finished after the call ended."}
green:41  switch to en > deduplicates across a switch  {"title":"Task completed - [Schedule] 周报","body":"Scheduled task completed"}
green:45  switch to en > six mixed results with unfinished last  {"title":"6 more notifications","body":"3 notifications (3 more not shown):\nVoice task ended · Needs checking - A\nTask incomplete - [Schedule] 月报\n周报","sessions":["周报","role","Report","voice","月报"]}
green:49  switch to en > six long scheduled names  {"title":"6 more notifications","body":"3 notifications (3 more not shown):\n华东区门店销售数据周度整理\n供应商合同到期情况逐项提醒\n新员工入职培训材料更新检查","sessions":["华东区门店销售数据周度整理","供应商合同到期情况逐项提醒","新员工入职培训材料更新检查","客户回访记录汇总与跟进建议","办公用品库存盘点与补货清单","年度财务审计工作计划与提醒"]}
green:53  switch to en > counts clipped collisions  {"title":"2 more notifications","body":"1 notifications (1 more not shown):\n全全全全全全全全全全全全全全全全全全…","sessions":["全全全全全全全全全全全全全全全全全全全全A","全全全全全全全全全全全全全全全全全全全全B"]}
green:57  switch to en > replays legacy text  {"title":"原题","body":"Original"}
green:61  switch to en > replays malformed text  {"title":"原题","body":"Original"}
green:65  switch to zh > single window  {"title":"任务完成 - [定时] 周报","body":"定时任务已完成"}
green:69  switch to zh > digest window  {"title":"另有 2 条通知","body":"共 2 条通知：\n任务完成 - [定时] 周报\n任务正在继续 - Plan","sessions":["周报","b"]}
green:73  switch to zh > single replay  {"title":"任务完成 - [定时] 周报","body":"定时任务已完成"}
green:77  switch to zh > digest replay  {"title":"另有 2 条通知","body":"共 2 条通知：\n任务完成 - [定时] 周报\n任务正在继续 - Plan","sessions":["周报","b"]}
green:80  switch to zh > renders unfinished host copy  {"title":"任务未完成 - [定时] 周报","body":"定时任务未完成。"}
green:85  switch to zh > preserves a model summary and localizes duration  {"title":"任务完成 - Notes","body":"已写好 耗时: 2 秒"}
green:89  switch to zh > keeps plugin text unchanged  {"title":"更新","body":"New report"}
green:93  switch to zh > localizes role wake fallback copy  {"title":"Notes","body":"巡检已完成，打开会话查看结果。"}
green:96  switch to zh > localizes a held voice result  {"title":"语音任务完成 - 会议","body":"这件语音派出的任务在通话结束后完成了。"}
green:101  switch to zh > deduplicates across a switch  {"title":"任务完成 - [定时] 周报","body":"定时任务已完成"}
green:105  switch to zh > six mixed results with unfinished last  {"title":"另有 6 条通知","body":"列出 3 条通知（另有 3 条未列出）：\n语音任务已结束 · 待核验 - A\n任务未完成 - [定时] 月报\n周报","sessions":["周报","role","Report","voice","月报"]}
green:109  switch to zh > six long scheduled names  {"title":"另有 6 条通知","body":"列出 3 条通知（另有 3 条未列出）：\n华东区门店销售数据周度整理\n供应商合同到期情况逐项提醒\n新员工入职培训材料更新检查","sessions":["华东区门店销售数据周度整理","供应商合同到期情况逐项提醒","新员工入职培训材料更新检查","客户回访记录汇总与跟进建议","办公用品库存盘点与补货清单","年度财务审计工作计划与提醒"]}
green:113  switch to zh > counts clipped collisions  {"title":"另有 2 条通知","body":"列出 1 条通知（另有 1 条未列出）：\n全全全全全全全全全全全全全全全全全全…","sessions":["全全全全全全全全全全全全全全全全全全全全A","全全全全全全全全全全全全全全全全全全全全B"]}
green:117  switch to zh > replays legacy text  {"title":"原题","body":"Original"}
green:121  switch to zh > replays malformed text  {"title":"原题","body":"Original"}
green:124  English voice done  {"title":"Voice task completed - 会议","body":"This voice task finished after the call ended."}
green:129  English voice unverified  {"title":"Voice task ended · Needs checking - 会议","body":"This voice task ended after the call but left no output. Please check the result yourself."}
green:133  English voice failed  {"title":"Voice task failed - 会议","body":"This voice task failed after the call ended. Open the conversation to see why."}
```
## 真实运行

**NOT_RUN — mini only, A and B.** The Linux preflight found neither the mini directory nor the model selector. No model or provider was available to identify. No Neo instance, approval observation, routing attempt, API request, transcript, server log, or getRecent record exists for this run. No model output or visible internal-state review is claimed.

Planned command (unexecuted) `node ~/work/fleet-console/mini/bin/neo-realrun.mjs start --wt <worktree> --out <out> --lang zh` with the selected dogfood model and auto-approval off.

- [ ] A — Chinese opener, five long scheduled results and one detached helper, English settings readback, natural 15-minute expiry. Collect budget-held and budget-digest plus getRecent. Check original names, English host copy, four lines and omitted count. If the helper misses after the allowed fallback, record the miss and confine mixed-kind evidence to G.
- [ ] B — hold Quarterly budget review reminder in the new English window, verify exactly one on disk, switch to Chinese, kill9 and restart once. Collect budget-replayed and getRecent for Chinese host copy and unchanged English name.
- [ ] Review user-visible wording for internal paths, tools, commands or states, distinguish model-authored reasons and record any approval cards. The JSON above is unit output only.

## 任务书缺什么、我假设了什么

Both reports originate in the shared host budget and notification service, which is why this change reaches outside the stable lane. Regression scope includes cron summaries, loop and background completion, role wake, resume, post-call voice results, dedupe, disk replay, ordering, unread marks, immediate exceptions and helper banners. The native shell, renderer, timing, heartbeat and voice coordination files are untouched. No renderer or interaction change, so the Playwright UI gate is inapplicable.

Both languages are stored with the original fields. Invalid pairs fall back as a unit. Only fixed host text is translated. Cron and loop keep the current summary string for existing observers and supply the pair in localizedSummary. Other holdable callers can pass the pair directly in summary. Failure and user-started paths that bypass holding can use immediate copy. The loop prefix is also host text. A single repeated non-helper title still shares the header line. Clipping uses an approximate 38-column limit per result. An unusually long helper suffix itself may require an ellipsis after reserving the status and multiplier. Real pixel wrapping depends on the font.

No prompt input changed. The queue owns the receipt. CI is pending and proves only jobs it explicitly runs.

## Acceptance self-check

### Passed public checks

Code commit af986c4bf498c162b16840fe527bba05b43590ab. Only the evidence document follows it. Each output prefix names the run log and original line. Success means exit 0.

- [x] ① Host flow, 33 cases via notificationService, actual NotificationBudget and held file in G and R. No new test-only exports. Test uses fake time for the window and module reload for restart.
- [x] ③ Fault injection. M1 4/4 and M2 6/6 selected cases failed as expected, G 33/33 restored.
- [x] ④ Reviewed changed expectations and existing #5419 behavior. R output below.
- [x] `npm run typecheck`, `npx eslint $(git diff --name-only origin/main -- '*.ts')` (ten files, max-lines 1000 excluding blank lines and comments), `git diff --check origin/main`.
- [x] `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs`, `node scripts/check-copy.mjs`. No baselines changed.
- [x] `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path` resolved one path. No receipt edits.

```text
typehead:2  > code-agent@0.35.0 typecheck
typehead:3  > node node_modules/typescript7/bin/tsc --noEmit
typehead:5  exit=0
```

```text
linthead:1  exit=0
```

```text
host-chinese-error-ratchet:1  [host-chinese-error-ratchet] 扫描 607 个 host 源文件
host-chinese-error-ratchet:2  [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
host-chinese-error-ratchet:3  [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
host-chinese-error-ratchet:4  [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
host-chinese-error-ratchet:5  exit=0
```

```text
attention-budget-ratchet:1  [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
attention-budget-ratchet:2  [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
attention-budget-ratchet:3  [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
attention-budget-ratchet:4  [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
attention-budget-ratchet:5  exit=0
```

```text
check-copy:1  [check-copy] 扫描 1798 个文件
check-copy:2  [check-copy] = [pressure-word] 守住基线 0，通过（未新增）
check-copy:3  [check-copy] = [ellipsis] 守住基线 0，通过（未新增）
check-copy:4  [check-copy] = [jargon] 0/4 处，逐词上限通过：幂等=0/0, 协同空间=0/0, 序列化=0/0, 反序列化=0/0, 单一真源=0/0, 落库=0/0, 死锁=0/0, 脏数据=0/0, AX candidates=0/0, cookie value=0/0, provider-reported=0/0, 参数预览=0/0, axPath=0/3, Tool Call=0/1, tool call=0/0, 转正=0/0, workspace=0/0, Light Memory=0/0, DB 记忆=0/0, INDEX.md=0/0, 暴露给 agent=0/0, 落卡=0/0, Knowledge Inbox=0/0
check-copy:5  [check-copy] [tool-schema-cjk] scanned 159 schemas
check-copy:7  [check-copy] ✓ 文案门通过
check-copy:8  exit=0
```

```text
receipthead:1  docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

**R** — `npx vitest run tests/unit/services/infra/browser/browserProcessWatchdog.test.ts tests/unit/services/infra/browser/browserSessionCommands.test.ts tests/unit/services/infra/browser/jevSessionCommand.test.ts tests/unit/services/infra/notificationDigestLocale.test.ts tests/unit/services/infra/notificationBudget.scenario.test.ts tests/unit/services/infra/notificationHeldPersist.test.ts tests/unit/services/infra/voiceWorkNotification.test.ts tests/unit/services/infra/cronNotificationLocale.test.ts tests/unit/agent/backgroundSubagentCompletionBanner.test.ts tests/unit/services/infra/notificationDeliveryTrace.test.ts tests/unit/services/infra/cronIncompleteNotification.test.ts tests/unit/loopController.metaHistory.test.ts --hookTimeout=60000 --reporter=verbose`. Linux process subreaper for orphan cleanup, Playwright cache path pointing at preinstalled /usr/bin/chromium, SQLite CLI 3.46.1 from Debian matching the system library. No app or test changes to accommodate those dependencies.

```text
retest:4   ✓ tests/unit/services/infra/browser/browserProcessWatchdog.test.ts > startChromeParentWatchdog > server SIGKILLed → the stand-in Chrome and its helper die within 10s; unrelated sleep survives 4549ms
retest:555   ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > holds both helpers while the manual parent stays immediate (before helpers) 220ms
retest:556   ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > holds both helpers while the manual parent stays immediate (after helpers) 41ms
retest:559   ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > budgets the report wake and counts six helpers under a long shared title 307ms
retest:584   ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > budgets both successful helpers once for replacement wakes 88ms
retest:585   ✓ tests/unit/agent/backgroundSubagentCompletionBanner.test.ts > background subagent completion banner timing > budgets both successful helpers once for parallel wakes 21ms
retest:1347   ✓ tests/unit/services/infra/notificationHeldPersist.test.ts > 预算暂存队列落盘与重启补发 > preserves dotted helper names when only replayed digest rows need fitting 190ms
retest:1349   ✓ tests/unit/services/infra/notificationHeldPersist.test.ts > 预算暂存队列落盘与重启补发 > keeps rows distinct when fitting would remove the only difference 51ms
retest:1350   ✓ tests/unit/services/infra/notificationHeldPersist.test.ts > 预算暂存队列落盘与重启补发 > accounts for every distinct helper when the digest cannot fit all rows (zh) 260ms
retest:1367   ✓ tests/unit/services/infra/notificationHeldPersist.test.ts > 预算暂存队列落盘与重启补发 > accounts for every distinct helper when the digest cannot fit all rows (en) 223ms
retest:1519   ✓ tests/unit/services/infra/notificationBudget.scenario.test.ts > notification budget one-hour replay > folds 20 ordinary completions while urgent and failed results arrive immediately 30ms
retest:1523   ✓ tests/unit/services/infra/notificationBudget.scenario.test.ts > notification budget one-hour replay > counts hidden copies as well as visible copies when helper rows exceed 320 characters 72ms
retest:1526   ✓ tests/unit/services/infra/notificationBudget.scenario.test.ts > notification budget one-hour replay > appends an ellipsis only when the 320-character digest body is cut 7ms
retest:1529   ✓ tests/unit/services/infra/notificationBudget.scenario.test.ts > notification budget one-hour replay > fits six scheduled results into four native rows without losing the unfinished status 7ms
retest:1661   ✓ tests/unit/loopController.metaHistory.test.ts > LoopController meta history > sends a forced task-complete notification when a loop finishes naturally 10ms
retest:1884   Test Files  12 passed (12)
retest:1885        Tests  216 passed (216)
retest:1886     Start at  00:36:37
retest:1887     Duration  133.66s (tests 78%, import 14%, transform 7%, setup 1%)
retest:1889  exit=0
```

**L** — `npx vitest run tests/unit/loopController.metaHistory.test.ts tests/unit/loop/ --hookTimeout=60000` on af986c4bf. Existing loop observer sees the current summary string.

```text
loop:5   Test Files  4 passed (4)
loop:6        Tests  66 passed (66)
loop:7     Start at  00:34:22
loop:8     Duration  15.95s (tests 38%, transform 34%, import 27%, setup 1%)
loop:10  exit=0
```

### Earlier failures and rerun accounting

S (`suite`) started on 663653cb3, before the last adjustments, and overlapped edits. Diagnostic only. V started on ffcef0456 with SQLite available and completed after the loop change. Both used `npx vitest run tests/unit/services/infra tests/unit/agent/backgroundSubagentCompletionBanner.test.ts tests/unit/cron/cronFailureNoticePayload.test.ts tests/unit/cron/cronPermissionDenied.test.ts tests/unit/session/backgroundTaskManager.test.ts tests/unit/loop --reporter=verbose`, V with `--hookTimeout=60000`. S exposed over-width helper expectations, a repeated title split across lines, the loop preview contract, missing sqlite3, a setup timeout, absent bundled Chromium and an unreaped orphan in this container. B and M1/M2 failures are intentional controls.

```text
suite:4877  HookTimeoutError: Hook timed out in 10000ms.
suite:4942   FAIL  tests/unit/loopController.metaHistory.test.ts > LoopController meta history > sends a forced task-complete notification when a loop finishes naturally
suite:5452   FAIL  tests/unit/services/infra/notificationDeliveryTrace.test.ts > 通知未送达/折叠的日志留痕 > 同一名称定时任务 15 分钟窗内三次完成（+0s/+42s/+112s）：首条投递，后两条暂存不广播，窗尾合为 count=2 摘要；task_failed 绕过预算对比
suite:5643   Test Files  10 failed | 74 passed (84)
suite:5644        Tests  30 failed | 799 passed | 53 skipped (882)
suite:5645     Start at  00:28:08
suite:5646     Duration  380.58s (tests 53%, transform 26%, import 19%, setup 1%, environment 1%)
```

```text
v:2191     → Test timed out in 30000ms.
v:5329   FAIL  tests/unit/services/infra/browser/browserSessionCommands.test.ts > managed browser session commands in Chromium
v:5354   FAIL  tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium
v:5382   FAIL  tests/unit/loopController.metaHistory.test.ts > LoopController meta history > sends a forced task-complete notification when a loop finishes naturally
v:5419   FAIL  tests/unit/services/infra/browserPool.test.ts > bindBrowserPoolReleaseHook > releases a legacy agentId key when that spawned agent completes
v:5420  TestTimeoutError: Test timed out in 30000ms.
v:5432   FAIL  tests/unit/services/infra/browser/browserProcessWatchdog.test.ts > startChromeParentWatchdog > server SIGKILLed → the stand-in Chrome and its helper die within 10s; unrelated sleep survives
v:5452   Test Files  5 failed | 79 passed (84)
v:5453        Tests  3 failed | 848 passed | 31 skipped (882)
v:5454     Start at  00:33:52
v:5455     Duration  343.53s (tests 64%, import 22%, transform 12%, setup 1%)
v:5460  exit=1
```

The V browser pool timeout was checked alone with the original test timeout using `npx vitest run tests/unit/services/infra/browserPool.test.ts --reporter=verbose`. R covers the Chromium and watchdog suites with their runtime dependencies. V retained the prior loop summary object. R and L exercise the corrected string preview. No assertions were changed between V and the focused reruns. Counts overlap across invocations.

```text
pool:249   ✓ tests/unit/services/infra/browserPool.test.ts > bindBrowserPoolReleaseHook > releases a legacy agentId key when that spawned agent completes 12887ms
pool:251   Test Files  1 passed (1)
pool:252        Tests  19 passed (19)
pool:253     Start at  00:39:41
pool:254     Duration  16.44s (tests 84%, transform 8%, import 8%)
pool:256  exit=0
```

**Final case accounting** — V had 848 passes, three failures and 31 skipped tests in 84 files. Matched file and full test name, ignoring elapsed milliseconds, with multiplicities. All 34 missing passes appear in R or pool (28 Jev, three browser session, one watchdog, one loop and one browser pool). All 882 have passing observations across runs, zero unresolved. There was no single all-green 84-file invocation.

### Unrun / pending

- [ ] ② Mini dogfood A and B, original image and real transcript unavailable. See 真实运行.
- [ ] Probe at repository root on 8e6f23b70, run P, stdout line 1. `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"` → `MISSING`.
- [ ] NOT_RUN gates:fast / private-inputs / mini
- [ ] Mini-only `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/services/infra tests/unit/services/infra/notificationDigestLocale.test.ts tests/unit/services/infra/notificationBudget.scenario.test.ts tests/unit/services/infra/notificationHeldPersist.test.ts tests/unit/services/infra/voiceWorkNotification.test.ts tests/unit/services/infra/cronNotificationLocale.test.ts tests/unit/agent/backgroundSubagentCompletionBanner.test.ts` unavailable. Public Vitest coverage recorded separately.
- [ ] Full downstream gate and final HEAD CI including typecheck and queue-managed prompt evaluation pending. No merge performed.

### Passing rerun lines for the 34 V cases

```text
retest:4   ✓ tests/unit/services/infra/browser/browserProcessWatchdog.test.ts > startChromeParentWatchdog > server SIGKILLed → the stand-in Chrome and its helper die within 10s; unrelated sleep survives 4549ms
retest:698   ✓ tests/unit/services/infra/browser/browserSessionCommands.test.ts > managed browser session commands in Chromium > exchanges only plain requests and results and confines preview rewrites 6363ms
retest:705   ✓ tests/unit/services/infra/browser/browserSessionCommands.test.ts > managed browser session commands in Chromium > refuses a secret for another origin before typing 396ms
retest:714   ✓ tests/unit/services/infra/browser/browserSessionCommands.test.ts > managed browser session commands in Chromium > refuses an unconfirmed import before applying cookies 37ms
retest:762   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > success 1 1303ms
retest:794   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > success 2 1605ms
retest:826   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > success 3 1064ms
retest:858   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > success 4 762ms
retest:890   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > success 5 1253ms
retest:932   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > empty 1 1337ms
retest:967   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > empty 2 1025ms
retest:1006   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > empty 3 758ms
retest:1041   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > empty 4 679ms
retest:1084   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > empty 5 1472ms
retest:1112   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > stale 1 707ms
retest:1144   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > stale 2 873ms
retest:1168   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > stale 3 371ms
retest:1197   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > stale 4 360ms
retest:1224   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > stale 5 328ms
retest:1309   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > held 1 2972ms
retest:1358   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > held 2 3183ms
retest:1397   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > held 3 2876ms
retest:1541   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > held 4 3193ms
retest:1635   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > held 5 3178ms
retest:1661   ✓ tests/unit/loopController.metaHistory.test.ts > LoopController meta history > sends a forced task-complete notification when a loop finishes naturally 10ms
retest:1673   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > busy 1 8785ms
retest:1697   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > busy 2 6537ms
retest:1721   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > busy 3 6534ms
retest:1745   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > busy 4 6897ms
retest:1769   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > busy 5 8090ms
retest:1797   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > enter 1 789ms
retest:1849   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > copy 1 614ms
retest:1873   ✓ tests/unit/services/infra/browser/jevSessionCommand.test.ts > Jev session in Chromium > busyFill 1 6724ms
pool:249   ✓ tests/unit/services/infra/browserPool.test.ts > bindBrowserPoolReleaseHook > releases a legacy agentId key when that spawned agent completes 12887ms
```

## PR #5555 rework · 9ac91a96-b922-44fd-b3fb-5cbd8b395d80

Started from b2eca0fe5fae02faf17f3af95e5939a363d6d06b. Fetched main 8e6f23b708908177c4bf321951ed49ab6f7b8437. No merge needed. Linux Node v24.22.3, test build 131aef06a0d363e52137e9a48ce3115754047a7f. Only evidence follows. Each raw prefix below gives the run log basename and original line. Logs are excerpted here because the cloud filesystem is temporary.

### 验收条件对照 · 返修

- [x] f533bc425b0fea88 [①] flow. Same-run actions in `tests/unit/services/infra/notificationDigestLocale.test.ts:221–254`. A Chinese plugin opener starts one budget window. One successful loop turn (巡检), one automatic background completion (Notes), a scheduled completion (周报), an unverified voice task (A) and a scheduled incomplete result (月报) are held together. Lines 243–250 compare all five English title/body pairs in the real held file, including omitted results. Switch to English, reload modules and replay before expiry. Lines 255–262 assert the exact four-line body, full title, five session IDs in insertion order and removal of the file. Observed output below. Original visual evidence still pending.
- [ ] 326a21f66c115eab [②] measure. The same five inputs in one simulated window yielded zero unresolved rows among three visible rows with priority disabled and two of three restored. Both report two omitted. This supplements the original B/G comparison. Dogfood A/B, image and transcript remain unrun. No model or provider invoked.
- [x] ③ Six independent reversals below extend M1/M2. Each must fail the new case on content. No test-only exports.
- [x] ④ No existing expectations changed in rework. The earlier list still applies.

The two reports share the host delivery path. This case uses the real budget, storage, notification service and four producers. Session lookup, model response, automation bookkeeping and unrelated external services are isolated. No renderer, interaction or production changes in rework. Playwright E2E is inapplicable.

### Setup failures and recovery

Before the clean run, `neo5555-ci.log:17` reported `npm error Error: getaddrinfo EAI_AGAIN api.nuget.org`. Two premature starts during installation yielded `n5555-first:44 HookTimeoutError: Hook timed out in 10000ms.` and `n5555-base:4 Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'vite'`. Neither reached the test assertions. Used the cloud bootstrap `npm ci --ignore-scripts --replace-registry-host=always && npm run rebuild-native:system` and the existing 60 s hook allowance. `n5555-install:17 [rebuild-native-system] better-sqlite3 Node-API smoke passed on v24.22.3`.

## 反向变异

`npx vitest run tests/unit/services/infra/notificationDigestLocale.test.ts -t 'replays loop' --reporter=verbose --hookTimeout=60000`

Each run temporarily changed one line on 131aef06a, then restored the file from an in-memory backup in finally. `git diff --exit-code -- src` returned 0 before the restored suite. The 33 filtered cases run in the suite.

| Run suffix | Production path and line | Reversal |
| --- | --- | --- |
| cron | src/host/cron/cronFailurePolicy.ts:395 | Keep only the original summary |
| loop | src/host/loop/loopController.ts:408 | Drop the localized summary |
| bg | src/host/session/backgroundTaskManager.ts:213 | Select the initial language for automatic tasks |
| voice | src/shared/i18n/voiceWorkNotification.ts:4 | Always use Chinese |
| service | src/host/services/infra/notificationService.ts:431 | Use the saved title in deliverDigest |
| layout | src/host/services/infra/notificationDigestLayout.ts:113 | Keep arrival order on overflow |

### Expected failures

```text
n5555-cron:42  FAIL  tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-cron:43 AssertionError: expected [ { …(2) }, { …(2) }, { …(2) }, …(2) ] to deeply equal [ { …(2) }, { …(2) }, { …(2) }, …(2) ]
n5555-cron:45 - Expected
n5555-cron:46 + Received
n5555-cron:54 -     "body": "Scheduled task completed",
n5555-cron:55 +     "body": "定时任务已完成",
n5555-cron:63 -     "body": "Scheduled task did not finish.",
n5555-cron:64 +     "body": "定时任务未完成。",
n5555-cron:81       Tests  1 failed | 33 skipped (34)
n5555-loop:42  FAIL  tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-loop:43 AssertionError: expected [ { …(2) }, { …(2) }, { …(2) }, …(2) ] to deeply equal [ { …(2) }, { …(2) }, { …(2) }, …(2) ]
n5555-loop:45 - Expected
n5555-loop:46 + Received
n5555-loop:51 -     "body": "Completed 1 turn",
n5555-loop:52 +     "body": "已完成 1 轮",
n5555-loop:71       Tests  1 failed | 33 skipped (34)
n5555-bg:42  FAIL  tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-bg:43 AssertionError: expected [ { …(2) }, { …(2) }, { …(2) }, …(2) ] to deeply equal [ { …(2) }, { …(2) }, { …(2) }, …(2) ]
n5555-bg:45 - Expected
n5555-bg:46 + Received
n5555-bg:54 -     "body": "Task completed",
n5555-bg:55 +     "body": "任务已完成",
n5555-bg:74       Tests  1 failed | 33 skipped (34)
n5555-voice:42  FAIL  tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-voice:43 AssertionError: expected [ { …(2) }, { …(2) }, { …(2) }, …(2) ] to deeply equal [ { …(2) }, { …(2) }, { …(2) }, …(2) ]
n5555-voice:45 - Expected
n5555-voice:46 + Received
n5555-voice:54 -     "body": "This voice task ended after the call but left no output. Please check the result yourself.",
n5555-voice:55 -     "title": "Voice task ended · Needs checking - A",
n5555-voice:56 +     "body": "这件语音派出的任务在通话结束后跑完了，但没有留下产物，请你自己确认一下结果。",
n5555-voice:57 +     "title": "语音任务已结束 · 待核验 - A",
n5555-voice:76       Tests  1 failed | 33 skipped (34)
n5555-service:38 {"title":"5 more notifications","body":"3 notifications (2 more not shown):\n语音任务已结束 · 待核验 - A\n任务未完成 - [定时] 月报\n任务完成 - 循环 · 巡检","sessions":["loop","bg","周报","voice","月报"]}
n5555-service:46  FAIL  tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-service:47 AssertionError: expected { …(8) } to match object { title: '5 more notifications', …(2) }
n5555-service:50 - Expected
n5555-service:51 + Received
n5555-service:55 - Voice task ended · Needs checking - A
n5555-service:56 - Task incomplete - [Schedule] 月报
n5555-service:57 - Task completed - Loop · 巡检",
n5555-service:58 + 语音任务已结束 · 待核验 - A
n5555-service:59 + 任务未完成 - [定时] 月报
n5555-service:60 + 任务完成 - 循环 · 巡检",
n5555-service:78       Tests  1 failed | 33 skipped (34)
n5555-layout:38 {"title":"5 more notifications","body":"3 notifications (2 more not shown):\nTask completed - Loop · 巡检\nTask completed - Notes\n周报","sessions":["loop","bg","周报","voice","月报"]}
n5555-layout:46  FAIL  tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-layout:47 AssertionError: expected { …(8) } to match object { title: '5 more notifications', …(2) }
n5555-layout:50 - Expected
n5555-layout:51 + Received
n5555-layout:55 - Voice task ended · Needs checking - A
n5555-layout:56 - Task incomplete - [Schedule] 月报
n5555-layout:57 - Task completed - Loop · 巡检",
n5555-layout:58 + Task completed - Loop · 巡检
n5555-layout:59 + Task completed - Notes
n5555-layout:60 + 周报",
n5555-layout:78       Tests  1 failed | 33 skipped (34)
```

### Restored passes

`npx vitest run tests/unit/services/infra/{notificationDigestLocale,notificationBudget.scenario,notificationHeldPersist,voiceWorkNotification,cronNotificationLocale,notificationDeliveryTrace,cronIncompleteNotification}.test.ts tests/unit/agent/backgroundSubagentCompletionBanner.test.ts tests/unit/loopController.metaHistory.test.ts --hookTimeout=60000 --reporter=verbose`

```text
n5555-suite:118  ✓ tests/unit/services/infra/notificationBudget.scenario.test.ts > notification budget one-hour replay > fits six scheduled results into four native rows without losing the unfinished status 18ms
n5555-suite:420 stdout | tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest
n5555-suite:421 {"title":"5 more notifications","body":"3 notifications (2 more not shown):\nVoice task ended · Needs checking - A\nTask incomplete - [Schedule] 月报\nTask completed - Loop · 巡检","sessions":["loop","bg","周报","voice","月报"]}
n5555-suite:423  ✓ tests/unit/services/infra/notificationDigestLocale.test.ts > replays loop, background, cron and voice results in one prioritized English digest 2003ms
n5555-suite:929  Test Files  9 passed (9)
n5555-suite:930       Tests  184 passed (184)
n5555-suite:932    Duration  68.32s (transform 47%, tests 34%, import 18%, setup 1%)
```

### Acceptance self-check · 返修

- [x] Restored suite passed 184/184, zero failed or skipped in 9 files, including 34/34 locale cases. The pre-mutation focus run n5555-clean:38–43 also passed 1/1 selected.
- [x] `npm run typecheck`, `npx eslint $(git diff --name-only origin/main -- '*.ts')` (10 files), `node scripts/host-chinese-error-ratchet.mjs`, `node scripts/attention-budget-ratchet.mjs`, `npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path`, `git diff --check origin/main`. Exit lines from the shell wrapper.

```text
n5555-type:2 > code-agent@0.35.0 typecheck
n5555-type:3 > node node_modules/typescript7/bin/tsc --noEmit
n5555-type:5 exit=0
n5555-lint:1 exit=0
n5555-host:1 [host-chinese-error-ratchet] 扫描 607 个 host 源文件
n5555-host:2 [host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
n5555-host:3 [host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
n5555-host:4 [host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
n5555-host:5 exit=0
n5555-attention:1 [attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
n5555-attention:2 [attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
n5555-attention:3 [attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
n5555-attention:4 [attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
n5555-attention:5 exit=0
n5555-receipt:1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
n5555-receipt:2 exit=0
```

### Unrun and pending · 返修

- [ ] Probe P5555 at b2eca0fe5, repository root, same command as P above, stdout line 1 `MISSING`. NOT_RUN gates:fast / private-inputs / mini
- [ ] Mini mq-focus, dogfood A/B, original image, downstream full gate and final HEAD CI remain pending. Native visibility stays with the separate follow-up. Queue owns the prompt evaluation and receipt. No prompt or receipt edits.

### 任务书缺什么、我假设了什么 · 返修

The collector identified six paths without specifying a fixture. One replay covers all six and keeps the existing bidirectional window and replay cases intact. The saved English fields expose producer regressions even when the final digest hides the corresponding summaries. The smoke result concerns host records only.
