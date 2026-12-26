// Voice focus context wrappers sent to the model: bytes stay identical in both UI languages.
export function formatVoiceFocusQuotedText(text: string): string {
  return `「${text}」`;
}

export function formatVoiceFocusLocation(relativeFile: string, line: number): string {
  return `（${relativeFile}:${line}）`;
}
