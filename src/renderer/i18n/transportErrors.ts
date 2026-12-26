import type { Language } from './index';

interface TransportErrorCopy {
  pluginChannelFailed: (statusLabel: string) => string;
  authTokenAutoReload: string;
  authTokenManualReload: string;
  authTokenExpired: (status: number, detail: string, nextStep: string) => string;
  permissionSendFailed: (detail: string) => string;
  permissionSendFailedStatus: (status: number, detail: string) => string;
  permissionNonJsonRecord: string;
  permissionSendNonJson: (status: number) => string;
}

const ZH_COPY: TransportErrorCopy = {
  pluginChannelFailed: (statusLabel) => `插件通道请求失败${statusLabel}`,
  authTokenAutoReload: '页面会自动刷新一次，重新注入本地 token。',
  authTokenManualReload: '请手动刷新页面，重新注入本地 token。',
  authTokenExpired: (status, detail, nextStep) =>
    `本地 Web 会话 token 已失效 (${status}: ${detail})。${nextStep}问题在本地页面和后端 token 不一致，与模型服务无关。`,
  permissionSendFailed: (detail) => `审批应答发送失败：${detail}`,
  permissionSendFailedStatus: (status, detail) => `审批应答发送失败 (${status}): ${detail}`,
  permissionNonJsonRecord: '审批应答收到非 JSON 响应',
  permissionSendNonJson: (status) => `审批应答发送失败 (${status}): 非 JSON 响应`,
};

const EN_COPY: TransportErrorCopy = {
  pluginChannelFailed: (statusLabel) => `Plugin channel request failed${statusLabel}`,
  authTokenAutoReload: 'The page will refresh automatically once to reconnect your local session.',
  authTokenManualReload: 'Please refresh the page to reconnect your local session.',
  authTokenExpired: (status, detail, nextStep) =>
    `Local web session expired (${status}: ${detail}). ${nextStep} This is a mismatch between this page and the local service, not the model provider.`,
  permissionSendFailed: (detail) => `Failed to send approval response: ${detail}`,
  permissionSendFailedStatus: (status, detail) => `Failed to send approval response (${status}): ${detail}`,
  permissionNonJsonRecord: 'Approval response returned a non-JSON body',
  permissionSendNonJson: (status) => `Failed to send approval response (${status}): non-JSON response`,
};

export function getTransportErrorCopy(language: Language): TransportErrorCopy {
  return language === 'en' ? EN_COPY : ZH_COPY;
}
