# N-VERIFY-SECURITY-SECRETS-AND-DEPS

## 最终复验 R3

基线 `bc78d19e0dc0a2e4e84a2ac80e2886f1dc273cbd`（合并提交 `f37989ae8d` 带入的 `origin/main`），实测代码 `f686e46ed411bc7356cddc64e17319091fcf693a`，Darwin arm64，Node 24。本节取代下文 R2 的测试、审计、页面和变异结果。六张 PNG 已换成本提交的新图，旧图在 `4c2cc153ce` 可查。

|条款|结果|文件与行|
|---|---|---|
|①a/b|6 文件 89/89，退出 0。替换后只用新值、两个旧读口拒绝、非管理员三项拒绝|settings-tests.txt:884–1160，用例 989、1005–1008|
|①c|两值先存后探，旧读口分别 INVALID_ACTION 与 404，两值命中 0 次|settings-live.txt:346–357|
|①d|中英文各一实例，未配、保存、更换三态，两次保存均 200，重载后状态与页面一致|settings-live.txt:297–346，脚本 365–432，zh/en-1..3 PNG|
|②a|空缓存 `npm ci` 退出 0。生产审计全 0。全量 high 0、critical 0，仍有 31 中 9 低，默认退出 1|deps-graph.txt:164–181，版本与 SDK 搜索 deps-runtime.txt:160–258|
|②b|12 文件 87/87，退出 0|deps-tests.txt:871–1021|
|②c|onnxruntime-node 1.31.1 真实推理 0.04426267743110657|deps-runtime.txt:250–253|
|③|见下。安全与相邻 29 文件 754/754，安装文件相关脚本测试 7 文件 123/123|修复后全文 mutation.txt:2245–3895（9 文件 1077/1077，含附件流程 889 条），修复前失败步骤 3896–5233 与完整日志 ci-*.txt.xz，摘录 914–1073，deps-tests.txt:1022–1058|
|④|三个题定变异红 2、2、1。三个新增变异红 1、9、1。从备份恢复后 170/170|mutation.txt:1074–2132|

### R2 的 CI 为什么红，怎么修

CI 53103346560（`4c2cc153ce`）有 7 个任务失败，四个原因都来自全量依赖升级。升级不能撤：四个包的旧版都有 high 或 critical 公告。

- **unzipper 0.12.5** 的总入口引用未安装的 `@aws-sdk/client-s3`，所有包含 ExcelJS 的宿主打包都失败。ExcelJS 只用 `Parse`，由 `packages/internal/exceljs-unzipper` 只导出它。
- **SheetJS 0.20.3** 改走 ESM 入口，不带代码页表，也不自带文件读写。前者是用户可见的退化：旧版 `.xls` 的 GBK 中文会变成乱码，CI 没有用例覆盖。宿主两个读取入口现在共用 `loadXlsx` 补上代码页。测试夹具改用 buffer 写文件。
- **shell-quote 1.12.0** 把 `<>`、`>|`、`&>` 等合并成一个操作符，并自行解码 `$'…'`。不适配时 `$$'rm'` 会被认成 `rm`，`3<>f` 的写入目标会丢失。`commandParse.ts` 拆回原来的部分，并隔开 `$` 与自加的引号。约 250 万条随机命令对比新旧解析器，抽出 400 条两者不同的字面命令交给真实 bash 判定，旧版对 0 条，新版对 400 条（mutation.txt:2133–2244）。其余差异含展开或语法错误，未逐条判定。
- **zod 4.6.7** 把 `anyOf [string, null]` 写成 `type: ["string","null"]`，含义相同，用 `--write` 重新生成事件 schema。

`tests/unit/runtime/localDependencyAdapters.test.ts` 覆盖两个本地适配包，也是依赖门要求的真实消费方。

### 归档处理

新增日志只做了这些改动：家目录改为 `~`、系统临时根改为 `<tmp>`、合成值和访问令牌改为标签、实跑工具自带密钥的 8 位状态改为 `<driver key status>`、去掉颜色码和行尾空格、回车写成 `\r`。mutation.txt:914–1073 是便于查阅的摘录，其中随机目录名已归一。全文在 2245–5233：修复后运行的每一行，以及 7 个失败任务中每个失败步骤的命令、完整失败段、失败与跳过计数和退出码，另去掉了每行的任务名前缀。7 份 CI 完整日志（共 197 MB）逐字节压缩为 `ci-<job>.txt.xz`（6.5 MB），没有任何改动，解压后的 sha256 与 mutation.txt 对应段首记录的一致，用 `xz -dc <文件>` 查看。入库前扫描过凭据、邮箱和家目录，只有测试用的假值。选段之外还有同一打包错误的早先输出，例如 `ci-164441591496.txt.xz` 第 115147 行（07:01:10.6244899Z）和 `ci-164441591628.txt.xz` 第 180953 行（07:02:38.9365812Z），以完整日志为准。`git diff --stat f686e46ed4 HEAD` 只含本目录。未重跑 Whisper，未验真机，未构建 Docker 镜像。

