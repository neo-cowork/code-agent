# N-FIX-DESKTOP-REPLAY-TEST-CLOCK-STALL

基线 `6f2b2d3aad`（origin/main，2026-12-29）。

## 问题

Main Full Gate run 52334805446 第 1 片红：`tests/unit/ipc/desktopReplay.test.ts` 54 条里 43 条超时，该文件耗时约 43 分钟。同一份代码树在 run 52321013849 里 54 条全过，耗时约 63 秒。

## 原因（测试夹具，生产代码不改）

第一条失败用例 `stops before acting when the copy can no longer be read` 换上假 `setTimeout`，最多推进 800 次。推进次数按固定数算，文件读取按真实时间算。机器慢时 800 次先用完，被测代码停在假时钟上，用例等到超时。超时的用例走不到自己的 `finally`，假时钟留了下来，后面凡是等 `setTimeout` 的用例全部超时。

CI 上触发变慢的具体来源没有查明；下面用人为延迟复现了同一条起点和同样的连锁失败。

## 修复

- 推进时钟直到被测代码结束，每次推进后让出一轮给真实读写，不再限次数。真卡死时仍由用例超时判红。
- `afterEach` 恢复真实时钟，一条超时不再拖垮后面的用例。

断言、用例数、超时上限都没有改。

## 本机验证（mini，macOS）

- 修复后：54 passed (54)，62.15s。
- 修复后，并让该用例每次外壳应答慢 1.5 秒：54 passed (54)。

## 反向变异

还原两处修复，并加同样的 1.5 秒延迟（为缩短时间，用例超时设 3 秒）：

```
 FAIL  tests/unit/ipc/desktopReplay.test.ts > stops before acting when the copy can no longer be read
TestTimeoutError: Test timed out in 3000ms.
 FAIL  tests/unit/ipc/desktopReplay.test.ts > stops at the step before which the copy has unsaved changes
 FAIL  tests/unit/ipc/desktopReplay.test.ts > stops at the step before which the copy was changed and saved by the user
 FAIL  tests/unit/ipc/desktopReplay.test.ts > refuses a user save before the cell reply in trial
 Test Files  1 failed (1)
      Tests  43 failed | 11 passed (54)
```

## 未覆盖

合入后 macOS 全量转绿以 Main Full Gate 为准。
