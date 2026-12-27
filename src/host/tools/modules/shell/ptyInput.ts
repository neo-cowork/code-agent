/** `Process` with `write` takes keys in written form: `\x03`, `\n`, `\r`, `\t`, `\e`. Gives what the terminal receives. */
export const decodePtyInput = (data: string): string => data
  .replace(/\\x([0-9a-fA-F]{2})/g, (_match: string, hex: string) => String.fromCharCode(parseInt(hex, 16)))
  .replace(/\\n/g, '\n')
  .replace(/\\r/g, '\r')
  .replace(/\\t/g, '\t')
  .replace(/\\e/g, '\x1b')
  .replace(/\\033/g, '\x1b');
