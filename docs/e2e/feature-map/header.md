# 核心用户路径地图（E2E Feature Map）

> 用途：改了主路径的 PR / 工人，拿这一页对照「哪些路径绝不能坏、怎么走、该看到什么」。
> 只列**必须能用**的路径，不是现有自动化的清单。选择依据：近期 main 上审批 / 日历 / 后台任务 / 浏览器类修复最密集。
> 静态守护：`tests/unit/docs/featureMap.static.test.ts` 保证文中引用的 `data-testid` 真实存在、卡片字段齐全、流程数 15-20。
> 证据档位词汇见 [`docs/testing-evidence-classes.md`](../testing-evidence-classes.md)。
> 范围：本页只是地图；夜间跑批命令和结果文件由上级单负责，不在这里。

约定：`surface: web` = Web 构建（`tests/e2e/playwright.e2e.config.ts` + `/api/dev/emit-agent-events`）即可真跑；`surface: shell` = 依赖 Tauri 壳 / 原生能力，Web 构建跑不了真的，只能靠封闭协议测试或真机批。
可观测量里的表在本地库 `code-agent.db`（隔离真跑时在 `<out>/neo/home/.code-agent/`，`neo-realrun.mjs dump` 导出为 `db-N.json`）。
