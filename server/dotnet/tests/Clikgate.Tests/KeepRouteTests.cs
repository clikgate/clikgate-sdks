using System.Collections.Generic;
using System.Linq;
using System.Text;
using Xunit;

namespace Clikgate.Tests;

/// <summary>The /cg/keep core, the _cg_kept=s marker and ClickIds.Context (SPEC 13, 13.1).</summary>
public class KeepRouteTests
{
    private const string Cid = "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6";
    private const string Cookie = "_cg_cgid=" + Cid + "; Path=/; Max-Age=2592000; SameSite=Lax; Secure";
    private const string Marker = "_cg_kept=s; Path=/; Max-Age=2592000; SameSite=Lax; Secure";
    private const string Consented = "_cg_ok=1; Path=/; Max-Age=2592000; SameSite=Lax; Secure";

    private static byte[] Body(string id, string page) => Encoding.UTF8.GetBytes("{\"click_id\":\"" + id + "\",\"page_click_id\":\"" + page + "\",\"attribution\":\"allowed\"}");

    private static KeepResponse Keep(ClikgateKeepRoute route, string method, byte[] body, params string[] kv)
    {
        var h = new Dictionary<string, string>(System.StringComparer.OrdinalIgnoreCase) { ["Host"] = "shop.example.com" };
        for (var i = 0; i < kv.Length; i += 2)
        {
            h[kv[i]] = kv[i + 1];
        }
        var r = route.Respond(method, name => h.TryGetValue(name, out var v) ? v : null, body);
        Assert.Equal(new KeyValuePair<string, string>("Cache-Control", "no-store, private"), r.Headers[0]);
        Assert.DoesNotContain(r.Headers, x => x.Key == "Location");
        return r;
    }

    private static string[] Cookies(KeepResponse r) => r.Headers.Where(x => x.Key == "Set-Cookie").Select(x => x.Value).ToArray();

