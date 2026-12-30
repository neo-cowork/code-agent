// Keep approval-relevant fields in the host preview even when metadata fills the generic limit.
export type WebActionField = 'savedSecret' | 'text' | 'target' | 'dialogText' | 'dialogAction' | 'task' | 'key' | 'url' | 'destination' | 'file';
export const WEB_ACTION_FIELDS: Record<string, WebActionField> = {
  text: 'text', value: 'text', clipboardText: 'text', secretRef: 'savedSecret',
  selector: 'target', targetRef: 'target', ref: 'target',
  dialogPromptText: 'dialogText', dialogAction: 'dialogAction',
  task: 'task', key: 'key', url: 'url', destinationTargetRef: 'destination',
  storageStatePath: 'file', uploadFilePath: 'file',
};

// These strings are content, even when they look like boolean switches.
export function isWebActionInput(key: string): boolean {
  const field = WEB_ACTION_FIELDS[key];
  return field === 'text' || field === 'dialogText' || field === 'task';
}
