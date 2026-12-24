package com.clikgate.servlet.jakarta;

import com.clikgate.Clikgate;
import com.clikgate.messages.MessagesRoute;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.Map;
import java.util.TreeMap;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

/**
 * The messages route, for backends that can't keep a connection open (serverless): Clikgate posts each message of a flow
 * here as the event {@code send_request.created}, and the answer says what became of it. Set your send function first.
 * Answers only POST, refuses what isn't signed with the endpoint's secret, and never echoes or logs the body.
 *
 * <pre>{@code
 * clikgate.messages().onSend(MessageChannel.EMAIL, message -> mailer.send(message));
 * servletContext.addServlet("clikgate-messages", new ClikgateMessagesServlet(clikgate.messages().handler())).addMapping("/clikgate/messages");
 * }</pre>
 *
 * <p>It answers when your send function is done, so a request can take as long as that does. No filter in front of it may
 * read the body.
 */
public class ClikgateMessagesServlet extends HttpServlet {
  private static final long serialVersionUID = 1L;

  private final transient MessagesRoute route;

  /** The route with the secret from {@code CLIKGATE_WEBHOOK_SECRET}. */
  public ClikgateMessagesServlet(Clikgate client) {
    this(client.messages().handler());
  }

  /** @param route {@code clikgate.messages().handler(secret)} */
  public ClikgateMessagesServlet(MessagesRoute route) {
    this.route = route;
  }

  @Override
  protected void service(HttpServletRequest request, HttpServletResponse response) throws IOException {
    answer(route, request, response);
  }

  /** What the servlet does, for a handler of your own framework. */
  public static void answer(MessagesRoute route, HttpServletRequest request, HttpServletResponse response) throws IOException {
    Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    Enumeration<String> names = request.getHeaderNames();
    while (names != null && names.hasMoreElements()) {
      String name = names.nextElement();
      // A header sent on several lines (a proxy that adds its own X-Forwarded-For line) is joined, never cut to its first line
      Enumeration<String> lines = request.getHeaders(name);
      headers.put(name, lines == null ? request.getHeader(name) : String.join(", ", java.util.Collections.list(lines)));
    }
    // Everything that can be said without the body is said first
    MessagesRoute.Response out = route.beforeBody(request.getMethod(), headers, request.getContentLengthLong());
    if (out == null) out = read(route, request, headers);
    response.setStatus(out.getStatus());
    for (Map.Entry<String, String> h : out.getHeaders().entrySet()) response.setHeader(h.getKey(), h.getValue());
    byte[] bytes = out.getBody().getBytes(StandardCharsets.UTF_8);
    response.setContentLength(bytes.length);
    if (bytes.length > 0) response.getOutputStream().write(bytes);
  }

  private static MessagesRoute.Response read(MessagesRoute route, HttpServletRequest request, Map<String, String> headers) throws IOException {
    InputStream in;
    try {
      in = request.getInputStream();
    } catch (IllegalStateException e) { // something called getReader()
      return MessagesRoute.rawBodyRequired();
    }
    byte[] body = ClikgateSigningServlet.read(in, MessagesRoute.MAX_BODY_BYTES);
    if (body == null) return MessagesRoute.tooLarge();
    if (body.length == 0 && request.getContentLengthLong() > 0) return MessagesRoute.rawBodyRequired();
    return route.handle(request.getMethod(), headers, body);
  }
}
