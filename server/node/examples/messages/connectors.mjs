// Messages through ready-made connectors: email with SendGrid, SMS with Termii. No send function of your own to write.
//   CLIKGATE_API_KEY=cg_test_… SENDGRID_API_KEY=… TERMII_API_KEY=… TERMII_BASE_URL=… node connectors.mjs
// Push can go through your server too, with FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)": for when you don't want
// Clikgate to hold your push keys. Otherwise upload them to Clikgate, and it sends your push messages itself.
// The API key needs the scope messages:send. The provider keys stay on this server: Clikgate never gets them.
import { createServer } from 'node:http';
import { Clikgate } from '@clikgate/node';
import { fcm, sendgrid, termii } from '@clikgate/node/connectors';
import { customer, forgetDevice } from './customers.mjs';

const clikgate = new Clikgate();

clikgate.messages
  .setVariables([{ name: 'first_name', description: "The customer's first name" }])
  .onValues(async ({ customerId }) => ({ first_name: (await customer(customerId))?.firstName }))
  // An email address, a phone number with its country code, or the tokens of the customer's devices. Nothing: the message is skipped
  .onContact(async ({ customerId, channel }) => {
    const found = await customer(customerId);
    return { email: found?.email, sms: found?.phone, push: found?.deviceTokens }[channel];
  })
  // Wrong options throw here, when your server starts, and not with the first message
  .onSend('email', sendgrid({ apiKey: process.env.SENDGRID_API_KEY, fromEmail: 'hello@shop.example', fromName: 'Shop' }))
  .onSend('sms', termii({ apiKey: process.env.TERMII_API_KEY, sender: 'Shop', baseUrl: process.env.TERMII_BASE_URL }));

if (process.env.FIREBASE_SERVICE_ACCOUNT) {
  clikgate.messages.onSend(
    'push',
    fcm({
      serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT,
      // The app was removed from that device: don't try it again
      onInvalidToken: ({ token, customerId }) => forgetDevice(customerId, token),
    }),
  );
}

clikgate.messages.connect();

// A marketing email also needs an unsubscribe_url from onValues: smtp.mjs has one, with its page

const server = createServer((_request, response) => response.end('ok')).listen(Number(process.env.PORT ?? 3000));

process.once('SIGTERM', async () => {
  await clikgate.close(); // the messages in hand are sent and answered first
  server.close();
});
