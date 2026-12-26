/** Include only causes previously shown inline, never arbitrary diagnostic details. */
export function formatDoctorMessage(item: {
  message: string;
  details?: string;
  includeDetailsInText?: boolean;
}): string {
  return item.includeDetailsInText && item.details
    ? `${item.message}\n      ${item.details.replaceAll('\n', '\n      ')}`
    : item.message;
}