## 最终复验 R2

基线 `b680df65f82239e9b0f1f491e816e5ff0b735e58`，实测代码 `ee5bfa518fe8bd27c87091f8fca4d6da578d466e`。以下结果取代下文返工首轮的安装、测试和审计结果。旧页面、旧变异和下载例外仍按原运行归档。

- **② 全量 high 0、critical 0**。RECHECK 2027-01-01T06:50:04Z，deps-graph.txt:109–143。生产全部为 0。全量仍有 9 低、31 中，默认退出 1，另以 high 为失败阈值退出 0。两次全量计数相同。144–163 为安装版本、共享树原有 npm ls 报错和 SDK 范围搜索无匹配。无共享树写入。
- **③ 红转绿**。在 b2dca0812c 增加 A3 反例，mutation.txt:755–896 记录 A1:B3 只有 A3:B3 有值时，预览缺少 rangeStart，CSV 错报第 1 行。B3 对照通过。移除提前返回后，settings-tests.txt:757–758 证明 A3 和 B3 均通过。预览起点分别为 (2,0)、(2,1)，文本都标第 3 行。断言见 tests/unit/ipc/settings.domain.ipc.test.ts:111–137。
- **冷安装**。mutation.txt:897–913 记录强制改写全部来源时 SheetJS 的 404。两份云端安装配置现在只改写 registry.npmmirror.com。两份 Dockerfile 在安装前复制本地依赖和 .npmrc。install-links=true 让 npm 打包安装本地依赖，锁文件具有真实版本。以两份 Dockerfile 的安装输入在空缓存实测，再用独立临时检出运行 `npm ci --cache <empty> --ignore-scripts --registry=https://registry.npmjs.org --replace-registry-host=registry.npmmirror.com --no-audit --fetch-retries=1 --fetch-timeout=30000`，退出 0。未构建 Docker 镜像。deps-runtime.txt:99–159 记录干净树 npm ls、全部直接依赖版本核对、HTML/XML、Excel、PPTX、实际 VAD 推理，退出 0。VAD 输出 0.04426267743110657。
- **①、②、③、⑤**。并行 settings 与 deps 06:50:35Z，settings-tests.txt:601–874（88/88，短值 790–792，替换、拒绝 828–831、863），deps-tests.txt:509–657（87/87）。adjacent 06:50:50Z，deps-tests.txt:658–870（137/137）。三个命令均退出 0，0 失败或跳过。输入和逐例结果在每段开头及正文，证据档位沿用下表。④ 见原 M。
- `git diff --stat ee5bfa518f HEAD` 只含本目录。CI 待核。旧报告中的安装命令仅记录当时运行，不用于新环境。

## 返工复验 ② 全量依赖

本轮从 `origin/main` 的 `b680df65f82239e9b0f1f491e816e5ff0b735e58` 开始，实测 `95d66c0c85c34f008366e08ac6b3bfd811c20672`（Node 24.22.3、npm 11.19.1、Darwin arm64）。运行 ID 为 RECHECK 2027-01-01T06:35:30Z。**包含开发依赖的审计从高危 43、严重 6 降到两项均 0**。保留旧报告及其当时的范围说明，旧报告的统计只适用于旧提交。

|检查及档位|输入与预期|实测及原始行|
|---|---|---|
|②a static-contract|完整锁文件，含 dev，要求 high 和 critical 均为 0|deps-graph.txt:50–56 基线与新锁指纹，81–84 全量审计退出 1，低 9、中 31、高 0、严重 0。85–88 同一全量树加 `--audit-level=high` 退出 0，计数相同|
|②a static-contract|生产依赖单独检查，三版本不变，指定范围内 SDK 无匹配|deps-graph.txt:57–80 退出 0，所有级别 0。89–91 为声明、锁定、共享树实装，107–108 搜索退出 1。deps-runtime.txt:39–88 干净安装与 npm ls 均退出 0，75–76、83 为 1.31.1、0.6.1、0.35.6|
|①a/b hermetic-protocol|两个已删除读口、替换后宿主使用新值、非管理员拒绝、1/8/9 字符|settings-tests.txt:308–580，运行 settings 06:35:52Z，496–498、534–537、569，6 文件 87 通过，0 失败或跳过，退出 0|
|②b hermetic-protocol + real-runtime|图像与语音 12 文件，替身范围同旧报告|deps-tests.txt:147–295，运行 deps 06:35:52Z，87 通过，0 失败或跳过，退出 0。与 settings 并行，命令在各自第 2 行|
|③ real-runtime + hermetic-protocol|HTML/XML 选择器、工作簿往返、PNG 嵌入 PPTX、B3 偏移和中间空行|deps-runtime.txt:90 与 deps-tests.txt:296–508，运行 adjacent 06:36:04Z，9 文件 137 通过，0 失败或跳过，退出 0。偏移前后见 settings-tests.txt:464、deps-tests.txt:495|
|②c、⑤ real-runtime|同 deps-runtime.txt:2–25 推理脚本，要求有限值|deps-runtime.txt:97–98 真实 onnxruntime-node 1.31.1，静音输出 0.04426267743110657，退出 0|

