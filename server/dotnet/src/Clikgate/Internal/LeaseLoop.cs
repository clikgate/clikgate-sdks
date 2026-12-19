using System;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Internal;

/// <summary>
/// The outgoing connection both message signing and the messages your server sends run on: turn after turn, each asking
/// Clikgate for work. It waits longer after a failed turn and a minute after Clikgate refused the API key. It runs on the
/// thread pool and never keeps the process alive. What a turn does, and what is logged, is the caller's.
/// </summary>
internal sealed class LeaseLoop
{
    /// <summary>The shortest time between two turns that brought nothing.</summary>
    public const int MinPollIntervalMs = 1000;

    /// <summary>The longest wait after a failed turn.</summary>
    public const int MaxBackoffMs = 30_000;

    /// <summary>The wait after Clikgate refused the API key, and while there is nothing to ask for.</summary>
    public const int AuthBackoffMs = 60_000;

    /// <summary>What a loop turns.</summary>
    public interface ITurns
    {
        /// <summary>One turn: asks for work and takes care of it. Returns how much there was; throws when it failed.</summary>
        Task<int> TurnAsync(CancellationToken cancellationToken);

        /// <summary>True while there is nothing this process could ask for.</summary>
        bool Idle { get; }

        /// <summary>The HTTP status an error carries, or null.</summary>
        int? StatusOf(Exception error);

        /// <summary>Clikgate refused the API key (401 or 403). <paramref name="first"/>: the first time since a turn went well.</summary>
        void Refused(Exception error, bool first);

        /// <summary>The third failed turn in a row.</summary>
        void Unreachable();
    }

    private readonly ITurns _turns;
    private readonly Func<int, CancellationToken, Task> _delay;
    private readonly Func<double> _random;
    private CancellationTokenSource? _stop;
    private Task? _loop;

    public LeaseLoop(ITurns turns, Func<int, CancellationToken, Task>? delay = null, Func<double>? random = null)
    {
        _turns = turns;
        _delay = delay ?? ((ms, ct) => Task.Delay(ms, ct));
        var rng = new Random();
        _random = random ?? (() => rng.NextDouble());
    }

    /// <summary>True while the loop runs.</summary>
    public bool Running => _loop is not null && !_loop.IsCompleted;

    /// <summary>Full jitter: a random wait up to 500 ms doubled per failure in a row, capped at 30 s.</summary>
    public static int BackoffMs(int failures, double random) => (int)Math.Floor(random * Math.Min(MaxBackoffMs, 500L * (1L << Math.Min(failures, 16))));

    /// <summary>Starts in the background; does nothing while it runs. Never throws.</summary>
    public void Start()
    {
        if (Running)
        {
            return;
        }
        _stop = new CancellationTokenSource();
        var token = _stop.Token;
        _loop = Task.Run(() => RunAsync(token));
    }

    /// <summary>Stops; a turn's call in flight is cancelled. Waits at most a second for it.</summary>
    public async Task StopAsync()
    {
        _stop?.Cancel();
        if (_loop is not null)
        {
            await Task.WhenAny(_loop, Task.Delay(1000)).ConfigureAwait(false);
        }
    }

    private async Task RunAsync(CancellationToken ct)
    {
        var failures = 0;
        var refused = false;
        while (!ct.IsCancellationRequested)
        {
            try
            {
                var clock = Stopwatch.StartNew();
                var given = await _turns.TurnAsync(ct).ConfigureAwait(false);
                failures = 0;
                refused = false;
                if (_turns.Idle)
                {
                    await _delay(AuthBackoffMs, ct).ConfigureAwait(false);
                }
                else if (given == 0 && clock.ElapsedMilliseconds < MinPollIntervalMs)
                {
                    // An empty answer that came back at once must not turn into a busy loop
                    await _delay(MinPollIntervalMs, ct).ConfigureAwait(false);
                }
            }
            catch (OperationCanceledException) when (ct.IsCancellationRequested)
            {
                break;
            }
            catch (Exception e)
            {
                try
                {
                    if (_turns.StatusOf(e) is 401 or 403)
                    {
                        _turns.Refused(e, !refused);
                        refused = true;
                        await _delay(AuthBackoffMs, ct).ConfigureAwait(false);
                    }
                    else
                    {
                        failures++;
                        if (failures == 3)
                        {
                            _turns.Unreachable();
                        }
                        await _delay(BackoffMs(failures, _random()), ct).ConfigureAwait(false);
                    }
                }
                catch (OperationCanceledException)
                {
                    break;
                }
            }
        }
    }
}
