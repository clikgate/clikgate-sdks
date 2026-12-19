using Xunit;

namespace Clikgate.Tests.Signing;

/// <summary>The test classes that make clients with signing on run one after another: the start-up line is per process.</summary>
[CollectionDefinition(Name)]
public sealed class SigningClients
{
    /// <summary>The collection's name.</summary>
    public const string Name = "signing clients";
}
