# REVIEW.md — PR 审查政策

> 给 `ship pr` 自动叫起的审查模型读，也给任何人读。写代码的 agent 不能批准自己的代码：
> 每个改了代码的 PR 都由另一家模型按本文审一遍，结果落成 `ai-review` 提交状态；
> 有一条 Important 就红，`ship merge` 拒合。本文的改动走 PR，像代码一样审。

## 三遍之前先看清单命中

先找 ship 在审查提示中附带的这一节：
`# 预计算的清单命中（ship 用 origin/main 的可信匹配器算好，审查器不要再跑匹配脚本）`

有这一节就直接用它，不再运行匹配脚本。按 `docs/review/reliability-checklist.md` 逐条对照 diff 核实本轮命中项，按下方格式写入 `checks`。未命中项不用查。

- `match-failed` 是匹配失败，不能当作零命中，照常做三遍审查，不写 `checks`，不得声称自己跑过脚本。
- 零命中示例：随附结果明确为 0，照常审查，省略 `checks`。
- `delta` 只核本轮增量命中的规则。增量示例：本轮命中 RC-09，另列的 RC-03 仅在完整 diff 中命中，只写 RC-09，RC-03 不计为新检查。

仅当提示中没有这一节时，才运行 `node scripts/review/checklist-match.mjs --base origin/main`（`--json` 可机读）。缺少结果不能当作零命中。若 Node 不可用或权限受限，在报告中写 `unconfirmed` 并说明原因，不能写 `verified`，也不要猜测命中项。退出码 2 表示清单格式损坏，先报错。以上情况均继续三遍审查。

## 审查规则变更 PR

即使只改清单 Markdown，也按高风险处理。命中只认 `origin/main` 的可信匹配器和清单，上述补跑也不得使用 PR 自带的副本。风险路径取自 `origin/main:RISK-PATHS`。
负责人按 `{repo, pr, head, purpose, version, defense}` 签署 `purpose: rule`，版本取可信匹配器对该 head 的 `--rule-version --ref <PR-head-SHA>` 输出。换 PR、head 或版本须重签。ai-review 成功、沿用的裁决、旧裁决、门文件自动签名和 AI 评论均不能代签。阻断和自动授权须各自另签。

## 三遍怎么过

### 第一遍：bug 与逻辑错误
- 只看 diff 引入或暴露的问题：空值、边界、竞态、资源未释放、异常被吞、错误分支返回错值。
- 改了函数签名或共享类型：调用方是否全部同步。自己 grep 一遍，不信 diff 自述。
- SSE/IPC 协议文件（`src/web/webServer.ts`、`src/host/platform/**`）与 `src/shared/**` 共享类型：两端是否对称。
- 新增的异步路径：取消/超时/重试有没有落点，失败时用户看到什么。
- 新增的判据若读的是**别处写入的值**（metadata 字段、工具输出文本、错误码、占位符）：先 grep 到写入点，拿写入点产出的真实形状对照判据和测试夹具。写入点产不出夹具那个形状 → 判据在生产里恒不成立或恒误判，是 Important（不算「新保护不完备」）；同一字段被多条路径写入且语义不同 → 每条路径都要过。2026-09-11 实付：PR#1741 第 5/6/7 轮三条同根因（占位符整条锚定、e2e 夹具产不出组头、`artifactRepairGuard.blocked` 执行前后两处写入），第 8 轮审查器主动核了宿主写入点才转绿。

### 第二遍：安全与数据
- 用户输入到 shell、文件路径、SQL、URL 的每一条路：有没有校验与转义。
- 凭据、token、真名、绝对家目录路径是否进了 diff（含测试夹具、快照、截图文件名、证据档）。
- 审批 / 沙箱 / 权限相关改动：是否放宽了默认（deny 改 allow、加白名单、跳过确认、扩大可写路径）。
- 写库路径：`updated_at` 是否支持传入时间戳（云端同步要保留远端原始时间戳，CLAUDE.md 禁令）。

