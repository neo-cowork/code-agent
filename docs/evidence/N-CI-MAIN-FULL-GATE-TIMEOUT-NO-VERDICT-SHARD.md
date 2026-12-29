# N-CI-MAIN-FULL-GATE-TIMEOUT-NO-VERDICT-SHARD

基线 `53e28d7d8a`（origin/main，2026-12-28）。

## 问题

合入后全量是单个 macOS 作业，上限 100 分钟。撞上限时 GitHub 记为 `cancelled`，通知步骤只认 `failure()`，所以主线没有判决也没人知道。12-22 到 12-25 的 42 次里 30 次如此；12-28 的 run 52242725930 又在 vitest 跑了 98 分钟后被取消。

## 方案

`typecheck`、`vitest`（3 片，跑测试的步骤上限 60 分钟，作业 70 分钟兜底）、`coverage`（合并、核对文件名单、棘轮、改动行报表）、`verdict`（凡不是 success 一律判红并开或追评 issue）。

- 为什么是 3 片：慢 runner 跑完整套约 120 分钟，每片约 40 分钟；macOS runner 与 PR 检查共用，不拆更多。
- 覆盖率高出基线约 15 个点，少跑一片棘轮未必会红，所以合并前核 blob 份数，合并后按未分片的 `vitest list` 逐个核对文件（缺、多、重复都红）。
- 演练：手动触发时可缩短分片时限；演练和非 main 分支上的手动运行都用自己的 issue 标记。基线数字没有改动。

原云端工人的提交 `e9f7aacc78` 未推送，运行环境已回收，无法取回 Git 对象；从线程记录取回了大部分原文，方案一致。本次代码为重写，采纳其中一处设置：上传 blob 用 `overwrite: true`。

工人版的数字输入也试过，在真实 Actions 上不成立：run 52274907603 里分片作业因 `timeout-minutes` 求值失败而没有生成，判定作业正确报出 `vitest: failure`、`coverage: skipped` 并开了演练 issue #5473。改为字符串输入加 `fromJSON`。

演练 run 52275455556（2 分钟作业时限）：三片都是 cancelled，判定作业变红并追评 #5473，主线 issue #2449 没有被动到；但整轮结论仍是 cancelled，按整轮结果看红绿的菜单栏和自动开单会漏掉。因此把时限改到步骤上，步骤超时算 failure。

再次演练 run 52276169291（2 分钟步骤时限）：三片均为 failure，整轮结论为 failure。

## 步骤耗时（分钟，来自任务书的 GitHub API 记录）

| run | 结果 | 作业 | npm ci | Playwright | 类型检查 | vitest |
|---|---|---|---|---|---|---|
| 51695338463 | 通过 | 93.6 | 1.2 | 0.2 | 0.4 | 91.3 |
| 51685349629 | 通过 | 94.5 | 1.5 | 0.3 | 0.5 | 91.8 |
| 51566079135 | 通过 | 63.0 | 0.9 | 0.1 | 0.2 | 61.4 |
| 51356023307 | 通过 | 92.6 | 0.5 | 0.2 | 0.3 | 91.0 |
| 51323682040 | 通过 | 98.3 | 0.7 | 0.2 | 0.5 | 96.2 |
| 51290339544 | 通过 | 75.5 | 0.5 | 0.2 | 0.3 | 73.9 |
| 51266246779 | 通过 | 98.0 | 0.7 | 0.3 | 0.3 | 96.1 |
| 51203400759 | 通过 | 83.0 | 1.6 | 0.2 | 0.4 | 80.0 |
| 51178969974 | 通过 | 96.5 | 1.2 | 0.3 | 0.5 | 94.0 |
| 51166209586 | 通过 | 90.1 | 1.0 | 0.1 | 0.2 | 88.2 |
| 51604957337 | 失败 | 99.8 | 1.4 | 0.2 | 0.4 | 97.2 |
| 51474981909 | 失败 | 69.7 | 1.0 | 0.2 | 0.3 | 67.7 |
| 51831366916 | 撞上限 | 100.4 | 1.7 | 0.2 | 0.5 | 97.3 |
| 51824006248 | 撞上限 | 100.4 | 1.7 | 0.2 | 0.6 | 97.3 |
| 51809322331 | 撞上限 | 100.3 | 1.8 | 0.3 | 0.6 | 97.0 |
| 51793537212 | 撞上限 | 100.3 | 1.4 | 0.2 | 0.5 | 97.5 |
| 51780452819 | 撞上限 | 100.4 | 1.5 | 0.2 | 0.6 | 97.5 |
| 51771624019 | 撞上限 | 100.4 | 1.2 | 0.2 | 0.3 | 98.0 |
| 51755553948 | 撞上限 | 100.4 | 1.6 | 0.2 | 0.6 | 97.2 |
| 51745374461 | 撞上限 | 100.5 | 1.5 | 0.3 | 0.4 | 97.7 |
| 51732411948 | 撞上限 | 100.4 | 1.5 | 0.3 | 0.6 | 97.4 |
| 51717686602 | 撞上限 | 100.4 | 1.5 | 0.3 | 0.4 | 97.7 |
| 51704117407 | 撞上限 | 100.4 | 1.4 | 0.2 | 0.4 | 97.9 |
| 51660309205 | 撞上限 | 100.3 | 1.6 | 0.3 | 0.5 | 97.4. |

另有 18 次撞上限，vitest 都在 96.8–98.8 分钟之间。

## 本机验证（mini，macOS）

相关 4 个测试文件：

```
 Test Files  4 passed (4)
      Tests  69 passed (69)
```

真实样本 `tests/unit/routing`（4 个文件、66 条）分三片再合并，对照不分片。不分片连跑两次自身有波动（`secureStorage.ts`），合并结果与第二次逐项相同：

```
whole  lines 3096/320475 statements 3168/365568 functions 296/69981 branches 725/311514
whole2 lines 3094/320475 statements 3166/365568 functions 296/69981 branches 726/311514
merged lines 3094/320475 statements 3166/365568 functions 296/69981 branches 726/311514
[main-gate-shards] ✓ 4 个测试文件全部跑到，无重复
```

全仓未分片名单为 5691 个文件。

## 反向变异

判决把 `cancelled` 当成没事：

```
 FAIL  tests/scripts/mainFullGateShards.test.ts > main gate verdict > goes red and announces when vitest is cancelled
AssertionError: expected +0 to be 1 // Object.is equality
 Test Files  1 failed | 1 passed (2)
```

分母改成 `/2`：

```
 FAIL  tests/scripts/vitestWithFlakeLedger.test.ts > vitest flake ledger wrapper > keeps the shard denominator in step with the matrix list
AssertionError: main-full-gate.yml: expected 2 to be 3 // Object.is equality
 Test Files  1 failed | 1 passed (2)
      Tests  1 failed | 29 passed (30)
```

还原后：

```
 Test Files  2 passed (2)
      Tests  30 passed (30)
```

## 证据边界

以上是 static-contract、hermetic-protocol 和 fault-injection。GitHub Actions 上的真实分片运行与超时演练在本分支手动触发，结果贴在 PR 评论里。


## ship 回执
✓ gates:fast passed required local preflight. schema=2 head=4f84f7fd8cd3d23d96f38acb129da1bf3c6cedc2 base=53e28d7d8a1a83dce5efdafe0aa7b5b3721f8549 receipt=1d2b8b11-ae7e-4acd-bbc6-4cf9691591ed