### 失败、修正与复跑

共享树的 `npm ls sharp onnxruntime-node adm-zip --all` 报 ELSPROBLEMS（deps-graph.txt:92–106）。未向该链接安装。独立临时检出执行 `npm ci --ignore-scripts --registry=https://registry.npmjs.org --replace-registry-host=always --no-audit --fetch-retries=1 --fetch-timeout=30000`、`npm ls domutils-modern sharp onnxruntime-node adm-zip xlsx domutils parse5 image-size unzipper --all`、`bash scripts/rebuild-native-system.sh`。清理临时检出后保留日志。审计均使用 npm 官方 registry，完整命令见 deps-graph.txt。

- 仅在原版本范围内自动修复仍有 13 个高危。定向更新锁文件，SheetJS 改用带完整性校验的上游 0.20.3，更新 parse5、ExcelJS 的 unzipper 与 PPTX 的 image-size。
- 直接覆盖 domutils 为 4.1.2 使 Cheerio 选择器在 `b46ef9c6b3` 抛出 `adapter.isTag is not a function`（mutation.txt:489–556）。本地依赖 @neo/cheerio-domutils 按 3.2.2 接口提供 domhandler 的 isTag，实际实现为 npm:domutils@4.1.2（deps-runtime.txt:67）。验证 HTML、XML 的 `p > b` 提取文本均为 ok。
- 中间试验有 109 通过、1 失败（mutation.txt:557–754）。SheetJS 0.20.3 把 B3:C3 前的缺省单元格计入 A1:C3。预览和文本共用的 sheetRowsWithRealNumbers 去掉前缘缺省格并同步坐标，保留显式空串与内部空行。新增测试强制 !ref 为 A1:C3，同时断言预览列 B/C 和文本行号 3。没有修改已有断言。

### 范围与复核

本轮复用判官已确认的 ①c/d、③ 旧短值红绿、④ 变异及 ⑤ 页面原件，均绑定下文旧提交。未重拍页面，未重跑旧变异、Whisper 或原生设备。未发送模型请求。旧结果不算作本轮的新运行。CI 待核。新增日志仅将家目录改为 ~、系统随机用户临时根改为 <tmp>，全量审计按要求仅列计数和包名。证据提交用 `git diff --stat 95d66c0c85 HEAD` 核对，范围仅本目录。用 `shasum -a 256 -c sha256.txt` 复核。

## 上轮归档（保留原始基线与结果）

基线 `origin/main` 为 `3ebb299f0bf6044cf6f9550d723f0e2618df8f5e`。本次 fetch 后新建分支。被测代码为 `022d008faa70ccc9d9e86a55a8518741f7f0af94`，Node v24.22.3，Linux x64。下表所有运行绑定此提交，只有修复前 P 使用基线加边界测试。运行 ID 为各文件首部的字母加 UTC 时间，P 用 mutation.txt:1 和 125。原件目录为 `docs/evidence/N-VERIFY-SECURITY-SECRETS-AND-DEPS/`。构建 B 的指纹见 settings-live.txt:17–18。

## 验收条件对照

### 通过

