# Previous versions for role skill memories

MemoryWrite keeps the previous revision when a role overwrites a
`skill_*.md` memory. The active file remains the source for recall.
The role detail page can compare the saved revision with the active
file and restore the saved revision as the active file.

Prompt text, the MemoryWrite schema, and successful tool output are
unchanged. If the previous revision cannot be saved, MemoryWrite reports
a filesystem failure and leaves the active skill intact.

On restore, the next role context now includes the previous description
and its Keywords suffix in the selected skill's MEMORY.md entry. The
overwritten triggers disappear. Other entries retain their positions.
This affects the next context built from the index, without rewriting
an already running session. The comparison hides the recall suffix.

The shared role writer rotates the same snapshot for manual edits,
automatic write-back and approved candidates. A proposal diverted by the
manual edit guard does not change either revision. Restore records a
manual change, so a later conflicting tool or automatic write becomes a
candidate under the existing guard. The restored trigger remains active
until the user accepts a replacement. The tool schema is unchanged.
