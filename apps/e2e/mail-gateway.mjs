/** A stand-in email gateway for the browser tests: accepts everything except messages mentioning "bounce". */
import { createServer } from 'node:http';

const received = [];

const server = createServer((request, response) => {
  // Tests read what was sent, to follow the links in it.
  if (request.method === 'GET') return response.end(JSON.stringify(received));
  let body = '';
  request.on('data', (chunk) => (body += chunk));
  request.on('end', () => {
    received.push(JSON.parse(body));
    response.statusCode = body.includes('bounce') ? 422 : 200;
    response.end(JSON.stringify({ id: `fake-${Date.now()}` }));
  });
});
server.listen(Number(process.argv[2]), '127.0.0.1');
