# Restore expert context after a scheduled approval

On a restart, the expert now receives the original wake conversation and the approved or denied tool result. The resumed turn rebuilds the same unattended instructions, current expert memory and allowed tools used by a fresh wake. This keeps the original role and permission boundary while the expert finishes its report. The wake prompt, tool schemas and ordinary chat requests are unchanged.
