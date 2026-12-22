# PTC 固定探索集离线评测

Node 24，在仓库根目录运行。指定只读资料目录 E、已配对的私档 NEO_EVAL_ANSWERS_DIR 和仓外空目录 O。私档 oracles 下的两个 JSON 分别由验收表逐项转录、按工作簿业务口径独立计算。公仓仅登记版本摘要。目录须使用真实路径，所有生成命令拒绝覆盖。

```sh
cli=scripts/acceptance/ptc/cli.mjs
node "$cli" synthetic-config "$O/config.json" "$(git rev-parse HEAD)"
node "$cli" prepare "$O/run" "$E" "$O/config.json"
node "$cli" verify "$O/run" "$E" "$O/config.json"
node "$cli" exercise "$O/run" "$E" "$O/config.json"
node "$cli" check "$O/run" "$E" "$O/config.json"
node "$cli" office "$O/books"
node "$cli" check-office "$O/books"
```

- prepare 逐字节核对输入，按种子和冷暖题号独立抽取组顺序，生成独立副本。verify 重算计划、信封、目录成员和内容。M05 额外排除非指定文件。T01 已知，全套禁止作留出集。
- plan.json 和 envelopes.json 仅供可信调度器在根外读取。仅取对应下标的 question 作为任务，cwd 和唯一 roots 交给宿主。不得传整个文件、父目录、环境、会话历史或评测源码。脚本不启动模型、不提供 OS 沙箱或授权，后续独立获批的执行器必须单独强制隔离并记录实际访问。判题始终在副本外运行。
- exercise 只跑本地扫描和故障注入，零请求，费用未知。check 重新评分并逐字段核对 ledger.json。office 用 ExcelJS 写合成文件，SheetJS 独立回读，按物理坐标、整数分核对。歧义表头的 B 列统计仅作复核，须先确认列，缺缓存不能推算合计。跨表按物理记录累加，另计唯一 ID。解析异常不回退。
- 输出目录是本地准备区。只有脱敏账本和摘要可作证据，原始数据、信封与逐项答案都不得上传。

## 外部记录接口

另建一次 prepare。配置采用 judge.mjs 的 configuration，实测另填 observed 和真实指纹。build、provider、model、prices 分别绑定构建、供应商、模型版本、价格时点。settings 绑定角色、推理强度、读取器、权限、预算、预热策略和计量约定。每次只收同币种同配置数据。

```sh
node "$cli" score "$O/run" "$E" "$O/config.json" "$HOST" "$REPLIES"
node "$cli" check "$O/run" "$E" "$O/config.json" "$HOST" "$REPLIES"
```

HOST 是独立可信宿主按计划顺序提供的 JSON 数组，字段见 judge.mjs 的 hostRecord 和 synthetic.mjs 的 record。task 原样绑定计划项，evidence 是私有审计引用摘要。reads 记录所有实际内容访问的规范相对路径，含重试与委派。pages 为按来源有序的最终覆盖证明，零基字节半开区间，digest 绑定原文件，eof 仅在末页。complete 表示无未解决缺口。实际缓存条件未知填 unknown。原始宿主证据真实性由采集端负责。

REPLIES 是独立的规范化响应数组，每项含 session、complete、result。失败可无响应。结果按私档结构严格比较，locations 按相对路径和一基行列排序。未要求用户回报的位置或数量由可信整理端据实际引用补齐，禁止从真值补齐。无自然语言自动裁判。不得把响应中的访问或完成声明当宿主证据。

每项 attempts 先列 primary，后列全部增量重试、计费工具、委派和补做，失败也记录，禁止重复计费。输入拆为互斥的 uncached、cacheRead、cacheWrite。micros 为百万分之一币种单位，缺账填 null 和 unknown。只有全组同来源且有合格交付时计算该来源单价，混合时仅分列小计。无节省推断或上线决策。
