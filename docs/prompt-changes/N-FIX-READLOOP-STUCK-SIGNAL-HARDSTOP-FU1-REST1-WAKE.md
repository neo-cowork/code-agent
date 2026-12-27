# N-FIX-READLOOP-STUCK-SIGNAL-HARDSTOP-FU1-REST1-WAKE

Self-wake requests now contain the original conversation's normalized, persisted inference history and use the tool scope saved when the wake was parked. Foreground-only automatic MCP exemptions are not persisted as wake restrictions. If a selected MCP connector cannot be reached, the wake gives the model the missing IDs so it can explain why the task cannot be completed instead of switching connectors. Only the current account's non-deleted session can be restored. An explicit persisted session model choice is restored before sending history to the model; sessions without one still follow the global default. The resume prompt, tool schemas and unattended approval policy are unchanged.

`tests/unit/services/wakeResumeContextAndScope.test.ts` captures the model request through the production wake path and covers history, tool selection and missing connectors.
