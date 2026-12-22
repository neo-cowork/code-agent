interface ShellDesktopAutomationMatch {
  semantic: string;
}

interface GuiInputSemanticDeclaration {
  semantic: string;
  matches: (command: string) => boolean;
}

/**
 * Desktop-input declarations are intentionally based on behavior-shaped command
 * syntax, not executable names. A new GUI driver belongs here only when its
 * input grammar can be described independently of the binary or wrapper name.
 */
const GUI_INPUT_SEMANTIC_DECLARATIONS: readonly GuiInputSemanticDeclaration[] = [
  {
    semantic: 'apple-events-gui-input',
    matches: (command) => /\btell\s+(?:app(?:lication)?\s+)?["']?system\s+events["']?/i.test(command)
      && /\b(?:click\s+at|keystroke|key\s+code|scroll|mouse\s+(?:down|up))\b/i.test(command),
  },
  {
    semantic: 'coordinate-input-token-protocol',
    matches: (command) => /(?:^|[\s;&|])(?:c|dc|rc|tc|m|dd|dm|du):-?\d+,-?\d+(?=$|[\s;&|])/i.test(command)
      || /(?:^|[\s;&|])(?:kd|kp|ku|t):\S+(?=$|[\s;&|])/i.test(command),
  },
  {
    semantic: 'desktop-input-object-api',
    matches: (command) => /\b(?:mouse|pointer|cursor|keyboard)\s*\.\s*(?:click|doubleClick|rightClick|move|moveTo|drag|press|type|write|scroll)\s*\(/i.test(command),
  },
  {
    // 任意模块名 + 屏幕坐标实参 = 在驱动 GUI 输入。要求坐标数字，才不会误伤
    // element.click() / button.press() 这类没有屏幕坐标的普通调用。
    semantic: 'coordinate-input-call',
    matches: (command) => /\.\s*(?:click|doubleClick|rightClick|middleClick|move|moveTo|moveRel|drag|dragTo|dragRel|mouseDown|mouseUp|scroll)\s*\(\s*-?\d+\s*,\s*-?\d+/i.test(command),
  },
  {
    // 键盘注入的专有动词：这些名字在普通代码里不作它用，出现即是在合成按键。
    semantic: 'synthetic-keyboard-input',
    matches: (command) => /\.\s*(?:typewrite|typeWrite|hotkey|keyDown|keyUp|press_and_release|pressAndRelease)\s*\(/i.test(command),
  },
  {
    semantic: 'desktop-input-cli-grammar',
    matches: (command) => /\b(?:mouse|pointer|cursor|keyboard|key)\s+(?:click|move|move-to|drag|press|type|write|scroll)\b/i.test(command)
      || /\bmouse(?:move|down|up)\b[^\n;&|]{0,80}\b(?:click|mouse(?:down|up))\b/i.test(command),
  },
];

export function classifyShellDesktopAutomation(
  command: unknown,
): ShellDesktopAutomationMatch | null {
  if (typeof command !== 'string' || command.trim() === '') return null;
  for (const declaration of GUI_INPUT_SEMANTIC_DECLARATIONS) {
    if (declaration.matches(command)) {
      return { semantic: declaration.semantic };
    }
  }
  return null;
}

export interface UserBrowserTabAccessMatch {
  semantic: 'user-browser-tab-automation';
  browser: string;
}

const DESKTOP_BROWSER_APP_NAME = String.raw`Google Chrome|Google Chrome Canary|Chromium|Safari|Safari Technology Preview|Microsoft Edge|Arc|Brave Browser|Firefox|Opera|Vivaldi`;

const APPLESCRIPT_USER_BROWSER_RE = new RegExp(
  String.raw`\btell\s+(?:app(?:lication)?\s+)?["']?(${DESKTOP_BROWSER_APP_NAME})["']?`,
  'i',
);
const APPLESCRIPT_BROWSER_TAB_OP_RE = /\b(?:active\s+tab|current\s+tab|front\s+window|front\s+document|tabs?\s+of|execute\s+javascript|do\s+javascript|(?:url|title|source)\s+of\b)/i;

const JXA_USER_BROWSER_RE = new RegExp(
  String.raw`\bApplication\s*\(\s*["'](${DESKTOP_BROWSER_APP_NAME})["']\s*\)`,
  'i',
);
const JXA_BROWSER_TAB_OP_RE = /\b(?:activeTab|currentTab|windows\s*\[|tabs\s*\[|execute\s*\(|doJavascript|doJavaScript)\b/i;

/**
 * Detect shell/AppleScript/JXA commands that inspect or inject JavaScript into the user's
 * foreground desktop browser tabs (e.g. `osascript -e 'tell application "Google Chrome" to
 * execute javascript ... in active tab of front window'`). Verifying local generated webpages
 * must use the isolated in-app validator or managed headless browser, never the user's live tabs.
 */
export function classifyUserBrowserTabAccess(
  command: unknown,
): UserBrowserTabAccessMatch | null {
  if (typeof command !== 'string' || command.trim() === '') return null;
  const appleScriptMatch = APPLESCRIPT_USER_BROWSER_RE.exec(command);
  if (appleScriptMatch && APPLESCRIPT_BROWSER_TAB_OP_RE.test(command)) {
    return { semantic: 'user-browser-tab-automation', browser: appleScriptMatch[1] };
  }
  const jxaMatch = JXA_USER_BROWSER_RE.exec(command);
  if (jxaMatch && JXA_BROWSER_TAB_OP_RE.test(command)) {
    return { semantic: 'user-browser-tab-automation', browser: jxaMatch[1] };
  }
  return null;
}

/** Recognize the AppleScript runner in shell text without running it. */
export function containsAppleScriptCommand(command: string): boolean {
  return /(?:^|[\s;&|(`/])osa(?:script)\b/.test(command);
}
