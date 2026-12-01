// The review page (SPEC.md, "Approval links"): the page an approver opens from the link the signer sent. It is
// served by the organisation's own server (or the standalone service), shows the whole message as it would be
// signed, and turns the approver's decision into a token for Clikgate to carry back to a signer.
//
// Opening the link never decides anything: only the form's POST does, so link previews and scanners are harmless.
import type { ClikgateApi } from './api.js';
import { decisionToken, readToken, type FetchLike } from './approval.js';
import { hexEncode, sha256 } from './bytes.js';
import { isCanonicalObject, type CanonicalObject, type CanonicalValue } from './canonical.js';
import { documentsDigest, readMessageDocument, type MessageDocument } from './document.js';
import type { Signer } from './engine.js';
import type { RouteRequest, RouteResponse } from './handler.js';
import { readRequest, type SigningRequest } from './request.js';

const escape = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  // The link holds a token: it must not travel on in a Referer header
  'Referrer-Policy': 'no-referrer',
};

const STYLE =
  'body{font:16px/1.5 system-ui,sans-serif;margin:0 auto;max-width:760px;padding:16px;color:#111;background:#fff}h1{font-size:22px}h2{font-size:18px;margin-top:28px}' +
  'table{border-collapse:collapse;width:100%}td,th{border:1px solid #ccc;padding:6px 8px;text-align:left;vertical-align:top;word-break:break-word}' +
  'code{font-size:14px}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}';

