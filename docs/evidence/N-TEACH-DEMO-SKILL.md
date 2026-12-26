# N-TEACH-DEMO-SKILL 设计核对

## 验收①

> ① 依据种类点名：Grok docs skills-routines-and-automations「Teach a workflow by demonstration」（录可见交互≤10 分钟、不录麦克风、产出技能草稿、先在安全样例上试再排程）；Codex App Record a skill（私档 codex-record-replay-借鉴清单.md，06-19 判暂缓）；OWB v0.15.2 浏览器录制生成技能草稿；② 先画图：录制 → 合成技能（数据从哪来、每步核什么、什么算成功）→ 试跑 → 挂 routine；③ 对 Neo 现有积木逐一核：界面执行/人工接管、浏览器动作、技能系统、需求池 T-048、已取消的 N-BROWSER-WORKFLOW；④ 产出方案 + 一页 ADR，交爸拍板后再拆施工刀；⑤ 安全边界：录制期间凭据走安全交接、产出技能默认要审批外发；⑥ 预期收益：非程序员不用写提示词，做一遍就能把日常 GUI 活交给常驻角色。出处：私档 docs/competitive/2026-10-26-Duet-GrokBot-借鉴清单.md 第二批（场景与打磨，爸 10-26 拍板全立）

设计文件为 docs/design/2026-12-18-teach-demo-skill.md，以下行号均指该文件。私档根为 ~/work/code-agent-private-archive/。

1. 第 70–74 行。私档 docs/competitive/ 下读了 2026-10-26-Duet-GrokBot-借鉴清单.md:97–111、同日 Duet-GrokBot-源材料/grok-docs-routines-skills.md:50–69 和 codex-record-replay-借鉴清单.md:6,12,63,92。对高频报表建议试点，保留通用场景暂缓。[OWB 发布页](https://github.com/CatCatUncle/AijentraWork/releases/tag/v0.15.2) 的 10-16 条目确认浏览器录制生成技能草稿。
2. 第 1–17、36–41、50–54 行。首行结论后即图，逐项说明来源、动作前后检查、交付真值、换样例和定时绑定。
3. 第 56–68 行。用 git grep -n 在 origin/main c33953739f268bc31f259b12a57116bdb3ae6f74 核对表中路径和行号。只读 grep 核对 ~/.ship/fleet.jsonl:7082,7859 的冻结、取消原因及 ~/.ship/todo.jsonl:134 的迁入与待评估状态。私档 docs/requirements-pool.md:340 另有 RQ-283 冻结快照，取消原因以迁移记录为准。
4. 第 76–97 行。无编号 ADR 为草稿·待拍板，六项仅列顺序、范围与过关样例，未立单。
5. 第 38、43–54 行。采集前截断敏感输入，本人接管后明确恢复。试跑禁真实发送，正式外发逐次审批，改附件重问，结果不明不重发。
6. 第 19–34、86 行。用点选替代写提示词，以换周交表、第二次成功交付和接管次数衡量预期收益。未声称已上线或已取得收益。

> Last item: `git diff --stat origin/main` shows only the Deliverable files and the evidence file (paste it).

```text
 docs/design/2026-12-18-teach-demo-skill.md | 97 ++++++++++++++++++++++++++++++
 docs/evidence/N-TEACH-DEMO-SKILL.md        | 48 +++++++++++++++
 2 files changed, 145 insertions(+)
```

反向变异不适用，纯设计文档，无可执行改动。证据档位为 static-contract，只核文档、源码和记录。

## Siblings

用 git grep -nE 'recording|录制|示范' origin/main -- src/host/services/surfaceExecution src/host/services/skills 并核对动作、排程和外发路径。设计第 56–68 行覆盖对话组合录制、技能草稿、浏览器和桌面动作、接管、定时执行与邮件脱敏。会议转写（builtinSkillsData.ts:1288）不采集人工界面步骤，排除。均未改代码。

## Screenshot self-check

不涉及中英文界面或任何运行状态变化，未截屏，未跑产品或单测。

## 任务书缺什么、我假设了什么

- 未指定首期范围，建议单页报表先行，单窗口桌面随后接入。
- 两处证据路径并列，仓内提交指定副本，队列路径追加同文。提交和推送按末尾施工环境执行，仅本地提交。
- 台账把六段合成一项，按验收①分节，另贴变更统计。

## 待拍板

是否采纳第 76–86 行的试点范围与安全约束。仅提交设计供决策。

## Acceptance self-check

- [x] 验收① ① 依据种类点名: docs/design/2026-12-18-teach-demo-skill.md:1-97，六段证据及变更统计见上。

DONE
