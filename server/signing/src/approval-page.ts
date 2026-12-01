// The review page (SPEC.md, "Approval links"): the page an approver opens from the link the signer sent. It is
// served by the organisation's own server (or the standalone service), shows everything that would be signed,
// and turns the approver's decision into a token for Clikgate to carry back to a signer.
//
// Opening the link never decides anything: only the form's POST does, so link previews and scanners are harmless.
// When something that would be signed can't be shown (an image that can't be fetched, a part that can't be read),
// the page says so and offers no approval: nobody approves what they couldn't see.
import { domainAllowed, readHttpsAppLink, readWebAddress } from './address.js';
import { nodeFetch, type ClikgateApi } from './api.js';
import { decisionToken, readSignedToken, type FetchLike } from './approval.js';
import { asciiLower, firstCodePoints, hexEncode, sha256 } from './bytes.js';
import { entriesOf, isCanonicalObject, keysOf, type CanonicalObject, type CanonicalValue } from './canonical.js';
import { documentsDigest, readMessageDocument, type MessageDocument, type Mode } from './document.js';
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
  'code,pre{font-size:14px}pre{white-space:pre-wrap;word-break:break-all}img{max-width:240px;max-height:240px;display:block}.warn{color:#a40000}button{font-size:16px;padding:10px 18px;margin-right:12px}input{font-size:16px;padding:8px;width:100%;box-sizing:border-box}';

