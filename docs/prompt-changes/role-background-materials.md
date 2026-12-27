# Role background materials

A role with attachments gets a short instruction to look up its own index using
`MemoryRead` with `scope="materials"` and `filename="index"`. It reads relevant
items by ID on demand and cites user-facing titles, file names and source URLs.
Attachment bodies and private record names stay out of the initial context.
Roles without attachments keep their existing prompt and tool selection.

The active role determines ownership. An added read capability for a restricted
role covers only that role's materials and respects run and parent restrictions.
Both ordinary and first-week scheduled checks suppress automatic reuse of facts
read from materials. First-week provenance stays in storage and out of the
displayed and injected history.

See [the implementation note](N-ROLE-BACKGROUND-MATERIALS.md) for scope and
[the host regressions](../../tests/unit/services/roleAssets/roleMaterials.test.ts)
for selective reading, deletion, isolation and history checks.
