import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import { createHttpHandler } from './http.mjs';
import { createAwsService } from './service.mjs';

let application;

function loadService() {
  application ??= createAwsService().catch(error => {
    application = undefined;
    throw error;
  });
  return application;
}

function trustedOrigin(proof) {
  const expected = Buffer.from(process.env.PLATFORM_ORIGIN_SECRET ?? '');
  const actual = Buffer.from(proof ?? '');
  return expected.length >= 32 && expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function handler(event) {
  try {
    const headers = new Headers(event.headers);
    if (!trustedOrigin(headers.get('x-awsday-origin'))) {
      return { statusCode: 403, headers: { 'cache-control': 'no-store' }, body: 'Forbidden' };
    }
    const hostname = headers.get('x-awsday-host') ?? '';
    if (!/^[a-z0-9][a-z0-9.-]{0,252}$/i.test(hostname) || !event.rawPath?.startsWith('/')) {
      return { statusCode: 400, body: 'Invalid request address' };
    }

    if (event.cookies?.length && !headers.has('cookie')) headers.set('cookie', event.cookies.join('; '));
    const requestDetails = event.requestContext.http;
    const method = requestDetails.method;
    const body = event.body && !['GET', 'HEAD'].includes(method)
      ? Buffer.from(event.body, event.isBase64Encoded ? 'base64' : 'utf8')
      : undefined;
    const query = event.rawQueryString ? '?' + event.rawQueryString : '';
    const url = 'https://' + hostname + event.rawPath + query;
    const request = new Request(url, { method, headers, body });
    const viewerIp = headers.get('x-platform-client-ip');
    const clientIp = viewerIp && isIP(viewerIp) ? viewerIp : requestDetails.sourceIp;
    const stage = process.env.PLATFORM_STAGE_HOST;
    const stageHost = stage === 'auto' && /^[a-z0-9-]+\.cloudfront\.net$/.test(hostname) ? hostname : stage;
    const route = createHttpHandler({
      service: await loadService(),
      publicDomain: process.env.PLATFORM_PUBLIC_DOMAIN || 'awsday.org',
      stageHost,
    });
    const response = await route(request, { clientIp });
    const responseHeaders = Object.fromEntries(response.headers);
    const cookies = response.headers.getSetCookie();
    delete responseHeaders['set-cookie'];

    const data = response.body ? Buffer.from(await response.arrayBuffer()) : null;
    return {
      statusCode: response.status,
      headers: responseHeaders,
      ...(cookies.length ? { cookies } : {}),
      ...(data ? { body: data.toString('base64'), isBase64Encoded: true } : {}),
    };
  } catch (error) {
    console.error('AWS Day request failed', error);
    return {
      statusCode: 500,
      headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
      body: 'The site could not complete this request.',
    };
  }
}
