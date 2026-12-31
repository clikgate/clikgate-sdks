import type { SendOutcome } from './outcomes.js';

/** Where a message goes: `email`, `sms` or `push`. */
export type MessageChannel = 'email' | 'sms' | 'push';

/** How a variable is written in the content your server gets. */
export type VariableStyle = '{{ }}' | '{ }' | '*| |*' | '% %';

/** A variable your server fills: its name and what it is. Never a value. */
export interface MessageVariable {
  /** A letter, then up to 39 letters, digits or `_`. */
  name: string;
  /** What it is, for your team in the flow editor (at most 120 characters). */
  description?: string | null;
}

/** What `onValues` gets: whose values, and which names the message uses. */
export interface ValuesRequest {
  customerId: string;
  needed: string[];
  channel: MessageChannel;
}

/** A value of a variable: a text or a whole number. Anything else counts as missing. */
export type MessageValue = string | number | bigint | null | undefined;
export type MessageValues = Readonly<Record<string, MessageValue>> | ReadonlyMap<string, MessageValue>;

/** Returns the values by name. A name that is missing or null takes the fallback your team wrote. */
export type ValuesFunction = (request: ValuesRequest) => MessageValues | null | undefined | Promise<MessageValues | null | undefined>;

/** What `onContact` gets. */
export interface ContactRequest {
  customerId: string;
  channel: MessageChannel;
}

/**
 * Returns the address, the number or the push tokens the send function gets as `message.contact`. Nothing (or an empty
 * text) means the customer has none; an outcome (`outcome.skipped('opted_out')`) ends the message with it.
 */
export type ContactFunction = (request: ContactRequest) => unknown;

