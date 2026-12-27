# Verify the process in CUA launch receipts

The host checks all macOS Launch Services instances for the requested bundle
and tests process liveness with signal zero. The driver list_apps snapshot
helps invalidate obsolete narration entries. It cannot exclude live instances
or resolve ambiguity between them.

A verified PID stays unchanged. A stale PID is replaced in text and structured
content when a single running instance matches. If identity is uncertain,
the model receives no PID and is told to call list_apps first. Window readiness
remains separate from process identity. Subsequent actions still require
their own live identity and permission checks.
