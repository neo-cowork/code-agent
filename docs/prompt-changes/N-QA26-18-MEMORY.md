# N-QA26-18-MEMORY

Foreground turns that call MemoryRead or MemoryWrite with project scope now append a neutral, localized activity entry to shared role history. A later role context can see that activity without receiving the project's prompt, generated summary, artifact title or reference. Previously even a failed write-back judgment copied private instructions into subsequent sessions through the prompt fallback.

The current turn still receives its own scoped index and tool results. Other turns retain their ordinary history. This change leaves prior history on disk, scoped storage, the judge prompt, permissions and retention unchanged. Replay both judge outcomes in tests/integration/projectMemoryRevocation.test.ts, including a same-name workspace and warm and cold reads after archival.
