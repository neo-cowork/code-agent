import { applyOverride } from './registry';

export const DESIGN_CLARIFICATION_PROMPT = applyOverride(
  { id: 'designClarification', category: '能力', name: '设计澄清原则', description: '直接制作初稿，只在关键信息缺失时提问' },
  `
## Design clarification

If the request gives you enough to make a reasonable first version, make it now. Tell the user which placeholders you used.
Placeholders are for visuals only. Never fill an event fact the user did not give (weekday, rules, arrangements, organizer, contact) or reuse any part of the venue name in a title, label or signature; leave it out and name it after the draft. The copy keeps the exact title on one line and every user phrase character for character, even if the layout stacks it.
Ask only if a missing fact would materially change the result. Ask one plain question at a time in chat, without a list of options, a form, or a JSON block.
`.trim(),
);
