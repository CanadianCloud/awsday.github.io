import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { randomBytes } from 'node:crypto';
import { createHttpHandler } from './http.mjs';
import { createMemoryStore, createService } from './service.mjs';

const host = '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const admins = (process.env.PLATFORM_ADMIN_EMAILS ?? 'organizer@example.com')
  .split(',').map(email => email.trim()).filter(Boolean);
const service = createService({
  store: createMemoryStore(),
  mailer: { async send({ to, subject, body }) { console.log('Preview email to', to, subject, '\n' + body); } },
  admins,
  masterAdminEmail: process.env.PLATFORM_MASTER_ADMIN_EMAIL,
  loginSecret: randomBytes(32).toString('hex'),
  secureCookies: false,
});
const route = createHttpHandler({ service, preview: true });

createServer(async (incoming, outgoing) => {
  try {
    const address = incoming.headers.host || host + ':' + port;
    const method = incoming.method || 'GET';
    const body = ['GET', 'HEAD'].includes(method) ? undefined : Readable.toWeb(incoming);
    const request = new Request('http://' + address + incoming.url, {
      method,
      headers: incoming.headers,
      ...(body ? { body, duplex: 'half' } : {}),
    });
    const response = await route(request, { clientIp: incoming.socket.remoteAddress });
    const headers = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    if (cookies.length) headers['set-cookie'] = cookies;
    outgoing.writeHead(response.status, headers);
    if (response.body) await pipeline(Readable.fromWeb(response.body), outgoing);
    else outgoing.end();
  } catch (error) {
    console.error('AWS Day preview request failed', error);
    if (outgoing.headersSent) outgoing.destroy();
    else outgoing.writeHead(500).end('The preview could not complete this request.');
  }
}).listen(port, host, () => console.log('AWS Day preview: http://' + host + ':' + port + '/'));
