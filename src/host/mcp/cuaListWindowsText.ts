const MAX_LISTED_WINDOWS = 50;

interface WindowTextFields {
  window_id: number;
  app_name: string;
  pid: number;
  title: string;
}

function hasWindowTextFields(value: unknown): value is WindowTextFields {
  if (!value || typeof value !== 'object') return false;
  const window = value as Partial<WindowTextFields>;
  return Number.isInteger(window.window_id)
    && typeof window.app_name === 'string'
    && Number.isInteger(window.pid)
    && typeof window.title === 'string';
}

export function formatCuaListWindowsText(output: string, structured: unknown): string {
  if (!structured || typeof structured !== 'object' || !('windows' in structured)) return output;
  const { windows } = structured;
  if (!Array.isArray(windows) || !windows.every(hasWindowTextFields)) return output;

  const shown = windows.slice(0, MAX_LISTED_WINDOWS);
  const lines = shown.map(({ window_id: windowId, app_name: appName, pid, title }: WindowTextFields) => {
    const displayAppName = appName.replace(/[\r\n\u2028\u2029]/g, ' ');
    const displayTitle = title ? JSON.stringify(title) : '(no title)';
    return `- window_id ${windowId} · ${displayAppName} (pid ${pid}) · ${displayTitle}`;
  });
  if (windows.length > shown.length) {
    lines.push(`Showing ${shown.length} of ${windows.length} windows. Call list_windows with pid or on_screen_only=true to narrow.`);
  }
  return [output, ...lines].join('\n');
}