|条款及档位|输入、预期和实测|运行及原件行号|
|---|---|---|
|① 0d4fbcc52431bda0 visual,flow,test · ①a hermetic-protocol|第二页面同令牌、模拟管理员，两旧读口只得 INVALID_ACTION 和 404。非管理员敏感操作拒绝，允许的个人设置仍能保存。secrets 1、dispatch 5、domain 45、settingsAccess 22、searchSettings 9 全过|S settings-tests.txt:1–2, 91–96, 175–196, 206–214, 251–259, 267|
|①b hermetic-protocol|真实 HTTP、adminGuard、ConfigService、加密文件与 SQLite。cli 在导入前开启。模拟登录身份与外部 fetch/listInbox。每次替换后请求只带当次 Bearer，收件箱只收到当次 authCode。两拒绝体逐字匹配且无片段，三项非管理员请求均 FORBIDDEN，密文逐字不变。4/4，合计 86/86，退出 0|S settings-tests.txt:197–205, 258–267。断言 tests/unit/ipc/settings.secretUse.ipc.test.ts:70–168|
|①c real-runtime|另一个 User-Agent 使用同一测试令牌。两次写入 200，Brave 状态有掩码。旧读分别 HTTP 200 INVALID_ACTION、404 Unknown channel。两个完整值各命中 0 次。退出 0|L settings-live.txt:82–92。邮件保存返回 null，实际取用由 ①b 证明|
|①d real-runtime|Brave 第 7 张卡。中英文均从未配置到保存、替换，两次保存均 200，重载后状态分别 seed-one...、seed-two...。每张截图前验证卡片状态、掩码和正文不含两个完整值|L settings-live.txt:32–56, 57–81，截图索引见下|
|② c056bce17aab31bf visual,test · ②a static-contract|安装前提先查三份 package.json，再于被测提交复核。manifest 与 lock 匹配，npm ls 退出 0，sharp 0.35.6、onnxruntime-node 1.31.1 → adm-zip 0.6.1。SDK 在指定范围无匹配，grep 退出 1。生产审计退出 0，全部级别 0|G deps-graph.txt:1–46|
|②b hermetic-protocol + real-runtime|与 S 同时启动，12 文件 87/87，退出 0。图像 64 项，sharpRuntime 和 imageProcess 共 22 项替身，其余 42 项真实 sharp。语音 23 项替身，含缺失与抛错分支|D deps-tests.txt:1–146，逐例见 verbose 输出|
|②c real-runtime|全零输入及状态、16 kHz，Silero V5 真实会话要求有限数。解析 1.31.1，输出 0.044262707233428955，退出 0。按两次下载失败后的验收分支采用此结果|R deps-runtime.txt:1–29|
|③ 01361a2bc5856c00 visual,test · fault-injection|FB-5854 短值分支直接返回原值。现在 1、8 位仅返回三个点，9 位保留原前缀行为，三项全过。宿主 970 行，无新增导出。证据目录含六张原图和 sha256.txt|P mutation.txt:55–59,74–128 → S settings-tests.txt:91–93。src/host/ipc/settings.ipc.ts:420–424|
|④ fault-injection|三个变异都触发预期失败，从备份恢复后差异为零，50/50 通过|M mutation.txt:129–488|
|⑤ hermetic-protocol + real-runtime|已测页面不能从两个旧读口取回合成值，用户仍可替换，宿主按新值调用边界，图像处理及 VAD 推理通过。长密钥状态仍按约定公开前八位。结论限于被测接口和场景|S:200–205，L:32–92，D:138–146，R:26–29|

### 失败与预期阴性

- P 修复前 2 失败、1 通过，42 项被过滤。M 三轮分别 2、2、1 项预期失败，均退出 1。正式 S、D 和恢复运行无失败或跳过。
- G deps-graph.txt:47–49 含开发依赖审计退出 1，低 9、中 29、高 43、严重 6，共 87。包名见原件。本单不升级开发依赖。
- R deps-runtime.txt:30–38，按 WHISPER_DEFAULT_MODEL 的 URL 执行两次 curl，HTTP 403，均退出 22。FIFO 脚本执行一次，退出 2，缺 whisper-cli 和模型，未执行转录。

### 未运行及待验

- [ ] NOT_RUN gates:fast / private-inputs / mini。C settings-tests.txt:268–269 单次探针 MISSING。下游须在交付 HEAD 上完成。
- [ ] mini 专用 mq-focus.py、neo-realrun.mjs 及两份本机配方未运行。未在云端查找私有挂载。CI typecheck、全量 CI、独立评审和队列 prompt gate 待验，未假定其覆盖本机步骤。
- [ ] Whisper FIFO、实体麦克风、打包与启动未验证。无 renderer 或交互代码改动，未跑 swarm 全套。实际页面验证见 L。

## 真实运行

B settings-live.txt:1–31 记录 npm run build:renderer 一次、npm run build:web、构建哈希及隔离启动命令。L:32–101 为同批动作和原始响应，L:102 起为 Playwright 与 HTTP 脚本。两个 Linux 实例分别通过 config.json 的 ui.language 初始化，均未注入服务密钥。跳过首次引导，Ctrl+, 对应 Linux 的设置快捷键。宿主使用本地 Web 测试管理员模式，未登录管理员账号。模型、供应商及路由均无，未发模型轮次，无重试提示。未启用自动批准，no cards were approved。

