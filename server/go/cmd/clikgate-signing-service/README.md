# Clikgate Signing Service

One small program that signs your Clikgate messages on a server of your own, apart from your other servers. Your
apps and websites show only messages your key signed, so nobody, not even Clikgate, can show your customers a
message you didn't sign.

Most businesses don't need it. **If you use a Clikgate server SDK (Node, Python, PHP, Laravel, Java, .NET, Go) or
the Clikgate WordPress plugin, your messages are already signed.** The Signing Service is for:

- banks and other companies that keep signing on a separate, locked-down server;
- backends written in a language without a Clikgate server SDK (Ruby, Rust, Elixir and others);
- shops that run on a hosted platform or a tag manager only, with no server of their own.

It is the Go SDK's own signing code behind a small program: the same rules, formats and answers as every Clikgate
server SDK, checked against the same shared test vectors.

## How it works

1. The service connects **out** to Clikgate over HTTPS with your server API key and waits for signing requests.
   It opens no port, so nothing on the internet can reach it.
2. When someone publishes a message, Clikgate sends the service a signing request.
3. The service checks the message against your rules file (and waits for a person to approve, if you ask for that),
   signs it with your key, and sends back only the signature.
4. Your apps and websites check the signature before they show anything.

Your secret key never leaves your side. The service sends Clikgate signatures, key IDs and refusal reasons, and
nothing about your customers.

## Download

Each release has an archive per system and a `SHA256SUMS` file:

| System | File |
|---|---|
| Linux (x86-64, ARM64) | `clikgate-signing-service-<version>-linux-amd64.tar.gz`, `…-linux-arm64.tar.gz` |
| macOS (Intel, Apple silicon) | `clikgate-signing-service-<version>-darwin-amd64.tar.gz`, `…-darwin-arm64.tar.gz` |
| Windows (x86-64, ARM64) | `clikgate-signing-service-<version>-windows-amd64.zip`, `…-windows-arm64.zip` |
| Container (Linux x86-64 and ARM64) | `ghcr.io/clikgate/clikgate-signing-service:<version>@sha256:<digest>` |

Each archive holds the program, this README, the licence and a starter rules file. The container image holds the
same Linux program as the archives.

**Check the download before you run it.** The release publishes the SHA-256 of every archive in `SHA256SUMS`:

```bash
sha256sum --check --ignore-missing SHA256SUMS            # Linux
shasum -a 256 --check --ignore-missing SHA256SUMS        # macOS
```

```powershell
# Windows: compare with the line for your file in SHA256SUMS
(Get-FileHash .\clikgate-signing-service-1.0.0-windows-amd64.zip -Algorithm SHA256).Hash.ToLower()
```

**Check it a second way.** `SHA256SUMS` sits next to the files it describes, so it shows a damaged download, not
a changed release. Clikgate also shows the SHA-256 of every archive, and the image digest, in Settings › In-app
messages › Signing, served from Clikgate's own API and not from the release page. Both must match your file. Use
the image by its digest (`…:<version>@sha256:<digest>`), never by its tag alone.

The programs are not signed with an Apple or Microsoft code-signing certificate. On macOS, a file downloaded with
a browser is held back by Gatekeeper; after you have checked its SHA-256, allow it with
`xattr -d com.apple.quarantine clikgate-signing-service`. Downloads with `curl` are not held back. On Windows,
SmartScreen may ask before the first start.

Builds are reproducible: the same source and the same Go release give the same bytes. To build it yourself from
`server/go`: `go run ./internal/servicebuild` (or `go install github.com/clikgate/clikgate-go/cmd/clikgate-signing-service@latest`
for your own system).

## Set up

1. **Keys.** Create your signing keys in the Clikgate dashboard (Settings › In-app messages › Signing › Create
   signing keys): they are made in your browser, shown once, and only the public keys go to Clikgate. Or keep
   them in your key vault: `npx @clikgate/setup signing init --vault gcp|aws|azure` creates them there and
   registers nothing until you paste the public keys. You get a live, a backup and a test key. The service
   creates no keys.
2. **Rules.** `clikgate-signing-service rules-example > clikgate-signing.yaml`, then list your web domains, app
   pages and anything else your messages may use. With no rules file the built-in rules apply.
3. **API key.** Create a server API key in Developers › API keys & clients with **only the `signing` scope**
   (`cg_live_…`; `cg_test_…` signs Test messages only). That key can ask for signing work, answer it, hand in
   approvals and revoke a key, and nothing else, so the signing server holds no key that can change your links or
   conversions. A key with `conversions:write` (the one a server SDK uses) works too.
