# Keep PPT preview wake instructions scoped to the previews

In the packaged preview wake, the three style images replace any later filename checklist. The assistant should show those images and ask for a style, without adding download links or reporting the future PPTX as missing. Ordinary delegation wakes are unchanged.

The compose link the assistant is told to end with now follows the UI language: `[用 <theme> 合成整套 PPT](!send)` in Chinese, `[Build the full slide deck in the <theme> style](!send)` in English. The reply cleanup accepts either wording for the chosen theme and always shows the one for the UI language.

When a wake turn calls a tool it cannot use, the refusal now asks for the user's own language. It used to read the language from the Chinese wake prompt, so English users could get a Chinese reply.

When the reply of the turn that dispatched the preview names the later deck or a sample file that is not there yet, the host adds a short note to that reply: the samples were started, and the deck is built after a style is picked. The assistant sees the sentence as part of its earlier reply. No instruction changed. Earlier versions of this branch judged the wording of the reply instead ("done" or "later"); that rule is gone.

When the user named one deck and the delegated preview does not mention that name, the host cannot tell whether it is the deck the samples are for or a separate one. It then adds a second sentence with the file name: the file has not been made yet, and if it is a separate deck the user should say so. Neither sentence is about a file that another background task was started for in the same turn. No instruction changed here either.

The host now writes everything the user reads about how the three styles look. In a real run the assistant described the samples in colours none of them has, although the wake prompt names the right ones, because the summary of the background task named the wrong ones and the assistant repeated that. What the assistant sees differently in a packaged preview wake:

- The summary of the finished preview is the host's text: one line, then each image under its own caption.
- Its style question is kept as a question, but the header, wording, option order and descriptions are the host's. The host takes two things from the assistant: which style it recommends, and whether it offers to go ahead with that one. The question is the only call of its message. In one real run the assistant updated its task list in the same message; that call is refused in a wake, and the refusal took the question card down with it.
- In its earlier messages it sees the host's text in place of its own beside the question, and the host's confirmation with the compose link after the choice.

No instruction changed. The words are in `src/shared/i18n/pptPreviewTurn.ts`, and a test compares them with the colours in the packaged merge script. Other questions, wakes and tasks are untouched.
