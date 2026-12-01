// The standalone Clikgate Signing Service (SPEC.md, "The standalone service"): the signing core behind one small
// HTTP server, for backends without a Clikgate server SDK and for organisations that keep signing apart from their
// main servers. It holds no state and reads everything from the environment and the settings file.
//
//   CLIKGATE_SIGNING_KEY, CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY   secret keys or key vault references
//   CLIKGATE_SIGNING_RULES            the path of clikgate-signing.yaml (none: the built-in rules)
//   CLIKGATE_SIGNING_REQUEST_KEY      turns the signing route on: POST /sign
//   CLIKGATE_SIGNING_ALLOWED_IPS      optional: the only addresses the route answers
//   CLIKGATE_SIGNING_TRUSTED_PROXIES  optional: how many proxies of your own stand in front (default 0)
//   CLIKGATE_SIGNING_APPROVER_HEADER  optional: the header in which your sign-in proxy names who is signed in
//   CLIKGATE_API_KEY                  turns the outgoing connection on (no inbound traffic needed)
//   CLIKGATE_BASE_URL                 optional: Clikgate's API address
//   PORT                              default 8080
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createApi, type ClikgateApi } from '../api.js';
import { asciiLower, trimSpaces } from '../bytes.js';
import { approvalPage } from '../approval-page.js';
import { createSigner, type Signer, type SignerOptions, type SigningLogger } from '../engine.js';
import { nodeRoute, readBody, routeHandler, type RouteRequest, type RouteResponse } from '../handler.js';
import { redact } from '../rules-file.js';
import { VERSION } from '../version.js';
import { SigningWorker } from '../worker.js';

export interface ServiceOptions extends SignerOptions {
  /** Default: `PORT`, else 8080. 0 picks a free port. */
  port?: number;
  /** Default `0.0.0.0`. */
  host?: string;
  /** Default: `CLIKGATE_API_KEY`. With it the service connects out to Clikgate. */
  apiKey?: string;
  /** Default: `CLIKGATE_BASE_URL`, else Clikgate's API. */
  baseUrl?: string;
  /** A ready API client (tests). */
  api?: ClikgateApi;
  /** Don't open a port, even for the health check (outgoing connection only). */
  noServer?: boolean;
  /**
   * Default: `CLIKGATE_SIGNING_APPROVER_HEADER`. The header in which the organisation's own sign-in proxy names
   * who is signed in (`X-Forwarded-Email`). The review page then records that name and asks for none. It counts
   * only behind at least one proxy of your own (`trustedProxies`): a header from the open internet names nobody.
   */
  approverHeader?: string;
}

export interface Service {
  signer: Signer;
  /** The HTTP server, when one was opened. */
  server: Server | null;
  worker: SigningWorker | null;
  /** The port the server listens on, or 0. */
  port: number;
  close(): Promise<void>;
}

const SDK = `clikgate-signing-service/${VERSION}`;

interface Prepared {
  signer: Signer;
  api: ClikgateApi | null;
  route: ((request: RouteRequest) => Promise<RouteResponse>) | null;
  page: ((request: RouteRequest & { url: string }) => Promise<RouteResponse>) | null;
  transport: string;
}

/** Who is signed in, as the organisation's own proxy says in the header it was told to use; undefined when nothing says. */
function signedIn(headers: RouteRequest['headers'], header: string | undefined, proxies: number): string | undefined {
  if (header === undefined || header === '' || proxies < 1) return undefined;
  const found = Object.entries(headers).find(([name]) => asciiLower(name) === asciiLower(header))?.[1];
  const value = trimSpaces((Array.isArray(found) ? found[0] : found) ?? '');
  return value === '' ? undefined : value;
}

