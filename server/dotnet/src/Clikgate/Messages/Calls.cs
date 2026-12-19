using System;
using System.Globalization;
using System.Threading;
using System.Threading.Tasks;

namespace Clikgate.Messaging;

/// <summary>The client's logger, with one start for every line of this area. A broken logger never breaks a send.</summary>
internal sealed class MessagesLog(IClikgateLogger logger)
{
    private void Write(ClikgateLogLevel level, string code, string text)
    {
        try
        {
            logger.Log(level, code, "Clikgate messages: " + text);
        }
        catch (Exception)
        {
            // the send goes on
        }
    }

    public void Debug(string code, string text) => Write(ClikgateLogLevel.Debug, code, text);

    public void Info(string code, string text) => Write(ClikgateLogLevel.Info, code, text);

    public void Warn(string code, string text) => Write(ClikgateLogLevel.Warning, code, text);

    public void Error(string code, string text) => Write(ClikgateLogLevel.Error, code, text);
}

/// <summary>What became of a call: its value, or why there is none (<see cref="Why"/>). <see cref="Ran"/> is false when the function never ran at all.</summary>
internal readonly struct Called<T>(T? value, string? why, bool ran)
{
    public T? Value { get; } = value;

    public string? Why { get; } = why;

    public bool Ran { get; } = ran;

    public bool Ok => Why is null;
}

/// <summary>
/// Calling the application's functions, each on the thread pool and within a time limit. A function that is too slow has
/// its token cancelled and is left behind: it may go on, and what it returns is no longer used. What a function throws
/// never leaves here, only the name of its class.
/// </summary>
internal sealed class Calls
{
    /// <summary>Functions that were left behind and still run: at this many, the connection takes nothing new in.</summary>
    public const int MaxHung = 50;

    private const int Waiting = 0;
    private const int Running = 1;
    private const int Left = 2;
    private int _hung;

    /// <summary>How many functions were left behind and still run.</summary>
    public int Hung => Volatile.Read(ref _hung);

    /// <summary>Calls a function, and waits at most <paramref name="limit"/> for it. Never throws.</summary>
    public async Task<Called<T>> CallAsync<T>(Func<CancellationToken, Task<T>> function, TimeSpan limit)
    {
        var tooSlow = new CancellationTokenSource();
        var state = Waiting;
        var work = Task.Run(async () =>
        {
            if (Interlocked.CompareExchange(ref state, Running, Waiting) != Waiting)
            {
                return default!;
            }
            return await function(tooSlow.Token).ConfigureAwait(false);
        });
        using (var timer = new CancellationTokenSource())
        {
            await Task.WhenAny(work, Task.Delay(limit, timer.Token)).ConfigureAwait(false);
            timer.Cancel();
        }
        if (!work.IsCompleted)
        {
            if (Interlocked.CompareExchange(ref state, Left, Waiting) == Waiting)
            {
                return new Called<T>(default, "could not be called in time", false);
            }
            Interlocked.Increment(ref _hung);
            _ = LeaveAsync(work, tooSlow);
            return new Called<T>(default, "took longer than " + ((long)limit.TotalMilliseconds).ToString(CultureInfo.InvariantCulture) + " ms", true);
        }
        try
        {
            return new Called<T>(await work.ConfigureAwait(false), null, true);
        }
        catch (Exception e)
        {
            return new Called<T>(default, "threw " + MessageText.ClassName(e), true);
        }
        finally
        {
            tooSlow.Dispose();
        }
    }

    /// <summary>Asks a function to stop and waits until it has.</summary>
    private async Task LeaveAsync(Task work, CancellationTokenSource tooSlow)
    {
        // What the application registered on the token runs inside Cancel(): not on this thread, and it may throw or hang
        _ = Task.Run(() =>
        {
            try
            {
                tooSlow.Cancel();
            }
            catch (Exception)
            {
                // the application's own callback
            }
        });
        try
        {
            await work.ConfigureAwait(false);
        }
        catch (Exception)
        {
            // it was given up already
        }
        Interlocked.Decrement(ref _hung);
    }
}