4. **Check.** `clikgate-signing-service check` loads the keys and the rules and prints what is loaded, without
   connecting to Clikgate.
5. **Run.** `clikgate-signing-service run`. Settings › In-app messages › Signing shows the service as connected.

```
Clikgate signing is on: live key njqwrd5z7c3fhqdz (secret key), no backup key, test key 2hiyfhg5v3ttnvud (secret key); keys from the environment; rules /etc/clikgate/clikgate-signing.yaml; mode rules; outgoing connection
Clikgate Signing Service 1.0.0 is running: outgoing connection to Clikgate only, no port open
```

Keys appear as key IDs only.

## Configuration

Everything comes from the environment and the rules file.

| Variable | |
|---|---|
| `CLIKGATE_API_KEY` | required: a server API key (`cg_live_…` or `cg_test_…`), best one with only the `signing` scope |
| `CLIKGATE_SIGNING_KEY` | your live key (`cgsk_live_…`) or its key vault reference. Two keys, separated by a comma, during a key change |
| `CLIKGATE_SIGNING_BACKUP_KEY` | your backup key (`cgsk_backup_…`) or its key vault reference, only while you revoke the live key: keep it off the server the rest of the time |
| `CLIKGATE_SIGNING_TEST_KEY` | your test key (`cgsk_test_…`) or its key vault reference |
| `CLIKGATE_SIGNING_RULES` | the path of your rules file; without it the built-in rules apply |
| `CLIKGATE_SIGNING_LISTEN` | optional: a loopback address such as `127.0.0.1:8080` for `GET /healthz`, `GET /readyz` and the approval review page (`/approvals`) |
| `CLIKGATE_SIGNING_LISTEN_OPEN` | optional: `true` lets `CLIKGATE_SIGNING_LISTEN` be an address other machines can reach (`0.0.0.0:8080`, `:8080`, a pod IP). Without it the service refuses to start on such an address. Only with your own sign-in proxy or network policy in front |
| `CLIKGATE_SIGNING_APPROVER_HEADER` | optional: the header your sign-in proxy sets with the signed-in person (`X-Forwarded-Email`). When set, `/approvals` answers 401 to any request without it |
| `CLIKGATE_SIGNING_TRUSTED_PROXIES` | optional: how many proxies of yours are in front (1 or more). The approver's name is read from the header only when set |
| `CLIKGATE_LOG_FORMAT` | optional: `text` (default) or `json` |
| `CLIKGATE_BASE_URL` | optional: Clikgate's API address |

Keys can also be listed in the rules file under `keys` as key vault references. Variables of the signing route
(`CLIKGATE_SIGNING_REQUEST_KEY`, `CLIKGATE_SIGNING_ALLOWED_IPS`) are not used: this service opens no signing route,
and says so when it starts if one is set.

Proxies: the service reads `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY`. With a proxy set, add your cloud's metadata
address to `NO_PROXY` (`169.254.169.254,metadata.google.internal` and, on Azure, `169.254.169.254`) so key vault
sign-in goes straight to the machine's own identity endpoint and never through the proxy.

### Health checks

On `CLIKGATE_SIGNING_LISTEN`:

- `GET /healthz` is liveness only: 200 while the process runs, even when Clikgate can't be reached. Use it to restart
  a stuck process, never to judge whether signing works.
- `GET /readyz` is 200 when Clikgate answered a poll for signing work in the last 90 seconds, and 503
  (`"status": "not_connected"`) otherwise.

Both answer `{"status", "version", "last_poll_at", "connected"}`.

### Key vaults

Put a reference wherever a key goes. The key stays in the vault; the service asks the vault to sign.

| Vault | Reference | How the service signs in |
|---|---|---|
| Google Cloud KMS | `gcp-kms://projects/P/locations/L/keyRings/R/cryptoKeys/K/cryptoKeyVersions/1` | the service account it runs as, or `GOOGLE_APPLICATION_CREDENTIALS` |
| AWS KMS | `aws-kms://eu-west-1/alias/clikgate-live` or a key ARN | the role it runs as (instance, container or web identity), or the AWS variables |
| Azure Key Vault and Managed HSM | `azure-kv://VAULT/NAME/VERSION` | a managed identity, a workload identity, or a client secret |

