using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Clikgate.Internal;
using Clikgate.Signing;

namespace Clikgate.Messaging;

/// <summary>
/// The outgoing connection for messages: the shared loop asks Clikgate for send requests, and each is handed out as soon
/// as it is here. A slow provider holds up its own request only. One object is one connection: once stopped, it stays so.
/// </summary>
internal sealed class MessagesConnection : LeaseLoop.ITurns
{
    private const int WaitSeconds = 25;
    private const int MaxLeaseBytes = 8_388_608;

    /// <summary>How often the server says again which variables it fills.</summary>
    private const long DeclareEveryMs = 12 * 3600 * 1000L;

    private readonly Messages _owner;
    private readonly Requester _requester;
    private readonly MessagesLog _log;
    private readonly Calls _calls;
    private readonly int _concurrency;
    private readonly LeaseLoop _loop;
    private readonly object _places = new();
    private TaskCompletionSource<bool>? _freed;
    private int _taken;
    private bool _closed;
    private volatile bool _declareDue = true;
    private long _declaredAt;
    private bool _opened;
    private bool _hungSaid;
    private string? _refusal;

    public MessagesConnection(Messages owner, Requester requester, MessagesLog log, Calls calls, int concurrency)
    {
        _owner = owner;
        _requester = requester;
        _log = log;
        _calls = calls;
        _concurrency = concurrency;
        _loop = new LeaseLoop(this);
    }

    /// <summary>A random name for this connection, so Clikgate can tell servers apart. Not a secret.</summary>
    public string WorkerId { get; } = Messages.RandomId();

    public void Start()
    {
        // What the caller has in its AsyncLocals (a request, a trace) isn't the connection's
        if (ExecutionContext.IsFlowSuppressed())
        {
            _loop.Start();
            return;
        }
        using (ExecutionContext.SuppressFlow())
        {
            _loop.Start();
        }
    }

    /// <summary>Stops asking. Requests in hand go on. An answer that comes after this isn't used: its requests are offered again.</summary>
    public void Stop()
    {
        lock (_places)
        {
            _closed = true;
            _freed?.TrySetResult(true);
        }
        _ = _loop.StopAsync();
    }

    /// <summary>The variables or channels changed: the next turn says so.</summary>
    public void Changed() => _declareDue = true;

    /// <summary>One turn: declares when it is due, waits for a free place, asks, and hands out what came back.</summary>
    public async Task<int> TurnAsync(CancellationToken cancellationToken)
    {
        if (_declareDue || _requester.Clock.NowMilliseconds() - _declaredAt >= DeclareEveryMs)
        {
            await DeclareAsync(cancellationToken).ConfigureAwait(false);
        }
        var free = await FreePlacesAsync(cancellationToken).ConfigureAwait(false);
        if (free == 0)
        {
            return 0;
        }
        _requester.AllowManyConnections();
        // One attempt, never longer than it asked to wait and a little more. An HttpClient of the application's own may
        // give up sooner: then it isn't asked to wait that long
        var wait = WaitSeconds;
        if (_requester.HttpTimeout is { } limit && limit < TimeSpan.FromSeconds(WaitSeconds + 10))
        {
            wait = Math.Max(1, Math.Min(WaitSeconds, (int)limit.TotalSeconds - 5));
        }
        var body = new Dictionary<string, object?>(StringComparer.Ordinal)
        {
            ["protocol"] = 1,
            ["worker_id"] = WorkerId,
            ["wait_seconds"] = wait,
            ["max_requests"] = free,
            ["channels"] = _owner.Channels(),
        };
        var request = new ApiRequest("POST", "/v1/send-requests/lease") { MaxRetries = 0, Timeout = TimeSpan.FromSeconds(wait + 10), MaxBytes = MaxLeaseBytes }.WithBody(body);
        var answer = HttpSigningApi.ReadLeaseAnswer(Encoding.UTF8.GetString((await _requester.SendAsync(request, cancellationToken).ConfigureAwait(false)).Body), free, true)
            ?? throw new ClikgateException("The answer could not be read.", "invalid_response");
        _refusal = null;
        if (!_opened)
        {
            _opened = true;
            _log.Info("messages_on", "connected; send requests come in over the outgoing connection");
        }
        lock (_places)
        {
            if (_closed)
            {
                return 0;
            }
            _taken += answer.Requests.Count;
            // Counted before any of them runs: whoever waits for the messages in hand waits for these too
            _owner.Count(answer.Requests.Count);
        }
        foreach (var leased in answer.Requests)
        {
            _ = Task.Run(() => OneAsync(leased), CancellationToken.None);
        }
        return answer.Requests.Count;
    }

    private async Task OneAsync(LeasedRequest leased)
    {
        try
        {
            await _owner.HandleLeasedAsync(leased.LeaseId, leased.Request).ConfigureAwait(false);
        }
        finally
        {
            lock (_places)
            {
                _taken--;
                _freed?.TrySetResult(true);
            }
            _owner.Count(-1);
        }
    }

    /// <summary>How many places are free, once there is one; 0 when the connection was closed.</summary>
    private async Task<int> FreePlacesAsync(CancellationToken cancellationToken)
    {
        while (true)
        {
            Task freed;
            lock (_places)
            {
                if (_closed)
                {
                    return 0;
                }
                if (_calls.Hung < Calls.MaxHung)
                {
                    _hungSaid = false;
                    if (_taken < _concurrency)
                    {
                        return _concurrency - _taken;
                    }
                }
                _freed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                freed = _freed.Task;
            }
            if (_calls.Hung >= Calls.MaxHung && !_hungSaid)
            {
                _hungSaid = true;
                _log.Error("messages_functions_hang", Calls.MaxHung.ToString(CultureInfo.InvariantCulture) + " of your functions were too slow and still run. No new message is taken until some of them end");
            }
            await Task.WhenAny(freed, Task.Delay(1000, cancellationToken)).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
        }
    }

    private async Task DeclareAsync(CancellationToken cancellationToken)
    {
        _declareDue = false;
        try
        {
            await _owner.DeclareAsync(WorkerId, new RequestOptions { MaxRetries = 0 }, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception e)
        {
            if (e is not ClikgateException known || known.HttpStatus is null or 401 or 403 or 429 or >= 500)
            {
                _declareDue = true;
                throw;
            }
            _log.Warn("messages_declare_failed", "Clikgate didn't take this server's variables (" + MessageText.ShownCode(known.Code) + "). Messages are still sent; it is tried again in 12 hours");
        }
        _declaredAt = _requester.Clock.NowMilliseconds();
    }

    // What the loop asks for

    public bool Idle => false;

    public int? StatusOf(Exception error) => (error as ClikgateException)?.HttpStatus;

    public void Refused(Exception error, bool first)
    {
        var off = (error as ClikgateException)?.Code == "flows_sending_off";
        var now = off ? "messages_sending_off" : "messages_connection_refused";
        if (now == _refusal)
        {
            return;
        }
        _refusal = now;
        if (off)
        {
            _log.Warn(now, "sending by flows is switched off for this organisation. The connection waits and asks again once a minute");
        }
        else
        {
            _log.Error(now, "Clikgate refused the API key for the messages connection. It needs the scope messages:send. The connection waits until the key works");
        }
    }

    public void Unreachable() => _log.Warn("messages_connection_failed", "Clikgate can't be reached. No messages come in; trying again");
}
