// Jev decisions 请求体与传输。systemOne 与验收探针共用这一份，
// 真机核对后只改这里的 body，不在调用点各写一份。

import type { JevQuestionSpec } from '../../../shared/constants/jevQuestions';

export interface JevRoute {
  /**
   * official / openrouter：带 key 直打对应端点。
   * neo_hosted（N-JEV-NEO-KEY）：打 Neo 云端计量代理（CLOUD_ENDPOINTS.jevJudge），
   * apiKey 是运行时取的云端 access token；model 是本客户端阈值所绑的版本，服务端只认白名单。
   */
  kind: 'official' | 'openrouter' | 'neo_hosted';
  endpoint: string;
  model: string;
  apiKey: string;
}

interface JevDecisionRequestBody {
  state: Record<string, unknown>;
  /** 阈值绑版本，三条路由都必须带：托管端点靠它区分新旧客户端，旧客户端不带则按 1.13 走。 */
  model: string;
  questions: Record<string, JevQuestionSpec>;
}

export function buildJevDecisionRequestBody(
  route: JevRoute,
  state: Record<string, unknown>,
  questions: Record<string, JevQuestionSpec>,
): JevDecisionRequestBody {
  return { state, model: route.model, questions };
}

/** 只负责 POST。状态码与答案形状由调用方解释。 */
export function postJevDecision(
  route: JevRoute,
  body: JevDecisionRequestBody,
  signal: AbortSignal,
): Promise<Response> {
  return fetch(route.endpoint, {
    ...(route.kind === 'neo_hosted' ? { redirect: 'error' as const } : {}),
    method: 'POST',
    headers: {
      Authorization: `Bearer ${route.apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
    signal,
  });
}
