import { defineConfig } from '@playwright/test';
import wakeRole from './playwright.wake-role.config';

// Same seeded role and local model as the wake suite, for the chat-suggestion flows.
export default defineConfig({ ...wakeRole, testMatch: ['**/role-chat-proposal.flow.ts'] });