Hardware security modules: use AWS KMS (backed by AWS's HSMs, or a CloudHSM key store), Google Cloud KMS with the
HSM protection level, or Azure Managed HSM, through the references above. Give the service permission to sign
with the keys and nothing more.

### Changing keys

1. Create the new key pair and register its public key in Settings › In-app messages › Signing.
2. Put both keys in `CLIKGATE_SIGNING_KEY`, new first: `CLIKGATE_SIGNING_KEY=cgsk_live_NEW…,cgsk_live_OLD…`. The
   service signs every message with both, so app versions that know only the old public key keep showing
   messages.
3. Ship the new public key in your apps. Once the app versions you support all have it (Settings › Signing lists
   the key IDs each app version reported), remove the old key from the service and from Settings.

If a key is lost or exposed, revoke it with your backup key (`npx @clikgate/setup signing revoke --key live`) and
put the backup key in `CLIKGATE_SIGNING_KEY`.

### Approvals

Set `mode: approval` in the rules file to have a person approve each Live message before it is signed: through a
webhook to your own approval tool (`approval.webhook`), or through a link to a review page (`approval.links`).
The webhook needs nothing open. The review page is served by the service on `CLIKGATE_SIGNING_LISTEN` at
`/approvals`: put it behind your own sign-in proxy, set `CLIKGATE_SIGNING_APPROVER_HEADER` so nothing reaches the
page without that sign-in, and set `approval.links.base_url` to the address your people open. The start-up line
names every path the local address serves.

## Running it

The service keeps no state. Run as many copies as you want: Clikgate gives each request to one of them. Every copy
that holds your live key must use the same rules file and the same version.

**When the service is offline,** nothing is signed: new messages wait to publish, and the dashboard shows the
service as not connected. Messages already live keep showing, because their signatures are already on the phones.
The service keeps trying to reach Clikgate, with waits up to 30 seconds, and picks up waiting requests when it is
back.

### Linux (systemd)

```bash
sudo install -m 0755 clikgate-signing-service /usr/local/bin/
sudo useradd --system --no-create-home --shell /usr/sbin/nologin clikgate-signing
sudo install -d -m 0750 -o root -g clikgate-signing /etc/clikgate
sudo install -m 0640 -o root -g clikgate-signing clikgate-signing.yaml /etc/clikgate/
sudo install -m 0640 -o root -g clikgate-signing /dev/null /etc/clikgate/signing.env   # then add the variables
sudo install -m 0644 deploy/clikgate-signing-service.service /etc/systemd/system/
sudo systemctl enable --now clikgate-signing-service
journalctl -u clikgate-signing-service
```

`/etc/clikgate/signing.env` holds `CLIKGATE_API_KEY=…`, `CLIKGATE_SIGNING_KEY=…` and so on, one per line. The
unit file is in [`deploy/`](deploy/).

### macOS (launchd)

The service runs as its own hidden user, `_clikgatesigning`, so no other daemon shares its account:

```bash
sudo sh deploy/macos-user.sh                                     # the user, its group, no shell, no home
sudo install -m 0755 clikgate-signing-service /usr/local/bin/
sudo install -m 0600 -o root deploy/com.clikgate.signing-service.plist /Library/LaunchDaemons/   # fill in the variables first
sudo install -m 0640 -o _clikgatesigning /dev/null /var/log/clikgate-signing-service.log
sudo launchctl bootstrap system /Library/LaunchDaemons/com.clikgate.signing-service.plist
```

The plist (with your keys) stays readable by root only; launchd reads it and hands the variables to the service.

### Windows

Run it at start-up with Task Scheduler, as the built-in low-privilege `LOCAL SERVICE` account (no administrator
rights, no password to keep). In an Administrator PowerShell, in the folder you unpacked:

```powershell
.\deploy\install-windows.ps1 -ApiKey cg_live_... -SigningKey azure-kv://my-vault/clikgate-live/0123456789abcdef0123456789abcdef
```

The script ([`deploy/install-windows.ps1`](deploy/install-windows.ps1)) copies the program to
`%ProgramData%\Clikgate`, writes `start.cmd` with your settings (readable by Administrators, SYSTEM and LOCAL
SERVICE only), lets the service write only its log, and registers the task with restarts on failure. With keys in a
key vault, as above, no secret key is on the machine.

### Docker

```bash
docker run -d --name clikgate-signing --restart unless-stopped --read-only \
  -e CLIKGATE_API_KEY -e CLIKGATE_SIGNING_KEY -e CLIKGATE_SIGNING_TEST_KEY \
  -e CLIKGATE_SIGNING_RULES=/config/clikgate-signing.yaml \
  -v "$PWD/clikgate-signing.yaml:/config/clikgate-signing.yaml:ro" \
  ghcr.io/clikgate/clikgate-signing-service:1.0.0@sha256:5c29d3ff4c011fccca8ba77868739265fd617873fabba0a9ca485060b6da1861
```

The image has no shell and no package manager, runs as a non-root user and needs no writable disk.
For a health check from outside the container, add `-e CLIKGATE_SIGNING_LISTEN=0.0.0.0:8080 -e
CLIKGATE_SIGNING_LISTEN_OPEN=true -p 127.0.0.1:8080:8080`: the port is then reachable from this host only.

### Kubernetes

[`deploy/kubernetes.yaml`](deploy/kubernetes.yaml): a Deployment with two replicas, the keys from a Secret and the
rules from a ConfigMap. No Service and no Ingress: nothing connects in.

## Updating

Replace the one file (or the image tag) and restart. Check the new archive against the release's `SHA256SUMS`
first. During an update, run the old and the new version side by side only briefly: every copy that holds your
live key should run the same version.

## Commands

| Command | |
|---|---|
| `clikgate-signing-service` or `clikgate-signing-service run` | connect out to Clikgate and sign requests until stopped (Ctrl+C or SIGTERM) |
| `clikgate-signing-service check` | load the keys and the rules, print what is loaded, sign nothing, connect to nothing but your key vault |
| `clikgate-signing-service rules-example` | print the starter rules file |
| `clikgate-signing-service version` | print the version |

Exit codes: 0 stopped normally, 1 the configuration can't work, 2 unknown command.

## Security notes

- **Outgoing only:** HTTPS to Clikgate's API (and to your key vault). No port is opened unless you set
  `CLIKGATE_SIGNING_LISTEN`, and that address never takes signing requests.
- **What travels:** Clikgate sends the message to be signed (its text, images' checksums, buttons and links) and
  who published it. The service sends back signatures, key IDs, its version and the reasons for a refusal.
- **Never shown:** secret keys, the API key and vault credentials never appear in its output, errors or status.
- **Your rules bound what can be signed;** approval puts a person in front of every Live message. The full
  description of what signing protects against, and what it doesn't, is in the signing specification
  (`server/signing/SPEC.md` in this repository, section 19).

## Releasing

For maintainers. A release is made on a workstation; the workflow `signing-service-go-release` then rebuilds it and
publishes the archives only if they are the same bytes. Turn on **immutable releases** for the repository (Settings
› General › Releases) first, so a published release's files and tag can't be changed afterwards.

1. Set `Version` in `version.go` and add the release to `server/go/CHANGELOG.md`.
2. From `server/go`, with the Go release the workflow pins (`go-version` in the workflow), test and build the
   programs:

   ```bash
   go test -race -count=1 ./cmd/... ./internal/servicebuild/ ./signing/...
   go run ./internal/servicebuild -out /tmp/ss-a
   ```

3. Push the image and note its digest (the image holds only the Linux programs, so the README doesn't change it):

   ```bash
   docker buildx build --platform linux/amd64,linux/arm64 -f cmd/clikgate-signing-service/deploy/Dockerfile \
     -t ghcr.io/clikgate/clikgate-signing-service:1.0.0 --push /tmp/ss-a/image
   docker buildx imagetools inspect ghcr.io/clikgate/clikgate-signing-service:1.0.0   # Digest: sha256:…
   ```

4. Put the digest in the image lines of this README and the deploy files (a placeholder until the first release), then build again (the
   README is inside the archives) and check the two builds agree:

   ```bash
   go run ./internal/servicebuild -out /tmp/ss-b
   go run ./internal/servicebuild -out /tmp/ss-c && cmp /tmp/ss-b/SHA256SUMS /tmp/ss-c/SHA256SUMS
   ```

5. Fill in `release.json`: `go` (`go version`), `image_digest`, and `files` from `/tmp/ss-b/SHA256SUMS`. Give the
   same values to Clikgate's API (its Signing Service release constants), which shows them in the dashboard.
6. `go run ./internal/servicebuild -release-check /tmp/ss-b` must say "ready to release". It refuses while anything
   is still a placeholder.
7. Commit on `main`, tag `signing-service-go-v<Version>` and push the tag. The workflow checks the tag's commit is on
   `main`, rebuilds, runs the same check and makes the GitHub release with the archives and `SHA256SUMS`, with
   build provenance attestations.

`go install github.com/clikgate/clikgate-go/cmd/clikgate-signing-service@…` works once the Go module release that
holds this version is out (`server-go-release`).

## Licence

MIT. See [LICENSE](../../LICENSE).