const page = (status: number, title: string, body: string): RouteResponse => ({
  status,
  headers: { ...HEADERS },
  body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title><style>${STYLE}</style></head><body><h1>${escape(title)}</h1>${body}</body></html>`,
});

const time = (seconds: number | null): string => (seconds === null ? 'none' : new Date(seconds * 1000).toISOString().replace('.000Z', 'Z'));
const row = (name: string, value: string): string => `<tr><th>${escape(name)}</th><td>${value}</td></tr>`;
const code = (value: string): string => `<code>${escape(value)}</code>`;
const json = (value: CanonicalValue | undefined): string => (value === undefined ? '' : JSON.stringify(value));

/** Every action in a layout, with where it is. */
function actions(value: CanonicalValue, path: string, out: Array<{ path: string; action: CanonicalObject }>): void {
  if (Array.isArray(value)) value.forEach((item, index) => actions(item, `${path}/${index}`, out));
  else if (isCanonicalObject(value)) {
    for (const [key, item] of entriesOf(value)) {
      if ((key === 'action' || key === 'tap_action') && isCanonicalObject(item)) out.push({ path: `${path}/${key}`, action: item });
      else actions(item, `${path}/${key}`, out);
    }
  }
}

/** Every text of the app's own that a layout names (`translation_key`), with where it is. */
function translationKeys(value: CanonicalValue, path: string, out: Array<{ path: string; key: string }>): void {
  if (Array.isArray(value)) value.forEach((item, index) => translationKeys(item, `${path}/${index}`, out));
  else if (isCanonicalObject(value)) {
    for (const [key, item] of entriesOf(value)) {
      if (key === 'translation_key' && typeof item === 'string') out.push({ path: `${path}/${key}`, key: item });
      else translationKeys(item, `${path}/${key}`, out);
    }
  }
}

/** A part of an action as the page prints it: the text itself, and never the word a missing value turns into. */
const said = (value: CanonicalValue | undefined): string => (typeof value === 'string' ? value : '(not given)');

/**
 * A page of the app as a button names it. An app link in its web form opens the page that its path and parameters
 * name, whatever its host: the page says both, so nobody takes it for a web page.
 */
function appPage(value: CanonicalValue | undefined): string {
  if (typeof value !== 'string') return 'an app page (not given)';
  if (value.startsWith('https://')) {
    const link = readHttpsAppLink(value);
    return link.ok ? `the app page ${link.value.path} (written as the app link ${value})` : `the app link ${value}`;
  }
  return `the app page ${value}`;
}

function describe(action: CanonicalObject, links: CanonicalValue | undefined): string {
  const type = said(action.type);
  if (type === 'deep_link') {
    const other = isCanonicalObject(action.fallback) ? action.fallback : null;
    const fallback = other === null ? '' : ` (if the app doesn't know it: ${typeof other.url === 'string' ? `the web page ${other.url}` : appPage(other.path)})`;
    return `Opens ${appPage(action.path)}${fallback}`;
  }
  if (type === 'web') return `Opens the web page ${said(action.url)}`;
  if (type === 'clikgate_link') {
    const link = isCanonicalObject(links) ? links[said(action.link_id)] : undefined;
    const data = isCanonicalObject(link) && isCanonicalObject(link.deep_link) && isCanonicalObject(link.deep_link.data) ? link.deep_link.data : null;
    const deep = isCanonicalObject(link) && isCanonicalObject(link.deep_link) ? `${appPage(link.deep_link.path)}${data === null || keysOf(data).length === 0 ? '' : ` with ${json(data)}`}` : null;
    const web = isCanonicalObject(link) && typeof link.web_url === 'string' ? `the web page ${link.web_url}` : null;
    return `Opens a Clikgate link: ${[deep, web].filter((item) => item !== null).join(', or ') || 'no destination listed'}`;
  }
  if (type === 'custom') return `Runs your app's own action ${said(action.key)} with ${json(action.values ?? {})}`;
  if (type === 'message') return `Shows another in-app message (${said(action.message_id)})`;
  if (type === 'referral_invite') return 'Opens the referral share sheet. What it shares is decided by Clikgate when it is tapped, and is not signed';
  if (type === 'close') return 'Closes the message';
  return `Unknown action: ${type}`;
}

const IMAGE_TYPES = ['image/png', 'image/webp', 'image/jpeg', 'image/gif'];
/** The most pictures one page fetches, and the most bytes it reads for each. */
const MAX_PICTURES = 12;
const MAX_PICTURE_BYTES = 1_048_576;

interface Shown {
  html: string;
  /** False when something that would be signed couldn't be shown. */
  complete: boolean;
}

/** Fetches and checks pictures for a page: each distinct checksum once, only from the hosts the settings list. */
class Pictures {
  private readonly done = new Map<string, string>();
  private fetched = 0;
  complete = true;

  constructor(
    private readonly signer: Signer,
    private readonly urls: CanonicalValue | undefined,
    private readonly fetch: FetchLike,
  ) {}

  private missing(why: string): string {
    this.complete = false;
    return `<span class="warn">Not shown: ${escape(why)}</span>`;
  }

  private async load(checksum: string, type: string | null): Promise<string> {
    const address = isCanonicalObject(this.urls) && typeof this.urls[checksum] === 'string' ? (this.urls[checksum] as string) : null;
    if (type === null) return this.missing('this is not a kind of picture the page can show.');
    if (address === null) return this.missing('Clikgate gave no address for this picture.');
    const hosts = this.signer.rules.approval.links?.imageHosts ?? [];
    const read = readWebAddress(address);
    if (!read.ok || !domainAllowed(read.value.host, hosts)) {
      return this.missing(`its address is not on a host listed under approval.links.image_hosts in your signing settings${read.ok ? ` (${read.value.host})` : ''}.`);
    }
    if (this.fetched >= MAX_PICTURES) return this.missing(`this page shows at most ${MAX_PICTURES} pictures.`);
    this.fetched += 1;
    try {
      const response = await this.fetch(address, { method: 'GET', headers: {}, timeoutMs: 10_000, maxBytes: MAX_PICTURE_BYTES });
      const bytes = response.status === 200 && response.bytes !== undefined ? await response.bytes() : null;
      // Only the bytes with the signed checksum are the picture phones will show
      if (bytes === null || bytes.length > MAX_PICTURE_BYTES || hexEncode(sha256(bytes)) !== checksum) return this.missing('what was served for this picture does not match the checksum that would be signed.');
      return `<img alt="" src="data:${type};base64,${Buffer.from(bytes).toString('base64')}">`;
    } catch {
      return this.missing("the picture couldn't be fetched, or is larger than 1 MB.");
    }
  }

  async show(checksum: string, type: string | null): Promise<string> {
    const earlier = this.done.get(checksum);
    if (earlier !== undefined) return earlier;
    const html = await this.load(checksum, type);
    this.done.set(checksum, html);
    return html;
  }
}

/** Every variant of every image: one picture for each distinct checksum, with the sizes that use it. */
async function images(document: MessageDocument, pictures: Pictures): Promise<string> {
  const assets = document.message.assets;
  if (!isCanonicalObject(assets) || entriesOf(assets).length === 0) return '<p>No images.</p>';
  const rows: string[] = [];
  for (const [id, asset] of entriesOf(assets)) {
    const variants = isCanonicalObject(asset) && isCanonicalObject(asset.variants) ? entriesOf(asset.variants) : [];
    const byChecksum = new Map<string, { type: string | null; sizes: string[] }>();
    for (const [density, variant] of variants) {
      const checksum = isCanonicalObject(variant) && typeof variant.sha256 === 'string' ? variant.sha256 : '';
      const type = isCanonicalObject(variant) && typeof variant.content_type === 'string' && IMAGE_TYPES.includes(variant.content_type) ? variant.content_type : null;
      const entry = byChecksum.get(checksum) ?? { type, sizes: [] };
      entry.sizes.push(density);
      byChecksum.set(checksum, entry);
    }
    if (byChecksum.size === 0) {
      pictures.complete = false;
      rows.push(`<tr><td>${code(id)}</td><td><span class="warn">Not shown: this image lists no picture.</span></td></tr>`);
    }
    for (const [checksum, entry] of byChecksum) {
      rows.push(`<tr><td>${code(id)}<br>Sizes: ${escape(entry.sizes.join(', '))}<br>${code(checksum)}</td><td>${await pictures.show(checksum, entry.type)}</td></tr>`);
    }
  }
  return `<table><tr><th>Image, the sizes that show this picture, and its checksum</th><th>Picture</th></tr>${rows.join('')}</table>`;
}

const KNOWN_PARTS = ['assets', 'content', 'image_overrides', 'links', 'placeholder_fallbacks', 'translations'];
/** The most characters of a document's own text the page prints. */
const MAX_RAW_CHARACTERS = 200_000;

async function summary(request: SigningRequest, mode: Mode, pictures: Pictures): Promise<Shown> {
  const who = request.publisher.type === 'user' ? `${request.publisher.email ?? ''} (${request.publisher.role ?? ''})` : `API key ${request.publisher.api_key_prefix ?? ''}`;
  const approved = request.approver === null ? 'nobody' : `${request.approver.email ?? request.approver.api_key_prefix ?? ''} (${request.approver.role ?? ''})`;
  const name = typeof request.info.message_name === 'string' ? request.info.message_name : request.id;
  let complete = true;
  let html = `<table>${row('Message, as Clikgate names it', escape(name))}${row('Published in Clikgate by', escape(who))}${row('Approved in Clikgate by', escape(approved))}</table><p>The three lines above are what Clikgate reports. Everything below is read from what would be signed.</p>`;
  for (let index = 0; index < request.documents.length; index += 1) {
    const text = request.documents[index] as string;
    const read = readMessageDocument(text, 'request');
    if (!read.ok || read.document.mode !== mode) {
      complete = false;
      html += `<h2>Part ${index + 1}</h2><p class="warn">This part can't be read, or isn't a ${escape(mode)} message. It would not be signed.</p>`;
      continue;
    }
    const d = read.document;
    const message = d.message;
    const apps = d.apps === 'all' ? 'every app of the organisation' : d.apps.map((app) => `${app.identifier} (${app.platform})`).join(', ');
    html += `<h2>${escape(d.variant === null ? 'The message' : `Variant ${d.variant}`)}</h2><table>${row('Message ID', code(d.message_id))}${row('Version', escape(String(d.version)))}${row('Mode', escape(d.mode))}${row('Shows in', escape(apps))}${row('From', escape(time(d.not_before)))}${row('Until', escape(time(d.not_after)))}${row('Preview', d.preview === false ? 'no' : `yes, on the one paired phone ${code(d.preview.device)}`)}</table>`;
    const other = entriesOf(message).filter(([key]) => !KNOWN_PARTS.includes(key));
    html += `<h2>Format, place and timing</h2>${other.length === 0 ? '<p>None.</p>' : `<table>${other.map(([key, value]) => row(key, code(json(value)))).join('')}</table>`}`;
    const translations = isCanonicalObject(message.translations) ? message.translations : {};
    for (const [language, texts] of entriesOf(translations)) {
      const rows = isCanonicalObject(texts) ? entriesOf(texts).map(([id, item]) => `<tr><td>${code(id)}</td><td>${escape(String(item))}</td></tr>`) : [];
      html += `<h2>Text: ${escape(language)}</h2><table>${rows.join('')}</table>`;
    }
    const fallbacks = isCanonicalObject(message.placeholder_fallbacks) ? entriesOf(message.placeholder_fallbacks) : [];
    html += '<h2>Shown when a value can&#39;t be filled in</h2>';
    if (fallbacks.length === 0) html += '<p>Nothing.</p>';
    else {
      const rows: string[] = [];
      for (const [placeholder, byLanguage] of fallbacks) {
        for (const [language, item] of isCanonicalObject(byLanguage) ? entriesOf(byLanguage) : []) rows.push(`<tr><td>${code(`{${placeholder}}`)}</td><td>${escape(language)}</td><td>${escape(String(item))}</td></tr>`);
      }
      html += `<table><tr><th>In place of</th><th>Language</th><th>Text</th></tr>${rows.join('')}</table>`;
    }
    const keys: Array<{ path: string; key: string }> = [];
    translationKeys(message.content ?? null, '', keys);
    if (keys.length > 0) {
      html += `<h2>Texts of your own app</h2><p>These blocks show a text that is built into your app. It is not part of the message and is not shown here.</p><table>${keys.map((item) => `<tr><td>${code(item.path)}</td><td>${code(item.key)}</td></tr>`).join('')}</table>`;
    }
    const found: Array<{ path: string; action: CanonicalObject }> = [];
    actions(message.content ?? null, '', found);
    html += `<h2>Buttons and taps</h2>${found.length === 0 ? '<p>None.</p>' : `<table>${found.map((item) => `<tr><td>${code(item.path)}</td><td>${escape(describe(item.action, message.links))}</td></tr>`).join('')}</table>`}`;
    html += `<h2>Images</h2>${await images(d, pictures)}`;
    if (isCanonicalObject(message.image_overrides) && entriesOf(message.image_overrides).length > 0) {
      const rows: string[] = [];
      for (const [language, blocks] of entriesOf(message.image_overrides)) {
        for (const [block, asset] of isCanonicalObject(blocks) ? entriesOf(blocks) : []) rows.push(`<tr><td>${escape(language)}</td><td>${code(block)}</td><td>${code(String(asset))}</td></tr>`);
      }
      html += `<h2>Images that differ by language</h2><table><tr><th>Language</th><th>Block</th><th>Image</th></tr>${rows.join('')}</table>`;
    }
    const cut = text.length > MAX_RAW_CHARACTERS;
    html += `<details><summary>The exact text that would be signed${cut ? ' (the first part)' : ''}</summary><pre>${escape(cut ? firstCodePoints(text, MAX_RAW_CHARACTERS) : text)}</pre></details>`;
  }
  return { html, complete: complete && pictures.complete };
}

const query = (text: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [name, value] of new URLSearchParams(text)) out[name] = value;
  return out;
};

