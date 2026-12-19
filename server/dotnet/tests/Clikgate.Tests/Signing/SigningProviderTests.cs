using System.Linq;
using System.Reflection;
using System.Threading;
using Clikgate.Signing;
using Xunit;

namespace Clikgate.Tests.Signing;

/// <summary>The Ed25519 provider is found on first use, also when many threads use it first at the same time.</summary>
[Collection(SigningClients.Name)]
public class SigningProviderTests
{
    [Fact]
    public void EveryThreadGetsTheProviderOnFirstUse()
    {
        var provider = typeof(SigningCrypto).GetField("_provider", BindingFlags.NonPublic | BindingFlags.Static)!;
        var looked = typeof(SigningCrypto).GetField("_looked", BindingFlags.NonPublic | BindingFlags.Static)!;
        var kept = SigningCrypto.Provider;
        Assert.NotNull(kept);
        try
        {
            for (var round = 0; round < 200; round++)
            {
                // As in a process that has not signed or checked anything yet
                looked.SetValue(null, true);
                provider.SetValue(null, null);
                looked.SetValue(null, false);
                var found = new ISigningCryptoProvider?[8];
                using var start = new Barrier(found.Length);
                var threads = Enumerable.Range(0, found.Length).Select(i => new Thread(() =>
                {
                    start.SignalAndWait();
                    found[i] = SigningCrypto.Provider;
                })).ToList();
                threads.ForEach(thread => thread.Start());
                threads.ForEach(thread => thread.Join());
                Assert.All(found, Assert.NotNull);
            }
        }
        finally
        {
            SigningCrypto.Provider = kept;
        }
    }
}