UI naming defects: 中文 OpenAI 描述和英文说明出现内部工具名 `web_search`，首次引导显示 `codex-cli 0.172.0-alpha.2`。未见原始路径或其他内部状态。L:93–101 记录两个 PID 停止、两端口不再接受连接、活动 Chromium 为 0。

|目标|初始|保存并重载|更换并重载|
|---|---|---|---|
|zh Brave|[需配密钥](zh-1-needed.png) L:37–38|[已配密钥](zh-2-saved.png) L:39–46|[更换后](zh-3-replaced.png) L:47–55|
|en Brave|[Needs key](en-1-needed.png) L:62–63|[Key configured](en-2-saved.png) L:64–71|[Changed](en-3-replaced.png) L:72–80|

SearchSettings.tsx:158,168,319 对应保存、写请求和掩码。enSettingsModels.ts:338–339 对应状态。页面正文检查在每次截图之前完成。

## 反向变异

P 在基线加边界测试后运行 `npx vitest run --maxWorkers=2 --reporter=verbose tests/unit/ipc/settings.domain.ipc.test.ts -t 'masks a'`。M 对三个文件先 cp 备份，逐轮从备份覆盖恢复。第一轮仅在 Vitest 环境恢复 f7bf78115a 父版本的服务读 handler、门、路由和 schema。第二轮还原短值回传，第三轮令 CronCloudRuntime 接收固定测试值。所有命令见 mutation.txt:131,210,339,381–383。首两行为修复前，其后为三轮负对照及恢复。

```text
 FAIL  tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 1-character key
 FAIL  tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 8-character key
 FAIL  tests/unit/ipc/settings.secretUse.ipc.test.ts > rejects both removed reads from a second page with no stored fragments
 FAIL  tests/unit/ipc/settings.secrets.ipc.test.ts > rejects both plaintext settings reads from a second page-token client on an admin host
 FAIL  tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 1-character key
 FAIL  tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 8-character key
 FAIL  tests/unit/ipc/settings.secretUse.ipc.test.ts > uses only the current saved Bearer key for each cloud trigger after replacement
AssertionError: expected false to be true // Object.is equality
restored
+ git diff --exit-code HEAD -- src/host/ipc/settings.ipc.ts src/shared/ipc/schemas/settings.ts src/host/cron/cronService.ts
exit=0
 ✓ tests/unit/ipc/settings.secrets.ipc.test.ts > rejects both plaintext settings reads from a second page-token client on an admin host 111ms
 ✓ tests/unit/ipc/settings.secretUse.ipc.test.ts > uses only the current saved Bearer key for each cloud trigger after replacement 3569ms
 ✓ tests/unit/ipc/settings.secretUse.ipc.test.ts > rejects both removed reads from a second page with no stored fragments 16ms
 ✓ tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 1-character key 1ms
 ✓ tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 8-character key 0ms
 ✓ tests/unit/ipc/settings.domain.ipc.test.ts > service api keys > getAllServiceKeys masks a 9-character key 0ms
 Test Files  3 passed (3)
      Tests  50 passed (50)
exit=0
```

## Acceptance self-check

- [x] ① visual,flow,test，S 与 L 包含原始逐例结果、两页面请求、双语操作与终态。外部调度和 IMAP 均为测试替身。
- [x] ② visual,test，G、D、R 为可查文本，图像断言在 D，真实 VAD 已运行。Whisper 例外见上。
- [x] ③ visual,test，修复前后、六张未改动 PNG、备份还原结果及原始输出均入库。
- [x] ④ 五项预期红，恢复 50 项绿。⑤ 结论仅限列出的证据。
- [x] S 和 D 各用两个 worker 并行，完整命令均在第 2 行。C 的 typecheck、ESLint、两项棘轮和 tests/security 均退出 0。以下摘录 settings-tests.txt:268–307。

