# N-UX-PREVIEW-SELECTION-BAR-CLARITY

No model-visible change. The live preview selection bar displays the relative source location and a shorter English feedback hint. Neither label enters the prompt. ChatView still sends the user's feedback with the original resolved location, component, tag, text and rectangle in `context.livePreviewSelection`. The Chromium regression captures that envelope at the agent hook boundary.
