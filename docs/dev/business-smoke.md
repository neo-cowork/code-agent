# 正式版业务冒烟

开发验收用同提交的隔离环境和真实客户端，覆盖正常、拒绝、空状态和重试。不得让 Dev 连生产。每个需要生产复核的功能保留独立的 Fleet 发布验收项。发布人按版本核对功能清单、合入提交及未完成项。没有生产回执时，开发通过与发布待验可同时成立。

## 正式发布后

Build and Release 成功且为正式版本时，Stable business smoke 读取正式更新接口，核对双架构清单和实际下载的 whisper-cli 字节、架构、开发者签名、团队一致性、运行时加固和时间戳。只解出目标文件供系统检查，不执行。下载 business-smoke-发布运行号 回执，核对 source.txt 的版本、提交、原发布运行号及 assets.json 中的检查范围。缺回执、检查失败或版本不符时由发布负责人复核同一版，保留失败结果。不得据此自动发布、回滚或关账。

桌面检查由已获授权的验收者在 Mac 完成。下面的 VERSION 代表不含 v 的本次正式版本号。

- whisper-cli 在无 Homebrew whisper-cpp 的受支持 Mac 上从设置下载，确认本机转写可用，实际转写中文录音并核对托管路径、日志和成品。归档至原 Whisper 资产验收单。资源下载检查不能证明转写成功。
- jev-usage 先核本次正式包和版本、已核验的专用授权身份及独立只读报表的同步时点。在中文设置的管理员组打开用户页并刷新。只允许读指定日汇总，禁止借用个人管理员或给客户端报表凭据。若没有合规入口，保留待验。受管终端提前配置好 libpq 服务 neo_usage_reader，权限见 scripts/acceptance/usage-reader.sql。用 Orca 读取当前窗口的辅助功能树，逐日核对 UTC 近 14 天与今日汇总，将脱敏卡片截图和结果归档至 N-RELEASE-JEV-USAGE。不能用空表证明有数时的生产显示。
- 其他受限项目随发布清单逐项记录。例如首轮同步性能需要同一版本五次计时，未经批准不得额外付费。云端 webhook 在中继独立部署后核验，不能由桌面发版代替。

```sh
node scripts/acceptance/release-business-smoke.mjs "$VERSION" assets
node scripts/acceptance/release-business-smoke.mjs "$VERSION" usage
```

退出码 0 只证明该次所选范围，1 表示失败，2 表示条件未就绪。使用已有授权，不在日志或回执里保留原始用户列表、连接信息或令牌。所有待验项需原单逐项确认，不能只凭 CI 绿灯签收。
