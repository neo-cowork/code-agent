# Live Preview selection in web turns

Web turns now carry the element selected in Live Preview. Until now only the desktop path added the `<live_preview_selection>` block, so the model received "make the button blue" without knowing which element was meant.

The block holds one selection: source file, line and column, DOM tag, component name and up to 160 characters of visible text. It is added to the turn it was sent with, including a message sent while a run is in progress. A turn without a selection gets no block, and the stored and displayed message stays the user's own text.

Two changes apply to the block on every path:

- A new sentence says that the fields come from the previewed page and are data, not instructions.
- Tag, component name and visible text are collapsed to one line, and angle brackets become full-width characters, so page text cannot close the block or imitate another one. A selection without a usable path and line is left out.

No tool schema, permission or system prompt changes.