const page = (status: number, title: string, body: string): RouteResponse => ({
  status,
  headers: { ...HEADERS },
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><h1>${escape(title)}</h1>${body}</body></html>`,
});

const time = (seconds: number | null): string => (seconds === null ? 'none' : new Date(seconds * 1000).toISOString().replace('.000Z', 'Z'));

/** Every action in a layout, with where it is. */
function actions(value: CanonicalValue, path: string, out: Array<{ path: string; action: CanonicalObject }>): void {
  if (Array.isArray(value)) value.forEach((item, index) => actions(item, `${path}/${index}`, out));
  else if (isCanonicalObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'action' || key === 'tap_action') && isCanonicalObject(item)) out.push({ path: `${path}/${key}`, action: item });
      else actions(item, `${path}/${key}`, out);
    }
  }
}

function describe(action: CanonicalObject, links: CanonicalValue | undefined): string {
  const type = String(action.type);
  if (type === 'deep_link') {
    const fallback = isCanonicalObject(action.fallback) ? ` (if the app doesn't know it: ${String(action.fallback.path ?? action.fallback.url)})` : '';
    return `Opens the app page ${String(action.path)}${fallback}`;
  }
  if (type === 'web') return `Opens the web page ${String(action.url)}`;
  if (type === 'clikgate_link') {
    const link = isCanonicalObject(links) ? links[String(action.link_id)] : undefined;
    const deep = isCanonicalObject(link) && isCanonicalObject(link.deep_link) ? `the app page ${String(link.deep_link.path)} with ${JSON.stringify(link.deep_link.data)}` : null;
    const web = isCanonicalObject(link) && typeof link.web_url === 'string' ? `the web page ${link.web_url}` : null;
    return `Opens a Clikgate link: ${[deep, web].filter((item) => item !== null).join(', or ') || 'no destination listed'}`;
  }
  if (type === 'custom') return `Runs your app's own action ${String(action.key)} with ${JSON.stringify(action.values ?? {})}`;
  if (type === 'message') return `Shows another in-app message (${String(action.message_id)})`;
  if (type === 'referral_invite') return 'Opens the referral share sheet';
  if (type === 'close') return 'Closes the message';
  return `Unknown action: ${type}`;
}

const IMAGE_TYPES = ['image/png', 'image/webp', 'image/jpeg', 'image/gif'];

async function images(document: MessageDocument, urls: CanonicalValue | undefined, fetch: FetchLike | undefined): Promise<string> {
  const assets = document.message.assets;
  if (!isCanonicalObject(assets) || Object.keys(assets).length === 0) return '<p>No images.</p>';
  const rows: string[] = [];
  let shown = 0;
  for (const [id, asset] of Object.entries(assets)) {
    const variants = isCanonicalObject(asset) && isCanonicalObject(asset.variants) ? Object.entries(asset.variants) : [];
    // The largest variant is the one to look at
    const best = variants.sort((a, b) => Number(isCanonicalObject(b[1]) ? b[1].bytes : 0) - Number(isCanonicalObject(a[1]) ? a[1].bytes : 0))[0];
    const variant = best !== undefined && isCanonicalObject(best[1]) ? best[1] : null;
    const checksum = variant !== null && typeof variant.sha256 === 'string' ? variant.sha256 : '';
    const address = isCanonicalObject(urls) && typeof urls[checksum] === 'string' ? (urls[checksum] as string) : null;
    let picture = '<span class="warn">Not shown: no address was given for this image.</span>';
    if (address !== null && fetch !== undefined && shown < 12 && /^https:\/\//.test(address)) {
      shown += 1;
      try {
        const response = await fetch(address, { method: 'GET', headers: {}, timeoutMs: 10_000 });
        const bytes = response.status === 200 && response.bytes !== undefined ? await response.bytes() : null;
        const type = variant !== null && typeof variant.content_type === 'string' && IMAGE_TYPES.includes(variant.content_type) ? variant.content_type : null;
        // Only the bytes with the signed checksum are the image phones will show
        if (bytes !== null && type !== null && bytes.length <= 1_048_576 && hexEncode(sha256(bytes)) === checksum) {
          picture = `<img alt="" src="data:${type};base64,${Buffer.from(bytes).toString('base64')}">`;
        } else {
          picture = '<span class="warn">Not shown: what Clikgate served for this image does not match the checksum that would be signed.</span>';
        }
      } catch {
        picture = "<span class=\"warn\">Not shown: the image couldn't be fetched.</span>";
      }
    }
    rows.push(`<tr><td><code>${escape(id)}</code><br><code>${escape(checksum)}</code></td><td>${picture}</td></tr>`);
  }
  return `<table><tr><th>Image and checksum</th><th>Picture</th></tr>${rows.join('')}</table>`;
}

async function summary(request: SigningRequest, fetch: FetchLike | undefined): Promise<string> {
  const who = request.publisher.type === 'user' ? `${request.publisher.email ?? ''} (${request.publisher.role ?? ''})` : `API key ${request.publisher.api_key_prefix ?? ''}`;
  const approved = request.approver === null ? 'nobody' : `${request.approver.email ?? request.approver.api_key_prefix ?? ''} (${request.approver.role ?? ''})`;
  const name = typeof request.info.message_name === 'string' ? request.info.message_name : request.id;
  let html = `<table><tr><th>Message</th><td>${escape(name)}</td></tr><tr><th>Mode</th><td>${escape(request.mode)}</td></tr><tr><th>Published in Clikgate by</th><td>${escape(who)}</td></tr><tr><th>Approved in Clikgate by</th><td>${escape(approved)}</td></tr></table><p>The names above are what Clikgate reports. Everything below is exactly what would be signed.</p>`;
  for (let index = 0; index < request.documents.length; index += 1) {
    const read = readMessageDocument(request.documents[index] as string);
    if (!read.ok) {
      html += `<h2>Version ${index + 1}</h2><p class="warn">This part can't be read and would not be signed.</p>`;
      continue;
    }
    const d = read.document;
    const apps = d.apps === 'all' ? 'every app' : d.apps.map((app) => `${app.identifier} (${app.platform})`).join(', ');
    html += `<h2>${escape(d.variant === null ? 'The message' : `Variant ${d.variant}`)}</h2><table><tr><th>Shows in</th><td>${escape(apps)}</td></tr><tr><th>From</th><td>${escape(time(d.not_before))}</td></tr><tr><th>Until</th><td>${escape(time(d.not_after))}</td></tr><tr><th>Format and place</th><td>${escape(String(d.message.format ?? ''))} ${escape(String(d.message.place_key ?? d.message.screen ?? ''))}</td></tr></table>`;
    const translations = isCanonicalObject(d.message.translations) ? d.message.translations : {};
    for (const [language, texts] of Object.entries(translations)) {
      const rows = isCanonicalObject(texts) ? Object.entries(texts).map(([id, text]) => `<tr><td><code>${escape(id)}</code></td><td>${escape(String(text))}</td></tr>`) : [];
      html += `<h2>Text: ${escape(language)}</h2><table>${rows.join('')}</table>`;
    }
    const found: Array<{ path: string; action: CanonicalObject }> = [];
    actions(d.message.content ?? null, '', found);
    html += `<h2>Buttons and taps</h2>${found.length === 0 ? '<p>None.</p>' : `<table>${found.map((item) => `<tr><td><code>${escape(item.path)}</code></td><td>${escape(describe(item.action, d.message.links))}</td></tr>`).join('')}</table>`}`;
    html += `<h2>Images</h2>${await images(d, request.info.asset_urls as CanonicalValue | undefined, fetch)}`;
  }
  return html;
}

const query = (text: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(text)) out[name] = value;
  return out;
};