/** Loads keys and rules and works out how requests will arrive. Throws when the service has nothing to do. */
async function prepare(options: ServiceOptions): Promise<Prepared> {
  const env = options.env ?? process.env;
  const proxies = options.trustedProxies ?? (/^[0-9]$/.test(env.CLIKGATE_SIGNING_TRUSTED_PROXIES ?? '') ? Number(env.CLIKGATE_SIGNING_TRUSTED_PROXIES) : 0);
  const signer = await createSigner({ sdk: SDK, ...options, trustedProxies: proxies });
  if (signer === null) {
    throw new Error('No signing keys are set. Set CLIKGATE_SIGNING_KEY (and CLIKGATE_SIGNING_BACKUP_KEY, CLIKGATE_SIGNING_TEST_KEY), or list key vault references under "keys" in the signing settings file.');
  }
  const apiKey = options.apiKey ?? env.CLIKGATE_API_KEY;
  const api = options.api ?? (apiKey === undefined || apiKey === '' ? null : createApi({ apiKey, ...(options.baseUrl ?? env.CLIKGATE_BASE_URL ? { baseUrl: (options.baseUrl ?? env.CLIKGATE_BASE_URL) as string } : {}), userAgent: `${SDK} (node ${process.versions.node}; ${process.platform} ${process.arch})`, ...(options.fetch ? { fetch: options.fetch } : {}) }));
  const route = signer.hasRequestKey ? routeHandler(signer) : null;
  if (api === null && route === null) {
    throw new Error('The signing service has no way to receive requests. Set CLIKGATE_API_KEY (it connects out to Clikgate) or CLIKGATE_SIGNING_REQUEST_KEY (Clikgate calls POST /sign).');
  }
  if (signer.rules.approval.links !== null && signer.rules.mode === 'approval' && api === null) {
    throw new Error('Approval links need CLIKGATE_API_KEY, so the review page can read the request from Clikgate and hand the decision back.');
  }
  const review = api !== null && signer.rules.approval.links !== null ? approvalPage(signer, api, options.fetch) : null;
  const approverHeader = options.approverHeader ?? env.CLIKGATE_SIGNING_APPROVER_HEADER;
  const page =
    review === null
      ? null
      : (request: RouteRequest & { url: string }): Promise<RouteResponse> => {
          const approver = signedIn(request.headers, approverHeader, proxies);
          return review(approver === undefined ? request : { ...request, approver });
        };
  const transport = api !== null && route !== null ? 'outgoing connection and signing route' : api !== null ? 'outgoing connection' : 'signing route';
  return { signer, api, route, page, transport };
}

const send = (response: ServerResponse, answer: RouteResponse): void => {
  response.writeHead(answer.status, answer.headers);
  response.end(answer.body);
};

const plain = (status: number, body: unknown): RouteResponse => ({ status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }, body: JSON.stringify(body) });

/**
 * Starts the service: the outgoing connection when an API key is set, the signing route (`POST /sign`) when a
 * request key is set, `GET /healthz` always, and the review page (`/approvals`) when approval links are set up.
 */
export async function startService(options: ServiceOptions = {}): Promise<Service> {
  const env = options.env ?? process.env;
  const logger: SigningLogger = options.logger ?? { info: (m) => console.info(m), warn: (m) => console.warn(m), error: (m) => console.error(m) };
  const prepared = await prepare({ ...options, logger });
  const { signer, api, route, page } = prepared;
  const sign = route === null ? null : nodeRoute(signer);

  let server: Server | null = null;
  let port = 0;
  if (options.noServer !== true) {
    server = createServer((request: IncomingMessage, response: ServerResponse) => {
      const path = (request.url ?? '/').split('?')[0];
      if (path === '/healthz') {
        send(response, request.method === 'GET' ? plain(200, { status: 'ok', version: VERSION }) : plain(405, { error: { code: 'method_not_allowed', message: 'Use GET' } }));
      } else if (path === '/sign' && sign !== null) {
        sign(request, response);
      } else if (path === '/approvals' && page !== null) {
        void (async () => {
          try {
            const body = await readBody(request, 16_384);
            send(response, body === null ? plain(413, { error: { code: 'request_too_large', message: 'The request is too large' } }) : await page({ method: request.method ?? '', headers: request.headers, body, url: request.url ?? '/', remoteAddress: request.socket.remoteAddress }));
          } catch {
            send(response, plain(500, { error: { code: 'internal_error', message: 'The page could not be shown' } }));
          }
        })();
      } else {
        send(response, plain(404, { error: { code: 'not_found', message: 'Not found' } }));
      }
    });
    // Slow or stuck clients don't hold connections open
    server.requestTimeout = 30_000;
    server.headersTimeout = 10_000;
    const wanted = options.port ?? (/^[0-9]{1,5}$/.test(env.PORT ?? '') ? Number(env.PORT) : 8080);
    await new Promise<void>((resolve, reject) => {
      (server as Server).once('error', reject);
      (server as Server).listen(wanted, options.host ?? '0.0.0.0', resolve);
    });
    const address = server.address();
    port = typeof address === 'object' && address !== null ? address.port : 0;
  }

  const worker = api === null ? null : new SigningWorker(signer, api, { logger, sdk: SDK });
  signer.announce(prepared.transport);
  worker?.start();
  return {
    signer,
    server,
    worker,
    port,
    async close() {
      await worker?.stop();
      if (server !== null) await new Promise<void>((resolve) => (server as Server).close(() => resolve()));
    },
  };
}

