# Chat actions and voice failures follow the interface language

Spreadsheet and document actions in a conversation post a prompt as the
user's message. In an English interface that prompt is now English. The
spreadsheet prompt keeps the sentence that marks the content inside
`<user-data>` as data rather than instructions, and the table content is
escaped the same way as before. A Chinese interface sends the same bytes
as before.

The model therefore receives these action prompts in the language of the
interface. The system prompts, tool schemas and Jev questions are not
changed by this branch, so the content version is the one from main.

A voice input failure reaches the composer with a stable reason code and
placeholders, and the composer shows the message in the interface
language. The host message text and codes stay as they were, so the
`localSpeechToText` tool returns the same output to the model.

The spreadsheet and document action tests compare the posted message in
both languages. The voice table test in
`tests/renderer/hooks/useVoiceInput.test.tsx` covers every host failure.