/** A request to the review page: the route's request, with its path and query. */
export interface PageRequest extends RouteRequest {
  url: string;
  /**
   * Who is signed in, when the page stands behind the organisation's own sign-in (it should): that name goes into
   * the decision, and the page asks for none.
   */
  approver?: string;
}

/**
 * The review page's handler, for the address in `approval.links.base_url`. GET with `?token=` shows the request;
 * POST (the page's own form) records the decision. `url` is the request's path and query. Pictures are fetched
 * with `fetch`, or with the core's own HTTPS client when none is given.
 *
 * The link is all a person needs to decide, for as long as it is valid: serve this page behind your own sign-in,
 * and pass who is signed in as `approver`.
 */
export function approvalPage(signer: Signer, api: ClikgateApi, fetch?: FetchLike): (request: PageRequest) => Promise<RouteResponse> {
  const get = fetch ?? nodeFetch();
  return async (request) => {
    const method = asciiLower(request.method) === 'get' ? 'GET' : asciiLower(request.method) === 'post' ? 'POST' : '';
    if (method !== 'GET' && method !== 'POST') return { ...page(405, 'Not available', ''), headers: { ...HEADERS, Allow: 'GET, POST' } };
    const knownApprover = typeof request.approver === 'string' && request.approver !== '' ? request.approver : null;
    const form = method === 'POST' ? query(new TextDecoder().decode(request.body.subarray(0, 16_384))) : {};
    const token = method === 'POST' ? form.token : query(request.url.includes('?') ? request.url.slice(request.url.indexOf('?') + 1) : '').token;
    const signed = token === undefined ? null : readSignedToken(token, signer.publicKeys());
    const link = signed?.payload ?? null;
    const mode = link !== null && (link.mode === 'live' || link.mode === 'test') ? link.mode : null;
    // A link counts only when a key that signs this mode made it: a test key can never open the door to a Live message
    const byRightKey = signed !== null && mode !== null && signer.signingKeys(mode).some((key) => key.publicKey.keyId === signed.keyId);
    if (link === null || mode === null || !byRightKey || link.type !== 'approval_link' || typeof link.request_id !== 'string' || typeof link.expires_at !== 'number') {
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
    // The link was made for one exact content and one mode. Anything else is not what was sent for approval
    if (digest !== link.documents_sha256 || read.request.mode !== mode || read.request.id !== link.request_id) {
      return page(409, 'The message has changed', '<p class="warn">What Clikgate holds now is not what this link was made for. Nothing was approved.</p>');
    }
    const shown = await summary(read.request, mode, new Pictures(signer, read.request.info.asset_urls as CanonicalValue | undefined, get));
    if (method === 'GET') {
      const warning = shown.complete ? '' : '<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here. You can refuse it, or fix what is missing and open the link again.</p>';
      const approve = shown.complete ? '<button name="decision" value="approved">Approve and sign</button>' : '';
      const who =
        knownApprover === null
          ? '<p><label>Your name or email, for your organisation&#39;s records<br><input name="approver" maxlength="200" required></label></p>'
          : `<p>Deciding as ${escape(knownApprover)}.</p>`;
      const body = `${shown.html}<h2>Your decision</h2>${warning}<form method="post"><input type="hidden" name="token" value="${escape(token as string)}">${who}<p>${approve}<button name="decision" value="refused">Refuse</button></p></form>`;
      return page(200, 'Approve an in-app message', body);
    }
    const decision = form.decision === 'approved' ? 'approved' : form.decision === 'refused' ? 'refused' : null;
    const key = signer.signingKeys(mode)[0];
    if (decision === null || key === undefined) return page(400, 'Nothing was recorded', '<p>Choose Approve or Refuse.</p>');
    if (decision === 'approved' && !shown.complete) {
      return page(409, 'Nothing was approved', '<p class="warn">Part of this message could not be shown, so it can&#39;t be approved here.</p>');
    }
    try {
      await api.submitApproval(read.request.id, await decisionToken(key, read.request.id, mode, digest, decision, knownApprover ?? form.approver ?? '', signer.nowSeconds()));
    } catch {
      return page(502, 'Your decision was not recorded', '<p>Clikgate could not be reached. Try again.</p>');
    }
    return page(200, decision === 'approved' ? 'Approved' : 'Refused', decision === 'approved' ? '<p>Your signing service will now sign the message.</p>' : '<p>The message will not be signed.</p>');
  };
}
