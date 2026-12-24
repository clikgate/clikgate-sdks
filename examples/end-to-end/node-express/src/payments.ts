import { Router, type Request, type Response } from 'express';
import type { Clikgate } from '@clikgate/node';
import { signedInUser } from './auth.ts';
import type { UserStore } from './users.ts';

/** The parts of Paystack's verify response this sample reads. */
export interface PaystackVerifyResponse {
  status: boolean;
  data: { status: string; reference: string; amount: number; currency: string; paid_at: string; metadata: object };
}

/**
 * Your server's own check with Paystack. Stubbed in the sample: it answers like a successful
 * `GET https://api.paystack.co/transaction/verify/{reference}` for ₦7,500, so the sample runs without a Paystack
 * account. In your app, make that request with your Paystack secret key and return the parsed JSON body.
 */
export async function verifyWithPaystack(reference: string): Promise<PaystackVerifyResponse> {
  return {
    status: true,
    data: { status: 'success', reference, amount: 750000, currency: 'NGN', paid_at: '2026-11-20T10:15:00.000Z', metadata: {} },
  };
}

/**
 * Which user each payment reference belongs to, and that its order was given. The sample has no orders, so the first
 * user to confirm a reference owns it. In your app: your `orders` table. Look the order up by the reference, check
 * that it is the signed-in user's and that the amount and currency the gateway confirms are the order's, and mark it
 * fulfilled in the same transaction (a unique key on the reference makes "once" hold when two requests race).
 */
export class PaidOrders {
  private readonly userByReference = new Map<string, string>();

  /** `new` the first time, `given` when this user's order was already given, `not_yours` for another user's reference. */
  claim(reference: string, userId: string): 'new' | 'given' | 'not_yours' {
    const owner = this.userByReference.get(reference);
    if (owner === undefined) {
      this.userByReference.set(reference, userId);
      return 'new';
    }
    return owner === userId ? 'given' : 'not_yours';
  }
}

/**
 * The app reports the payment as a Payment goal (provider and reference). Your server confirms it here, after its own
 * check with the gateway, so Clikgate counts the confirmed amount, never an amount sent from the app.
 */
export function paymentRoutes(users: UserStore, clikgate: Clikgate, orders: PaidOrders = new PaidOrders()): Router {
  const router = Router();

  router.post('/payments/paystack/confirm', async (req: Request, res: Response) => {
    const user = signedInUser(req, users);
    if (!user) return res.status(401).json({ error: 'not_signed_in' });
    const reference = String(req.body?.reference);
    // #region from-paystack
    const verify = await verifyWithPaystack(reference); // your own check, with your Paystack key
    if (verify.data.status !== 'success') return res.status(402).json({ error: 'payment_not_successful' });
    // The order this payment is for must be the signed-in user's, and it is given once: a reference someone else
    // paid, or one sent again, gives nothing.
    const order = orders.claim(reference, user.id);
    if (order === 'not_yours') return res.status(403).json({ error: 'not_your_payment' });
    if (order === 'new') {
      // ...give the customer what they paid for.
    }
    // Then pass Paystack's answer on. Only the reference, status, amount, currency, time and cg_click_id are sent:
    // never customer details. Clikgate counts a payment once, however often it is confirmed.
    await clikgate.payments.fromPaystack(verify, { goal: 'order_paid' });
    // #endregion
    res.json({ status: 'paid', reference });
  });

  return router;
}
