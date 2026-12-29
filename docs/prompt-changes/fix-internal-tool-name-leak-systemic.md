# Plain tool names on approval surfaces: no model-visible text changed

N-FIX-INTERNAL-TOOL-NAME-LEAK-SYSTEMIC changes how tool names read on
surfaces that people see: live and parked approval cards, the approval
receipt of a scheduled run, the preapproval review, background task rows,
received tasks and system banners. All of them take the name from one
shared vocabulary (`toolUserLabel` / `resolveToolUserLabel` in
`src/shared/utils/toolUserLabel.ts`). The model keeps sending the original
tool name; only the display is translated.

Model-visible text is unchanged. No file under `src/host/prompts/`,
`src/host/tools/modules/` or `src/host/plugins/builtin/` differs from
`origin/main`, `src/host/agent/runtime/messageProcessorUnavailableTools.ts`
is untouched, and `src/shared/constants/agent.ts` keeps main's content
version.

The brief asked to check one host text: the `<tool-admission-repair>` block
that lists unloaded tools to the model. Three runs per language with desktop
control not loaded did not produce a reply that named `cua-driver`,
`get_window_state` or `mcp__`. By the rule written for that item, the text
stays as it is.

The one host string that did change is the generic approval preview in
`src/host/agent/confirmationGate.ts`. It used to read `执行工具 <tool name>`;
it now carries the shared user label. It is rendered on the approval card,
and the host does not read it back into any model request.
