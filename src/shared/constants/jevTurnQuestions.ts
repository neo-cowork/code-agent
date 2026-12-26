import type { JevQuestionSpec } from './jevQuestions';

// Calibrated with the pinned JEV_MODEL. Independent questions allow mixed requests.
export const TURN_JEV = { timeoutMs: 1800, maxChars: 2400, yes: 0.8, no: 0.2 } as const;

function question(instructions: string): JevQuestionSpec {
  return { type: 'noul', instructions };
}

export const CHAT_QUESTIONS = {
  roleDesign: question('Is this turn solely about creating or defining an assistant role, with any tasks described being duties of that role and not requests to perform those tasks now?'),
  oneReminder: question('Is the only requested personal organizer action setting a single reminder? A reminder to call someone at a time is not a calendar event. Exclude requests for both calendar and reminders.'),
  schedule: question('Is the assistant asked to set up or manage scheduled Neo automation or a recurring reminder? Replying with supplied text alone is NO. Exclude one-off personal reminders, calendar events, role descriptions, examples, and explicitly declined scheduling.'),
  create: question('Does the user directly request creating a new scheduled automation or recurring reminder now? Exclude queries, management, calendar events, one-time personal reminders, examples, and instructions to only reply.'),
  inventory: question('Does the user ask to LIST, look up or count existing scheduled automations, or inspect their next runs? A test asking only to repeat a phrase is NO. Exclude ordinary calendar or reminders queries.'),
  settings: question('Does the request itself ask to inspect, locate or change an app setting of Neo? A prohibition on changing settings is NO. Exclude artifact style, sample text, tests that only ask for a reply, and settings of other apps.'),
  proactive: question('Does the user want to adjust how proactively the assistant contacts them, its quiet hours, topics or frequency? Exclude quoted text, messages for others, scheduled tasks and translations.'),
  skill: question('Does the user request a draft or preview of a reusable Neo skill? Exclude using an existing skill, job skills or writing other drafts.'),
  calendar: question('Must the assistant access the Calendar app or personal event records to fulfill this turn NOW? Exclude prose, role descriptions, shell commands, sample calendars and design work.'),
  reminders: question('Must the assistant access the Reminders app now, or set a one-off reminder? Exclude lists to be written to files, reminders in example text, and planning. Exclude recurring Neo automations, writing prose, extracting action items from content or role descriptions.'),
  mail: question('Does the user need their mailbox, sending email or saving an email draft? Exclude other draft documents, text-only composition, and quoted examples.'),
  refuse: question('Does the current user explicitly prohibit background execution or delegation of this work, or require the assistant to do it entirely in foreground? Exclude window focus, quoted text and merely asking for a reply.'),
};

export const CLOSING_QUESTIONS = {
  farewell: question('Is the current speaker asking to end this live call now, even indirectly? Exclude retractions, examples, quoting, questions about hangups and ending another task.'),
};

export const RESULT_QUESTIONS = {
  unfinished: question('Does this worker report that the requested task as a whole is still unfinished, failed or blocked now? Exclude resolved errors, examples, historical issues, optional next steps and discussing failure statistics.'),
};
