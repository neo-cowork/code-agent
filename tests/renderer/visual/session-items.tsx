import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../../src/renderer/styles/global.css';
import type { SessionItem } from '../../../src/shared/contract/sessionItem';
import { SessionItemCards } from '../../../src/renderer/components/features/background/SessionItemCards';
import { useAppStore } from '../../../src/renderer/stores/appStore';
import { useSessionStore } from '../../../src/renderer/stores/sessionStore';

// The real card, stylesheet and stores. Only the host is replaced, so every field can hold its longest content.
const query = new URLSearchParams(window.location.search);
document.documentElement.setAttribute('data-theme', 'dark');
document.documentElement.classList.add('dark');
document.body.className = 'min-h-screen bg-zinc-950 text-zinc-100';

const LATIN = `${'quarterlybriefformanagers'.repeat(5).slice(0, 122)}.md`;
const CHINESE = `${'云桥项目十二月第二周周报与客服组工单升级说明合并成给经理看的一页简报'.repeat(3)}.md`;
const name = query.get('name') === 'zh' ? CHINESE : LATIN;
const stem = name.slice(0, -3);

const item = (id: string, over: Partial<SessionItem>): SessionItem => ({
  id, sessionId: 'session', title: stem, sourceId: 'source', sourceText: `${stem} ${stem}`, expected: [name],
  status: 'delivered', version: 1, versions: [], ...over,
});
const file = { path: `/workspace/${name}`, copy: `/copies/${name}`, digest: 'a' };
// One of each kind of content a written answer can hold. Tables and code blocks scroll inside themselves.
const answer = [`1. **${stem}**: ${stem}`, `2. \`${name}\``, `3. [${name}](!open)`, `4. [${stem}](file:///workspace/page.html)`,
  `5. [${stem}](!copy)`, `\n## ${stem}`, `\n| ${stem} | ${stem} |\n| --- | --- |\n| ${stem} | \`${stem}\` |`,
  `\n\`\`\`text\n${stem} ${stem}\n\`\`\``].join('\n');
const items: SessionItem[] = [
  item('delivered', { versions: [
    { id: 'v4', startedAt: 4, source: 'chat', files: [file, { path: `/workspace/2-${name}` }] },
    { id: 'v3', startedAt: 3, source: 'run', files: [], text: answer },
    { id: 'v2', startedAt: 2, source: 'run', files: [{ ...file, assets: [{ path: '/workspace/app.js' }] }] },
    { id: 'v1', startedAt: 1, source: 'run', files: [file] },
  ] }),
  item('waiting', { status: 'waiting', wait: { reason: stem, nextCheck: 1_798_700_000_000 } }),
  item('needsYou', { status: 'needsYou', reason: 'missing', missing: name, versions: [{ id: 'v1', startedAt: 1, source: 'run', files: [file] }] }),
  item('done', { status: 'done', versions: [{ id: 'v1', startedAt: 1, source: 'run', files: [file] }] }),
];

Object.assign(window, { domainAPI: {
  invoke: async (_domain: string, action: string) => ({ success: true,
    data: action === 'listItems' ? items : { code: 'item_has_open_work', work: [stem, stem] } }),
} });
useAppStore.setState({ language: query.get('lang') === 'en' ? 'en' : 'zh' });
useSessionStore.setState({ currentSessionId: 'session' });

const root = document.getElementById('root');
if (!root) throw Error('Visual harness root not found');
createRoot(root).render(<main className="flex min-h-screen flex-col justify-end"><SessionItemCards /></main>);
