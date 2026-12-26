# Previous versions for role skill memories

MemoryWrite keeps the previous revision when a role overwrites a
`skill_*.md` memory. The active file remains the source for recall.
The role detail page can compare the saved revision with the active
file and restore the saved revision as the active file.

Prompt text, the MemoryWrite schema, and successful tool output are
unchanged. If the previous revision cannot be saved, MemoryWrite reports
a filesystem failure and leaves the active skill intact.
