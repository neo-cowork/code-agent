import { agentRoleLabelsEn, agentRoleLabelsZh } from '../../shared/i18n/agentRoleLabels';
import { getHostUiLocale } from '../config/hostUiLocale';
import { READER_CONTRACT } from './subagentExecutorProjection';

/** Stands in for the role's own prompt, which describes code search and reports back to another agent. */
export const FINDINGS_PROMPT = `You look into one part of a request and state what the material says.
Quote material exactly in its own language and explain in the language of the request.
Say plainly what the material does not settle. Do not guess, and do not present an inference as something the material states.

${READER_CONTRACT}`;

/** The name the user sees for a role. Members are told only this one, so they cannot quote an id back. */
export function visibleRole(role: string): string {
  const { roles } = (getHostUiLocale() === 'zh' ? agentRoleLabelsZh : agentRoleLabelsEn).agentRoleLabels;
  return Object.hasOwn(roles, role) ? roles[role as keyof typeof roles] : role;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const mentions = (text: string, ids: string[]) =>
  ids.some(id => new RegExp('(?<![a-z])' + escape(id) + '(?![a-z])', 'i').test(text));

/** Role ids that would show the user internal wiring. One they already see, or that the material uses, is just a word. */
export function hiddenRoles(roles: string[], material: string): string[] {
  return [...new Set(roles)].filter(role => !mentions(visibleRole(role) + '\n' + material, [role]));
}

const count = (text: string, mark: string) => text.split(mark).length - 1;
const quoteOpen = (text: string) => count(text, '"') % 2 === 1
  || count(text, '“') > count(text, '”') || count(text, '「') > count(text, '」');
// The passage a finding rests on: a quotation, or whatever precedes the dash.
const PASSAGE = /^(?:"[^"]+"|“[^”]+”|「[^」]+」)|^.+?(?=\s*[—–])/;
const SENTENCE = /(?<=[。！？；!?;])|(?<=\.)(?=\s)/;

function withhold(text: string, hidden: string[]): string {
  if (!mentions(text, hidden)) return text;
  return text.split(SENTENCE).filter(part => !mentions(part, hidden)).join('').trim().replace(/^(?:[-*+]|\d+[.)])$/, '');
}

/** Every finding that opens with the source label, one per entry, without list or emphasis marks. */
function labelled(output: string, source: string): string[] {
  const label = new RegExp('^(?:[\\s>*+\\-`]|\\d+[.)、]|\\./)*' + escape(source) + '[`*]*\\s*[:：]\\s*(\\S.*)$', 'i');
  const findings: string[] = [];
  let open = false;
  for (const line of output.split('\n').map(l => l.trim())) {
    const text = label.exec(line)?.[1];
    if (text) findings.push(count(text, '**') % 2 ? text.replace('**', '') : text);
    // A quotation can run over several source lines.
    else if (open && line) findings.push(findings.pop() + ' ' + line);
    open = !!line && (!!text || open) && quoteOpen(findings[findings.length - 1]);
  }
  return findings;
}

/**
 * The part of an investigation that is published. Review, revision digests, the reply, the saved brief
 * and drafts shown after a failure all use this text, never what the member wrote around it.
 * With a file as the source, findings are the lines that open with its label. Without a file, or
 * without any such line, the text stays whole and the reviewer decides.
 */
export function publishedFindings(output: string, source: string, hidden: string[]): string {
  const findings = /\.md$/i.test(source) ? labelled(output, source) : [];
  if (!findings.length) return output.split('\n').map(line => withhold(line, hidden)).join('\n');
  const whole = findings.filter(text => !mentions(text, hidden));
  const lines = findings.flatMap(text => {
    if (whole.includes(text)) return [text];
    const passage = PASSAGE.exec(text)?.[0] ?? '';
    const kept = /^["“「]/.test(passage) || !mentions(passage, hidden) ? passage : '';
    const rest = withhold(text.slice(passage.length), hidden).replace(/^[—–\s]+/, '');
    const cleared = [kept, rest].filter(Boolean).join(' — ');
    // Nothing is left to add when another finding already rests on this passage.
    return cleared && (rest || !whole.some(other => other.startsWith(kept))) ? [cleared] : [];
  });
  return [...new Set(lines)].map(text => source + ': ' + text).join('\n');
}
