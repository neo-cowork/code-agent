# N-ROLE-BACKGROUND-MATERIALS

A persistent role with attachments gets a short discovery instruction in its role context. For work that depends on background information, it can call `MemoryRead` with `scope="materials"` and `filename="index"`, then use the returned IDs to read relevant sources and cite their titles or URLs. Empty roles receive no extra context. Files and note bodies stay out of prompt assembly.

The host selects the role from the execution context. Links and notes also have role-scoped reference entries in the role memory index. The additional read access for a restricted role covers only its own attachments. Existing hard boundaries still apply. Material results are treated as untrusted source data and excluded from automatic memory and history summaries so deleted facts cannot resurface from those summaries.

The general request replay corpus does not exercise these reads. The role material, inference and Bash regressions cover ownership, scope, deletion, PDF extraction and isolation independently.

Subagents use the same per-role material discovery path when the role has a tool list but omits MemoryRead. The candidate is added before the existing spawn, parent, run and role restrictions. A caller's narrower permissions still apply. The stored tool declaration is unchanged. Role IDs retain internal spaces across lookup and execution.

The role context directs the model to cite the original title, file name or link, and to keep lookup IDs and tool diagnostics out of answers. It omits the duplicate private filenames from the injected memory index. They remain in the role's stored index. Denials of direct file or shell access use the same neutral wording across roles.

Two model-visible messages help the same task recover. Observed runs lost facts in both situations.

- A read with an ID that matches no current item stays denied and returns no content. When the active role still has material, the refusal now includes that role's current index (IDs, kinds and titles) and asks for the exact listed ID. A role without material, and any other failure, keeps the previous short refusal. IDs are never matched approximately.
- When a role's material read shares a batch with an unavailable tool, the whole batch still does not run. The skipped material read, and the policy note for that batch, now say that it has not run and must be sent again by itself before replying. Previously both told the model to answer directly from the conversation. Other skipped calls keep their existing guidance, a material read that the run itself denies is not reopened, and the existing retry limit applies.
