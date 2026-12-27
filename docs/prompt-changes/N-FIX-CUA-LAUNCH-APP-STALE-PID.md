# Verify the process in CUA launch receipts

After a bundle launch the host checks a fresh driver list_apps snapshot against
macOS Launch Services records for the requested bundle and checks process
liveness with signal zero. Missing bundle identity also withholds the PID.
A verified PID stays unchanged. A stale PID is replaced in text and structured
content when a single running instance matches. If identity is uncertain,
the model receives no PID and is told to call list_apps first. Window readiness
remains separate from process identity. Subsequent actions still require
their own live identity and permission checks.
