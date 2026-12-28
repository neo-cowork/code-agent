import type { DemoDraft, DemoTrial } from './demoDraft';

export type DemoSend = {
  host: string;
  step: string;
  attachments: { name: string; size: number; rows?: number }[];
  preview: string;
  prior?: 'sent' | 'unknown';
};

export type DemoRunState = {
  id: string;
  skill: string;
  started: number;
  step: number;
  status: 'running' | 'completed' | 'failed' | 'stopped' | 'denied' | 'interrupted';
  redirected?: boolean;
  delivery?: 'sent' | 'unknown' | 'rejected';
  result?: DemoTrial;
  /** Name of the workbook a desktop run delivered into the conversation folder. */
  file?: string;
};

export type DemoSkill = {
  id: string;
  hash?: string;
  version: number;
  summary: string;
  draft?: DemoDraft;
  last?: DemoRunState;
};

export interface RoutinePreview {
  skills: DemoSkill[];
  folder: string;
  site: string;
  next: number;
  timezone: string;
  week: string[];
  revision: string;
  replace?: string;
  job?: import('./cron').CronJobDefinition;
  last?: string;
}
