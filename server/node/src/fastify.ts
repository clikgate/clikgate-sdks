/**
 * Fastify plugin: keeps the click ID (SPEC section 17). Works with Fastify 5 (Node 20+).
 *
 * @example
 * import Fastify from 'fastify';
 * import { Clikgate } from '@clikgate/node';
 * import { clikgatePlugin } from '@clikgate/node/fastify';
 *
 * const clikgate = new Clikgate();
 * const app = Fastify();
 * await app.register(clikgatePlugin, { client: clikgate });
 * app.post('/signup', async (request) => {
 *   const clickId = request.clikgate.clickId;
 * });
 *
 * @packageDocumentation
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { clickIds as defaultClickIds, type PersistOptions } from './click-ids.js';
import type { Clikgate } from './client.js';
import { installationFromRequest, type Installation } from './installation.js';

/** What the plugin puts on the request. */
export interface ClikgateRequestContext {
  /** The click ID, or `null`. */
  clickId: string | null;
  /** The app installation from the `Clikgate-Installation` header; `null` when it is missing or invalid. */
  installation: Installation | null;
}

declare module 'fastify' {
  interface FastifyRequest {
    /** Set by `clikgatePlugin` from `@clikgate/node/fastify`. */
    clikgate: ClikgateRequestContext;
  }
}

/** Plugin options. */
export interface ClikgatePluginOptions extends PersistOptions {
  /** The client (for the organisation's click-ID parameter). Optional: without it, `cgid`. */
  client?: Clikgate;
  /** Write the cookie when the click ID arrives in the query string (default true). */
  persist?: boolean;
  /**
   * Did this visitor allow attribution (SPEC 13.2)? A boolean or a function of the request. Without it, the cookie is
   * used when the web script marked it (`_cg_ok=1`) or when the visitor's country is unknown or outside the EEA, the
   * UK and Switzerland. Without consent the cookie is neither read nor written.
   */
  consent?: boolean | ((request: FastifyRequest) => boolean);
}

const plugin: FastifyPluginAsync<ClikgatePluginOptions> = async (fastify, options) => {
  const { client, persist, consent: consentOption, ...cookie } = options;
  const helpers = client ? client.clickIds : defaultClickIds;
  if (client) void client.config().catch(() => undefined);
  // v5: reference-type decorators must start as null and be set per request
  fastify.decorateRequest('clikgate', null as unknown as ClikgateRequestContext);
  fastify.addHook('onRequest', async (request, reply) => {
    const consent = typeof consentOption === 'function' ? !!consentOption(request) : consentOption;
    const like = { url: request.url, headers: request.headers };
    const clickId = helpers.fromRequest(like, { consent });
    request.clikgate = { clickId, installation: installationFromRequest(request) };
    if (clickId && persist !== false && helpers.cookieAllowed(like, consent)) {
      const url = new URL(request.url, 'http://localhost');
      if (url.searchParams.getAll(helpers.paramName).includes(clickId)) helpers.persist(reply, clickId, consent === true ? { ...cookie, consent } : cookie);
    }
  });
};

// What fastify-plugin does, without the dependency: share decorators and hooks with the parent scope.
const meta = plugin as unknown as Record<symbol, unknown>;
meta[Symbol.for('skip-override')] = true;
meta[Symbol.for('fastify.display-name')] = '@clikgate/node/fastify';
meta[Symbol.for('plugin-meta')] = { name: '@clikgate/node/fastify', fastify: '>=5' };

/**
 * Fastify plugin: sets `request.clikgate.clickId` and `request.clikgate.installation`, and keeps a click ID from the query string in the
 * `_cg_<param>` cookie.
 *
 * @example
 * await app.register(clikgatePlugin, { client: clikgate, days: 30 });
 */
export const clikgatePlugin: FastifyPluginAsync<ClikgatePluginOptions> = plugin;
export default clikgatePlugin;
