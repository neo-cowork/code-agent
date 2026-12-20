import { createServer } from 'node:http';

// No upstream, credentials, or unsigned cloud config. Exercise the built-in
// offline fallback, but return a valid no-update result to avoid OSS fallback.
const server = createServer((req, res) => {
  const update = req.method === 'GET' && req.url.split('?')[0] === '/api/update';
  res.writeHead(update ? 200 : 503, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(update ? { success: true, hasUpdate: false } : { success: false }));
});
server.listen(0, '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}`);
});
