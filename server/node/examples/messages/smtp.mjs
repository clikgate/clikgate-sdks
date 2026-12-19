// Emails your own server sends over SMTP, with an unsubscribe page that tells Clikgate.
//   CLIKGATE_API_KEY=cg_test_… SMTP_URL=smtps://user:pass@mail.example LINK_SECRET=$(openssl rand -hex 32) node smtp.mjs
// Keep one LINK_SECRET: with a new one, the links in the emails you already sent stop working.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { Clikgate, outcome } from '@clikgate/node';
import nodemailer from 'nodemailer';
import { customer } from './customers.mjs';

// Whoever can guess it can stop the emails of any customer
const { LINK_SECRET = '' } = process.env;
if (LINK_SECRET.length < 32) throw new Error('Set LINK_SECRET to a random text of at least 32 characters.');

const clikgate = new Clikgate();
// With smtp:// the password and the emails wait for STARTTLS: without it, nothing is sent
const smtpUrl = new URL(process.env.SMTP_URL);
smtpUrl.searchParams.set('requireTLS', 'true');
const smtp = nodemailer.createTransport(smtpUrl.href);
const SITE = process.env.SITE ?? 'https://shop.example';

// The address where a person can stop these emails. Signed, so nobody can stop them for someone else
const seal = (customerId) => createHmac('sha256', LINK_SECRET).update(customerId).digest('hex');
const stopLink = (customerId) => `${SITE}/stop?u=${encodeURIComponent(customerId)}&s=${seal(customerId)}`;

clikgate.messages
  .setVariables([{ name: 'first_name', description: "The customer's first name" }])
  .onValues(async ({ customerId }) => ({ first_name: (await customer(customerId))?.firstName, unsubscribe_url: stopLink(customerId) }))
  .onContact(async ({ customerId }) => (await customer(customerId))?.email)
  .onSend('email', async (message) => {
    const { subject, fromName, html, text, headers } = message.email;
    try {
      await smtp.sendMail({
        from: { name: fromName ?? 'Shop', address: 'hello@shop.example' },
        to: message.contact,
        subject,
        html: html ?? undefined,
        text: text ?? undefined,
        headers, // List-Unsubscribe
        messageId: `<${message.id}@shop.example>`,
      });
    } catch (error) {
      // The server's own answer says that it didn't take the email; so does a connection that was never made (nodemailer's
      // command "CONN" doesn't say that: a connection lost after the email was handed over has it too)
      if (error.code === 'EAUTH' || error.code === 'ETLS') return outcome.failed('not_configured');
      if (error.responseCode >= 500) return outcome.failed('provider_rejected');
      if (error.responseCode >= 400 || error.syscall === 'connect' || error.code === 'EDNS') return outcome.retry('provider_unavailable');
      throw error; // it may have been taken: "failed", never sent twice
    }
  })
  .connect();

// The unsubscribe page. A link in an email is also opened by scanners, so opening it changes nothing: the button does
const server = createServer(async (request, response) => {
  let url;
  try {
    url = new URL(request.url, SITE);
  } catch {
    return response.writeHead(400).end(); // "//" is no address
  }
  const customerId = url.searchParams.get('u') ?? '';
  const given = Buffer.from(url.searchParams.get('s') ?? '');
  const right = Buffer.from(seal(customerId));
  if (url.pathname !== '/stop' || given.length !== right.length || !timingSafeEqual(given, right)) return response.writeHead(404).end();
  response.setHeader('content-type', 'text/html; charset=utf-8');
  if (request.method !== 'POST') return response.end('<form method="post"><button>Stop these emails</button></form>');
  try {
    await clikgate.messages.optOut(customerId, 'email');
    response.end('You will get no more of these emails.');
  } catch {
    response.writeHead(503).end('Please try again in a minute.');
  }
}).listen(Number(process.env.PORT ?? 3000));

process.once('SIGTERM', async () => {
  await clikgate.close();
  server.close();
});
