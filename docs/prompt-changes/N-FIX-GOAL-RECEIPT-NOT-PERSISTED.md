# Keep goal cards out of what the model reads

The /goal start card and the completion or abort receipt are now stored rows (`role: 'system'`, empty body, payload in `metadata.goalNotice`), so they survive session switches and restarts. They are display-only: inference history, the summary input of a manual compaction and the live orchestrator all skip rows that carry `goalNotice`.

No prompt text, tool schema or model-visible request bytes change. Existing request replay corpora are unaffected.
