#!/usr/bin/env node
// The standalone Clikgate Signing Service, as a program: `clikgate-signing-service` (see service/index.ts for the
// environment it reads).
import { redact } from '../rules-file.js';
import { startService } from './index.js';

startService()
  .then((service) => {
    const stop = (): void => {
      void service.close().then(() => process.exit(0));
      // A connection that won't close doesn't hold the process forever
      setTimeout(() => process.exit(0), 5000).unref();
    };
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  })
  .catch((error: unknown) => {
    // Configuration problems are said plainly; a key never appears in them, whatever went wrong and wherever
    console.error(redact(error instanceof Error ? error.message : 'The signing service could not start'));
    process.exit(1);
  });