```text
C 022d008faa70ccc9d9e86a55a8518741f7f0af94 2027-01-01T04:15:54Z
MISSING
+ node scripts/host-chinese-error-ratchet.mjs
[host-chinese-error-ratchet] 扫描 607 个 host 源文件
[host-chinese-error-ratchet] 中文 error 字面量 current=138 baseline=146
[host-chinese-error-ratchet] 同步通道桥出站 send 调用 5 个，内联中文 current=0 baseline=0
[host-chinese-error-ratchet] ✓ 低于基线 8 个；由队列基线单统一处理，单卡未删中文 error 文案时不要改动基线
exit=0
+ node scripts/attention-budget-ratchet.mjs
[attention-budget-ratchet] 扫描 22 个命中文件、114 个 injectSystemMessage/injectAdvisoryTailMessage 调用
[attention-budget-ratchet] 本地无守卫静态注入总量 current=86 baseline=86
[attention-budget-ratchet] 实时语音条件路径 current=103 baseline=103 tolerance=±10%
[attention-budget-ratchet] ✓ 注入点计数、无守卫静态总量与语音固定开销均未超基线
exit=0
+ npm run typecheck
exit=0
+ npx eslint src/host/ipc/settings.ipc.ts tests/unit/ipc/settings.domain.ipc.test.ts tests/unit/ipc/settings.secretUse.ipc.test.ts
exit=0
+ npx vitest run --maxWorkers=2 tests/security
 Test Files  20 passed (20)
      Tests  636 passed (636)
exit=0
```

探针命令为 `node --input-type=module -e "import {resolveAnswerSideRoot} from './src/host/testing/answerSide.ts'; console.log(resolveAnswerSideRoot(process.cwd()) ? 'AVAILABLE' : 'MISSING')"`。未运行 `python3 -I ~/work/fleet-console/mini/bin/mq-focus.py tests/unit/ipc tests/unit/ipc/settings.secretUse.ipc.test.ts tests/unit/ipc/settings.domain.ipc.test.ts tests/unit/ipc/settings.secrets.ipc.test.ts`。

## 任务书缺什么、我假设了什么

- 云端起点没有 node_modules 或共享链接。npm ci 首次安装在 onnxruntime-node 脚本报 `getaddrinfo EAI_AGAIN api.nuget.org` 后清除目录。用 `npm install --no-save --ignore-scripts --replace-registry-host=always --prefer-offline --no-audit` 恢复，随后 `npm run rebuild-native:system`。Web 初次缺 pty.node，Node 安装目录无 common.gypi，改用本机缓存的同版本头文件重建 node-pty。依赖声明、锁和工作流未改。
- 调试时发现调度客户端构造时捕获 fetch，测试在构造前安装替身。Web 预跑遇到引导遮挡、服务尚未监听及重载监听过晚，最终等端口就绪并在导航前监听，全新隔离实例从空卡开始。两次 HTTP 保存后均实测重载。未触发任何模型对话。
- 原始测试输出仅脱敏家目录、令牌与完整合成值，保留要求核对的掩码和断言。PATH 用 $PATH 表示，审计摘要去掉行末空格。构建只摘录命令及摘要。无环境转储、真实凭证、模型或 state.json。
- `git diff --stat 022d008faa70ccc9d9e86a55a8518741f7f0af94 HEAD` 仅含此证据目录和云端要求的两个同名 Markdown 文件（docs/evidence 及 docs/prompt-changes），无代码变更。子目录运行 `sha256sum -c sha256.txt`，清单不含自身。
- 提示无变化，解析路径见 settings-tests.txt:270–272。未运行 prompt gate，未写回执。

## 逐套件定位

以下按 verbose 输出列出通过数与首末通过行。各行含用例名和独立结果，断言见被测提交的同名路径。

|运行|断言源文件|通过|原件行号|
|---|---|---:|---|
|S|tests/unit/ipc/settings.domain.ipc.test.ts|45|settings-tests.txt:60–104|
|S|tests/unit/ipc/settingsAccess.ipc.test.ts|22|settings-tests.txt:175–196|
|S|tests/unit/ipc/settings.secretUse.ipc.test.ts|4|settings-tests.txt:200–205|
|S|tests/renderer/components/searchSettings.test.tsx|9|settings-tests.txt:201–212|
|S|tests/unit/ipc/settings.secrets.ipc.test.ts|1|settings-tests.txt:251–251|
|S|tests/unit/ipc/settings.dispatch.ipc.test.ts|5|settings-tests.txt:252–256|
|D|tests/unit/tools/modules/network/imageProcess.test.ts|20|deps-tests.txt:6–31|
|D|tests/unit/main/services/media/imageConsistency.test.ts|18|deps-tests.txt:22–43|
|D|tests/unit/voiceSpeakerEmbedding.test.ts|12|deps-tests.txt:44–55|
|D|tests/unit/services/desktop/desktopAudioCapture.serialVad.test.ts|6|deps-tests.txt:56–61|
|D|tests/unit/ipc/desktop.audioVadThrow.chain.test.ts|1|deps-tests.txt:62–62|
|D|tests/unit/tools/modules/network/imageProcess.specialInputs.test.ts|5|deps-tests.txt:75–79|
|D|tests/unit/agent/subagentResultImages.test.ts|6|deps-tests.txt:80–85|
|D|tests/unit/services/screenshotPrivacyRedactor.test.ts|5|deps-tests.txt:118–122|
|D|tests/unit/audioVadRuntimeShape.test.ts|2|deps-tests.txt:123–124|
|D|tests/unit/services/desktop/desktopAudioCapture.x64.test.ts|2|deps-tests.txt:125–126|
|D|tests/unit/runtime/sharpRuntime.test.ts|2|deps-tests.txt:127–128|
|D|tests/unit/services/desktop/visionAnalysisService.prepare.test.ts|8|deps-tests.txt:129–136|

