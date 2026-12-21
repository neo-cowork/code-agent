// Display heuristic only. Permission decisions belong to the host.
export function bashCommandNames(command: string): string[] {
  return command.split(/[;&|\n]+/).map(part => {
    const word = part.trim().split(/\s+/, 1)[0];
    return word.replace(/^.*[\\/]/, '');
  }).filter(Boolean);
}
