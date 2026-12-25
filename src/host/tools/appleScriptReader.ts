// Reads AppleScript, or its JavaScript form, far enough to say which apps it addresses and what else it runs.
// A name is followed to the values that can reach it. What the text does not settle is unknown and never reported.
import { lexScript } from './scriptLexer';
import { ScriptValues } from './scriptValues';

interface ScriptReading {
  /** The script without its strings and comments. */
  code: string;
  /** Names, paths or bundle ids of the apps and processes the script addresses. */
  apps: string[];
  /** Scripts it runs from text. */
  scripts: string[];
  /** Script files it runs or loads. */
  files: string[];
  shellCommands: string[];
}

// The patterns below read text whose strings became `"0"`, `"1"` ... and whose gaps became one space or line end.
const APPLESCRIPT = {
  address: /(?:\bapp(?:lication)?(?: id)?|(?:\b(?:tell|of|in)|'s) (?:app(?:lication)? )?process|\btell \(? ?(?:the )?(?:\w+ )?(?:app(?:lication)? )?process(?:es)? whose [\w ]{1,30}? ?(?:\bis(?: equal to)?|\bequals|\bcontains|=))(?=[\s("|])\s?/gi,
  runsScript: /\brun script (?!(?:POSIX )?file\b|alias\b)/gi,
  runsFile: /\b(?:run|load) script (?:(?:(?:POSIX )?file|alias) |(?=\( ?(?:(?:POSIX )?file|alias)\b))/gi,
  runsShell: /\bdo shell script /gi,
};
const JAVASCRIPT = {
  address: /\bApplication ?(?=\()|\b(?:applicationP|p)rocesses ?(?:\. ?(?:byName|whose) ?(?=\()|(?=\[))/g,
  runsScript: /\b(?:eval|runScript) ?(?=\()/g,
  runsFile: /\bloadScript ?(?=\()/g,
  runsShell: /\bdoShellScript ?(?=\()/g,
};
// Answered without sending the app an event: `id of app "Mail"`, `application "Mail" is running`, `.running()`.
const QUESTION_BEFORE = /\b(?:id|name|version|running|frontmost)\s+of\s+\(?\s*$|\bpath\s+to\s+\(?\s*$/i;
const QUESTION_AFTER = /^\s*is\s+(?:not\s+)?running\b|^\s*\)?\s*\.\s*(?:(?:running|id|name|version)\s*\(|length\b)/i;
const CONTEXT_CHARS = 120;

/** `Macintosh HD:Users:me:a.scpt` in the form a shell uses. */
const slashPath = (file: string): string => (file.includes(':') && !file.includes('/') ? `/${file.split(':').slice(1).join('/')}` : file);

const isQuestion = (text: string, start: number, end: number): boolean =>
  QUESTION_BEFORE.test(text.slice(Math.max(0, start - CONTEXT_CHARS), start)) || QUESTION_AFTER.test(text.slice(end, end + CONTEXT_CHARS));

/** `given` are the words handed to the script when it starts. */
export function readScript(text: string, javascript: boolean, given: string[]): ScriptReading {
  const { code, strings } = lexScript(text, javascript ? 'javascript' : 'applescript');
  const syntax = javascript ? JAVASCRIPT : APPLESCRIPT;
  const values = new ScriptValues(code, strings, javascript ? 'javascript' : 'applescript', given);
  const after = (pattern: RegExp, isAddress: boolean) => [...code.matchAll(pattern)].flatMap((match) => {
    const at = match.index + match[0].length;
    const operand = values.operandAt(at, !isAddress);
    return isAddress && isQuestion(code, match.index, at + operand.length) ? [] : values.resolve({ code: operand, at });
  });
  return { code, apps: after(syntax.address, true), scripts: after(syntax.runsScript, false), files: after(syntax.runsFile, false).map(slashPath), shellCommands: after(syntax.runsShell, false) };
}