/** What every message has. */
export interface MessageBase {
  /** The request's ID (`srq_…`). It never changes for one message: give it to a provider that takes an idempotency key. */
  readonly id: string;
  readonly customerId: string;
  /** False for a Test request. */
  readonly livemode: boolean;
  readonly flowId: string | null;
  readonly stepId: string | null;
  /** `marketing` or `service`. */
  readonly purpose: string | null;
  readonly expiresAt: string;
  /** What `onContact` returned; null without one. */
  readonly contact: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

/** The filled content of an email. */
export interface EmailContent {
  readonly subject: string;
  /** The sender's name your team wrote; the address is your own. */
  readonly fromName: string | null;
  /** The filled HTML, its values escaped. */
  readonly html: string | null;
  readonly text: string | null;
  /** The ID of a template at your provider, instead of `html`. */
  readonly providerTemplateId: string | null;
  /** With a `providerTemplateId`: every variable by name, for the template. Else null. */
  readonly templateData: Readonly<Record<string, string>> | null;
  /** Headers to set on the email: `List-Unsubscribe`, when the message has an unsubscribe link. */
  readonly headers: Readonly<Record<string, string>>;
}

export interface SmsContent {
  readonly text: string;
}

export interface PushContent {
  readonly appId: string | null;
  readonly title: string;
  readonly body: string;
  readonly imageUrl: string | null;
  readonly deepLink: string | null;
  /** The rich push design, for the app's rich push add-on; null for a plain push. `title` and `body` stay the plain push. */
  readonly rich: RichPush | null;
}

/** The rich push design of a push. Its `values` are the person's own: don't log them. `richPushData(message)` gives what the push carries for it. */
export interface RichPush {
  /** The design's ID (`iam_…`). */
  readonly designId: string;
  /** The design's version, 1 or more. */
  readonly version: number;
  /** The A/B version this person gets (`a` to `e`), null without an A/B test. */
  readonly variant: string | null;
  /** The push's identity for a later clean-up (`pug_…`): the notification tag and the APNs collapse ID. */
  readonly group: string;
  /** `big_image`, `countdown`, `progress` or `carousel`. */
  readonly template: string;
  /** True when every Android device of the person can draw it: then Android gets a data message. */
  readonly androidData: boolean;
  /** The values the design shows, filled and shaped: `ends_at` and `progress` are numbers, the others texts. */
  readonly values: Readonly<Record<string, number | string>>;
  /** When the phone no longer shows the design, in Unix seconds; null without one. */
  readonly expiresAt: number | null;
}

/** What a push carries for the app's rich push add-on: the result of `richPushData(message)`. */
export interface RichPushData {
  /** The add-on's data fields, every value a text: the FCM data of the push (Android's too). */
  readonly data: Readonly<Record<string, string>>;
  /** True: Android gets a data message (every Android device of the person can draw it). False: the plain alert. */
  readonly dataOnly: boolean;
  /** The keys to add to an APNs payload's `aps` (`mutable-content`, `category`, `thread-id`), and its `cg` object. */
  readonly apns: { readonly aps: Readonly<Record<string, unknown>>; readonly cg: Readonly<Record<string, unknown>> };
  /** The APNs collapse ID (`apns-collapse-id`): the push's group. */
  readonly collapseId: string;
  /** When the phone no longer shows the design, in Unix seconds; null without one. */
  readonly expiresAt: number | null;
}

export interface EmailMessage extends MessageBase {
  readonly channel: 'email';
  readonly email: EmailContent;
}

export interface SmsMessage extends MessageBase {
  readonly channel: 'sms';
  readonly sms: SmsContent;
}

export interface PushMessage extends MessageBase {
  readonly channel: 'push';
  readonly push: PushContent;
}

/** What a send function gets. */
export type Message = EmailMessage | SmsMessage | PushMessage;

/** The message of each channel. */
export interface MessageOf {
  email: EmailMessage;
  sms: SmsMessage;
  push: PushMessage;
}

/**
 * Sends one message through your provider. Return an outcome (`outcome.retry('rate_limited')`), or nothing for
 * `accepted`. `false` and throwing mean `failed`, never a second try: the provider may have taken the message.
 */
export type SendFunction<C extends MessageChannel = MessageChannel> = (message: MessageOf[C]) => SendOutcome | unknown | Promise<SendOutcome | unknown>;

/** The `messages` option of the client. */
export interface MessagesOptions {
  /** How variables are written in the content your server gets. Default `{{ }}`. */
  variableStyle?: VariableStyle;
  /** How long `onValues` may take, in milliseconds (default 2000, at most 30 000). */
  valuesTimeout?: number;
  /** How long a send function may take, in milliseconds (default 60 000, at most 600 000). */
  sendTimeout?: number;
  /** How many requests are handled at the same time on the connection, 1 to 20 (default 5). */
  concurrency?: number;
}

/** One opt-out (`optedOut: false`: an opt-in) of `reportOptOuts`. */
export interface OptOutItem {
  customerId: string;
  channel: MessageChannel;
  /** Default true. */
  optedOut?: boolean | null;
  /** When the person chose: a `Date` or an RFC 3339 string. Default: now. */
  at?: Date | string | null;
}

/** Delivery news of `reportDelivery`. */
export type DeliveryStatus = 'sent' | 'delivered' | 'opened' | 'clicked' | 'bounced' | 'failed' | 'unsubscribed' | (string & {});

export interface DeliveryReport {
  /** The message's ID (`srq_…`). */
  id: string;
  status: DeliveryStatus;
  at?: Date | string | null;
}

/** What Clikgate took of a list, and what it refused, by position. */
export interface ReportResult {
  accepted: number;
  rejected: Array<{ index: number; code: string }>;
}

/** The opt-outs of one customer: true where the person opted out. */
export interface OptOutStatus {
  object: 'message_opt_out_status';
  email: boolean;
  sms: boolean;
  push: boolean;
}

/** The answer of `declare()`. */
export interface SendServer {
  object: 'send_server';
  variable_style: string;
  variables: { accepted: number; refused: Array<{ name: string; code: string }> };
}

/** The answer of `start()` and `result()`. */
export interface SendRequestState {
  id: string;
  status: string;
}

/** The answer of `start()`. */
export interface StartedRequest extends SendRequestState {
  /** The attempt that has the message: give it to `result()`. */
  attempt_id: string;
}

/** A variable of `fill()`. */
export interface FillVariable {
  name: string;
  /** `server` (default): the value comes from `values`. `clikgate`: from `value`. */
  source?: 'server' | 'clikgate';
  /** `text` (default) or `link`. */
  kind?: 'text' | 'link';
  /** Used when the value is missing; null (default): the content can't be filled without one. */
  fallback?: string | null;
  value?: MessageValue;
}

/** `html` escapes the values; `text` and `line` (one line: a subject, a name) don't. */
export type FillFormat = 'html' | 'text' | 'line';

export interface FillOptions {
  /** Where the content goes. There is no default: a text put into HTML must be escaped. */
  format: FillFormat;
  /** Default: the variables of `setVariables`, and `unsubscribe_url`. */
  variables?: readonly FillVariable[];
  /** Default: the client's `messages.variableStyle`. */
  style?: VariableStyle;
}
