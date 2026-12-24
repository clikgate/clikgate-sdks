// Why a request isn't signed (SPEC.md, "Refusals"). Each reason has a fixed code and one plain sentence for the
// person who pressed Publish. The sentences are part of the contract: every port writes the same words, and the
// vectors check them.
import { asciiLower } from './bytes.js';
import { LANGUAGE_NAMES } from './data.js';
import type { AddressProblem } from './address.js';
import type { ContactKind } from './text.js';

export type ReasonCode =
  // the request
  | 'invalid_request'
  | 'unsupported_protocol'
  | 'request_expired'
  | 'organization_mismatch'
  | 'publisher_not_allowed'
  | 'rate_limited'
  | 'withdrawal_not_proven'
  | 'no_key_for_mode'
  | 'mode_not_served'
  | 'signing_key_revoked'
  // the document
  | 'not_canonical'
  | 'unsupported_document'
  | 'invalid_document'
  | 'mode_mismatch'
  | 'already_ended'
  | 'window_too_long'
  | 'start_too_far'
  | 'limit_too_high'
  | 'quiet_defaults_required'
  | 'unsupported_schema_version'
  | 'asset_not_listed'
  | 'invalid_asset'
  | 'link_not_listed'
  | 'invalid_link'
  // the rules
  | 'domain_not_allowed'
  | 'clikgate_link_required'
  | 'invalid_address'
  | 'parameter_not_allowed'
  | 'path_not_allowed'
  | 'scheme_not_allowed'
  | 'custom_action_not_allowed'
  | 'unknown_action'
  | 'invalid_action'
  | 'address_outside_action'
  | 'text_direction'
  | 'secret_request'
  | 'blocked_word'
  | 'contact_details'
  | 'placeholder_not_allowed'
  | 'translation_key_not_allowed'
  | 'language_not_allowed'
  // approval
  | 'refused_by_approver'
  | 'approval_timed_out';

export interface Reason {
  code: ReasonCode;
  /** One sentence for the person who published the message. */
  message: string;
  /** Which of the request's documents (0 is the first). */
  document?: number;
  /** A JSON pointer into that document. */
  path?: string;
  /** The language of the text, when the reason is about a text. */
  language?: string;
  /** The part that was refused: a domain, a path, a word, a name. */
  value?: string;
  /** For `contact_details`: what was found. */
  kind?: ContactKind;
}

/** The longest value a reason carries; longer ones are cut. */
export const MAX_REASON_VALUE = 120;
/** The most reasons one answer carries. */
export const MAX_REASONS = 20;

const cut = (value: string): string => {
  const chars = Array.from(value);
  return chars.length > MAX_REASON_VALUE ? `${chars.slice(0, MAX_REASON_VALUE).join('')}…` : value;
};

/** "English", "Yoruba", or the code itself for a language without a listed name. */
export function languageName(code: string): string {
  // Only the table's own entries: a code is text from a request, and must never find a member of an object
  const name = (key: string): string | undefined => (Object.prototype.hasOwnProperty.call(LANGUAGE_NAMES, key) ? LANGUAGE_NAMES[key] : undefined);
  return name(asciiLower(code)) ?? name(asciiLower(code.split('-')[0] as string)) ?? code;
}

const textOf = (language: string | undefined): string => (language === undefined ? 'The text' : `The ${languageName(language)} text`);

const CONTACT_WORDS: Record<ContactKind, string> = {
  phone_or_account_number: 'a phone or account number',
  ussd_code: 'a dial code',
  email_address: 'an email address',
  web_address: 'a web address',
  social_handle: 'a social media name',
};

/** The three delivery limits of the signed settings, by their key in the document. */
export type DeliveryLimit = 'per_day' | 'per_week' | 'overlays_per_session';

const DELIVERY_LIMIT_WORDS: Record<DeliveryLimit, string> = {
  per_day: 'a day',
  per_week: 'a week',
  overlays_per_session: 'a session',
};

type Where = Pick<Reason, 'document' | 'path' | 'language'>;

const make = (code: ReasonCode, message: string, where: Where, extra: Pick<Reason, 'value' | 'kind'> = {}): Reason => {
  const reason: Reason = { code, message };
  if (where.document !== undefined) reason.document = where.document;
  if (where.path !== undefined) reason.path = where.path;
  if (where.language !== undefined) reason.language = where.language;
  if (extra.value !== undefined) reason.value = cut(extra.value);
  if (extra.kind !== undefined) reason.kind = extra.kind;
  return reason;
};

