// AWS Lambda: the Clikgate signing route behind a Function URL or API Gateway.
// Bundle this file with the @clikgate/signing package, and set the handler to "handler.handler".
// Keys: CLIKGATE_SIGNING_KEY=aws-kms://<key ARN> (the function's role needs kms:Sign and kms:GetPublicKey on it),
// CLIKGATE_SIGNING_REQUEST_KEY from Secrets Manager or the function's encrypted environment.
import { lambdaHandler } from '@clikgate/signing/service';

export const handler = lambdaHandler();
