# Clikgate server SDKs

| Language | Package | Directory | Status |
|---|---|---|---|
| Node.js / TypeScript | `@clikgate/node` | [`node/`](node/) | 2.10.0, the reference implementation |
| Python | `clikgate` | [`python/`](python/) | 2.10.0: sync and async, Django, Flask, FastAPI/Starlette |
| PHP (+ Laravel) | `clikgate/clikgate-php`, `clikgate/clikgate-laravel` | [`php/`](php/), [`php-laravel/`](php-laravel/) | 2.9.0: PSR-15 middleware, Laravel 12-13 |
| Java (+ Spring Boot) | `com.clikgate:clikgate-java`, `clikgate-servlet-javax`, `clikgate-servlet-jakarta`, `clikgate-spring-boot-starter` | [`java/`](java/), [`java-spring-boot-starter/`](java-spring-boot-starter/) | 2.9.0: Java 8+, Servlet filters, Spring Boot 4 |
| C# / .NET | `Clikgate`, `Clikgate.AspNetCore` | [`dotnet/`](dotnet/) | 2.9.0: netstandard2.0, net8.0, net10.0; ASP.NET Core |
| Go | `github.com/clikgate/clikgate-go` | [`go/`](go/) | 1.8.0: Go 1.22+, standard library only; `net/http` middleware (chi, gorilla/mux) |

- [`SPEC.md`](SPEC.md) is the shared contract: options, methods, errors, sending modes, retries, idempotency, click IDs, private mode, money, webhooks, the User-Agent and (section 22) payments confirmed by your server: `payments.confirm` and `fromPaystack` / `fromFlutterwave` / `fromMonnify` / `fromStripe`.
- [`conformance/`](conformance/) holds 1266 language-neutral cases (123 for payments, with the backend's helper vectors; 7 for the hashed identifiers, `ads_matching`) and the mock server that judges them. Its README documents the runner protocol every SDK implements.
- [`signing/`](signing/) is message signing: your own server signs every in-app message, so only messages you signed can appear in your app. [`signing/SPEC.md`](signing/SPEC.md) is the specification, `@clikgate/signing` the reference implementation and the standalone signing service, and [`conformance/vectors/signing/`](conformance/vectors/signing/) the vectors every SDK and the mobile SDKs are held to.
- **Messages your server sends** (SPEC sections 40 and 41): a flow's email and SMS steps ask your own server to send them, and its push step can too when you don't want Clikgate to hold your push keys. All six SDKs have `messages`. Ready-made provider connectors (SendGrid, Brevo, Amazon SES, SMTP; Termii, Infobip, Africa's Talking, Twilio; Firebase, Apple) are in Node, Python, PHP and Go; in Java and .NET you write your own send function.
- [`codegen/`](codegen/) generates the `api.*` layer from the backend's public document [`openapi/openapi-public.json`](openapi/) (the `public` audience only), with one command (`node server/codegen/generate.mjs --from <path to the backend repository>`) and a drift check (`--check`).

Licence: MIT.
