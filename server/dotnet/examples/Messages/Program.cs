using System;
using System.Collections.Generic;
using System.Net.Http;
using System.Threading;
using System.Threading.Tasks;
using Clikgate;
using Clikgate.AspNetCore;
using Clikgate.Messaging;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddSingleton<Customers>(); // your database in real life
builder.Services.AddSingleton(new StopLinks(builder.Configuration));

// 1. The values of your variables, and where a message goes: read here, filled in here, never sent to Clikgate
builder.Services.AddScoped<IMessageValues, CustomerValues>();
builder.Services.AddScoped<IMessageContact, CustomerContact>();

// 2. Your own send functions, one for each channel your server sends
builder.Services.AddHttpClient<IMessageSender<SmsMessage>, SmsSender>(http => http.Timeout = TimeSpan.FromSeconds(15))
    .ConfigurePrimaryHttpMessageHandler(() => new SocketsHttpHandler { AllowAutoRedirect = false }); // the key and the phone number go to this address only
builder.Services.AddScoped<IMessageSender<EmailMessage>, SmtpSender>();

// 3. The variables your team can use in messages (names only, never a value), and the connection: it opens when the
//    application starts, and the messages in hand are sent before it stops
builder.Services.AddClikgateMessages(o => o.Variables.Add(new MessageVariable("first_name", "The customer's first name")));
var app = builder.Build();

// Serverless instead of the connection: "Clikgate:Messages:Connect": false, and the webhook route
// (an endpoint for send_request.created, with its secret in CLIKGATE_WEBHOOK_SECRET)
//   app.MapClikgateMessages("/clikgate/messages");

// 4. The unsubscribe page. A link in an email is also opened by scanners, so opening it changes nothing: the button does
app.MapGet("/stop", (string? u, string? s, StopLinks links) =>
    links.IsRight(u, s) ? Results.Content("<form method=\"post\"><button>Stop these emails</button></form>", "text/html") : Results.NotFound());
app.MapPost("/stop", async (string? u, string? s, StopLinks links, IClikgateClient clikgate) =>
{
    if (!links.IsRight(u, s))
    {
        return Results.NotFound();
    }
    try
    {
        await clikgate.Messages.OptOutAsync(u!, MessageChannel.Email);
        return Results.Text("You will get no more of these emails.");
    }
    catch (ClikgateException)
    {
        return Results.Text("Please try again in a minute.", statusCode: 503);
    }
});

app.Run();

/// <summary>The values a message needs; at most 2 seconds. A name that is missing takes the fallback your team wrote.</summary>
internal sealed class CustomerValues(Customers customers, StopLinks links) : IMessageValues
{
    public Task<IReadOnlyDictionary<string, object?>?> GetAsync(ValuesRequest request, CancellationToken cancellationToken) =>
        Task.FromResult<IReadOnlyDictionary<string, object?>?>(new Dictionary<string, object?>
        {
            ["first_name"] = customers.Find(request.CustomerId)?.FirstName,
            ["unsubscribe_url"] = links.For(request.CustomerId),
        });
}

/// <summary>Where a message goes. Null: the customer has no address or number, and the message is skipped.</summary>
internal sealed class CustomerContact(Customers customers) : IMessageContact
{
    public Task<object?> FindAsync(ContactRequest request, CancellationToken cancellationToken)
    {
        var customer = customers.Find(request.CustomerId);
        return Task.FromResult<object?>(request.Channel == MessageChannel.Email ? customer?.Email : customer?.Phone);
    }
}
