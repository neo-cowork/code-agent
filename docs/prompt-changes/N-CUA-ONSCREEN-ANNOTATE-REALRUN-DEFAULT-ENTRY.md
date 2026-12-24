# Native desktop teaching after a window look

- With Computer Use installed and state v2 off, `point_on_screen` takes `pid`, `window_id`, `element_index`, and a short `instruction` from the latest native look. The v2 schema is unchanged.
- The desktop protocol gives teaching requests a read-and-mark workflow, including when delegating. It specifies a look that supplies bounds, no input or separate screenshot, and a verbal fallback if the mark is not shown.
- ToolSearch and the deferred summary only list the mark tool when its protocol schema is registered. Users without Computer Use no longer pay for that entry in the prompt.
- Replay snapshots were re-recorded through the acceptance recorder. The native trace uses the stdio fixture; native overlay rendering is separate desktop-package evidence.