### 第三遍：合规（对照工单、证据档与仓规）
- diff 是否超出 PR 评论里 note 指向的证据档 / 工单范围：未要求的重构、顺手改别处 → Important。
- **削弱既有检查** → Important：删或放宽已有 `expect`、加 `skip`/`only`、上调阈值或基线数字（ratchet / baseline / eslint 基线）、把断言改成恒真、改别的单立下的验收断言。
- 证据档声称的验证与 diff 对不上（说跑了 X，diff 里却没有 X 会碰的文件）→ Important。
- 新增 `export default` 或 barrel 再导出而无消费方；新增依赖而同能力已在仓内 → Nit。
- 未上线模块出现 legacy / fallback / 兼容分支（CLAUDE.md 禁令）→ Important。

## Important、Nit 与 Pre-existing
- **Important**：合入后会出错、会丢数据、会放宽安全、会让门变瞎、或超出工单范围。一条就红。
- **Nit**：命名、注释、可读性、非必要的小重复。只列不拦；每个 PR 最多 5 条，多了砍。
- **门比需要的更严 → Nit，不是 Important**：误报、多问一次确认、扫描面比最小必要宽、白名单不够精细——
  这类方向与「放宽安全」相反，合入后既不会出错也不会泄露。除非你说得出它导致的具体坏结果
  （哪个正常操作被错误拦下、用户因此做错什么），否则不成立；说不出就是 Nit。
- **新保护不完备但不比基线差 → Nit，不是 Important**：本 PR 新增的检查 / 解析 / 提取有覆盖不到的
  形状，而基线对同一形状**同样不覆盖**——这是新能力的边界，不是回归。判据是同一输入在 `origin/main`
  与本 head 上各跑一遍：**基线 `deny`/`ask` → 候选 `approve` 才是放宽**（Important）；两边判决相同、
  或候选更严，一律 Nit。2026-09-07 实付：PR#1637 追到第 41 轮，其中一轮报「`cp --` 之后的操作数不认」，
  真机对照基线对该形状根本不提取写目标（`targets=[]`）、候选是超集——按本条该是 Nit。
- **「放宽」与「变严」的唯一参照系是 `origin/main` 的实际行为**，不是理想中的完备实现。拿理想实现当
  基线，任何新防护都能被举出无限个未覆盖形状，PR 永远合不进去；这类缺口的去处是代码里的
  `ponytail:` 注释（写清天花板与升级路径），不是拦门，也不是开新单。
- 拿不准归哪类：先写清「合入后的后果」再定；**说不出后果的自己降 Nit，别塞进 Important 让机器去挡**
  ——机器只查 `consequence` 字段在不在（见下方输出格式），查不出你写的后果是真是假。
- **Pre-existing（不计判决）**：问题在 `origin/main` **同一位置已经存在**，且本 PR 的 diff **没有触碰那几行**
  ——它不是这次改动引入或暴露的，不该算到作者头上。判定必须读基线（`git show origin/main:<file>` 或
  `git blame`）确认，不许凭文件名、函数名猜。进 JSON 的 `pre_existing` 数组，不进 `important`/`nits`，
  不拦门、不计入评论头部的 Important/Nit 计数。边界：本 PR **改过的行**上的旧问题不算 Pre-existing——
  碰了就要负责，按 Important/Nit 正常归类；增量审查模式下上一轮漏报的本 PR 问题也放这里，summary 以
  「上轮漏报：」开头。来源：Anthropic 10-15《Claude Code 团队如何做代码评审》——评审 blame 实测反复判红
  的代码 59% 在第一轮就已存在，评审器多数时候是在翻旧账不是发现新 bug。
- **按类报，不按行报**：同一判据命中 ≥2 处（同一个正则漏同一类形状、同一个空值检查在三个调用方都缺…）
  只报**一条**，`summary` 以「类：」开头说清判据，`file`/`line` 填第一处，正文里列出**全部** `文件:行号`，
  让作者一次修完所有同类，而不是修一行等下一轮再报下一行。Important/Nit 计数按类计；
  一条「类」里只要有一处是 Important，整条就是 Important。

