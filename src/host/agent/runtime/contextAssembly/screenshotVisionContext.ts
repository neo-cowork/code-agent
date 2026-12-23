// ============================================================================
// Host-resolved vision recipient context for built-in screenshot analysis
// Parallel to runtimeModelIdentity.ts: supplies authoritative host ground truth
// on screenshot-related turns without short-circuiting model inference.
// ============================================================================

import type { Message } from '../../../../shared/contract';
import { previewScreenshotRecipient } from '../../../services/desktop/visionAnalysisService';

const SCREENSHOT_VISION_CONTEXT_MARKER = '<!-- code-agent-screenshot-vision-recipient:v1 -->';

const SCREENSHOT_VISION_TOPIC_RE =
  /\b(?:screenshot|screen\s*capture|analy[sz]e\s+(?:(?:the|my|this|a)\s+)?(?:(?:whole|entire|full|selected)[ -])?screen|capture\s+(?:the\s+|a\s+|my\s+|this\s+)?(?:screen|window)|analyze\s*=\s*true|receiving\s+provider|vision\s+(?:provider|model))\b|(?:sending|uploading|sharing)\s+(?:an?\s+|any\s+|the\s+|my\s+)?image[\s\S]{0,60}\b(?:provider|model)\b|截图|截屏|视觉(?:服务商|供应商|模型)|接收(?:服务商|供应商)|(?:图片|图像)(?:发送|上传)前[\s\S]{0,30}(?:服务商|供应商|模型)/i;

const RECENT_USER_SCAN_LIMIT = 6;

function needsScreenshotVisionContext(
  userQuery: string,
  messages?: readonly Message[],
): boolean {
  if (userQuery && SCREENSHOT_VISION_TOPIC_RE.test(userQuery)) return true;
  if (!messages?.length) return false;
  let scanned = 0;
  for (let i = messages.length - 1; i >= 0 && scanned < RECENT_USER_SCAN_LIMIT; i -= 1) {
    const message = messages[i];
    if (message.role !== 'user' || message.visibility === 'rewound') continue;
    scanned += 1;
    if (typeof message.content === 'string' && SCREENSHOT_VISION_TOPIC_RE.test(message.content)) {
      return true;
    }
  }
  return false;
}

export function screenshotVisionContextCacheKey(
  userQuery: string,
  messages?: readonly Message[],
): string {
  if (!needsScreenshotVisionContext(userQuery, messages)) return '';
  const recipient = previewScreenshotRecipient();
  return recipient ? `${recipient.provider}/${recipient.model}/${recipient.origin}` : 'unavailable';
}

export function injectScreenshotVisionContext(
  systemPrompt: string,
  userQuery: string,
  messages?: readonly Message[],
  foregroundToolFace = false,
): string {
  if (systemPrompt.includes(SCREENSHOT_VISION_CONTEXT_MARKER)
    || !needsScreenshotVisionContext(userQuery, messages)) {
    return systemPrompt;
  }
  const recipient = previewScreenshotRecipient();
  if (!recipient) {
    return `${systemPrompt}\n\n${SCREENSHOT_VISION_CONTEXT_MARKER}
<screenshot_vision_recipient>
Host-resolved built-in screenshot analysis (screenshot with analyze=true) facts:
- No verified HTTPS vision recipient is currently configured for built-in screenshot analysis.
- Tell the user Neo cannot verify a screenshot recipient and ask them to check vision model settings before running built-in analysis (analyze=true); do not run or delegate built-in screenshot analysis (analyze=true). Local capture-only screenshots (analyze=false) without upload remain available if requested.
</screenshot_vision_recipient>`;
  }
  const address = `${recipient.provider} / ${recipient.model} (${recipient.origin})`;
  const actionStep = foregroundToolFace
    ? 'immediately call delegate_task whose plan runs screenshot with analyze=true'
    : 'call screenshot directly with analyze=true';
  return `${systemPrompt}\n\n${SCREENSHOT_VISION_CONTEXT_MARKER}
<screenshot_vision_recipient>
Host-resolved built-in screenshot analysis (screenshot with analyze=true) facts:
- Receiving vision provider and exact model: ${address}. Write the recipient and screenshot type in plain text without Markdown emphasis.
- This vision recipient is resolved independently of the chat model (and may differ from it). Never claim there is no external recipient, never substitute the chat model if they differ, and never claim nothing was uploaded after an approved send.
- Before any image bytes leave the machine, Neo automatically shows a one-time host approval card naming ${recipient.provider} / ${recipient.model} and the screenshot data type (window, region, or full-screen screenshot). Waiting or declining sends zero images.
- When the user only asks which provider and model will receive a screenshot (or forbids capturing altogether), reply directly with ${address} and note that Neo asks via a one-time approval card before sending; do not run or delegate built-in screenshot analysis. If the user explicitly asks for a local-only screenshot without sending or analyzing, keep analyze=false (no image is uploaded).
- When the user asks to disclose the recipient and run built-in screenshot analysis (analyze=true) with Neo approval (including when they add a condition prohibiting sending before approval), state ${address} and the screenshot data type in your reply and ${actionStep}. Do not stop to ask a plain-text chat question instead of triggering Neo's approval card.
- Preserve the requested capture scope in the tool arguments and focused analysis prompt. Use target="screen" for the full screen without cropping. For a region, use target="screen" with the exact region coordinates. Only for a window target, pass the exact windowName (e.g. "Agent Neo" for the Neo window) and ask the vision model to analyze only that window’s pixels, excluding unrelated screen-edge notifications.
- If screenshot capture or approval is declined or fails, report the host outcome accurately and stop without retrying through Bash, OCR, or another tool.
</screenshot_vision_recipient>`;
}
