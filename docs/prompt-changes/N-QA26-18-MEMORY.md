# N-QA26-18-MEMORY

The standalone evaluator submits the four specified Chinese inputs for saving, reading, correcting and archiving weekly.md. It pins 数据分析师 and records the foreground role text and tool results at the model boundary. The isolated test supplies deterministic foreground and write-back model responses. SUM18 and CACHE18 appear only in offline compression and verdict controls.

Foreground turns that call MemoryRead or MemoryWrite with project scope now append a neutral, localized activity entry to shared role history. A later role context can see that activity without receiving the project's prompt, generated summary, artifact title or reference. Previously even a failed write-back judgment copied private instructions into subsequent sessions through the prompt fallback.

The current turn still receives its own scoped index and tool results. Other turns retain their ordinary history. This change leaves prior history on disk, scoped storage, the judge prompt, permissions and retention unchanged. Replay both judge outcomes in tests/integration/projectMemoryRevocation.test.ts, including a same-name workspace and warm and cold reads after archival.

A live replay then showed the write-back judge saving a recalled rule as a second project note. Correcting or deleting weekly.md never reached that note, so the withdrawn rule came back through the project index. Runs that read or write project memory now skip the judge. The same condition covers foreground turns, persistent roles running as members and scheduled role wakes. Explicit MemoryWrite calls and learning from other runs are unchanged. No prompt text changed.

The queue owns receipt generation.
