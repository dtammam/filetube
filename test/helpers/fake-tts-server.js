'use strict';

// A fake OpenAI-compatible TTS server in its OWN process (v1.416.1): it answers
// GET /v1/models at once even while the test's event loop is blocked, which an
// in-process http.createServer cannot. Prints its port, then one line per hit.
const http = require('node:http');

const server = http.createServer((req, res) => {
  process.stdout.write(`hit ${req.method} ${req.url}\n`);
  res.setHeader('Content-Type', 'application/json');
  res.end('{"object":"list","data":[]}');
});
server.listen(0, '127.0.0.1', () => process.stdout.write(`port ${server.address().port}\n`));
process.on('disconnect', () => process.exit(0)); // never outlive the test
