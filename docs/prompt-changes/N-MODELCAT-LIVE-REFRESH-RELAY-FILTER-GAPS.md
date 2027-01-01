# Relay chat model selection

Discovery now removes media-only IDs, including Google latest aliases, from live and cached chat lists. Vendor relays recognize matching latest aliases and retain Claude models routed through gateways. This affects which model users can select. The host preserves the selected ID, including routing suffixes, and sends the same prompt and tool definitions as before. No prompt content changed.

Rework r2 keeps vendor-scoped Zhipu, Grok and Anthropic aliases selectable when their model names omit the family keyword. The picker now preserves these discovery results. Runtime prompts and tool definitions are unchanged.

Discovery and capability inference now check the parts of a colon-delimited ID independently. An unfamiliar routing tag such as `:priority` cannot hide the media type of `qwen-image`. Vendor-prefixed models and semantic tags such as `:embedding` and `:tts` remain visible to the filters. A selected chat model keeps its full routing ID, including stacked tags, on both live and cached reads. This changes model availability without changing request assembly, prompt text or tool definitions.

Chat models retain combined capabilities across semantic segments such as `:thinking`, `:vision` and `:128k`. The picker and discovery use the same vendor namespaces for latest aliases, including saved choices and cached listings. Ordinary Claude gateway paths remain eligible. This affects the available model list and feature indicators only.