/**
 * The review page's handler, for the address in `approval.links.base_url`. GET with `?token=` shows the request;
 * POST (the page's own form) records the decision. `url` is the request's path and query.
 */
export function approvalPage(signer: Signer, api: ClikgateApi, fetch?: FetchLike): (request: RouteRequest & { url: string }) => Promise<RouteResponse> {
  return async (request) => {
    const method = request.method.toUpperCase();
    if (method !== 'GET' && method !== 'POST') return { ...page(405, 'Not available', ''), headers: { ...HEADERS, Allow: 'GET, POST' } };
    const form = method === 'POST' ? query(new TextDecoder().decode(request.body.subarray(0, 16_384))) : {};
    const token = method === 'POST' ? form.token : query(request.url.includes('?') ? request.url.slice(request.url.indexOf('?') + 1) : '').token;
    const link = token === undefined ? null : readToken(token, signer.publicKeys());
    if (link === null || link.type !== 'approval_link' || typeof link.request_id !== 'string' || typeof link.expires_at !== 'number') {
      return page(403, 'This link is not valid', '<p>Ask for a new approval link.</p>');
    }
    if (link.expires_at < signer.nowSeconds()) return page(403, 'This link has expired', '<p>Ask the publisher to publish the message again.</p>');
    let read;
    try {
      read = readRequest(await api.getRequest(link.request_id));
    } catch {
      return page(502, "The message couldn't be loaded", '<p>Clikgate did not return the request. It may already be signed, refused or cancelled.</p>');
    }
    if (!read.ok) return page(502, "The message couldn't be loaded", '<p>Clikgate returned a request that cannot be read.</p>');
    const digest = documentsDigest(read.request.documents);
    // The link was made for one exact content. Anything else is not what was sent for approval
    if (digest !== link.documents_sha256) return page(409, 'The message has changed', '<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>');
    if (method === 'GET') {
      const body = `${await summary(read.request, fetch)}<h2>Your decision</h2><form method="post"><input type="hidden" name="token" value="${escape(token as string)}"><p><label>Your name or email, for your organisation's records<br><input name="approver" maxlength="200" required></label></p><p><button name="decision" value="approved">Approve and sign</button><button name="decision" value="refused">Refuse</button></p></form>`;
      return page(200, 'Approve an in-app message', body);
    }
    const decision = form.decision === 'approved' ? 'approved' : form.decision === 'refused' ? 'refused' : null;
    const key = signer.signingKeys(read.request.mode)[0];
    if (decision === null || key === undefined) return page(400, 'Nothing was recorded', '<p>Choose Approve or Refuse.</p>');
    try {
      await api.submitApproval(read.request.id, await decisionToken(key, read.request.id, digest, decision, form.approver ?? '', signer.nowSeconds()));
    } catch {
      return page(502, 'Your decision was not recorded', '<p>Clikgate could not be reached. Try again.</p>');
    }
    return page(200, decision === 'approved' ? 'Approved' : 'Refused', decision === 'approved' ? '<p>Your signing service will now sign the message.</p>' : '<p>The message will not be signed.</p>');
  };
}
