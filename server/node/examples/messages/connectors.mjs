// Messages through ready-made connectors: SMS with Termii, push with Firebase. No send function of your own to write.
//   CLIKGATE_API_KEY=cg_test_… TERMII_API_KEY=… TERMII_BASE_URL=… FIREBASE_SERVICE_ACCOUNT="$(cat service-account.json)" node connectors.mjs
// The API key needs the scope messages:send. The provider keys stay on this server: Clikgate never gets them.
import { createServer } from 'node:http';
import { Clikgate } from '@clikgate/node';
import { fcm, termii } from '@clikgate/node/connectors';
import { customer, forgetDevice } from './customers.mjs';

const clikgate = new Clikgate();

clikgate.messages
  .setVariables([{ name: 'first_name', description: "The customer's first name" }])
  .onValues(async ({ customerId }) => ({ first_name: (await customer(customerId))?.firstName }))
  // A phone number with its country code, or the tokens of the customer's devices. Nothing: the message is skipped
  .onContact(async ({ customerId, channel }) => {
    const found = await customer(customerId);
    return channel === 'push' ? found?.deviceTokens : found?.phone;
  })
  // Wrong options throw here, when your server starts, and not with the first message
  .onSend('sms', termii({ apiKey: process.env.TERMII_API_KEY, sender: 'Shop', baseUrl: process.env.TERMII_BASE_URL }))
  .onSend(
    'push',
    fcm({
      serviceAccount: process.env.FIREBASE_SERVICE_ACCOUNT,
      // The app was removed from that device: don't try it again
      onInvalidToken: ({ token, customerId }) => forgetDevice(customerId, token),
    }),
  )
  .connect();

// Email works the same: .onSend('email', sendgrid({ apiKey, fromEmail })), with an unsubscribe_url from onValues (smtp.mjs)

const server = createServer((_request, response) => response.end('ok')).listen(Number(process.env.PORT ?? 3000));

process.once('SIGTERM', async () => {
  await clikgate.close(); // the messages in hand are sent and answered first
  server.close();
});
