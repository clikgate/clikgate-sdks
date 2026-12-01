using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using Clikgate.Signing;

namespace Clikgate.Tests.Signing;

/// <summary>The conformance vectors of message signing, and the vector keys.</summary>
internal static class Vectors
{
    public static readonly string Dir = Find();

    private static string Find()
    {
        var dir = new DirectoryInfo(AppContext.BaseDirectory);
        while (dir is not null)
        {
            var candidate = Path.Combine(dir.FullName, "server", "conformance", "vectors", "signing");
            if (Directory.Exists(candidate))
            {
                return candidate;
            }
            candidate = Path.Combine(dir.FullName, "conformance", "vectors", "signing");
            if (Directory.Exists(candidate))
            {
                return candidate;
            }
            dir = dir.Parent;
        }
        throw new InvalidOperationException("the signing vectors were not found");
    }

    public static Dictionary<string, object?> Load(string name) => (Dictionary<string, object?>)SigningJson.Parse(File.ReadAllBytes(Path.Combine(Dir, name)))!;

    public static byte[] FileBytes(string name) => File.ReadAllBytes(Path.Combine(Dir, name));

    public static List<Dictionary<string, object?>> List(Dictionary<string, object?> file, string key) =>
        ((List<object?>)file[key]!).Select(item => (Dictionary<string, object?>)item!).ToList();

    public static List<string> Strings(object? value) => value is null ? [] : ((List<object?>)value).Select(v => (string)v!).ToList();

    public static string Join(object? parts) => string.Concat(Strings(parts));

    public static byte[] Hex(string text) => SigningBytes.HexDecode(text) ?? throw new ArgumentException("not hex", nameof(text));

    public static object? Get(Dictionary<string, object?> map, string key) => map.TryGetValue(key, out var v) ? v : null;

    public static Dictionary<string, object?> Obj(object? value) => (Dictionary<string, object?>)value!;

    public static List<object?> Arr(object? value) => (List<object?>)value!;

    public sealed record Key(string Name, SigningSecretKey Secret, string SecretText, ISigningKey SigningKey)
    {
        public SigningPublicKey PublicKey => SigningKey.PublicKey;
    }

    private static readonly Lazy<Dictionary<string, Key>> KeysLazy = new(() =>
    {
        var output = new Dictionary<string, Key>(StringComparer.Ordinal);
        foreach (var item in List(Load("keys.json"), "keys"))
        {
            var secret = SigningKeys.MakeSecretKey(Role((string)item["role"]!), Algorithm((string)item["algorithm"]!), Hex((string)item["secret_hex"]!));
            var name = (string)item["name"]!;
            output[name] = new Key(name, secret, Join(item["secret_parts"]), SigningKeys.LocalSigningKey(secret));
        }
        return output;
    });

    public static Key KeyNamed(string name) => KeysLazy.Value.TryGetValue(name, out var k) ? k : throw new ArgumentException("no vector key " + name, nameof(name));

    public static List<ISigningKey> Pick(object? names) => Strings(names).Select(n => KeyNamed(n).SigningKey).ToList();

    public static SigningKeyRole Role(string wire) => wire switch
    {
        "live" => SigningKeyRole.Live,
        "backup" => SigningKeyRole.Backup,
        _ => SigningKeyRole.Test,
    };

    public static KeyAlgorithm Algorithm(string wire) => wire == "ed25519" ? KeyAlgorithm.Ed25519 : KeyAlgorithm.P256;

    /// <summary>{"$decimal": "1.5"} back to the number it stands for.</summary>
    public static object? Decode(object? value)
    {
        if (value is List<object?> list)
        {
            return list.Select(Decode).ToList();
        }
        if (value is Dictionary<string, object?> map)
        {
            if (map.TryGetValue("$decimal", out var d) && d is string text)
            {
                return double.Parse(text, System.Globalization.CultureInfo.InvariantCulture);
            }
            return map.ToDictionary(e => e.Key, e => Decode(e.Value), StringComparer.Ordinal);
        }
        return value;
    }

    private static bool IsNumber(object? v) => v is long or int or double or float or decimal;

    /// <summary>Deep equality of JSON values; numbers by value, object keys in any order.</summary>
    public static bool Same(object? a, object? b)
    {
        if (a is null || b is null)
        {
            return a is null && b is null;
        }
        if (IsNumber(a) && IsNumber(b))
        {
            return Convert.ToDouble(a, System.Globalization.CultureInfo.InvariantCulture) == Convert.ToDouble(b, System.Globalization.CultureInfo.InvariantCulture);
        }
        if (a is IDictionary x && b is IDictionary y)
        {
            if (x.Count != y.Count)
            {
                return false;
            }
            foreach (DictionaryEntry e in x)
            {
                if (!y.Contains(e.Key) || !Same(e.Value, y[e.Key]))
                {
                    return false;
                }
            }
            return true;
        }
        if (a is IList l && b is IList m && a is not string)
        {
            if (l.Count != m.Count)
            {
                return false;
            }
            for (var i = 0; i < l.Count; i++)
            {
                if (!Same(l[i], m[i]))
                {
                    return false;
                }
            }
            return true;
        }
        return a.Equals(b);
    }
}

/// <summary>Collects every mismatch of one file, so a failure lists them all.</summary>
internal sealed class Cases(string file)
{
    public static readonly Dictionary<string, int> Counts = new(StringComparer.Ordinal);
    private readonly List<string> _failures = [];
    private int _count;

    public void Check(bool ok, string what)
    {
        _count++;
        if (!ok)
        {
            _failures.Add(what);
        }
    }

    public void Equal(object? expected, object? actual, string what)
    {
        _count++;
        if (!Vectors.Same(expected, actual))
        {
            _failures.Add(what + ": expected " + SigningJson.Stringify(expected) + " but got " + SigningJson.Stringify(actual));
        }
    }

    public void Done()
    {
        lock (Counts)
        {
            Counts[file] = _count;
            var target = Path.Combine(AppContext.BaseDirectory, "signing-vectors.txt");
            File.WriteAllLines(target, Counts.OrderBy(c => c.Key, StringComparer.Ordinal).Select(c => c.Key + " " + c.Value).Append("total " + Counts.Values.Sum()));
        }
        Xunit.Assert.True(_failures.Count == 0, file + ": " + _failures.Count + " of " + _count + " cases failed:\n" + string.Join("\n", _failures.Take(40)));
    }
}
