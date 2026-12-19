using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Configuration;

internal sealed record Customer(string FirstName, string? Email, string? Phone);

/// <summary>Stands in for your database.</summary>
internal sealed class Customers
{
    private readonly Dictionary<string, Customer> _all = new() { ["user_1"] = new("Ada", "ada@shop.example", "+2348000000000") };

    public Customer? Find(string customerId) => _all.GetValueOrDefault(customerId);
}

/// <summary>The address where a person can stop these emails. Signed, so nobody can stop them for someone else.</summary>
internal sealed class StopLinks(IConfiguration configuration)
{
    // Whoever can guess it can stop the emails of any customer. Keep one: with a new one, the links in the emails you already sent stop working
    private readonly byte[] _secret = configuration["LINK_SECRET"] is { Length: >= 32 } secret
        ? Encoding.UTF8.GetBytes(secret)
        : throw new InvalidOperationException("Set LINK_SECRET to a random text of at least 32 characters.");

    private readonly string _site = configuration["SITE"] ?? "https://shop.example";

    public string For(string customerId) => _site + "/stop?u=" + Uri.EscapeDataString(customerId) + "&s=" + Seal(customerId);

    public bool IsRight(string? customerId, string? seal) =>
        !string.IsNullOrEmpty(customerId) && seal is not null && CryptographicOperations.FixedTimeEquals(Encoding.UTF8.GetBytes(seal), Encoding.UTF8.GetBytes(Seal(customerId)));

    private string Seal(string customerId) => Convert.ToHexString(HMACSHA256.HashData(_secret, Encoding.UTF8.GetBytes(customerId)));
}
