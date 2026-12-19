// Messages your own server sends, through any provider: here an SMS gateway with a small JSON API.
//   CLIKGATE_API_KEY=cg_test_… SMS_URL=https://sms.example/send SMS_KEY=… node own-send-function.mjs
// The API key needs the scope messages:send. With a test key only Test messages come in.
import { createServer } from 'node:http';
import { Clikgate, outcome } from '@clikgate/node';
import { customer } from './customers.mjs';

const clikgate = new Clikgate();

// 1. The variables your team can use in messages: names only, never a value
clikgate.messages.setVariables([{ name: 'first_name', description: "The customer's first name" }]);

// 2. Their values, read here and filled in here (at most 2 seconds)
clikgate.messages.onValues(async ({ customerId }) => ({ first_name: (await customer(customerId))?.firstName }));

// 3. Where the message goes. Nothing: the customer has no phone number, and the message is skipped
clikgate.messages.onContact(async ({ customerId }) => (await customer(customerId))?.phone);

// 4. Your own send function: returning nothing means the provider took it
clikgate.messages.onSend('sms', async (message) => {
  let answer;
  try {
    answer = await fetch(process.env.SMS_URL, {
      method: 'POST',
      // The ID never changes for one message: a provider that takes such a key sends it once
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SMS_KEY}`, 'idempotency-key': message.id },
      body: JSON.stringify({ to: message.contact, text: message.sms.text }),
      redirect: 'error', // the key and the phone number go to this address only
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    // Certain that nothing was sent: the connection was never made. Anything else is thrown: "failed", never sent twice
    if (error?.cause?.code === 'ECONNREFUSED' || error?.cause?.code === 'ENOTFOUND') return outcome.retry('provider_unavailable');
    throw error;
  }
  if (answer.status === 429) return outcome.retry('rate_limited', 120);
  if (!answer.ok) return outcome.failed('provider_rejected');
});

// 5. Ask Clikgate for messages to send. The connection doesn't keep a process alive: your web server does
clikgate.messages.connect();
const server = createServer((_request, response) => response.end('ok')).listen(Number(process.env.PORT ?? 3000));

// Serverless instead of 5: the webhook route (endpoint for send_request.created, its secret in CLIKGATE_WEBHOOK_SECRET)
//   export const POST = clikgate.messages.handler();

process.once('SIGTERM', async () => {
  await clikgate.close(); // the messages in hand are sent and answered first
  server.close();
});
