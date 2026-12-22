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
};

export type DemoSkill = {
  id: string;
  hash?: string;
  version: number;
  summary: string;
  draft?: DemoDraft;
  last?: DemoRunState;
};