## Original clauses

- 0d4fbcc52431bda0 [①] visual,flow,test | "① 覆盖 N-FIX-SETTINGS-SERVICE-SECRETS-EXPOSED（PR#5136）：在最新 origin/main 跑 getServiceApiKey 与 SETTINGS_GET_INTEGRATION 管理员/页面令牌不返回明文秘密及非管理员权限回归测试，并做设置页状态展示/保存/替换的无头交互截图，归档可核对原始输出与截图"
- c056bce17aab31bf [②] visual,test | "② 覆盖 N-DEPS-SECURITY-AUDIT-1129：在最新 origin/main 复核 sharp（^0.35.6）、onnxruntime-node（^1.31.1 / adm-zip 0.6.1）、@ui-tars/sdk 移除及 npm audit 0 高危漏洞，跑通 sharp 图片处理与 onnxruntime-node 语音/本地模型单测并归档原始输出"
- 01361a2bc5856c00 [③] visual,test | "③ 若复验暴露任何真实回归缺陷则直接修复并补测；所有原始日志与截图归档到仓库可核对位置（不再放会被清的临时目录）"

```text
① Covers N-FIX-SETTINGS-SERVICE-SECRETS-EXPOSED (PR#5136): on the newest origin/main, run the regression tests showing that getServiceApiKey and SETTINGS_GET_INTEGRATION return no plaintext secret to an admin / page-token client, plus the non-admin permission tests; take headless interaction screenshots of the settings page showing status, saving and replacing; archive raw output and screenshots that can be checked.
   ①a Existing tests, verbose reporter, full output in `settings-tests.txt`: `settings.secrets`, `settings.dispatch`, `settings.domain`, `settingsAccess` (all `tests/unit/ipc/*.ipc.test.ts`) and `tests/renderer/components/searchSettings.test.tsx`.
   ①b New test, production entry `registerSettingsHandlers` behind `authMiddleware` and `createDomainRouter` (same harness as `settings.secrets.ipc.test.ts`), with the real `ConfigService` and real encrypted storage in a temporary `CODE_AGENT_DATA_DIR`. Set `CODE_AGENT_CLI_MODE=true` before importing so the system keychain is never used. Stub only the signed-in user, `fetch` and `listInbox`. Cases: (1) save a `neo-cron-cloud` key over HTTP, trigger a cloud job through `CronService.triggerJob`, and the request carries `Bearer <that key>`; replace it, and only the new one is sent; (2) save a mailbox integration over HTTP, run `list_messages` through `createMailboxConnector`, and `listInbox` receives that `authCode`; replace likewise; (3) with both stored, a second client gets neither value nor any fragment from the two removed reads; (4) a non-admin, through the real `adminGuard`, is refused on `setServiceApiKey`, `getAllServiceKeys` and `settings/set-integration`, and storage is unchanged.
   ①c Live, raw responses in `settings-live.txt`: on the isolated instance save a Brave key and a mailbox integration holding only `authCode` (POST `/api/domain/settings/setServiceApiKey` with `{"payload":{"service":"brave","apiKey":"…"}}`; POST `/api/settings/set-integration` with `[{"integration":"mailbox","config":{"authCode":"…"}}]`). Show that both are stored before probing: the save responses, and the Brave status from `getAllServiceKeys`. Then, as a second client with the same token and another User-Agent, POST `/api/domain/settings/getServiceApiKey` with `{"payload":{"service":"brave"}}` and `/api/settings/get-integration` with `["mailbox"]`. Paste status and body of each and a search count of 0 for both values.
   ①d Live, settings page, one zh and one en instance, clicks only: open Settings (Cmd+,) → 「模型与能力」 / "Models & capabilities" → 「搜索源」 / "Search sources" → the Brave card. Screenshot 1: 「需配密钥」 / "Needs key". Type a value starting `seed-one`, press 「保存密钥」 / "Save key", reload. Screenshot 2: 「已配密钥」 / "Key configured" and `seed-one...`. Press 「更换」 / "Change", type a value starting `seed-two`, save, reload. Screenshot 3: `seed-two...`. Path proof: `handleSaveKey` in `SearchSettings.tsx` — two `setServiceApiKey` responses, and a `getAllServiceKeys` response after each reload that matches the screen. Print the visibility assertion before each screenshot and check that neither full value is in the page text.
   Anchors: `grep -rF -e 'const handleSaveKey = async' -- 'src/renderer/components/features/settings/tabs/SearchSettings.tsx'`, `grep -rF -e 'search-key-masked-' -- 'src/renderer/components/features/settings/tabs/SearchSettings.tsx'`, `grep -rF -e "required: 'Needs key'" -- 'src/renderer/i18n/enSettingsModels.ts'`.
② Covers N-DEPS-SECURITY-AUDIT-1129: on the newest origin/main, re-check sharp (^0.35.6), onnxruntime-node (^1.31.1 / adm-zip 0.6.1), the removal of @ui-tars/sdk and npm audit with 0 high-severity findings; run the sharp image-processing and onnxruntime-node voice / local-model unit tests to green and archive the raw output.
   ②a `deps-graph.txt`: the three installed versions read from `node_modules/<name>/package.json`; `npm ls sharp onnxruntime-node adm-zip --all`; the `@ui-tars/sdk` search over `package.json package-lock.json src scripts tests` (no match, exit 1); `npm audit --omit=dev --json --registry=https://registry.npmjs.org` with its exit code and severity counts, which must show 0 high and 0 critical; the same without `--omit=dev`, counts and package names only. A failed request or missing counts is not zero. A new production advisory outside these three packages is recorded with its name and link and reported as the gap.
   ②b `deps-tests.txt`, verbose. Image: `tests/unit/runtime/sharpRuntime.test.ts`, `tests/unit/tools/modules/network/imageProcess.test.ts`, `tests/unit/tools/modules/network/imageProcess.specialInputs.test.ts`, `tests/unit/services/desktop/visionAnalysisService.prepare.test.ts`, `tests/unit/services/screenshotPrivacyRedactor.test.ts`, `tests/unit/main/services/media/imageConsistency.test.ts`, `tests/unit/agent/subagentResultImages.test.ts` (the first two use a stand-in sharp, the rest the real one). Voice: `tests/unit/audioVadRuntimeShape.test.ts`, `tests/unit/voiceSpeakerEmbedding.test.ts`, `tests/unit/services/desktop/desktopAudioCapture.x64.test.ts`, `tests/unit/services/desktop/desktopAudioCapture.serialVad.test.ts`, `tests/unit/ipc/desktop.audioVadThrow.chain.test.ts`.
   ②c `deps-runtime.txt`, real runtime: from a temporary script, load `loadVadRuntime` as the acceptance script does, print the resolved onnxruntime-node version, create a session from the returned model and run one inference (`input` float32 [1,512], `state` float32 [2,1,128], `sr` int64 16000); print the numeric result. Then run `PATH=/opt/homebrew/bin:$PATH CODE_AGENT_HOME=<assets> npx tsx scripts/acceptance/voice-fifo-vad-whisper-real.ts` once. It needs `<assets>/.cache/whisper/ggml-small-q5_1.bin` (190 MB; `url` and `sha256` are in `WHISPER_DEFAULT_MODEL`, `src/shared/constants/voice.ts`; keep it under `~/work/out`, never commit it). If the download fails twice, record that and rely on the inference result.
③ If the recheck exposes any real regression, fix it directly and add a test; all raw logs and screenshots are archived where they can be checked in the repository (no longer in a temporary folder that gets cleaned).
   Includes the short-key fix from To do 1: paste the failing case before the fix and the passing one after. For anything else, show the failure and its cause first, then make the smallest fix. Network, registry and download failures are not regressions.
④ Reverse mutation, from backup copies, raw red lines in `mutation.txt` and under `## 反向变异`: (i) put the removed `getServiceApiKey` action back (handler, route and schema entry, as in the parent of f7bf78115a) → `settings.secrets.ipc.test.ts` and case (3) go red; (ii) undo the short-key fix → its new case goes red; (iii) make `CronCloudRuntime` receive a fixed token instead of the saved one → case (1) goes red. Restore from the backup (not `git checkout -- <file>`) and paste green.
⑤ Expected gain: another page holding the token cannot read any saved key or integration secret, while the user can still see, save and replace keys that Neo then really uses, and image and voice features run on the patched libraries — proven by ①b–①d and ②c, with originals committed to the repository.
```
