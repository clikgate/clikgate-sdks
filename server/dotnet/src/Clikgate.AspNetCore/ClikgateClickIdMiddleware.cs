using System;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

namespace Clikgate.AspNetCore;

/// <summary>Options of <c>UseClikgateClickId()</c>.</summary>
public sealed class ClickIdMiddlewareOptions
{
    /// <summary>Write the cookie when the click ID arrives in the query string (default true).</summary>
    public bool Persist { get; set; } = true;

    /// <summary>Cookie lifetime in days (default 30).</summary>
    public double Days { get; set; } = 30;

    /// <summary>Cookie domain, e.g. <c>.example.com</c>.</summary>
    public string? Domain { get; set; }

    /// <summary>
    /// Consent before the click-ID cookie (SPEC 13.2): a function of the request returning true when the visitor allowed
    /// attribution (or doesn't need to), for example from your consent banner's cookie. When it returns false the cookie is
    /// neither read nor written. Without it (null, the default) the cookie is used when the web script marked it
    /// (<c>_cg_ok=1</c>) or when the visitor's country (from your CDN's header) is unknown or outside the EEA, the UK and
    /// Switzerland. A click ID in the query string or the <c>Clikgate-Click-Id</c> header is available either way.
    /// </summary>
    /// <example><code>app.UseClikgateClickId(new ClickIdMiddlewareOptions { Consent = ctx => ctx.Request.Cookies["consent"] == "all" });</code></example>
    public Func<HttpContext, bool>? Consent { get; set; }
}

/// <summary>Reads, exposes and persists the click ID (SPEC section 17).</summary>
internal sealed class ClikgateClickIdMiddleware(RequestDelegate next, ClickIdMiddlewareOptions options)
{
    internal const string ItemKey = "clikgate.click_id";
    internal const string ConsentKey = "clikgate.consent";

    public async Task InvokeAsync(HttpContext context)
    {
        var helpers = context.RequestServices.GetService<IClikgateClient>()?.ClickIds ?? new ClickIds();
        var url = context.Request.Path + context.Request.QueryString;
        Func<string, string?> header = name => context.Request.Headers.TryGetValue(name, out var v) ? v.ToString() : null;
        bool? consent = options.Consent is null ? null : options.Consent(context);
        var clickId = helpers.FromRequest(url, header, consent);
        context.Items[ItemKey] = clickId;
        context.Items[ConsentKey] = consent;
        if (clickId is not null && options.Persist && helpers.FromQuery(url) == clickId && helpers.CookieAllowed(header, consent))
        {
            var secure = context.Request.IsHttps
                || string.Equals(context.Request.Headers["X-Forwarded-Proto"].ToString().Split(',')[0].Trim(), "https", StringComparison.OrdinalIgnoreCase);
            var cookieOptions = new CookieOptions { Days = options.Days, Domain = options.Domain, Secure = secure };
            var cookie = helpers.CookieHeader(clickId, cookieOptions);
            var marker = helpers.MarkerHeader(cookieOptions); // _cg_kept=s: goals then report kept_by: server_cookie
            var consented = consent == true ? helpers.ConsentMarkerHeader(cookieOptions) : null; // _cg_ok=1 (SPEC 13.2)
            context.Response.OnStarting(() =>
            {
                context.Response.Headers.Append("Set-Cookie", cookie);
                context.Response.Headers.Append("Set-Cookie", marker);
                if (consented is not null)
                {
                    context.Response.Headers.Append("Set-Cookie", consented);
                }
                return Task.CompletedTask;
            });
        }
        await next(context).ConfigureAwait(false);
    }
}

