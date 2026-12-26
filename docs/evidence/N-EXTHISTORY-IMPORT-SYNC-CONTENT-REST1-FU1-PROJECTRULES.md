## 验收①

> 方案档明确归属规则、与现有逐条确认卡片的合并方式，并给出可实现的子单清单

[方案](../design/2026-12-18-cursor-project-rules-sync.md) 第 17–47 行说明项目选择、同仓隔离、嵌套边界、无归属及文件头条件。第 49–71 行走通一份文件一张卡、改版重审、用户移除。第 73–87 行给出决策草案和主分支依据。第 89–98 行逐单列出依赖与验收，共六单，未建单。

核对基线为 origin/main 的 c33953739f268bc31f259b12a57116bdb3ae6f74。先用 git grep -inE 'exthistory|externalHistory|importSync' origin/main -- src 定位导入路径，再追确认和项目范围。git grep -inE '\.cursor/rules|\.mdc\b' origin/main -- src docs 无命中。逐项对照同仓双项目、父子目录、目录外、条件变更和移除后重扫，方案均给出处理结果。

反向变异不适用。本单只交付设计，未修改运行逻辑。证据档位为 static-contract，未运行产品、单测或截图。

## Siblings

用 git grep -nE 'splitRules|ConfirmDirective|confirmInstructionsSyncItem|projectMemoryMatches|discoverAgentFilesCached|refreshInstructionMirror' origin/main -- src 复核同类路径。

- ExternalImportSettings.tsx:267-289,371 和 ExternalInstructionsSyncSection.tsx:73-85 分别有手动和同步入口。方案第四、六单共用项目列表，原有个人开关不变。
- memory/importers 下 claudeCode.ts:54、codexLocalCustom.ts:38、geminiCli.ts:53、grokBuild.ts:66、qwenCode.ts:46 拆个人说明，geminiCli.ts:32 保留项目对照。均不改，第三单另设项目操作，避免改变既有确认语义。
- memoryEntryScoring.ts:36-46、agentsHooks.ts:49 分别负责记忆匹配和工作目录说明发现。第五单另做项目与文件筛选，不让两条旧路自动读入新说明。
- undoImport.ts:189 处理既有指令撤销后的镜像刷新。第四、六单的项目移除按绑定与版本处理，不删个人记忆。

## 任务书缺什么、我假设了什么

- 未列具体私档文件名。只读检索到私档 docs/research/2026-10-14-外部历史导入-行业调研.md:164 和 docs/research/devin-1119/grok-devin-harness-bots-report.md:85，均可读。只借鉴按目录发现，不照搬启动即使用。
- 未定冲突和变更策略。首版取较窄范围，描述不自动触发，变更先暂停，移除后须主动重加。
- 仓内证据和队列证据各保留一份。按施工环境只提交不推送，队列另记交付行。

## 待拍板

独立本地存储与逐次检查的取舍见方案第 73–87 行，状态为草稿，未分配编号。

## 范围核对

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 .../design/2026-12-18-cursor-project-rules-sync.md | 98 ++++++++++++++++++++++
 ...Y-IMPORT-SYNC-CONTENT-REST1-FU1-PROJECTRULES.md | 44 ++++++++++
 2 files changed, 142 insertions(+)
```

## Acceptance self-check

- [x] 验收① 方案档明确归属规则、与现有逐条确认卡片的合并方式，并给出可实现的子单清单: docs/design/2026-12-18-cursor-project-rules-sync.md:17-98

DONE
