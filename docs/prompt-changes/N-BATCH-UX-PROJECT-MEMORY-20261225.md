# Project memory requires a folder

The project memory changes in this branch exclude entries with an explicit project scope and no binding from packed memory, the fallback block and the rebuilt file index. Previously a missing path matched every project. A matching project can use the entry after the user binds it. A different project may still see a bound file’s title in the shared index. Its body is excluded from packed memory.

The renderer follow-up only changes sidebar state and local import error handling. It adds no model instructions, tool schemas or permissions. The evidence includes request excerpts for the unbound, different-folder and matching-folder cases.