## 不要审（CI 或 husky 已机器把关，重复报是噪音）
- 硬编码常量（provider / 模型 / 超时 / 价格）：`scripts/check-hardcoded-models.sh`。
- provider 对称性、PROMPT_VERSION bump、lint-staged 格式：husky pre-commit。
- typecheck、knip dead export、eslint 棘轮、i18n 词表上限、a11y / console / design-system 静态门：swarm-ci。
- 生成物与快照：`dist/`、`*.snap`、`tests/**/__snapshots__/**`、`docs/**/assets/**`。
- 纯文档改动（`docs/**`、`*.md`）：ship 直接标 docs-only，不进审查。

## 分歧怎么了结（不许打地鼠）

审查器每轮都从零重看整个 diff，不知道上一轮提过什么、作者怎么答的。安全类补丁于是会被无限往下举反例：
修一个绕过路径就冒出下一个，作者要么无休止让步，要么把整个仓的分支保护摘掉。两条都不对。
2026-09-04 起给作者三条出口（`ship review` 的选项，理由全进 `~/.ship/audit.log`）：

1. `--dispute "<理由>"` — 记一条分歧。**后续每一轮审查都会读到它**，没有新证据不得再把该条列为 Important。
   记完跑 `--again` 重审生效。
2. `--arbitrate` — 换另一家模型做二审，**只裁决未决的 Important + 作者的驳回理由，不重扫全 diff**。
   被驳回的条目消失，全被驳回就转 success。同一 PR 判红超过 5 轮时 ship 会主动提示走这条。
3. `--override "<理由>"` — 人工裁决放行，只对当前 head 生效。**这是人的权力：写代码的 agent 不许给自己
   override**，要放行就把分歧升级给人。它替代「临时摘掉分支保护」——后者是拿全仓失防换一个 PR。

审查器视角：你**不是**在跟作者比谁更坚持。同一条你已经提过、作者驳回过、而你拿不出新证据，就不要再提。

## 输出格式（机器解析，必须遵守）
先写中文 markdown 报告：Important 每条给 `文件:行号`、问题、为什么严重、怎么修；Nit 一行一条。

**Important 每条必须带 `consequence`**：一句话写清合入后的具体坏结果（什么输入 → 什么后果）。
缺这个字段的条目**既不放行也不降级**：判决照旧 failure，PR 评论会点名要求你补上后果重报，
或者按上面的归类规则把它改写进 `nits`。别拿「可能有风险」「不够健壮」这种话拦门，
也**别把后果只写在 markdown 正文里而 JSON 字段留空**——2026-09-04 实付：初版政策把这类条目直接
降级放行，一条真发现（`>'&1'` 被误判 fd 复制、绕过写目标 ownership 检查）就这样进了 main。

最后一行 JSON 可在 `important`、`nits`、`pre_existing` 同级加可选数组 `checks`。本轮每个适用项写一条，即使没有发现问题也要保留：
- `rule` 填规则 ID（如 `RC-09`），`file` 填 `path:line`，`evidence` 写清实际比较了什么、结果和判断理由。
- `result` 只能是 `verified`（已核实）、`issue`（问题也必须按原规则列入 `important` 或 `nits`）、`unconfirmed`（在 `evidence` 写明缺什么、为何无法确认）。
- RC-09 还要写 `mock` 和 `real`，分别指向模拟定义与真实接口（各为 `path:line`），在 `evidence` 说明模拟对象与真实导出、必需字段和生产初始化顺序的核对结果。

漏项、缺位置或任一侧引用、结论无效、依据过短或只复述规则、只说没跑脚本、无法确认却没写原因，都记为缺失。缺失只做记录，不改变 Important/Nit 判定或合并规则。旧评论不得补记为新 `checks`。

**最后一行必须是且只能是一行 JSON**：

```
{"important":[{"file":"src/x.ts","line":12,"summary":"类：…","consequence":"…"}],"nits":[{"file":"src/y.ts","line":3,"summary":"…"}],"pre_existing":[{"file":"src/z.ts","line":40,"summary":"…"}]}
```

`pre_existing` 只有 `file`/`line`/`summary`（不要 `consequence`，它不拦门）。
没有问题也要输出 `{"important":[],"nits":[],"pre_existing":[]}`。不要在这行 JSON 之后再写任何字。
