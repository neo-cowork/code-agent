# N-FIX-CAPABILITY-CENTER-REGISTRY-EXPIRY-CI

Linux 独立云端工作树，Node v24.22.3，Vitest 5.1.2，UTC 2027-01-01。起始 origin/main 为 3ebb299f0bf6044cf6f9550d723f0e2618df8f5e。测试文件为 tests/unit/services/capabilities/capabilityCenterService.test.ts。本地运行 ID 为 cc- 加各日志标题，原始文件为 /tmp/cc-加标题，以下保留原行号并略去空行。prefix、old、reordered 使用起始基线和各自临时改动。后续验证使用代码提交 8573e9cf63640b51711f17f11d446fc54af89d70，less、equal 各加一处临时变异。之后只提交证据与提示变更说明。

## 验收条件对照

### 6219e543b367ec2f [①] test

> ①复现 Neo PR #5536 的 CI run 53061039883 分片 2/6 两条失败。核对主线 docs/capabilities/local-curated-registry.json 到期时间 2026-12-31T23:59:59Z。仅隔离测试数据或测试时钟，查同类测试，不改运行时注册表、信任逻辑、签名、工作流或生产配置。

> ① Reproduce the two failures of Neo PR #5536, CI run 53061039883, shard 2/6. Check the expiry 2026-12-31T23:59:59Z in mainline docs/capabilities/local-curated-registry.json. Isolate only test data or the test clock, check sibling tests, and do not change the runtime registry, trust logic, signatures, workflows or production configuration.

