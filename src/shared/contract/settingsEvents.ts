import type { AppSettings } from './settings';

/** config.json 读入检查发现的问题。只有字段路径与类型名，不含值。 */
export type ConfigFileProblem =
  | { kind: 'type'; path: string; expected: string; actual: string }
  | { kind: 'unknown'; path: string }
  | { kind: 'syntax'; path: '' };

/** host → renderer：设置变了（任意来源），或外部编辑的 config.json 有问题。 */
export type SettingsEvent =
  | { type: 'updated'; changed: Array<keyof AppSettings> }
  | { type: 'file-problem'; rejected: boolean; problems: ConfigFileProblem[] };
