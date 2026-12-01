package com.clikgate.servlet.jakarta;

import com.clikgate.Clikgate;
import com.clikgate.signing.ApprovalPage;
import com.clikgate.signing.SigningRequest;
import com.clikgate.signing.SigningRoute;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.Map;
import java.util.TreeMap;
import jakarta.servlet.http.HttpServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.jspecify.annotations.Nullable;

/**
 * The message signing route, for backends that can't keep the outgoing connection (serverless): Clikgate posts each
 * signing request here, signed with the request key from Settings › Signing. Answers only POST, refuses requests
 * without the request key's signature, and never echoes or logs the body.
 *
 * <pre>{@code
 * servletContext.addServlet("clikgate-sign", new ClikgateSigningServlet(clikgate)).addMapping("/clikgate/sign");
 * }</pre>
 *
 * <p>With {@code approvals} true it serves the review page of approval links ({@code approval.links.base_url}) instead.
 */
public class ClikgateSigningServlet extends HttpServlet {
  private static final long serialVersionUID = 1L;

  private final transient @Nullable SigningRoute route;
  private final transient @Nullable ApprovalPage page;

  /**
   * The signing route of a client whose signing is on.
   *
   * @throws com.clikgate.signing.SigningConfigurationException {@code signing_no_keys} when signing is off
   */
  public ClikgateSigningServlet(Clikgate client) {
    this(client, false);
  }

  /** {@code approvals} true: the review page of approval links instead of the signing route. */
  public ClikgateSigningServlet(Clikgate client, boolean approvals) {
    this.route = approvals ? null : client.signing().handler();
    this.page = approvals ? client.signing().approvalsHandler() : null;
  }

  @Override
  protected void service(HttpServletRequest request, HttpServletResponse response) throws IOException {
    byte[] body = read(request.getInputStream(), SigningRequest.MAX_REQUEST_BYTES);
    SigningRoute.Response out;
    if (page != null) {
      String query = request.getQueryString();
      out = page.handle(request.getMethod(), request.getRequestURI() + (query == null ? "" : "?" + query), body == null ? new byte[0] : body);
    } else if (route != null) {
      Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
      Enumeration<String> names = request.getHeaderNames();
      while (names != null && names.hasMoreElements()) {
        String name = names.nextElement();
        headers.put(name, request.getHeader(name));
      }
      out = body == null ? SigningRoute.tooLarge() : route.handle(new SigningRoute.Request(request.getMethod(), headers, body, request.getRemoteAddr()));
    } else {
      response.setStatus(404);
      return;
    }
    response.setStatus(out.getStatus());
    for (Map.Entry<String, String> h : out.getHeaders().entrySet()) response.setHeader(h.getKey(), h.getValue());
    byte[] bytes = out.getBody().getBytes(StandardCharsets.UTF_8);
    response.setContentLength(bytes.length);
    response.getOutputStream().write(bytes);
  }

  /** The body, or null when it is larger than {@code limit}. */
  static byte @Nullable [] read(@Nullable InputStream in, int limit) throws IOException {
    ByteArrayOutputStream buf = new ByteArrayOutputStream();
    if (in == null) return buf.toByteArray();
    byte[] chunk = new byte[8192];
    int n;
    while ((n = in.read(chunk)) > 0) {
      buf.write(chunk, 0, n);
      if (buf.size() > limit) return null;
    }
    return buf.toByteArray();
  }
}