已复现。[历史作业](https://github.com/neo-cowork/code-agent/actions/runs/53061039883/job/164306313149) 的元数据为 HEAD 1c314613bd8f185b88ff22e3e55733c7bbae4232、failure。日志下载返回 Forbidden，分片计数 2 failed / 12205 passed / 37 skipped 来自任务书。下方 prefix 是本地复现，使用基线和 8e6f23b708908177c4bf321951ed49ab6f7b8437 的单个测试文件。date:1 晚于基线 docs/capabilities/local-curated-registry.json:7 的 2026-12-31T23:59:59.000Z。src/host/services/capabilities/curatedCapabilityRegistry.ts:252 以 expiresAtMs <= Date.now() 判过期。

- prefix:11–41 清单预期 true / not_configured，实得 false / blocked。
- prefix:51–60 预期 disabled MCP，实得 expired_registry。prefix:69 恰好两条失败，随后删除 prefix.test.ts。
- siblings、sibnames 以真实时钟运行。scope 列出基线差异，运行时代码、注册表、签名、工作流及生产配置均无交付差异。

### 671e625caff8c7fa [②] test

> ②有效样本下保留本地清单与 disabled MCP 断言，过期边界及之后必须按 expired_registry 拒绝生成草稿。测试前后恢复时钟及夹具，不跳过、不放宽断言。

> ② With a valid sample, keep the local inventory and disabled MCP assertions. At the expiry boundary and after it, draft generation must be refused with expired_registry. Restore the clock and fixtures before and after tests; do not skip tests or loosen assertions.

通过。行号对应测试文件和下方 named 日志。

|用例位置|输入与预期|实测|
|---|---|---|
|421–493|到期前 1 ms，清单无泄密，canInstallDraft 为 true，runtime 为 not_configured|named:6 通过|
|1272–1295|到期前 1 ms，setEnabled 报 disabled MCP，未调用运行时开关|named:19 通过|
|1235–1251|到期时清单 blocked，禁止草稿，setEnabled 报 expired_registry，无开关调用|named:16 通过|
|1253–1270|到期时 installDraft 拒绝，错误含 expired_registry，mcpAddServer 零调用，文件访问返回 ENOENT|named:17 通过|
|1253–1270|到期后 1 ms，同上三项|named:18 通过|

两行参数均使用 curated:mcp_template%3Amcp-filesystem-readonly，allowedRoot 与 workingDirectory 同为新建临时目录，远程服务为 null，检查 .code-agent/mcp.json，finally 删除目录。原三例断言未改。397–405 先保存命中次数并清零、清空 mcpStates、恢复和重置 mock，最后断言零命中。临时探针 old:11–31、51 与 reordered:10–11、31 符合预期，详见下方。

### 7bf7cafcba419506 [③] test

> ③在隔离树跑 capabilityCenterService.test.ts 和相关注册表测试，附修前失败、修后通过和反例原始输出，按原 CI 门复验。

> ③ In an isolated tree, run capabilityCenterService.test.ts and the related registry tests. Attach raw output for the pre-fix failure, the post-fix pass and the negative cases, and recheck with the original CI gate.

本地 green、named、siblings、sibnames 通过。失败样本见 prefix、old、reordered 和反向变异。原门见 .github/workflows/swarm-ci.yml:498,592，PR 的 Swarm CI “Unit + renderer vitest” 六分片待验。仅按各 job 明示范围采信。

### ④

> ④ Reverse mutation: back up `src/host/services/capabilities/curatedCapabilityRegistry.ts` to a temp path and run the target file under each mutation separately. Paste the raw red lines under `## 反向变异` and reference them here. Restore from the backup copy, not with `git checkout -- <file>`, then show green.

通过。见「反向变异」less:41–42 与 equal:34–35，两个错误比较分别让到期时和到期后草稿成功生成。备份恢复后 green:5–6 全绿。

### ⑤

> ⑤ Expected gain: developers and the merge queue no longer get a red unit shard because a calendar date passed, and an expired registry that still generates a draft is caught by a test.

本地验证达到预期。prefix:69 对照 named:6,19，原两例在现实日期越过有效期后仍通过。less:42、equal:35 表明新用例可识别错误放行。合并队列结果待验。

## 失败样本与临时探针

```sh
date -u
git show 8e6f23b708:tests/unit/services/capabilities/capabilityCenterService.test.ts > tests/unit/services/capabilities/prefix.test.ts
npx vitest run --maxWorkers=2 tests/unit/services/capabilities/prefix.test.ts
rm tests/unit/services/capabilities/prefix.test.ts
```

### date

```text
   1 Fri Jan  1 03:24:06 UTC 2027
```

### prefix

```text
   2  RUN  v5.1.2 /workspace/code-agent
   4  ❯ tests/unit/services/capabilities/prefix.test.ts (13 tests | 2 failed) 362ms
   5    ❯ CapabilityCenterService (13)
   6      × builds a local inventory without leaking secrets 34ms
   7      × rejects non-toggleable capability actions before they reach runtime services 34ms
   9 ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
  11  FAIL  tests/unit/services/capabilities/prefix.test.ts > CapabilityCenterService > builds a local inventory without leaking secrets
  12 AssertionError: expected { …(16) } to match object { kind: 'mcp_template', …(4) }
  13 (23 matching properties omitted from actual)
  15 - Expected
  16 + Received
  18 @@ -1,10 +1,10 @@
  19   {
  20     "actions": {
  21       "canDisable": false,
  22       "canEnable": false,
  23 -     "canInstallDraft": true,
  24 +     "canInstallDraft": false,
  25     },
  26     "installPlan": {
  27       "draft": {
  28         "kind": "mcp_server",
  29         "parameters": [
  30 @@ -28,8 +28,8 @@
  31       "kind": "curated",
  32     },
  33     "state": {
  34       "enable": "not_applicable",
  35       "install": "available",
  36 -     "runtime": "not_configured",
  37 +     "runtime": "blocked",
  38     },
  39   }
  41  ❯ tests/unit/services/capabilities/prefix.test.ts:480:106
  42     478|       expect.stringMatching(/^detected at: /),
  43     479|     ]));
  44     480|     expect(inventory.items.find((item) => item.id === 'curated:mcp_tem…
  45        |                                                                                                          ^
  46     481|       kind: 'mcp_template',
  47     482|       source: { kind: 'curated' },
  49 ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯
  51  FAIL  tests/unit/services/capabilities/prefix.test.ts > CapabilityCenterService > rejects non-toggleable capability actions before they reach runtime services
  52 AssertionError: expected [Function] to throw error including 'disabled MCP' but got 'Registry trust metadata blocked draft…'
  54 Expected: "disabled MCP"
  55 Received: "Registry trust metadata blocked draft generation: expired_registry"
  57  ❯ tests/unit/services/capabilities/prefix.test.ts:1247:6
  58     1245|       { id: 'curated:mcp_template%3Amcp-filesystem-readonly', kind: 'm…
  59     1246|       { configService, remoteCapabilityRegistryService: null },
  60     1247|     )).rejects.toThrow('disabled MCP');
  61        |      ^
  62     1248|
  63     1249|     expect(channelUpdateAccount).not.toHaveBeenCalled();
  65 ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
  68  Test Files  1 failed (1)
  69       Tests  2 failed | 11 passed (13)
  70    Start at  03:24:09
  71    Duration  6.33s (transform 73%, import 20%, tests 6%, setup 1%)
```

临时插入以下两个探针，分别在旧顺序和调整后运行 `npx vitest run --maxWorkers=2 tests/unit/services/capabilities/capabilityCenterService.test.ts -t 'probe (singleton failure|clock restored)'`。旧顺序第二例实得 true，新顺序第二例实得 false。第一例两次均因命中 1 次失败。14 skipped 来自探针名称过滤，正式套件无过滤。探针已移除。

```ts
  it('probe singleton failure', () => {
    vi.spyOn(Date, 'now').mockReturnValue(registryExpiry);
    remoteSingletonHits.count = 1;
  });

  it('probe clock restored', () => {
    expect(vi.isMockFunction(Date.now)).toBe(false);
  });
```

### old

```text
   2  RUN  v5.1.2 /workspace/code-agent
   4  ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts (16 tests | 2 failed | 14 skipped) 31ms
   5    ❯ CapabilityCenterService (16)
   6      × probe singleton failure 24ms
   7      × probe clock restored 4ms
   9 ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 2 ⎯⎯⎯⎯⎯⎯⎯
  11  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > probe singleton failure
  12 AssertionError: 本条用例落到了真实 RemoteCapabilityRegistryService 单例：给 listCapabilities/setEnabled 的 options 补 remoteCapabilityRegistryService（null 或 stub）: expected 1 to be +0 // Object.is equality
  14 - Expected
  15 + Received
  17 - 0
  18 + 1
  20  ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts:401:153
  21     399|     const hits = remoteSingletonHits.count;
  22     400|     remoteSingletonHits.count = 0;
  23     401|     expect(hits, '本条用例落到了真实 RemoteCapabilityRegistryService 单例：给 listC…
  24        |                                                                                                                                                         ^
  25     402|     mcpStates = [];
  26     403|     vi.restoreAllMocks();
  28 ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/2]⎯
  30  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > probe clock restored
  31 AssertionError: expected true to be false // Object.is equality
  33 - Expected
  34 + Received
  36 - false
  37 + true
  39  ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts:412:41
  40     410|
  41     411|   it('probe clock restored', () => {
  42     412|     expect(vi.isMockFunction(Date.now)).toBe(false);
  43        |                                         ^
  44     413|   });
  45     414|
  47 ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/2]⎯
  50  Test Files  1 failed (1)
  51       Tests  2 failed | 14 skipped (16)
  52    Start at  03:24:17
  53    Duration  3.03s (transform 62%, import 35%, setup 1%, tests 1%, worker 1%)
```

### reordered

```text
   2  RUN  v5.1.2 /workspace/code-agent
   4  ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts (16 tests | 1 failed | 14 skipped) 26ms
   5    ❯ CapabilityCenterService (16)
   6      × probe singleton failure 22ms
   8 ⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯
  10  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > probe singleton failure
  11 AssertionError: 本条用例落到了真实 RemoteCapabilityRegistryService 单例：给 listCapabilities/setEnabled 的 options 补 remoteCapabilityRegistryService（null 或 stub）: expected 1 to be +0 // Object.is equality
  13 - Expected
  14 + Received
  16 - 0
  17 + 1
  19  ❯ tests/unit/services/capabilities/capabilityCenterService.test.ts:404:153
  20     402|     vi.restoreAllMocks();
  21     403|     vi.resetAllMocks();
  22     404|     expect(hits, '本条用例落到了真实 RemoteCapabilityRegistryService 单例：给 listC…
  23        |                                                                                                                                                         ^
  24     405|   });
  25     406|   it('probe singleton failure', () => {
  27 ⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/1]⎯
  30  Test Files  1 failed (1)
  31       Tests  1 failed | 1 passed | 14 skipped (16)
  32    Start at  03:24:22
  33    Duration  4.26s (transform 52%, import 46%, setup 1%, tests 1%)
```

## 反向变异

将 src/host/services/capabilities/curatedCapabilityRegistry.ts 复制到 mktemp 文件。每次从备份生成一次第 252 行的单独修改，运行 `npx vitest run --maxWorkers=2 tests/unit/services/capabilities/capabilityCenterService.test.ts` 后用 cp 恢复。less 使用 `expiresAtMs < Date.now()`，equal 使用 `expiresAtMs === Date.now()`。以下摘录失败行和汇总，省略返回的完整清单。两次均为 2 失败、14 通过。恢复后 cmp 和 git diff --exit-code 均通过，再运行同一命令得到 green。

### less

```text
  11  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks the same shipped MCP draft at the exact expiry boundary
  12 AssertionError: expected { …(16) } to match object { state: { runtime: 'blocked' }, …(1) }
  41  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template at expiry
  42 AssertionError: promise resolved "{ generatedAt: 1798761599000, …(3) }" instead of rejecting
2544  Test Files  1 failed (1)
2545       Tests  2 failed | 14 passed (16)
2546    Start at  03:24:30
2547    Duration  5.38s (transform 43%, import 38%, tests 18%, setup 1%)
```

### equal

```text
  11  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks MCP draft generation when registry trust metadata is missing, mismatched, or expired
  12 AssertionError: expected [ 'content_hash_mismatch', …(2) ] to deeply equal ArrayContaining{…}
  34  FAIL  tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template after expiry
  35 AssertionError: promise resolved "{ generatedAt: 1798761599001, …(3) }" instead of rejecting
2537  Test Files  1 failed (1)
2538       Tests  2 failed | 14 passed (16)
2539    Start at  03:24:38
2540    Duration  3.10s (transform 44%, import 42%, tests 13%, setup 1%)
```

### green

```text
   2  RUN  v5.1.2 /workspace/code-agent
   5  Test Files  1 passed (1)
   6       Tests  16 passed (16)
   7    Start at  03:24:43
   8    Duration  8.09s (transform 48%, import 36%, tests 16%, setup 1%)
```

## 通过的本地检查

```sh
npm run typecheck
npx vitest run --maxWorkers=2 tests/unit/services/capabilities/capabilityCenterService.test.ts
npx vitest run --maxWorkers=2 tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts tests/unit/ipc/capabilityState.ipc.test.ts tests/unit/ipc/capability.domain.ipc.test.ts tests/unit/ipc/adminSurfaces.ipc.test.ts tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts tests/unit/services/roleAssets/rolePackRegistryService.test.ts tests/unit/vercel/controlPlaneAudit.test.ts
npx eslint tests/unit/services/capabilities/capabilityCenterService.test.ts
git diff --check
git diff --stat origin/main
npx tsx scripts/check-prompt-gate-evidence.ts --receipt-path
```

green:5–6 和 siblings:5–6 合计 64 通过、0 失败、0 跳过。named 与 sibnames 分别追加 --reporter=verbose 核实各用例，不重复计数。sibnames:4–110 仅摘录逐例和汇总。type:2–3 与 status:10–13 记录静态检查，lint 和 diff 成功时无输出。scope:1–2 为代码提交时的范围。

### named

```text
   2  RUN  v5.1.2 /workspace/code-agent
   4  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > runs cleanup after a mock throws 68ms
   5  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > starts after the throwing mock fixture with clean state 15ms
   6  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > builds a local inventory without leaking secrets 156ms
   7  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > derives Marvis assessment profiles after inventory aggregation 16ms
   8  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > loads project curated registry templates as read-only available cards 98ms
   9  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks MCP draft generation when registry trust metadata is missing, mismatched, or expired 294ms
  10  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > includes trusted remote capability registry items in inventory 31ms
  11  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > filters revoked signed remote capability registry items before inventory and draft install 62ms
  12  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > ignores unsigned, expired, and bad-signature remote capability registries 33ms
  13  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > delegates enablement to existing services instead of installing remote templates 164ms
  14  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > generates a disabled MCP draft without enabling or connecting it 67ms
  15  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > generates remote MCP capability drafts as disabled local drafts only 62ms
  16  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > blocks the same shipped MCP draft at the exact expiry boundary 15ms
  17  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template at expiry 18ms
  18  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects installDraft for the shipped MCP template after expiry 37ms
  19  ✓ tests/unit/services/capabilities/capabilityCenterService.test.ts > CapabilityCenterService > rejects non-toggleable capability actions before they reach runtime services 108ms
  21  Test Files  1 passed (1)
  22       Tests  16 passed (16)
  23    Start at  03:24:54
  24    Duration  7.81s (transform 51%, import 28%, tests 19%, setup 1%, worker 1%)
```

### siblings

```text
   2  RUN  v5.1.2 /workspace/code-agent
   5  Test Files  7 passed (7)
   6       Tests  48 passed (48)
   7    Start at  03:24:44
   8    Duration  45.35s (transform 73%, import 25%, tests 1%)
```

### sibnames

```text
   4  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > skips writes unless audit is explicitly enabled 7ms
   5  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > can write through DATABASE_URL when no Supabase service role is configured 5ms
   6  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > writes envelope metadata without tokens or full payloads 30ms
   7  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > writes control-plane error rows without payload data 3ms
   8  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > audits config served even with sampling disabled 60ms
   9  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > audits config not_modified even with sampling disabled 3ms
  10  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > audits config head even with sampling disabled 1ms
  11  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > supports sampling out audit writes without calling Supabase 1ms
  12  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > records control-plane errors even when successful audit events are sampled out 1ms
  13  ✓ tests/unit/vercel/controlPlaneAudit.test.ts > control-plane audit ledger > opens an audit circuit after transient Supabase failures 2ms
  14  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > accepts a signed skill_registry envelope and returns validated entries 152ms
  15  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > keeps registry payloads without keywords and domains backward-compatible 8ms
  16  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > rejects an envelope with a mismatched artifact kind 27ms
  17  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > drops invalid entries without discarding the valid rest 24ms
  18  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > returns an empty shelf with a reason code when fetch fails 2ms
  19  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > marks installed entries and flags updates when the registry pin moves 2ms
  20  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > listItemsCached 在 TTL 内只打一次网络，invalidateListCache 后重新拉取 10ms
  21  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > listItems（货架页路径）TTL 内不重复打网络——技能页 loading 2.2s 的修复承重点 2ms
  22  ✓ tests/unit/skills/marketplace/remoteSkillRegistryService.test.ts > RemoteSkillRegistryService > listItemsCached 空货架/失败不缓存，下次重试 1ms
  23  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：门位置 > list 不过门 70ms
  24  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：门位置 > installDraft / removeDraft / setEnabled 被门拦时原样返回门错误，服务不被调 3ms
  25  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：门位置 > 未知 action 也先过门：被拦返回门错误；放行后 INVALID_ACTION 完整文案 1ms
  26  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：委派 > 四个 action 放行后 payload 原样透传，上下文由 deps 现取 14ms
  27  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：委派 > getAppService 抛错时 workingDirectory 兜 undefined，照常分发 1ms
  28  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：兜底 > 服务抛 Error → INTERNAL_ERROR + message；非 Error → String(error) 7ms
  29  ✓ tests/unit/ipc/capability.domain.ipc.test.ts > capability.ipc dispatch 特征：兜底 > 门自身抛错 → INTERNAL_ERROR（门在 try 内） 1ms
  42  ✓ tests/unit/ipc/adminSurfaces.ipc.test.ts > admin-only IPC surfaces > allows capability reads but blocks non-admin capability writes 17ms
  43  ✓ tests/unit/ipc/adminSurfaces.ipc.test.ts > admin-only IPC surfaces > blocks non-admin hook raw list access before reading config files 1ms
  44  ✓ tests/unit/ipc/adminSurfaces.ipc.test.ts > admin-only IPC surfaces > blocks non-admin marketplace source additions before mutating registries 2ms
  49  ✓ tests/unit/services/roleAssets/rolePackRegistryService.test.ts > RolePackRegistryService > 签名不过时返回空货架和 untrusted_envelope 31ms
  50  ✓ tests/unit/services/roleAssets/rolePackRegistryService.test.ts > RolePackRegistryService > kind 不匹配时返回空货架 8ms
  51  ✓ tests/unit/services/roleAssets/rolePackRegistryService.test.ts > RolePackRegistryService > 单条畸形只丢弃该条，其余条目仍可展示 31ms
  52  ✓ tests/unit/services/roleAssets/rolePackRegistryService.test.ts > RolePackRegistryService > minAppVersion 高于本机版本时直接丢弃该条 56ms
  53  ✓ tests/unit/services/roleAssets/rolePackRegistryService.test.ts > RolePackRegistryService > payload schemaVersion 不对时返回 invalid_payload 8ms
  54  ✓ tests/unit/services/roleAssets/rolePackRegistryService.test.ts > RolePackRegistryService > 接受 SKILL_CATEGORIES 中的每一个分类 id 233ms
  83  ✓ tests/unit/ipc/capabilityState.ipc.test.ts > capability-state IPC > registers list/install/uninstall/readiness and keeps the list projection public 9ms
  96  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > ships both voice packages removed by default without activating their contribution surfaces 284ms
  97  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > rolls back registered contributions in reverse order and restores the previous state 66ms
  98  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > accepts provider action contributions as a first-class lifecycle surface 27ms
  99  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > dispatches and removes dynamic web route contributions 1ms
 100  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > runs descriptor cleanup before revoking its registered ports 12ms
 101  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > voice-live descriptor owns every host contribution surface and state projection 3ms
 102  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > voice-input descriptor owns IPC, WebSocket, shortcut, permissions, and state publication 4ms
 103  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > refuses uninstall before cleanup while capability work is active 10ms
 104  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > rolls back a failed uninstall to installed state and accounts both lifecycle entries 33ms
 105  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > rolls back when a registered contribution cleanup fails 17ms
 106  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > accounts legacy migration installs as loaded with migration detail 7ms
 107  ✓ tests/unit/services/capabilities/bundledHostCapabilityRegistry.test.ts > BundledHostCapabilityRegistry > projects missing whisper assets to Groq fallback or local-only not-ready 7ms
 109  Test Files  7 passed (7)
 110       Tests  48 passed (48)
```

### type

```text
   2 > code-agent@0.35.0 typecheck
   3 > node node_modules/typescript7/bin/tsc --noEmit
```

### status

```text
   1 prefix exit 1
   2 old exit 1
   3 reordered exit 1
   4 less exit 1
   5 equal exit 1
   6 green exit 0
   7 named exit 0
   8 siblings exit 0
   9 sibnames exit 0
  10 lint exit 0
  11 receipt exit 0
  12 diff exit 0
  13 type exit 0
```

### scope

```text
   1  .../capabilities/capabilityCenterService.test.ts    | 21 ++++++++++++++++++++-
   2  1 file changed, 20 insertions(+), 1 deletion(-)
```

### receipt

```text
   1 docs/eval/prompt-receipts/b723dc476b23baf5f0a3562d3795bcfd64db2208dfd0308e98711ba003d81623.json
```

### private

```text
   1 MISSING
```

## Acceptance self-check

- [x] ① 旧文件两例复现，核对基线有效期，真实时钟下 7 个同类文件无到期失败，临时文件已删除。
- [x] ② 保留原三例，新增两例并验证清理顺序。两次探针输出附上。
- [x] ③ 本地目标和同类测试通过，原始失败、反例及恢复后结果已附。
- [ ] ③ PR Swarm CI Unit + renderer vitest 六分片和最终 HEAD CI typecheck 待运行，无本次 CI run ID。
- [x] ④ 两个独立变异分别触发预期失败，备份还原后通过。
- [x] ⑤ 本地跨期与错误放行保护成立，未推断整条队列结果。
- [ ] NOT_RUN gates:fast / private-inputs / mini

## 任务书缺什么、我假设了什么

- 隔离环境使用本任务独占、起始干净的云端仓库和指定分支。首次 npm ci 在 onnxruntime-node 安装时遇到 getaddrinfo EAI_AGAIN api.nuget.org，前三次 Vitest 启动报 ERR_MODULE_NOT_FOUND (vite)，未执行用例。按 .agents/environment.json 对根目录和 vercel-api 使用 --ignore-scripts --replace-registry-host=always 安装，再执行 npm run rebuild-native:system，重新运行复现和探针。上述测试数据均来自依赖恢复后的运行。
- 云端强制要求优先，执行本地 typecheck。无 UI 或交互改动，Playwright 不适用。全量 lint、knip、完整套件留给队列。未运行 eval:prompt-gate，receipt:1 仅解析路径，由队列处理。
- 从仓库根目录仅执行一次下列探测，private:1 为 MISSING。下游须在交付 HEAD 复验，故提交草稿 PR。无模型可见变化。

```sh
node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"
```
