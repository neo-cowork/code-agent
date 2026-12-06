import { z } from 'zod';
import { IPC_DOMAINS } from '../domains';
import { channelSchema, IPCResponseSchema } from './core';

export const JEV_JUDGE_WINDOW_DAYS = 14;

const request = <Action extends string>(action: Action) => z.object({
  action: z.literal(action),
  payload: z.undefined().optional(),
  requestId: z.string().optional(),
});

const usersRequest = request('listSettingsUsers');
const entitlementsRequest = request('listSettingsEntitlements');
const relaysRequest = request('listSettingsRelays');
const protocol = z.enum(['openai', 'claude']);
const billing = z.enum(['unknown', 'payg', 'plan', 'free']);
const relayId = z.string().trim().regex(/^custom-[a-z0-9][a-z0-9-]*$/i);
const required = z.string().trim().min(1);

const relayFields = z.object({
  id: relayId,
  displayName: required,
  baseUrl: required,
  credentialName: required,
  requiredCapability: z.string().trim(),
  protocol,
  billing,
  models: z.string(),
});

const updateRequest = z.object({
  action: z.literal('updateAdminSettings'),
  requestId: z.string().optional(),
  payload: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('access'), userId: z.string().trim().uuid(), enabled: z.boolean() }),
    relayFields.extend({ kind: z.literal('save') }),
    z.object({ kind: z.literal('toggle'), id: required, enabled: z.boolean() }),
    z.object({ kind: z.literal('delete'), id: required }),
  ]),
});

const numberOrString = z.union([z.number(), z.string()]);
const passRate = z.object({ rate: z.number().nullable(), turns: z.number() }).nullable();
const usersData = z.object({
  users: z.array(z.object({
    userId: z.string(),
    sessions: z.number(),
    errors: z.number(),
    tokens: numberOrString,
    cost: numberOrString,
    toolCalls: numberOrString,
    lastSeen: z.string(),
    signal: passRate,
    sample: passRate,
  })),
  qualityStatus: z.enum(['ok', 'partial', 'unavailable']),
  usage: z.discriminatedUnion('status', [
    z.object({ status: z.literal('unavailable') }),
    z.object({
      status: z.literal('ok'),
      today: z.object({ calls: z.number(), costUsd: z.number() }),
      rows: z.array(z.object({
        day: z.string(),
        total_calls: numberOrString,
        total_est_cost_usd: numberOrString,
        active_users: numberOrString,
      })),
    }),
  ]),
});

const entitlementsData = z.object({
  entitlements: z.array(z.object({
    userId: z.string(),
    status: z.enum(['active', 'trial', 'expired', 'revoked']),
    plan: z.string(),
    sharedRelay: z.boolean(),
    wildcard: z.boolean(),
    updatedAt: z.string(),
  })),
});

const relaysData = z.object({
  relays: z.array(relayFields.extend({
    id: z.string(),
    models: z.array(z.object({ id: z.string(), label: z.string().optional() })),
    enabled: z.boolean(),
  })),
});

const updateData = z.object({ saved: z.literal(true) });

export const adminSettingsRequests = [usersRequest, entitlementsRequest, relaysRequest, updateRequest] as const;
export const adminSettingsResults = [usersData, entitlementsData, relaysData, updateData] as const;
export const AdminSettingsSchemas = {
  USERS: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: usersRequest, response: IPCResponseSchema(usersData) }),
  ENTITLEMENTS: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: entitlementsRequest, response: IPCResponseSchema(entitlementsData) }),
  RELAYS: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: relaysRequest, response: IPCResponseSchema(relaysData) }),
  UPDATE: channelSchema({ channel: IPC_DOMAINS.ADMIN, payload: updateRequest, response: IPCResponseSchema(updateData) }),
} as const;

export type AdminSettingsUpdate = z.infer<typeof updateRequest>['payload'];
export type AdminUsersData = z.infer<typeof usersData>;
export type AdminEntitlementsData = z.infer<typeof entitlementsData>;
export type AdminRelaysData = z.infer<typeof relaysData>;
