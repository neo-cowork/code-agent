# Relay chat model selection

Discovery now removes media-only IDs, including Google latest aliases, from live and cached chat lists. Vendor relays recognize matching latest aliases and retain Claude models routed through gateways. This affects which model users can select. The host preserves the selected ID, including routing suffixes, and sends the same prompt and tool definitions as before. No prompt content changed.

Rework r2 keeps vendor-scoped Zhipu, Grok and Anthropic aliases selectable when their model names omit the family keyword. The picker now preserves these discovery results. Runtime prompts and tool definitions are unchanged.

Classification ignores only relay variant tags such as `:batch`, `:free` and `:tee`, so an ID is treated the same with or without them. Semantic suffixes such as `:embedding` or `:tts` and `vendor:` prefixes still count, so those non-chat models stay out of the chat lists.
