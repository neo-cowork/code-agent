import { steerInterruptionTailZh } from '../i18n/steerInterruptionTail';

const PERSISTED_STEER_TAIL_MARKER = steerInterruptionTailZh.steerInterruptionTail;

/**
 * Render-time localization for the trailing steer marker persisted by
 * `ConversationRuntime.steer`, keeping the stored protocol marker untouched.
 */
export function localizeSteerInterruptionTail(
  content: string,
  localizedMarker: string,
): string {
  const trimmedEnd = content.trimEnd();
  if (!trimmedEnd.endsWith(PERSISTED_STEER_TAIL_MARKER)) {
    return content;
  }
  const trailingWhitespace = content.slice(trimmedEnd.length);
  const bodyBeforeMarker = trimmedEnd.slice(
    0,
    trimmedEnd.length - PERSISTED_STEER_TAIL_MARKER.length,
  );
  return `${bodyBeforeMarker}${localizedMarker}${trailingWhitespace}`;
}
