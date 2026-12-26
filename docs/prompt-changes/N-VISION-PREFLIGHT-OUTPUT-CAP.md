# Routed vision output budget

Dense chat uploads reached the 2,048-token limit during image transcription. The vision model shares this budget between reasoning and visible output. Routed requests now allow up to 8,192 output tokens and respect lower model limits.

This lets chat preflight and image_analyze return more complete image text to the main model. Brand extraction and both desktop analysis paths use the same limit. Prompts, tool schemas, routing, direct fallback calls, timeouts and screenshot consent are unchanged.
