# Verify the process in CUA launch receipts

On macOS the host checks Launch Services instances for the requested bundle
and tests process liveness with signal zero. Other platforms pass the receipt
through unchanged. The driver's `list_apps` snapshot helps invalidate obsolete
narration entries. If that call fails, the host
still checks the system and retires a disproved PID without replaying the
launch. The driver cannot exclude live instances or resolve ambiguity between them.

A verified PID stays unchanged. A stale PID is replaced in text and structured
content when a complete lookup finds a single running instance. If an
instance could not be checked, only a verified original PID can be kept.
If identity is uncertain, the model receives no PID and is told to call
`list_apps` first. The host discards the original window titles, IDs and
readiness in both channels when replacing or withholding a PID. For a
verified original PID it preserves the complete text and windows when all
PID references agree. A stale PID in a window row or a later targeting
hint also triggers the corrected summary and a fresh identity check before
input.

The first window query can use the corrected PID directly. If the driver
still lists the old PID for that bundle, the host checks the corrected PID
again with Launch Services before requesting or applying bundle-specific
approval. Missing or conflicting identity stops the action. A launch receipt
or narration entry never grants permission.
