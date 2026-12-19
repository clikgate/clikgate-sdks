/**
 * Ready-made send functions for `clikgate.messages.onSend`: your server sends through your own account at a provider.
 * Clikgate never gets the credentials, the recipient or what the provider said. `onContact` finds the address, number or
 * device tokens. `fcm` and `apns` are for push from your own server, when you don't want Clikgate to hold your push keys.
 *
 * @example
 * import { Clikgate } from '@clikgate/node';
 * import { sendgrid, termii } from '@clikgate/node/connectors';
 *
 * const clikgate = new Clikgate();
 * clikgate.messages.onContact(async ({ customerId, channel }) => (channel === 'email' ? user.email : user.phone));
 * clikgate.messages.onSend('email', sendgrid({ apiKey: process.env.SENDGRID_API_KEY!, fromEmail: 'hello@shop.example', fromName: 'Shop' }));
 * clikgate.messages.onSend('sms', termii({ apiKey: process.env.TERMII_API_KEY!, sender: 'Shop', baseUrl: process.env.TERMII_BASE_URL! }));
 * clikgate.messages.connect();
 *
 * @module
 */
import { makeBrevo, makeSendgrid, makeSes, type BrevoOptions, type EmailSender, type SendGridOptions, type SesOptions } from './email.js';
import { exchange } from './http.js';
import { http2Exchange } from './http2.js';
import { makeApns, makeFcm, type ApnsOptions, type FcmOptions, type PushSender } from './push.js';
import { makeAfricasTalking, makeInfobip, makeTermii, makeTwilio, type AfricasTalkingOptions, type InfobipOptions, type SmsSender, type TermiiOptions, type TwilioOptions } from './sms.js';
import { makeSmtp, type SmtpOptions } from './smtp.js';

const live = { exchange, now: Date.now };

/**
 * Push through Firebase Cloud Messaging (Android, and iOS apps that use Firebase).
 *
 * @example
 * clikgate.messages.onSend('push', fcm({ serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT!, onInvalidToken: ({ token }) => db.tokens.delete(token) }));
 */
export const fcm = (options: FcmOptions): PushSender => makeFcm(options, live);

/**
 * Push straight to Apple's service.
 *
 * @example
 * clikgate.messages.onSend('push', apns({ keyId: 'ABC123DEFG', teamId: 'TEAM123456', p8: process.env.APNS_P8!, topic: 'com.shop.app' }));
 */
export const apns = (options: ApnsOptions): PushSender => makeApns(options, { exchange: http2Exchange(), now: Date.now });

/** Email through SendGrid. A provider template of your team's is a dynamic template (`d-…`). */
export const sendgrid = (options: SendGridOptions): EmailSender => makeSendgrid(options, live);

/** Email through Brevo. A provider template of your team's is the template's number. */
export const brevo = (options: BrevoOptions): EmailSender => makeBrevo(options, live);

/** Email through Amazon SES. A provider template of your team's is the template's name. */
export const ses = (options: SesOptions): EmailSender => makeSes(options, live);

/**
 * Email through any mail server.
 *
 * @example
 * clikgate.messages.onSend('email', smtp({ host: 'mail.shop.example', username: 'hello', password: process.env.SMTP_PASSWORD!, fromEmail: 'hello@shop.example' }));
 */
export const smtp = (options: SmtpOptions): EmailSender => makeSmtp(options, live);

/** SMS through Termii. */
export const termii = (options: TermiiOptions): SmsSender => makeTermii(options, live);

/** SMS through Infobip. */
export const infobip = (options: InfobipOptions): SmsSender => makeInfobip(options, live);

/** SMS through Africa's Talking. */
export const africasTalking = (options: AfricasTalkingOptions): SmsSender => makeAfricasTalking(options, live);

/** SMS through Twilio. A person who answered STOP is recorded as opted out. */
export const twilio = (options: TwilioOptions): SmsSender => makeTwilio(options, live);

export type { BrevoOptions, EmailOptions, EmailSender, SendGridOptions, SesCredentials, SesOptions } from './email.js';
export type { ApnsOptions, FcmOptions, InvalidToken, PushOptions, PushSender, ServiceAccount } from './push.js';
export type { AfricasTalkingOptions, InfobipOptions, SmsOptions, SmsSender, TermiiOptions, TwilioOptions } from './sms.js';
export type { SmtpOptions } from './smtp.js';
