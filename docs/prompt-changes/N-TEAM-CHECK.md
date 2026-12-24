# N-TEAM-CHECK

Only a Team recipe with an explicit checkSource on a reviewer uses these prompts.
Each reviewer receives one upstream Markdown submission as untrusted data. The
host requests a JSON decision echoing the scoped identities, source, artifact
reference and SHA-256 digest, with a quotation for acceptance or a reason for
return. No reviewer tools are exposed. One return adds the previous submission
and reason to that author's prompt. The lead sees the approved sections in
recipe review order and confirms the digest of their exact concatenation.
Neither the reviewer JSON nor the lead control response is conversation copy.
Ordinary conversations and unmarked recipes keep their existing prompts.
