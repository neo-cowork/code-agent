import { batch } from './run';

batch(process.argv.slice(2)).then(results => {
  if (results.some(r => !r.success)) process.exitCode = 1;
}).catch(error => {
  const message = error instanceof Error ? error.message : '';
  console.error(['cap exceeded', 'missing or corrupt ledger'].includes(message) ? message : 'Experiment stopped. Check flags, inputs and exclusive output access.');
  process.exitCode = 1;
});
