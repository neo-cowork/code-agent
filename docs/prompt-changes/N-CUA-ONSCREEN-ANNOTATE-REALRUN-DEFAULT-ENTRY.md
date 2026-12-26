# Native desktop teaching after a window look

- With Computer Use installed and state v2 off, `point_on_screen` takes `pid`, `window_id`, `element_index`, and a short `instruction` from the latest native look. The v2 schema is unchanged.
- The desktop protocol gives teaching requests a read-and-mark workflow, including when delegating. It specifies a look that supplies bounds, no input or separate screenshot, and a verbal fallback if the mark is not shown.
- ToolSearch and the deferred summary only list the mark tool when its protocol schema is registered. Users without Computer Use no longer pay for that entry in the prompt.
- Replay snapshots were re-recorded through the acceptance recorder. The native trace uses the stdio fixture; native overlay rendering is separate desktop-package evidence.
- A delegated English request produced a Chinese caption during the web run. The native instruction field and both sides of the handoff now specify the language of the original request. The foreground passes the language to the worker so the displayed caption stays readable even when tool output is in another language. The state-v2 schema is unchanged.
- Two delegated looks explicitly disabled the image and lost window bounds. The teaching workflow and native tool description now specify `include_screenshot: true` in the same window observation, only with Screen Recording granted. No separate capture is requested. Missing bounds still prevent a mark.