/** Every refusal sentence, in one place. */
export const reasons = {
  invalidRequest: (): Reason => make('invalid_request', "Clikgate sent a signing request the signing service can't read", {}),
  unsupportedProtocol: (): Reason => make('unsupported_protocol', 'This request needs a newer version of the signing service', {}),
  requestExpired: (): Reason => make('request_expired', 'This signing request is too old. Publish again', {}),
  organizationMismatch: (where: Where = {}): Reason => make('organization_mismatch', 'This request is for another organisation', where),
  publisherNotAllowed: (): Reason => make('publisher_not_allowed', "Your signing rules don't let this account publish in-app messages", {}),
  rateLimited: (): Reason => make('rate_limited', 'Your signing service is receiving too many requests. Try again later', {}),
  noKeyForMode: (mode: string): Reason => make('no_key_for_mode', `Your signing service has no ${mode} key`, {}, { value: mode }),
  modeNotServed: (mode: string): Reason =>
    make('mode_not_served', `This signing server doesn't take ${mode} requests: it is connected to Clikgate with a key for the other mode`, {}, { value: mode }),
  signingKeyRevoked: (): Reason => make('signing_key_revoked', 'Your signing key was replaced. Ask your engineers to finish the key change on the signing server', {}),

  notCanonical: (where: Where): Reason => make('not_canonical', "Clikgate sent a message the signing service can't read exactly", where),
  unsupportedDocument: (where: Where): Reason => make('unsupported_document', 'This message needs a newer version of the signing service', where),
  invalidDocument: (where: Where): Reason => make('invalid_document', "Clikgate sent a message with a part the signing service can't accept", where),
  modeMismatch: (where: Where): Reason => make('mode_mismatch', "A Test message and a Live message can't be signed as each other", where),
  alreadyEnded: (where: Where): Reason => make('already_ended', "This message's end date has already passed", where),
  windowTooLong: (where: Where, days: number): Reason =>
    make('window_too_long', `Your signing service signs a message for at most ${days} days at a time. Clikgate asks again before they are over`, where, { value: String(days) }),
  startTooFar: (where: Where, days: number): Reason =>
    make('start_too_far', `Your signing service signs a message at most ${days} days before it starts. Clikgate asks again nearer the time`, where, { value: String(days) }),
  limitTooHigh: (where: Where, limit: DeliveryLimit, most: number): Reason =>
    make('limit_too_high', `Your signing rules allow at most ${most} ${DELIVERY_LIMIT_WORDS[limit]}`, where, { value: String(most) }),
  withdrawalNotProven: (): Reason => make('withdrawal_not_proven', "Clikgate asked to take a message away without showing that your signing service signed it", {}),
  anyDomainNotAllowed: (where: Where): Reason => make('domain_not_allowed', 'Your signing rules list the web domains a message may open. These settings would allow every domain', where),
  quietDefaultsRequired: (where: Where): Reason => make('quiet_defaults_required', 'Your signing rules keep the built-in quiet screens on', where),
  unsupportedSchemaVersion: (where: Where): Reason =>
    make('unsupported_schema_version', 'This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server', where),
  assetNotListed: (where: Where, id: string): Reason => make('asset_not_listed', `An image in this message has no checksum to sign: ${cut(id)}`, where, { value: id }),
  invalidAsset: (where: Where, id: string): Reason => make('invalid_asset', `An image's details can't be signed: ${cut(id)}`, where, { value: id }),
  linkNotListed: (where: Where, id: string): Reason => make('link_not_listed', `A Clikgate link in this message has no destination to sign: ${cut(id)}`, where, { value: id }),
  invalidLink: (where: Where, id: string): Reason => make('invalid_link', `A Clikgate link's destination can't be signed: ${cut(id)}`, where, { value: id }),

  domainNotAllowed: (where: Where, host: string): Reason => make('domain_not_allowed', `Link not on your allowed domains: ${cut(host)}`, where, { value: host }),
  clikgateLinkRequired: (where: Where, host: string): Reason =>
    make('clikgate_link_required', `Use a Clikgate link button for ${cut(host)}, so that where it leads is signed with the message`, where, { value: host }),
  appLinkOnLinkDomain: (where: Where, host: string, page: string): Reason =>
    make(
      'clikgate_link_required',
      `${cut(host)} is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: ${cut(page)}`,
      where,
      { value: host },
    ),
  invalidWebAddress: (where: Where, address: string, problem: AddressProblem): Reason =>
    make(
      'invalid_address',
      problem === 'not_https' ? `Only https web addresses can be used: ${cut(address)}` : `This web address can't be used: ${cut(address)}`,
      where,
      { value: address },
    ),
  invalidAppAddress: (where: Where, address: string): Reason => make('invalid_address', `This app page can't be used: ${cut(address)}`, where, { value: address }),
  webParameterNotAllowed: (where: Where, host: string, name: string): Reason =>
    make('parameter_not_allowed', `The web address on ${cut(host)} can't carry "${cut(name)}"`, where, { value: name }),
  pathParameterNotAllowed: (where: Where, path: string, name: string): Reason =>
    make('parameter_not_allowed', `The app page ${cut(path)} can't carry "${cut(name)}"`, where, { value: name }),
  customValueNotAllowed: (where: Where, key: string, name: string): Reason =>
    make('parameter_not_allowed', `The custom action ${cut(key)} can't carry "${cut(name)}"`, where, { value: name }),
  pathNotAllowed: (where: Where, path: string): Reason => make('path_not_allowed', `App page not on your allowed paths: ${cut(path)}`, where, { value: path }),
  pathNumberNotAllowed: (where: Where, path: string): Reason =>
    make('path_not_allowed', `This app page carries a long number, which your signing rules don't allow: ${cut(path)}`, where, { value: path }),
  schemeNotAllowed: (where: Where, scheme: string): Reason => make('scheme_not_allowed', `Only your own app's links can be used: ${cut(scheme)}://`, where, { value: scheme }),
  customActionNotAllowed: (where: Where, key: string): Reason => make('custom_action_not_allowed', `Custom action not on your allowed list: ${cut(key)}`, where, { value: key }),
  unknownAction: (where: Where, type: string): Reason => make('unknown_action', `This button has an action the signing service doesn't know: ${cut(type)}`, where, { value: type }),
  invalidAction: (where: Where): Reason => make('invalid_action', "This button's action isn't set up correctly", where),
  addressOutsideAction: (where: Where, value: string): Reason => make('address_outside_action', `An address was found outside a button's action: ${cut(value)}`, where, { value }),
  textDirection: (where: Where): Reason => make('text_direction', `${textOf(where.language)} has hidden marks that change the order it is read in`, where),
  secretRequest: (where: Where, words: string): Reason =>
    make('secret_request', `${textOf(where.language)} asks for a PIN, password or other secret: "${cut(words)}"`, where, { value: words }),
  blockedWord: (where: Where, word: string): Reason => make('blocked_word', `${textOf(where.language)} has a blocked word: "${cut(word)}"`, where, { value: word }),
  contactDetails: (where: Where, kind: ContactKind, value: string): Reason =>
    make('contact_details', `${textOf(where.language)} has ${CONTACT_WORDS[kind]}: ${cut(value)}`, where, { value, kind }),
  placeholderNotAllowed: (where: Where, name: string): Reason =>
    make('placeholder_not_allowed', `${textOf(where.language)} uses {${cut(name)}}, which your signing rules don't allow`, where, { value: name }),
  placeholderJoined: (where: Where, name: string): Reason =>
    make('placeholder_not_allowed', `${textOf(where.language)} has {${cut(name)}} written against the text next to it. Leave a space on both sides of it`, where, { value: name }),
  translationKeyNotAllowed: (where: Where, key: string): Reason =>
    make('translation_key_not_allowed', `This message shows one of your app's own texts, which your signing rules don't list: ${cut(key)}`, where, { value: key }),
  languageNotAllowed: (where: Where, code: string): Reason => make('language_not_allowed', `Your signing rules don't cover this language: ${cut(code)}`, where, { value: code }),

  /** The same reason for a text as a phone shows it when a placeholder has no value: with its fallback text in its place. */
  asShown: (reason: Reason): Reason => ({ ...reason, message: `${reason.message} (with a fallback text filled in)` }),

  refusedByApprover: (): Reason => make('refused_by_approver', "Refused by your organisation's approver", {}),
  approvalTimedOut: (): Reason => make('approval_timed_out', 'Nobody in your organisation approved this message in time', {}),
};
