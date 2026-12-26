import { classifyModelErrorMessage } from '../../shared/modelErrorDiagnostics';
import { classifyError, type ErrorClass } from './errorClassifier';

const FIRST_BYTE_TIMEOUT = /\bfirst-byte timeout\b/i;
const PROVIDER_PARAMETER_REJECTION =
  /拒绝了请求参数|请求参数(?:无效|错误|不合法|异常|有误|被拒)|请求格式错误\s*\(400\)|\binvalid[_ ]request(?:_error)?\b|\binvalid[_ ]param(?:eter)?s?\b|\brejected?\s+(?:the\s+)?request\s+param(?:eter)?s?\b|\bbad\s+request\b/i;

const EXCLUDED_ERROR_CLASSES = new Set<ErrorClass>([
  'auth',
  'quota_exhaustion',
  'model_deprecated',
  'content_policy',
  'overflow',
  'rate_limit',
]);

export function isPostDenialReceiptError(input: {
  message: string;
  httpStatus?: number;
  hasFailureMarker?: boolean;
}): boolean {
  if (input.hasFailureMarker) return false;
  // RUN_FAILED carries the localized summary before the raw exception arrives.
  if (FIRST_BYTE_TIMEOUT.test(input.message)
    || classifyModelErrorMessage(input.message)?.code === 'first_output_timeout') return true;
  const cls = classifyError({ status: input.httpStatus, message: input.message });
  if (EXCLUDED_ERROR_CLASSES.has(cls)) return false;
  if (input.httpStatus === 400 || input.httpStatus === 422) return true;
  return PROVIDER_PARAMETER_REJECTION.test(input.message);
}
