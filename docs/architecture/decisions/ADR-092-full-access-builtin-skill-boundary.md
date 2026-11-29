# ADR-092：完全访问档下，内置技能的 allowed-tools 边界不再弹审批

- 状态：**已接受（方案 B，决策点 2026-11-08）**
- 单号：N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1-FU2（来自 N-FIX-FULL-ACCESS-STILL-PROMPTS-PROBE-FU1 的核查遗留）

## 背景与方案

GAP-001 把技能的 `allowed-tools` 做成限权边界：边界外的调用一律弹审批，而且在完全访问档自动放行之前就返回。用户选了「完全访问」，只要内置技能的清单漏列一个工具（FU1 取证里是 `spawn_agent`、`Write`），用户还是会被审批卡打断。方案 A：完全访问档一律放开边界（不采纳，第三方技能的「只读」承诺会失效）；**方案 B：只放开内置技能（采纳）**；方案 C：维持现状（不采纳，等于继续让用户为我们自己的漏列买单）。

## 决策

`SkillToolBoundary` 加可选字段 `source`，由 `skill.ts` 和 `skillInvocationResolver.ts` 两处构造边界时从 `skill.source` 填入。会话档是 `bypassPermissions` 且 `source === 'builtin'` 时，`resolveToolPermissionClassification` 不再返回边界 ask，交给正常分类处理：deny 规则、policy `always_confirm`，以及完全访问档本来就保留的确认（工作区外写入、peer 来源等）都照常生效。user / project / plugin / cloud / library 来源，以及缺少 `source` 的边界，照旧弹审批；其他档位不变。受保护的配置路径在完全访问档下本来就放行（见 `tests/security/protectedWritePaths.test.ts`），本决策不改动这一点。

## 依据

1. Claude Code 技能文档（https://code.claude.com/docs/en/skills）："It does not restrict which tools are available: every tool remains callable, and your permission settings still govern tools that are not listed."——技能声明不会收紧用户选定的档位。
2. 私有资料 `docs/competitive/2026-10-26-Palantir-AI-FDE-源材料/11-asbuilt-审批审计技能.md` 第 110、216 行：用户/项目技能的 allowed-tools 只构成边界，这是「设计选择，防本地技能提权」。内置技能随安装包发布，不属于这种情况。
3. 父单 dogfood FB-861：用户选了完全访问，内置技能漏列的工具仍然弹卡。

回归护栏：`tests/security/skillToolBoundaryFullAccess.test.ts`。回滚方式：去掉分类层的这一处判断即可，`source` 字段可以保留。
