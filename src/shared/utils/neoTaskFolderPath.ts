// The host plans these names directly under its default work root (~/Neo,
// ~/Neo-<slot>, or <dataDir>-work). Keep user-picked lookalike folders elsewhere.
const TASK_FOLDER_NAME_PATTERN = /^(任务|Task)_\d{4}_/;
const WORK_ROOT_NAME_PATTERN = /^Neo(-.+)?$|-work$/;

export function isNeoTaskFolderPath(path: string): boolean {
  const segments: string[] = [];
  for (const segment of path.split(/[\\/]/)) {
    if (segment === '..') segments.pop();
    else if (segment && segment !== '.') segments.push(segment);
  }
  return segments.some((segment, index) => index > 0
    && TASK_FOLDER_NAME_PATTERN.test(segment)
    && WORK_ROOT_NAME_PATTERN.test(segments[index - 1]));
}
