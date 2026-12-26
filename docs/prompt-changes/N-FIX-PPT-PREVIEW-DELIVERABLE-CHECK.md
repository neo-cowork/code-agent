# Keep PPT preview wake instructions scoped to the previews

In the packaged preview wake, the three style images replace any later filename checklist. The assistant should show those images and ask for a style, without adding download links or reporting the future PPTX as missing. Ordinary delegation wakes are unchanged.

The compose link the assistant is told to end with now follows the UI language: `[用 <theme> 合成整套 PPT](!send)` in Chinese, `[Build the full slide deck in the <theme> style](!send)` in English. The reply cleanup accepts either wording for the chosen theme and always shows the one for the UI language.

When a wake turn calls a tool it cannot use, the refusal now asks for the user's own language. It used to read the language from the Chinese wake prompt, so English users could get a Chinese reply.

When the reply of the turn that dispatched the preview names the later deck or a sample file that is not there yet, the host adds one sentence to that reply: only the samples were started, and the deck is built after a style is picked. The assistant sees the sentence as part of its earlier reply. No instruction changed. Earlier versions of this branch judged the wording of the reply instead ("done" or "later"); that rule is gone.
