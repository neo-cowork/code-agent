# Program pages for Read and Glob

The unsent `run_code` declaration now spells out what its two children return:
a page with data, coverage and source references, or a failure with a stable
code. Both signatures also name the arguments the handlers already accept.

Nothing the model receives changes. The top-level Read and Glob schemas are
untouched, no program tool is sent, and `CODE_AGENT_PTC_ENABLED` stays off by
default. In shadow mode the signatures feed a local size estimate only.
