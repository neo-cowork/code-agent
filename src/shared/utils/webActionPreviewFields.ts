// Keep approval-relevant fields in the host preview even when metadata fills the generic limit.
export type WebActionField = 'savedSecret' | 'text' | 'target' | 'dialogText' | 'dialogAction' | 'task' | 'key' | 'url' | 'destination';
export const WEB_ACTION_FIELDS: Record<string, WebActionField> = {
  text: 'text', value: 'text', secretRef: 'savedSecret',
  selector: 'target', targetRef: 'target', ref: 'target',
  dialogPromptText: 'dialogText', dialogAction: 'dialogAction',
  task: 'task', key: 'key', url: 'url', destinationTargetRef: 'destination',
};
