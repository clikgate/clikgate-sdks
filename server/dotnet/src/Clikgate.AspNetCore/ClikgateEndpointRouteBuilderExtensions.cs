using System;
using System.IO;
using System.Threading.Tasks;
using Clikgate;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;

namespace Microsoft.AspNetCore.Builder;

/// <summary>Maps the <c>/cg/keep</c> route (SPEC 13.1).</summary>
public static class ClikgateEndpointRouteBuilderExtensions
{
    /// <summary>
    /// Maps the <c>/cg/keep</c> route for the web script's <c>data-server-endpoint="/cg/keep"</c>: it sets the
    /// <c>_cg_&lt;param&gt;</c> cookie and the <c>_cg_kept=s</c> marker from your server, so Safari (and every browser on
    /// iPhone) keeps the click ID as long as you choose, up to the browser's limit, instead of up to 7 days.
    /// </summary>
    /// <remarks>
    /// Every method is mapped so the route answers <c>405</c> itself (with <c>Allow: POST</c>). Same-origin <c>POST</c>
    /// only (<c>Sec-Fetch-Site</c>, else <c>Origin</c> = host); a JSON body of at most 1 KB; <c>204</c>, always empty with
    /// <c>Cache-Control: no-store, private</c>; never a redirect, nothing echoed or logged. Antiforgery does not apply: the
    /// route reads a JSON body itself (not a form), and it checks the origin. Uses the click-ID parameter of the
    /// registered <c>IClikgateClient</c> (else <c>cgid</c>). Serve it on the same host as the website.
    /// </remarks>
    /// <param name="endpoints">The app.</param>
    /// <param name="pattern">The route (default <c>/cg/keep</c>).</param>
    /// <param name="options"><c>Days</c> (1 to 400, default 30), <c>Secure</c> (default true) and <c>Domain</c>.</param>
    /// <exception cref="InvalidRequestException"><c>invalid_argument</c> for days outside 1-400.</exception>
    /// <example><code>app.MapClikgateKeep("/cg/keep", new Clikgate.CookieOptions { Days = 90 });</code></example>
    public static IEndpointConventionBuilder MapClikgateKeep(this IEndpointRouteBuilder endpoints, string pattern = "/cg/keep", Clikgate.CookieOptions? options = null)
    {
        var helpers = endpoints.ServiceProvider.GetService<IClikgateClient>()?.ClickIds ?? new ClickIds();
        var route = helpers.KeepRoute(options);
        return endpoints.Map(pattern, CreateClikgateKeepHandler(route)).WithDisplayName("Clikgate /cg/keep");
    }

    /// <summary>The <c>/cg/keep</c> handler as a <see cref="RequestDelegate"/>, for <c>app.Map(…)</c> or your own pipeline.</summary>
    public static RequestDelegate CreateClikgateKeepHandler(ClikgateKeepRoute route) => async context =>
    {
        var request = context.Request;
        var body = HttpMethods.IsPost(request.Method) ? await ReadAsync(request.Body).ConfigureAwait(false) : [];
        var output = route.Respond(request.Method, name => request.Headers.TryGetValue(name, out var v) && v.Count > 0 ? v[0] : null, body);
        var response = context.Response;
        response.StatusCode = output.Status;
        foreach (var h in output.Headers)
        {
            response.Headers.Append(h.Key, h.Value);
        }
        if (output.Status != StatusCodes.Status204NoContent)
        {
            response.ContentLength = 0;
        }
    };

    /// <summary>
    /// Maps the message signing route, for a backend without a long-lived process (a serverless function): Clikgate posts
    /// each signing request here, signed with the request key (<c>Clikgate:Signing:RequestKey</c> or
    /// <c>CLIKGATE_SIGNING_REQUEST_KEY</c>). A backend that keeps running needs no route: the client signs over its
    /// outgoing connection. Every method is mapped so the route answers <c>405</c> itself; the body is never echoed or
    /// logged; antiforgery does not apply (it checks the request key's signature itself).
    /// </summary>
    /// <remarks>
    /// With signing off (no keys) the route is still mapped and answers every POST <c>503 signing_off</c>, so mapping it
    /// never fails because the keys aren't there. Everything that can be checked before the body (the method, the request
    /// key, the address list, that a signature was sent, the declared length) is checked before a byte of it is read.
    /// </remarks>
    /// <param name="endpoints">The app.</param>
    /// <param name="pattern">The route (default <c>/clikgate/sign</c>).</param>
    /// <example><code>app.MapClikgateSigning("/clikgate/sign");</code></example>
    public static IEndpointConventionBuilder MapClikgateSigning(this IEndpointRouteBuilder endpoints, string pattern = "/clikgate/sign")
    {
        var route = endpoints.ServiceProvider.GetRequiredService<ClikgateClient>().Signing.Handler();
        return endpoints.Map(pattern, CreateClikgateSigningHandler(route)).WithDisplayName("Clikgate signing route");
    }

