/**
 * Next.js add-on: keeps the click ID (SPEC section 17). Next.js 16 calls request middleware a
 * "proxy" (`proxy.ts`, exporting `proxy`); `middleware.ts` still works but is deprecated.
 *
 * @example
 * // proxy.ts (Next.js 16+)
 * export { clikgateProxy as proxy } from '@clikgate/node/next';
 * export const config = { matcher: ['/((?!_next/|api/webhooks/).*)'] };
 *
 * // app/signup/route.ts
 * import { cookies } from 'next/headers';
 * import { getClickId } from '@clikgate/node/next';
 * const clickId = getClickId(await cookies());
 *
 * // app/api/login/route.ts: the app's Clikgate-Installation header
 * import { headers } from 'next/headers';
 * import { getInstallation } from '@clikgate/node/next';
 * const installation = getInstallation(await headers());
 *
 * @packageDocumentation
 */
import { NextResponse, type NextRequest } from 'next/server.js';
import { ClickIds, consentMarkerHeader, cookieConsented, CONSENT_COOKIE, edgeCountry, CONSENT_COUNTRIES, keptMarkerHeader, type KeepRoute, type KeepRouteOptions, type PersistOptions } from './click-ids.js';
import { installationFromRequest, type Installation } from './installation.js';

export type { Installation } from './installation.js';

/** A cookie store: `request.cookies` or the awaited `cookies()` from `next/headers`. */
export interface CookieStoreLike {
  get(name: string): { value: string } | undefined;
}

/** Options for {@link createClikgateProxy}. */
export interface ClikgateProxyOptions extends PersistOptions {
  /** The click-ID parameter (default `process.env.CLIKGATE_CLICK_ID_PARAM`, else `cgid`). */
  clickIdParam?: string;
  /**
   * Did this visitor allow attribution (SPEC 13.2)? A boolean or a function of the request. Without it, the cookie is
   * used when the web script marked it (`_cg_ok=1`) or when the visitor's country is unknown or outside the EEA, the
   * UK and Switzerland. Without consent the cookie is neither read nor written.
   */
  consent?: boolean | ((request: NextRequest) => boolean);
}

function helpersFor(param?: string): ClickIds {
  const name = param ?? (typeof process !== 'undefined' ? process.env.CLIKGATE_CLICK_ID_PARAM : undefined) ?? 'cgid';
  return new ClickIds(() => name);
}

/**
 * Add the click-ID cookie to an existing response when the request's query string carries a click ID.
 * Use it inside your own proxy.
 *
 * @example
 * export function proxy(request: NextRequest) {
 *   const response = NextResponse.next();
 *   applyClikgate(request, response);
 *   return response;
 * }
 */
export function applyClikgate(request: NextRequest, response: NextResponse, options: ClikgateProxyOptions = {}): string | null {
  const { clickIdParam, consent: consentOption, ...cookie } = options;
  const helpers = helpersFor(clickIdParam);
  const consent = typeof consentOption === 'function' ? !!consentOption(request) : consentOption;
  const fromQuery = request.nextUrl.searchParams.getAll(helpers.paramName).find((v) => helpers.isValid(v)) ?? null;
  if (fromQuery) {
    if (cookieConsented(request.headers, consent)) {
      const secure = cookie.secure ?? request.nextUrl.protocol === 'https:';
      response.headers.append('set-cookie', helpers.cookieHeader(fromQuery, { ...cookie, secure }));
      response.headers.append('set-cookie', keptMarkerHeader({ ...cookie, secure }));
      if (consent === true) response.headers.append('set-cookie', consentMarkerHeader({ ...cookie, secure }));
    }
    return fromQuery;
  }
  return helpers.fromRequest({ url: request.nextUrl.href, headers: request.headers }, { consent });
}

/**
 * Build a proxy (or legacy middleware) function with options.
 *
 * @example
 * export const proxy = createClikgateProxy({ days: 30, clickIdParam: 'ref' });
 */
export function createClikgateProxy(options: ClikgateProxyOptions = {}): (request: NextRequest) => NextResponse {
  return (request) => {
    const response = NextResponse.next();
    applyClikgate(request, response, options);
    return response;
  };
}

/**
 * The ready-made proxy for `proxy.ts`: stores a click ID from the query string in the `_cg_<param>` cookie.
 *
 * @example
 * export { clikgateProxy as proxy } from '@clikgate/node/next';
 */
export const clikgateProxy: (request: NextRequest) => NextResponse = createClikgateProxy();

/**
 * The same function for the deprecated `middleware.ts` (`export { clikgateMiddleware as middleware }`).
 */
export const clikgateMiddleware = clikgateProxy;

/**
 * Read the kept click ID from a cookie store, e.g. `getClickId(await cookies())` in a route handler or
 * server action, or `getClickId(request.cookies)`.
 *
 * @example
 * import { cookies } from 'next/headers';
 * const clickId = getClickId(await cookies());
 */
export function getClickId(
  store: CookieStoreLike,
  clickIdParam?: string,
  options: { consent?: boolean; headers?: HeaderStoreLike | null } = {},
): string | null {
  const helpers = helpersFor(clickIdParam);
  // SPEC 13.2: options.consent, else the _cg_ok marker, else the visitor's country from `headers` (await headers())
  if (options.consent === false) return null;
  if (options.consent === undefined && store.get(CONSENT_COOKIE)?.value !== '1') {
    const country = options.headers ? edgeCountry(options.headers) : null;
    if (country !== null && CONSENT_COUNTRIES.has(country)) return null;
  }
  const value = store.get(helpers.cookieName)?.value;
  return helpers.isValid(value) ? value : null;
}

/**
 * The `/cg/keep` route handler without a client, using the same click-ID parameter as the proxy
 * (`clickIdParam`, else `process.env.CLIKGATE_CLICK_ID_PARAM`, else `cgid`). With a client, use
 * `clikgate.clickIds.keepRoute()` instead.
 *
 * @example
 * // app/cg/keep/route.ts
 * import { keepRoute } from '@clikgate/node/next';
 * export const POST = keepRoute({ days: 90 });
 */
export function keepRoute(options: KeepRouteOptions & { clickIdParam?: string } = {}): KeepRoute {
  const { clickIdParam, ...rest } = options;
  return helpersFor(clickIdParam).keepRoute(rest);
}

/** A header store: the awaited `headers()` from `next/headers`, `request.headers` or a Fetch `Headers`. */
export interface HeaderStoreLike {
  get(name: string): string | null;
}

/**
 * Read the app installation from the `Clikgate-Installation` header, e.g. `getInstallation(await headers())` in a
 * route handler or server action, or `getInstallation(request.headers)`. `null` when it is missing or invalid.
 *
 * @example
 * import { headers } from 'next/headers';
 * const user = await requireSignedInUser();          // your own sign-in check first
 * const installation = getInstallation(await headers());
 * if (installation) await clikgate.identifyUser({ ...installation, customerId: user.id });
 */
export function getInstallation(store: HeaderStoreLike | null | undefined): Installation | null {
  return store ? installationFromRequest({ headers: store }) : null;
}
