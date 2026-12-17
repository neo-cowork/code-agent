import { batch } from './run';
import { APPROVAL } from './record';

batch(process.argv.slice(2)).then(results => {
  if (results.some(r => !r.success)) process.exitCode = 1;
}).catch(error => {
  const message = error instanceof Error ? error.message : '';
  console.error(message.startsWith(APPROVAL) || ['cap exceeded', 'missing or corrupt ledger', 'offline endpoint not loopback',
    'prompt preparation failed', 'invalid PCM', 'invalid manifest', 'invalid cap',
    'invalid recording options', 'clip exceeds limit', 'invalid policy',
    'no matching cells', 'conflicting modes', 'invalid task', 'output inside repository'].includes(message) ? message : 'Experiment stopped. Check flags, inputs and exclusive output access.');
  process.exitCode = 1;
});
