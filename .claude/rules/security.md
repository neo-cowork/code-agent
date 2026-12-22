---
description: 安全规范 — 密钥管理与硬编码检查
globs: "src/**/*.ts,.env*,**/*.json"
---

# 安全规范

- 禁止硬编码密钥或写入报告、日志和截图。凭据来源按目标构建、槽位和运行时配置核对，不能假定 .env 会自动打包。见 docs/dev/local-dev-reference.md。
- Codex 沙箱与交叉验证默认关闭，仅通过 CODEX_SANDBOX_ENABLED 和 CROSS_VERIFY_ENABLED 显式启用，保持现有隔离与授权边界。
- 代理遵循机器和席位配置。本机常用 7897，mini 常用 7890。国内模型遵循直连策略，国际 API 检查子进程实际继承的环境。不得覆盖已有分流或擅改系统代理。
- 常量、时间戳自检见 typescript.md。
