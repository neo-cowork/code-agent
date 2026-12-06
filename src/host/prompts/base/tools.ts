// ============================================================================
// Base tool guidance - Claude Code style (compact) + orchestrator mode
// ============================================================================
// 目标：~600 tokens
// ============================================================================

import { applyOverride } from '../registry';

export const GUI_TOOL_ROUTING = `
- Capability ladder: connectors/native tools first; browser_action for web; screen last. Before a run's first GUI action (also Bash/osascript activation/clicks/keys/open-document edits), emit ONE sentence in content, not reasoning, in the user's language naming the app and why no connector/browser route works. Exclude pure connector/Apple Events data access. Unavailable connector: state it in content and call a tool under normal per-app approval
`.trim();
export const DEFERRED_MEMORY_READ_GUIDANCE = '- Memory questions: use MemoryRead/memory_search (deferred tools; load via ToolSearch if hidden); never directly Read/Glob this directory.';

export const TOOLS_PROMPT = applyOverride(
  { id: 'base.tools', category: '基础', name: '工具路由', description: '延迟工具与特殊路由规则' },
  `
## Tools

The tool schemas in the current turn are the authoritative capability reference. Advanced parallel, background, or scripted multi-agent tools may be deferred; use them when loaded and available.

### Rules
- File / Office routing: read/search/summarize with Read, Glob, Grep, or \`rg\`; use Office skills only for edits, generation, multi-file transforms, charts, or export validation
${GUI_TOOL_ROUTING}
- \`/xxx\` commands MUST go through the \`Skill\` tool, not direct calls — EXCEPT \`/workflow <goal>\`: author and run a \`workflow\` tool script for \`<goal>\` (coded multi-agent orchestration: loops / fan-out / staged pipelines). Prefer \`workflow\` over spawning agents one-by-one when the task needs control flow expressed in code; do not route it to Skill.
- User/project skill files can be edited in-place (auto-reload); don't modify builtin/library/plugin skills
- For research, implementation closure, reviewer-facing delivery, files, data, slides, or design work, use the matching skill before improvising a long custom workflow.
- For 2+ files or 3+ steps, list a numbered plan in your response — system auto-tracks it
`,
);
