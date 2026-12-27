# 文档改动为什么跑了全套 CI？

先在 GitHub Actions 找到对应主线合并组的 **Swarm CI**，查看 `queue-scope`。分流依据是整组相对主线的 Git 差异。同组其他 PR 带入代码时，自己的文档 PR 也会跑全套。

## 哪些改动走文档检查

以下路径都只允许新增或修改模式为 `100644` 的普通文件。

| 范围 | 示例 |
| --- | --- |
| 固定入口 | `README.md`、`docs/ARCHITECTURE.md` |
| 架构和指南目录下第一层的小写 Markdown 文件，文件名只含小写 ASCII 字母、数字、下划线和连字符 | `docs/architecture/merge-queue.md`、`docs/guides/calendar.md` |

新增一页架构文档并更新架构索引可以一起走文档检查。删除、改名、可执行文件、软链、嵌套目录、混合代码，以及名为 AGENTS、CLAUDE、REVIEW、SKILL 的 Markdown 指令文件（忽略大小写）都走全套。空差异也走全套。

## 怎样核对结果

1. 用事件中的两个提交执行 `git diff --raw --no-renames <base_sha> <head_sha>`。检查每一行的路径、文件模式和状态。改名会显示为删除加新增。
2. 在 `queue-scope` 中找文档专项步骤。它会检查空白、仓库结构、NOTICE 锚点、注意力预算，并运行版本一致性、面向模型的文档和 Intel x64 支持契约测试。失败时按首个错误修复。
3. 查看合并组的 `ai-review` 汇总任务。文档分支要求范围检查通过且五组重检查全部跳过。其他分支要求 smoke、unit、full、Darwin 和 Linux sandbox 全部通过。只有跳过记录不能证明可合入。PR 的独立审查状态与合并组汇总任务分别核对。

规则见 [Swarm CI 工作流](../../.github/workflows/swarm-ci.yml)，反例见 [合并组分流测试](../../tests/scripts/swarmCiTestSelection.test.ts)。