let shared: Promise<Prepared> | null = null;
const once = (options: ServiceOptions): Promise<Prepared> => {
  // One signer per process: later invocations of a warm function reuse it
  shared ??= prepare(options).then((prepared) => {
    prepared.signer.announce('signing route');
    return prepared;
  });
  shared.catch(() => {
    shared = null;
  });
  return shared;
};

interface LambdaEvent {
  // HTTP API and Function URL (payload 2.0)
  requestContext?: { http?: { method?: string; sourceIp?: string }; identity?: { sourceIp?: string } };
  rawPath?: string;
  rawQueryString?: string;
  // REST API (payload 1.0)
  httpMethod?: string;
  path?: string;
  headers?: Record<string, string | undefined> | null;
  body?: string | null;
  isBase64Encoded?: boolean;
}

/**
 * The signing route as an AWS Lambda handler, for a Function URL or API Gateway (HTTP API or REST API). The
 * request key is required; the outgoing connection isn't used, because a function doesn't keep running.
 */
export function lambdaHandler(options: ServiceOptions = {}): (event: LambdaEvent) => Promise<{ statusCode: number; headers: Record<string, string>; body: string }> {
  return async (event) => {
    let answer: RouteResponse;
    try {
      const prepared = await once(options);
      const method = event.requestContext?.http?.method ?? event.httpMethod ?? '';
      const path = event.rawPath ?? event.path ?? '/';
      const body = new Uint8Array(Buffer.from(event.body ?? '', event.isBase64Encoded === true ? 'base64' : 'utf8'));
      const request: RouteRequest = { method, headers: event.headers ?? {}, body, remoteAddress: event.requestContext?.http?.sourceIp ?? event.requestContext?.identity?.sourceIp };
      if (path.endsWith('/healthz')) answer = plain(200, { status: 'ok', version: VERSION });
      else if (path.endsWith('/approvals') && prepared.page !== null) answer = await prepared.page({ ...request, url: `${path}${event.rawQueryString ? `?${event.rawQueryString}` : ''}` });
      else if (prepared.route !== null) answer = await prepared.route(request);
      else answer = plain(401, { error: { code: 'request_key_not_set', message: 'This signing route has no request key set' } });
    } catch (error) {
      console.error(redact(error instanceof Error ? error.message : 'the signing service could not start'));
      answer = plain(500, { error: { code: 'internal_error', message: 'The signing service could not answer' } });
    }
    return { statusCode: answer.status, headers: answer.headers, body: answer.body };
  };
}

interface AzureContext {
  res?: { status: number; headers: Record<string, string>; body: string };
  log?: { error?: (message: string) => void };
}

interface AzureRequest {
  method?: string | null;
  url?: string;
  headers?: Record<string, string | undefined>;
  rawBody?: string;
  bufferBody?: Uint8Array;
}

/**
 * The signing route as an Azure Functions HTTP trigger (the function.json model: `module.exports = azureHandler()`).
 * The caller's address is the last entry of `X-Forwarded-For`, which the platform adds itself.
 */
export function azureHandler(options: ServiceOptions = {}): (context: AzureContext, request: AzureRequest) => Promise<void> {
  return async (context, request) => {
    let answer: RouteResponse;
    try {
      const prepared = await once(options);
      const headers = request.headers ?? {};
      const forwarded = Object.entries(headers).find(([name]) => asciiLower(name) === 'x-forwarded-for')?.[1] ?? '';
      const last = trimSpaces(forwarded.split(',').pop() ?? '');
      // The platform writes IPv4 callers as address:port
      const remoteAddress = /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+:[0-9]+$/.test(last) ? last.slice(0, last.lastIndexOf(':')) : last;
      const body = request.bufferBody ?? new Uint8Array(Buffer.from(request.rawBody ?? '', 'utf8'));
      const url = request.url ?? '/';
      const path = new URL(url, 'https://localhost').pathname;
      const route: RouteRequest = { method: request.method ?? '', headers, body, remoteAddress: remoteAddress === '' ? undefined : remoteAddress };
      if (path.endsWith('/healthz')) answer = plain(200, { status: 'ok', version: VERSION });
      else if (path.endsWith('/approvals') && prepared.page !== null) answer = await prepared.page({ ...route, url: new URL(url, 'https://localhost').pathname + new URL(url, 'https://localhost').search });
      else if (prepared.route !== null) answer = await prepared.route(route);
      else answer = plain(401, { error: { code: 'request_key_not_set', message: 'This signing route has no request key set' } });
    } catch (error) {
      context.log?.error?.(redact(error instanceof Error ? error.message : 'the signing service could not start'));
      answer = plain(500, { error: { code: 'internal_error', message: 'The signing service could not answer' } });
    }
    context.res = { status: answer.status, headers: answer.headers, body: answer.body };
  };
}
