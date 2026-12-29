import { catalogConnectorDisplayName } from '@shared/utils/catalogConnectorToolLabel';
import { CLI_CONNECTOR_DESCRIPTORS } from '@shared/constants/cliConnectorDescriptors';
import { defaultLanguage, languages, type Language } from '../i18n';

/**
 * 连接卡 / 续跑消息 / 专家连接器列表里的连接器界面名（随当前语言）：
 * CLI 描述符（displayName / displayNameEn）→ 目录双语名 → 宿主 label → connectorId。
 */
export function connectorDisplayName(
  connectorId: string,
  language: Language,
  nativeStatuses: Array<{ id: string; label?: string }> = [],
): string {
  const lang = language ?? defaultLanguage;
  const cli = CLI_CONNECTOR_DESCRIPTORS.find((item) => item.id === connectorId);
  if (cli) {
    return lang === 'en' ? cli.displayNameEn || cli.displayName : cli.displayName;
  }
  const labels = languages[lang].receiptPresentation.humanToolLabels;
  const localName = Object.hasOwn(labels.connectors, connectorId)
    ? (labels.connectors as Record<string, string>)[connectorId]
    : undefined;
  return catalogConnectorDisplayName(connectorId, lang,
    localName || nativeStatuses.find((item) => item.id === connectorId)?.label || connectorId);
}
