# N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-TEAM

Removed the Chinese display-name examples (`溯真-权威资料 / 溯真-行业研究`) from `src/host/tools/modules/multiagent/spawnAgent.schema.ts`. The tool description and the single and parallel input descriptions now share one instruction: write the entire display name in the language of the user's request without mixing languages or borrowing the source document's language.

Why: The English UI displayed model-generated Chinese names even for an English request with an English-only file. Removing Chinese examples and initially adding language guidance only to the input fields still produced mixed names (`Explore-费用汇总`, `Coder-行动项核对`) in a dogfood run. The revised guidance explains that users see these names, and explicitly covers English and Chinese requests without changing any names after the tool call.

No tool parameter names, types, defaults, permissions, or execution behavior changed. Covered by `tests/unit/tools/multiagentProtocolSchema.test.ts`.
