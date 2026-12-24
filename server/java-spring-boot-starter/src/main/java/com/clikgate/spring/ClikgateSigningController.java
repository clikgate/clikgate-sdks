package com.clikgate.spring;

import com.clikgate.signing.ApprovalPage;
import com.clikgate.signing.SigningRequest;
import com.clikgate.signing.SigningRoute;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Enumeration;
import java.util.Map;
import java.util.TreeMap;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.RequestMapping;

/**
 * The message signing route at {@code clikgate.signing.path}, for backends that can't keep the outgoing connection.
 * Clikgate posts each signing request here, signed with the request key ({@code clikgate.signing.request-key} or
 * {@code CLIKGATE_SIGNING_REQUEST_KEY}). Every method is mapped so the route answers {@code 405} itself; the body is
 * never echoed or logged. With Spring Security, exclude the path from CSRF and permit it: the route checks the
 * request key's signature itself.
 */
@Controller
public class ClikgateSigningController {
  private final SigningRoute route;

  public ClikgateSigningController(SigningRoute route) {
    this.route = route;
  }

  @RequestMapping(path = "${clikgate.signing.path}")
  public void sign(HttpServletRequest request, HttpServletResponse response) throws IOException {
    Map<String, String> headers = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    Enumeration<String> names = request.getHeaderNames();
    while (names != null && names.hasMoreElements()) {
      String name = names.nextElement();
      // A header sent on several lines (a proxy that adds its own X-Forwarded-For line) is joined, never cut to its first line
      Enumeration<String> lines = request.getHeaders(name);
      headers.put(name, lines == null ? request.getHeader(name) : String.join(", ", java.util.Collections.list(lines)));
    }
    // Everything that can be decided without the body is decided first: nobody without the key makes this read it
    SigningRoute.Response out = route.beforeBody(request.getMethod(), headers, request.getRemoteAddr(), request.getContentLengthLong());
    if (out == null) {
      byte[] body = read(request.getInputStream(), SigningRequest.MAX_REQUEST_BYTES);
      out = body == null ? SigningRoute.tooLarge() : route.handle(new SigningRoute.Request(request.getMethod(), headers, body, request.getRemoteAddr()));
    }
    write(out, response);
  }

  static void write(SigningRoute.Response out, HttpServletResponse response) throws IOException {
    response.setStatus(out.getStatus());
    for (Map.Entry<String, String> h : out.getHeaders().entrySet()) response.setHeader(h.getKey(), h.getValue());
    byte[] bytes = out.getBody().getBytes(StandardCharsets.UTF_8);
    response.setContentLength(bytes.length);
    response.getOutputStream().write(bytes);
  }

  /** The body, or null when it is larger than {@code limit}. */
  static byte @Nullable [] read(InputStream in, int limit) throws IOException {
    ByteArrayOutputStream buf = new ByteArrayOutputStream();
    byte[] chunk = new byte[8192];
    int n;
    while ((n = in.read(chunk)) > 0) {
      buf.write(chunk, 0, n);
      if (buf.size() > limit) return null;
    }
    return buf.toByteArray();
  }

  /** The review page of approval links at {@code clikgate.signing.approvals-path}. */
  @Controller
  public static class Approvals {
    private final ApprovalPage page;

    public Approvals(ApprovalPage page) {
      this.page = page;
    }

    @RequestMapping(path = "${clikgate.signing.approvals-path}")
    public void review(HttpServletRequest request, HttpServletResponse response) throws IOException {
      byte[] body = read(request.getInputStream(), 16_384);
      String query = request.getQueryString();
      // Behind Spring Security, the signed-in person decides under their own name
      String approver = request.getUserPrincipal() == null ? null : request.getUserPrincipal().getName();
      write(page.handle(request.getMethod(), request.getRequestURI() + (query == null ? "" : "?" + query), body == null ? new byte[0] : body, approver), response);
    }
  }
}
