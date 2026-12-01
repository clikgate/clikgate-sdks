using System;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Signing;

/// <summary>
/// Message signing in the Clikgate client: <c>client.Signing</c>. With the signing keys in the environment
/// (<c>CLIKGATE_SIGNING_KEY</c>, <c>CLIKGATE_SIGNING_BACKUP_KEY</c>, <c>CLIKGATE_SIGNING_TEST_KEY</c>) or in
/// <c>ClikgateOptions.Signing</c>, the client signs in-app messages by itself over an outgoing connection with its own API
/// key: no route, no open port. Without keys, signing stays off.
/// </summary>
public sealed class ClikgateSigning : IDisposable
{
    private readonly Signer? _signer;
    private readonly ISigningApi? _api;
    private readonly SigningWorker? _worker;
    private readonly IHttpFetch? _fetch;
    private readonly ISigningLogger? _logger;
    private readonly Func<CancellationToken, Task<string?>> _organization;

    private ClikgateSigning(Signer? signer, ISigningApi? api, SigningWorker? worker, IHttpFetch? fetch, ISigningLogger? logger, Func<CancellationToken, Task<string?>> organization)
    {
        _signer = signer;
        _api = api;
        _worker = worker;
        _fetch = fetch;
        _logger = logger;
        _organization = organization;
    }

    /// <summary>The client's logger, as the signer's.</summary>
    internal sealed class LoggerAdapter(IClikgateLogger logger) : ISigningLogger
    {
        public void Log(string level, string code, string message) => logger.Log(
            level switch
            {
                "info" => ClikgateLogLevel.Info,
                "warn" => ClikgateLogLevel.Warning,
                "error" => ClikgateLogLevel.Error,
                _ => ClikgateLogLevel.Debug,
            },
            code,
            message);
    }

    /// <summary>
    /// Makes the signer (configuration errors are thrown here, never later), logs the start-up line and starts the outgoing
    /// connection. Called by the client.
    /// </summary>
    internal static ClikgateSigning Start(SigningOptions? given, string apiKey, string baseUrl, HttpClient http, IClikgateLogger clientLogger, Func<long> now, string userAgent, string sdk, Func<CancellationToken, Task<string?>> organization)
    {
        var options = (given ?? new SigningOptions()).Copy();
        options.Logger ??= new LoggerAdapter(clientLogger);
        options.Fetch ??= new HttpClientFetch(http);
        options.Now ??= now;
        options.Sdk ??= sdk;
        // The signer reads files and may call a key vault: done once, here, without a synchronization context
        var signer = Task.Run(() => Signer.CreateAsync(options)).GetAwaiter().GetResult();
        if (signer is null)
        {
            // Without keys signing stays off, silently: no connection, no route, no log line
            return new ClikgateSigning(null, null, null, null, options.Logger, organization);
        }
        var api = new HttpSigningApi(apiKey, baseUrl, options.Fetch, userAgent);
        var worker = new SigningWorker(signer, api, options.Logger, options.Sdk);
        // Logged once per process, when it first starts to take requests. A client polls, so the line names the outgoing
        // connection, and the route too when a request key is set
        if (Interlocked.Exchange(ref _announced, 1) == 0)
        {
            signer.Announce(signer.HasRequestKey ? "outgoing connection and signing route" : "outgoing connection");
        }
        worker.Start();
        return new ClikgateSigning(signer, api, worker, options.Fetch, options.Logger, organization);
    }

    /// <summary>1 once this process has logged the start-up line.</summary>
    private static int _announced;

    /// <summary>For tests: lets the next client log the start-up line again, as a fresh process would.</summary>
    internal static void ForgetAnnouncement() => Interlocked.Exchange(ref _announced, 0);

    /// <summary>True when signing keys are loaded and this client signs.</summary>
    public bool IsOn => _signer is not null;

    private Signer Require() => _signer ?? throw new SigningConfigurationException(
        "signing_no_keys",
        "Clikgate signing is off: set CLIKGATE_SIGNING_KEY (and the backup and test keys), or ClikgateOptions.Signing.Key");

    /// <summary>The signer itself (advanced). Throws when signing is off.</summary>
    public Signer Signer => Require();

    /// <summary>
    /// The signing route, for serverless backends that can't keep the outgoing connection. Map it with
    /// <c>app.MapClikgateSigning("/clikgate/sign")</c> from <c>Clikgate.AspNetCore</c>. With signing off it still returns
    /// a route, which answers every POST <c>503 signing_off</c>: mounting it never fails because the keys aren't there.
    /// </summary>
    public SigningRoute Handler() => new(_signer);

    /// <summary>The review page of approval links (<c>approval.links.base_url</c>). Throws when signing is off.</summary>
    public ApprovalPage ApprovalsHandler() => new(Require(), _api!, _fetch);

    /// <summary>Which keys are loaded (by key ID), where they came from and which rules apply; null when off.</summary>
    public SigningStatus? Status() => _signer?.Status();

    /// <summary>
    /// Revokes the main key: makes the notice signed with the backup key (which must be loaded here), switches this process
    /// to the backup key and sends the notice to Clikgate. It can't be undone; then put the backup key in
    /// <c>CLIKGATE_SIGNING_KEY</c> on every signing server.
    /// </summary>
    public async Task<Signer.Revocation> RevokeAsync(SigningKeyRole which, string? organizationId = null, CancellationToken cancellationToken = default)
    {
        var signer = Require();
        var org = organizationId;
        if (org is null && signer.Rules.Organization is null)
        {
            org = await _organization(cancellationToken).ConfigureAwait(false);
        }
        var notice = await signer.RevokeAsync(which, org, cancellationToken).ConfigureAwait(false);
        if (_api is not null)
        {
            try
            {
                await _api.SubmitRevocationAsync(notice.ToMap(), cancellationToken).ConfigureAwait(false);
                notice.Sent = true;
            }
            catch (Exception)
            {
                _logger?.Log("error", "signing_revocation_not_sent", "Clikgate signing: the revocation notice couldn't be sent to Clikgate; send it again with the notice this call returned");
            }
        }
        return notice;
    }

    /// <summary>Sends a revocation notice to Clikgate again, after <see cref="RevokeAsync"/> returned it with <c>Sent</c> false.</summary>
    public async Task SubmitRevocationAsync(Signer.Revocation notice, CancellationToken cancellationToken = default)
    {
        Require();
        await _api!.SubmitRevocationAsync(notice.ToMap(), cancellationToken).ConfigureAwait(false);
        notice.Sent = true;
    }

    /// <summary>Stops the outgoing connection.</summary>
    public Task StopAsync() => _worker?.StopAsync() ?? Task.CompletedTask;

    /// <inheritdoc/>
    public void Dispose() => _ = StopAsync();
}