    [Fact]
    public void Same_origin_sets_the_cookie_and_the_marker()
    {
        var r = Keep(new ClickIds().KeepRoute(), "POST", Body(Cid, Cid), "Sec-Fetch-Site", "same-origin");
        Assert.Equal(204, r.Status);
        Assert.Equal([Cookie, Marker, Consented], Cookies(r));
        Assert.DoesNotContain("HttpOnly", Cookies(r)[0], System.StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Origin_must_match_the_host_and_port()
    {
        var route = new ClickIds().KeepRoute();
        Assert.Equal(204, Keep(route, "POST", Body(Cid, Cid), "Origin", "https://SHOP.example.com").Status);
        Assert.Equal(204, Keep(route, "POST", Body(Cid, Cid), "Origin", "https://shop.example.com", "X-Forwarded-Host", "shop.example.com, lb.internal", "Host", "lb.internal").Status);
        foreach (var origin in new[] { "https://shop.example.com:8443", "https://evil.example.net", "null" })
        {
            var r = Keep(route, "POST", Body(Cid, Cid), "Origin", origin);
            Assert.Equal(403, r.Status);
            Assert.Empty(Cookies(r));
        }
        Assert.Equal(403, Keep(route, "POST", Body(Cid, Cid)).Status);
        Assert.Equal(403, Keep(route, "POST", Body(Cid, Cid), "Sec-Fetch-Site", "same-site").Status);
        Assert.Equal(403, Keep(route, "POST", Body(Cid, Cid), "Sec-Fetch-Site", "cross-site", "Origin", "https://shop.example.com").Status);
    }

    [Fact]
    public void Only_post_and_only_good_bodies_nothing_echoed()
    {
        var route = new ClickIds().KeepRoute();
        var get = Keep(route, "GET", [], "Sec-Fetch-Site", "same-origin");
        Assert.Equal(405, get.Status);
        Assert.Equal(new KeyValuePair<string, string>("Allow", "POST"), get.Headers[1]);
        var big = Encoding.UTF8.GetBytes("{\"click_id\":\"" + Cid + "\",\"page_click_id\":\"" + Cid + "\",\"attribution\":\"allowed\",\"pad\":\"" + new string('x', 1000) + "\"}");
        var bad = new[] { Body(Cid, "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W7"), Body("<script>", "<script>"), Body(Cid.ToLowerInvariant(), Cid.ToLowerInvariant()), Encoding.UTF8.GetBytes("[]"), Encoding.UTF8.GetBytes("x"), Encoding.UTF8.GetBytes("{\"click_id\":\"" + Cid + "\",\"click_id\":\"" + Cid + "\",\"page_click_id\":\"" + Cid + "\",\"attribution\":\"allowed\"}"), big, [] };
        foreach (var b in bad)
        {
            var r = Keep(route, "POST", b, "Sec-Fetch-Site", "same-origin");
            Assert.Equal(400, r.Status);
            Assert.Single(r.Headers);
        }
    }

    [Fact]
    public void Options_and_the_configured_name()
    {
        var route = new ClickIds(() => "ref").KeepRoute(new CookieOptions { Days = 90, Secure = false, Domain = ".example.com" });
        var body = Encoding.UTF8.GetBytes("{\"click_id\":\"" + Cid + "\",\"page_click_id\":\"" + Cid + "\",\"attribution\":\"allowed\",\"name\":\"session\"}");
        Assert.Equal(["_cg_ref=" + Cid + "; Path=/; Max-Age=7776000; Domain=.example.com; SameSite=Lax", "_cg_kept=s; Path=/; Max-Age=7776000; Domain=.example.com; SameSite=Lax", "_cg_ok=1; Path=/; Max-Age=7776000; Domain=.example.com; SameSite=Lax"], Cookies(Keep(route, "POST", body, "Sec-Fetch-Site", "same-origin")));
        foreach (var days in new[] { 0d, 401d, 1.5d })
        {
            var e = Assert.Throws<InvalidRequestException>(() => new ClickIds().KeepRoute(new CookieOptions { Days = days }));
            Assert.Equal("invalid_argument", e.Code);
        }
    }

    [Fact]
    public void Keep_refuses_a_statement_other_than_allowed()
    {
        var route = new ClickIds().KeepRoute();
        var pair = "\"click_id\":\"" + Cid + "\",\"page_click_id\":\"" + Cid + "\"";
        foreach (var json in new[] { "{" + pair + ",\"attribution\":\"denied\"}", "{" + pair + ",\"attribution\":true}", "{" + pair + ",\"attribution\":\"Allowed\"}", "{" + pair + ",\"attribution\":null}" })
        {
            var r = Keep(route, "POST", Encoding.UTF8.GetBytes(json), "Sec-Fetch-Site", "same-origin", "CF-IPCountry", "NG");
            Assert.Equal(400, r.Status);
            Assert.Single(r.Headers);
        }
    }

    [Fact]
    public void Keep_without_a_statement_follows_the_edge_rule()
    {
        // SPEC 13.2: an older web script sends no statement; consent is unknown, so the edge rule decides on the request
        var route = new ClickIds().KeepRoute();
        var old = Encoding.UTF8.GetBytes("{\"click_id\":\"" + Cid + "\",\"page_click_id\":\"" + Cid + "\"}");
        foreach (var extra in new[] { new string[0], new[] { "CF-IPCountry", "NG" }, new[] { "CF-IPCountry", "XX" }, new[] { "CF-IPCountry", "DE", "Cookie", "_cg_ok=1" } })
        {
            var r = Keep(route, "POST", old, ["Sec-Fetch-Site", "same-origin", .. extra]);
            Assert.Equal(204, r.Status);
            Assert.Equal([Cookie, Marker], Cookies(r));
        }
        foreach (var extra in new[] { new[] { "CF-IPCountry", "DE" }, new[] { "CloudFront-Viewer-Country", "GB" }, new[] { "X-Vercel-IP-Country", "CH", "Cookie", "_cg_ok=0" } })
        {
            var r = Keep(route, "POST", old, ["Sec-Fetch-Site", "same-origin", .. extra]);
            Assert.Equal(400, r.Status);
            Assert.Empty(Cookies(r));
        }
    }

    [Fact]
    public void Persist_with_consent()
    {
        var set = new List<string> { "session=abc" };
        Assert.False(new ClickIds().Persist((_, v) => set.Add(v), Cid, null, false));
        Assert.Equal(["session=abc"], set);
        set.Clear();
        Assert.True(new ClickIds().Persist((_, v) => set.Add(v), Cid, null, true));
        Assert.Equal([Cookie, Marker, Consented], set);
        set.Clear();
        Assert.True(new ClickIds().Persist((_, v) => set.Add(v), Cid, null, null));
        Assert.Equal([Cookie, Marker], set);
        Assert.Equal(Consented, new ClickIds().ConsentMarkerHeader());
    }

    [Fact]
    public void The_cookie_needs_consent_in_the_consent_regions()
    {
        var ids = new ClickIds();
        var cookie = "_cg_cgid=" + Cid;
        Assert.Null(ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie, ["CF-IPCountry"] = "DE" }));
        Assert.Equal(Cid, ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie + "; _cg_ok=1", ["cf-ipcountry"] = "de" }));
        Assert.Null(ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie + "; _cg_ok=0", ["CloudFront-Viewer-Country"] = "FR" }));
        Assert.Equal(Cid, ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie, ["CF-IPCountry"] = "NG" }));
        Assert.Equal(Cid, ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie }));
        Assert.Equal(Cid, ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie, ["CF-IPCountry"] = "XX" }));
        Assert.Equal(Cid, ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie, ["CF-IPCountry"] = "DE" }, true));
        Assert.Null(ids.FromRequest("/checkout", new Dictionary<string, string> { ["Cookie"] = cookie + "; _cg_ok=1", ["CF-IPCountry"] = "NG" }, false));
        Assert.Equal(Cid, ids.FromRequest("/checkout", new Dictionary<string, string> { ["Clikgate-Click-Id"] = Cid, ["CF-IPCountry"] = "DE" }, false));
        Assert.Equal(Cid, ids.FromRequest("/?cgid=" + Cid, new Dictionary<string, string> { ["CF-IPCountry"] = "DE" }, false));
        Assert.Null(ids.Context("/", new Dictionary<string, string> { ["Cookie"] = cookie + "; _cg_kept=s", ["X-Vercel-IP-Country"] = "IT" }).ClickId);
        Assert.Equal("server_cookie", ids.Context("/", new Dictionary<string, string> { ["Cookie"] = cookie + "; _cg_kept=s", ["X-Vercel-IP-Country"] = "IT" }, true).KeptBy);
        Assert.Equal("GB", ClickIds.EdgeCountry(new Dictionary<string, string> { ["CF-IPCountry"] = " gb " }));
        Assert.Null(ClickIds.EdgeCountry(new Dictionary<string, string> { ["CF-IPCountry"] = "T1" }));
        Assert.True(ids.CookieAllowed(new Dictionary<string, string> { ["CF-IPCountry"] = "NG" }));
        Assert.False(ids.CookieAllowed(new Dictionary<string, string> { ["CF-IPCountry"] = "NG" }, false));
        Assert.False(ids.CookieAllowed(new Dictionary<string, string> { ["CF-IPCountry"] = "CH" }));
    }

    [Fact]
    public void Persist_adds_the_marker()
    {
        var set = new List<string>();
        new ClickIds().Persist((_, v) => set.Add(v), Cid);
        Assert.Equal([Cookie, Marker], set);
    }

    [Fact]
    public void Context_and_goal_options()
    {
        var headers = new Dictionary<string, string>
        {
            ["Cookie"] = "_cg_cgid=" + Cid + "; _cg_kept=s",
            ["User-Agent"] = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0 Mobile/15E148 Safari/604.1",
        };
        var c = new ClickIds().Context("/checkout", headers);
        Assert.Equal((Cid, "server_cookie", "webkit_ios", "ios"), (c.ClickId, c.KeptBy, c.BrowserEngine, c.Platform));
        headers["Cookie"] = "_cg_cgid=" + Cid;
        Assert.Equal("script_cookie", new ClickIds().Context("/", headers).KeptBy);
        Assert.Equal("form", new ClickIds().Context("/", new Dictionary<string, string> { ["clikgate-click-id"] = Cid }).KeptBy);
        var fromUrl = new ClickIds().Context("/?cgid=" + Cid, new Dictionary<string, string>());
        Assert.Null(fromUrl.KeptBy);
        Assert.Equal(("other", "other"), (fromUrl.BrowserEngine, fromUrl.Platform));
        Assert.Equal("safari_mac", ClickIds.ParseBrowserEngine("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15"));
        Assert.Equal("linux", ClickIds.ParsePlatform("Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0"));

        var wire = Goals.Wire("account_opened", new GoalOptions { Reference = "R-1" }.WithContext(c));
        Assert.Equal(Cid, (string?)wire["click_id"]);
        Assert.Equal("server_cookie", (string?)wire["kept_by"]);
        Assert.Equal("webkit_ios", (string?)wire["browser_engine"]);
        Assert.Equal("ios", (string?)wire["platform"]);
        Assert.Throws<InvalidRequestException>(() => Goals.Wire("account_opened", new GoalOptions { Reference = "R-1", KeptBy = "local_storage" }));
        Internal.Guard.Check("goal", wire); // allowed in private mode
    }
}
