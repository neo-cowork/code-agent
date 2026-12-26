# Relay chat model selection

Discovery now removes media-only IDs, including Google latest aliases, from live and cached chat lists. Vendor relays recognize matching latest aliases and retain Claude models routed through gateways. This affects which model users can select. The host preserves the selected ID, including routing suffixes, and sends the same prompt and tool definitions as before. No prompt content changed.

Rework r2 adds catalog replay checks for the existing selection behavior. No runtime prompt, model ID, routing or tool changes are introduced in this round.
