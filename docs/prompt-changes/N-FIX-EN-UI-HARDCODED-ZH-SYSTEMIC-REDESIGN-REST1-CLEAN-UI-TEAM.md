# N-FIX-EN-UI-HARDCODED-ZH-SYSTEMIC-REDESIGN-REST1-CLEAN-UI-TEAM

Replaced the Chinese display-name examples (`溯真-权威资料 / 溯真-行业研究`) in `src/host/tools/modules/multiagent/spawnAgent.schema.ts` (`agents` and `agents[].name` descriptions) with language-neutral examples (`Role-ScopeA / Role-ScopeB`), and updated `name`, `agents`, and `agents[].name` descriptions to instruct the model to write helper display names in the language of the user's request.

Why: In the English UI, English requests spawned parallel helpers with Chinese display names (for example `花费核算` / `待办分工`) because the `spawn_agent` schema fed Chinese naming examples directly to the model. Making the examples language-neutral and tying helper display names to the user's request language keeps English runs free of Chinese member names while preserving Chinese names for Chinese requests.

No tool parameter names, types, defaults, permissions, or execution behavior changed. Covered by `tests/unit/tools/multiagentProtocolSchema.test.ts`.
