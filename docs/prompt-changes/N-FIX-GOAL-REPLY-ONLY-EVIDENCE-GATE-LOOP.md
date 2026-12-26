# Reply-only goal evidence

Goal continuation, audit and completion-tool instructions now treat the visible chat reply as evidence when no external action is needed. They still require real evidence for file, command and browser work. The reply-only reviewer judges the host-collected transcript separately from the execution model’s summary and does not inspect the working directory.

The reply-only reviewer also decides whether a quote in the goal is text to repeat or a set of options. It accepted “是” for a goal that asked for the text “是/否”. Text to repeat must now appear whole, and the host adds a verbatim comparison for it. A question or a pick-one request still takes a single option. After a failed review of such a goal, the model is told to write the missing text in the chat before it asks for completion again. The reviewer reads several replies as one result, so a corrected reply is not failed because of the incomplete one before it.

The reply-only reviewer is also told what the host recorded: no command was run and nothing was saved during the goal. Without it, an invented result for “告诉我 pwd” was accepted in one of five real reviews.
