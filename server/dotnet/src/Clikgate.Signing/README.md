# Clikgate.Signing

Ed25519 for message signing in the [Clikgate .NET SDK](https://github.com/clikgate/clikgate-sdks/blob/main/server/dotnet/README.md). .NET has no Ed25519 in its base library, so signing keys of that algorithm (the ones the dashboard creates in most browsers) need this package next to `Clikgate`:

```bash
dotnet add package Clikgate.Signing
```

Nothing to write: the client finds it by itself. It uses Bouncy Castle (`BouncyCastle.Cryptography`). ECDSA P-256 keys need only `Clikgate`, on .NET 8 and later; on .NET Framework this package also derives the public key of a P-256 secret key. Licence: MIT.
