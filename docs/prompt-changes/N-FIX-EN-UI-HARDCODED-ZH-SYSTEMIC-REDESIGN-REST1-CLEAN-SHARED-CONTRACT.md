# Keep model text unchanged while separating shared UI copy

This change moves shared literals out of UI-facing code paths so the workflow task rail can render in the interface language. Model-facing wake, runtime input, capture, canvas, deduplication and workflow template text stays byte-for-byte the same. The browser step description interpolates its original Chinese fragment without changing the rendered description. No prompt instructions, tool schema, permission decision, or stored identifier changes.
