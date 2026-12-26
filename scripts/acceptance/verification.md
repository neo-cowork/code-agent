# Dev 验收操作

## 监控收数

在可信的本地终端使用独立、无用户资料的已安装 Dev 槽。确认测试项目、隐私设置与项目写入配置，禁止把读凭据交给应用。界面验收另留真实截图。

首次使用运行 `node_modules/.bin/sentry auth login --scope project:read --scope org:read --scope event:read`。在仓外工具目录运行 `hog auth login --region us --read-only`，选择目标项目，设备授权后运行 `hog auth login --wait`。后续复用登录。要求 PATH 有官方 hog，并且持久凭据可用。设置 SENTRY_ORG、SENTRY_PROJECT_ID 和 POSTHOG_PROJECT_ID，校核 ID 对应应用的写入项目。Supabase 管理面另用 `python3 scripts/acceptance/dev-readback.py --supabase-ref "$REF"` 确认项目可见与健康，它不能证明数据面权限。

1. 用权限 0700 的独立目录作为 ROOT。只在其 .code-agent-dev/.env 配置 SENTRY_DSN、POSTHOG_KEY 和 POSTHOG_HOST。遵守关闭选项。
2. 在启动前运行 `python3 scripts/acceptance/dev-readback.py --marker > "$ROOT/launch.json"`，将其中 run 填为该 .env 唯一的 NEO_DEV_TELEMETRY_RUN。120 秒内用 `bash scripts/run-dev-slot.sh "$SLOT" --open-only --isolated-home="$ROOT"` 启动。凭据、原始 API 响应和原始日志不进入仓库。
3. 找到本次 code-agent 日志文件 LOG。运行 `python3 scripts/acceptance/dev-readback.py --launch "$ROOT/launch.json" --log "$LOG"`。查询可能晚几分钟可见。若未入库，重查同一标记，不重发。按本地 SDK 触发时间核验发送时间，按启动前独立查询的服务端时间核验入库时间，两个时间窗口都须成立。
4. 只保留摘要，供独立验收者复核。无读权限、过期、错槽、隐私残留或只有发送日志均不通过。该检查覆盖 Node 事件路径，不代表 renderer 或其他渠道已验收。

## 线上最小权限

usage-reader.sql 仅是隔离报表库的候选授权，排除自动迁移。用已完成 admin-local 回归的独立测试库运行 `psql -f scripts/acceptance/usage-reader.test.sql`。测试专用事务模拟没有 PUBLIC 访问的实例，并回滚。严禁在共享源库运行测试脚本或直接撤销公共权限。

上线前单独审批报表实例、仅含日汇总的同步、有效期和审计。检查所有继承权限及可执行函数。只给受管连接分配 NOLOGIN 角色，禁用直接用户连接。未接通时保持线上阻塞。仅允许 UTC 最近 14 天的日期、次数和估算金额。无明细、标识、角色管理、写入或原表访问。本地结果无法替代线上回读。

## 多图和账单

同一批只用一个可信执行机和持久目录。操作员把批准的批次号、模型、分为单位的两种金额和张数交给 image-budget.reserve。以已核实的本次单价执行，限同步 n=1 且禁止隐式重试。请求前先占位，失败、超时、重试都占用一次，禁止另换目录或重开批号绕过限制。只把候选图交给负责人，记录原图和成图摘要、单图回归及逐例判定。占用额度不能用作实付凭据。

OpenAI 按任务、请求、币种和账单明细核对同一笔，保留原始金额和 UI 舍入显示。多请求聚合、估算价、模型价表都不能代替单笔实付。历史明细不能拆时，先提出独立项目、独立密钥、一个任务仅一个请求且无重试的验证计划。另获批准后才产生费用。
