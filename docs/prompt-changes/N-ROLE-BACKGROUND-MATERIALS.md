# N-ROLE-BACKGROUND-MATERIALS

A persistent role with attachments gets a short discovery instruction in its role context. For work that depends on background information, it can call `MemoryRead` with `scope="materials"` and `filename="index"`, then use the returned IDs to read relevant sources and cite their titles or URLs. Empty roles receive no extra context. Files and note bodies stay out of prompt assembly.

The host selects the role from the execution context. Links and notes also have role-scoped reference entries in the role memory index. The additional read access for a restricted role covers only its own attachments. Existing hard boundaries still apply. Material results are treated as untrusted source data and excluded from automatic memory and history summaries so deleted facts cannot resurface from those summaries.

The general request replay corpus does not exercise these reads. The role material, inference and Bash regressions cover ownership, scope, deletion, PDF extraction and isolation independently.

Subagents use the same per-role material discovery path when the role has a tool list but omits MemoryRead. The candidate is added before the existing spawn, parent, run and role restrictions. A caller's narrower permissions still apply. The stored tool declaration is unchanged. Role IDs retain internal spaces across lookup and execution.

The role context directs the model to cite the original title, file name or link, and to keep lookup IDs and tool diagnostics out of answers. It omits the duplicate private filenames from the injected memory index. They remain in the role's stored index. Denials of direct file or shell access use the same neutral wording across roles.

Two model-visible messages help the same task recover. Observed runs lost facts in both situations.

- A read with an ID that matches no current item stays denied and returns no content. When the active role still has material, the model also receives that role's current index (IDs, kinds and titles) and a request for the exact listed ID. That text is model guidance. The stored error stays the short refusal, because audit files, logs and traces copy errors. A role without material, and any other failure, keeps the previous short refusal. IDs are never matched approximately.
- When a role's material read shares a batch with an unavailable tool, the whole batch still does not run. The skipped material read, and the policy note for that batch, now say that it has not run and must be sent again by itself before replying. Previously both told the model to answer directly from the conversation. Other skipped calls keep their existing guidance, a material read that the run itself denies is not reopened, and the existing retry limit applies.

Material text stays in the role's own conversation. Shared records and shared collectors no longer copy it.

- For a role, `History` and `EpisodicRecall` skip every other conversation in which a role read its materials. `SessionManager` `get` and `read` refuse such a conversation, and leave a wake report that is based on materials out of the conversation it was delivered to. The current conversation, chats without a role and the user's own search keep the full history. Shared memory and skill consolidation never use these conversations as evidence.
- A shortened `MemoryRead` result is no longer saved as an archive file. Its notice tells the model to call `MemoryRead` again with the same arguments, which also respects a deletion made in the meantime.
- Background commands, terminal sessions and right-rail terminals that an expert used are listed and readable only in the chat that used them, and there not for another expert. `Process`, `task_output`, `kill_shell` and the `terminal_*` tools answer every other caller as if the ID did not exist, so the wording is the existing one and nothing hints at hidden work. Start receipts keep their text. The `<output-file>` of an expert's command now lies in a private folder, where only that expert can open it, in that chat, with `Read`. An expert whose tool list has no `Process` reads its output this way. `Read` answers everyone else with the existing neutral refusal. Receipts and lists of ordinary work are unchanged.
- The notes a wake keeps beside its role (`first-wake.json`, `wake-proposals.json`, `wake-ledger.jsonl`) can repeat a material and outlive it. File tools and commands answer them with the existing neutral refusal. The app still shows the user the cards and the decision log.
- A recursive command that starts above the data directory, such as `find ~`, runs again after a role gets its first material. The sandbox leaves the experts' folders out of that walk. Where no sandbox runs, the refusal stays. Walking the data directory itself is still refused.