    /// <summary>The signing route as a <see cref="RequestDelegate"/>.</summary>
    public static RequestDelegate CreateClikgateSigningHandler(Clikgate.Signing.SigningRoute route) => async context =>
    {
        var request = context.Request;
        string? Header(string name) => request.Headers.TryGetValue(name, out var v) ? v.ToString() : null;
        var remote = context.Connection.RemoteIpAddress?.ToString();
        // Everything that can be said without the body is said before a byte of it is read
        var output = route.BeforeBody(request.Method, Header, remote, request.ContentLength);
        if (output is null)
        {
            var body = await ReadAsync(request.Body, Clikgate.Signing.SigningRequest.MaxRequestBytes).ConfigureAwait(false);
            output = body is null
                ? Clikgate.Signing.SigningRoute.TooLarge()
                : await route.HandleAsync(request.Method, Header, body, remote, context.RequestAborted).ConfigureAwait(false);
        }
        await WriteAsync(context, output).ConfigureAwait(false);
    };

    /// <summary>
    /// Maps the review page of approval links at the address of <c>approval.links.base_url</c> in the signing settings:
    /// GET shows the message, the page's form POSTs the decision. Serve it behind your own sign-in
    /// (<c>.RequireAuthorization()</c>): the signed-in user's name goes into the decision, and the page asks for none.
    /// </summary>
    /// <param name="endpoints">The app.</param>
    /// <param name="pattern">The route.</param>
    public static IEndpointConventionBuilder MapClikgateSigningApprovals(this IEndpointRouteBuilder endpoints, string pattern)
    {
        var page = endpoints.ServiceProvider.GetRequiredService<ClikgateClient>().Signing.ApprovalsHandler();
        return endpoints.Map(pattern, async context =>
        {
            var body = await ReadAsync(context.Request.Body, 16_384).ConfigureAwait(false) ?? [];
            var approver = context.User?.Identity is { IsAuthenticated: true } identity ? identity.Name : null;
            var output = await page.HandleAsync(context.Request.Method, context.Request.Path + context.Request.QueryString, body, context.RequestAborted, approver).ConfigureAwait(false);
            await WriteAsync(context, output).ConfigureAwait(false);
        }).WithDisplayName("Clikgate signing approvals");
    }

    private static async Task WriteAsync(HttpContext context, Clikgate.Signing.SigningRoute.Response output)
    {
        var response = context.Response;
        response.StatusCode = output.Status;
        foreach (var h in output.Headers)
        {
            response.Headers[h.Key] = h.Value;
        }
        var bytes = System.Text.Encoding.UTF8.GetBytes(output.Body);
        response.ContentLength = bytes.Length;
        await response.Body.WriteAsync(bytes).ConfigureAwait(false);
    }

    /// <summary>The body, or null when it is larger than <paramref name="limit"/>.</summary>
    private static async Task<byte[]?> ReadAsync(Stream body, int limit)
    {
        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        int n;
        while ((n = await body.ReadAsync(chunk).ConfigureAwait(false)) > 0)
        {
            buffer.Write(chunk, 0, n);
            if (buffer.Length > limit)
            {
                return null;
            }
        }
        return buffer.ToArray();
    }

    /// <summary>At most <c>MaxBody + 1</c> bytes: enough to refuse anything larger without reading it all.</summary>
    private static async Task<byte[]> ReadAsync(Stream body)
    {
        var buffer = new byte[ClikgateKeepRoute.MaxBody + 1];
        var total = 0;
        int n;
        while (total < buffer.Length && (n = await body.ReadAsync(buffer.AsMemory(total, buffer.Length - total)).ConfigureAwait(false)) > 0)
        {
            total += n;
        }
        return buffer.AsSpan(0, total).ToArray();
    }
}
