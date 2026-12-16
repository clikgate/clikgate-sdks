package com.clikgate.servlet.jakarta;

import com.clikgate.ClickContext;
import com.clikgate.ClickIds;
import com.clikgate.Clikgate;
import java.io.IOException;
import java.util.function.Predicate;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.FilterConfig;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.jspecify.annotations.Nullable;

/**
 * Servlet filter (SPEC section 17): reads the click ID (query parameter, {@code _cg_<param>} cookie, then the
 * {@code Clikgate-Click-Id} header), exposes it as the request attribute {@code clikgate.click_id}, and keeps a click ID
 * that arrives in the query string in the first-party cookie (last click wins, like the web script), with the
 * {@code _cg_kept=s} marker so goals report {@code kept_by: server_cookie}.
 *
 * <pre>{@code
 * // programmatic registration (pass your one client so the organisation's click-ID parameter is used)
 * servletContext.addFilter("clikgate", new ClikgateFilter(clikgate)).addMappingForUrlPatterns(null, false, "/*");
 * // later, in a servlet:
 * String clickId = ClikgateFilter.clickId(request);
 * }</pre>
 *
 * <p>In {@code web.xml} the no-argument constructor uses {@code cgid}; init parameters: {@code clickIdParam},
 * {@code persist} (true), {@code days} (30), {@code domain}, {@code consent} ({@code true} or {@code false}).
 *
 * <p>Consent (SPEC 13.2): the cookie is read and written only when the visitor allowed attribution or doesn't need
 * to. Tell the filter with {@link #consent(Predicate)} (e.g. from your consent banner's cookie). Without it, the cookie
 * is used when the web script marked it ({@code _cg_ok=1}) or when the visitor's country (from your CDN's header) is
 * unknown or outside the EEA, the UK and Switzerland. A click ID in the query string or the {@code Clikgate-Click-Id}
 * header is available either way.
 */
public class ClikgateFilter implements Filter {
  /** The request attribute holding the click ID (a String, or absent). */
  public static final String ATTRIBUTE = "clikgate.click_id";

  private ClickIds helpers;
  private boolean persist = true;
  private double days = 30;
  private @Nullable String domain;
  private @Nullable Predicate<HttpServletRequest> consent;

  /** Uses the default parameter {@code cgid} (or the {@code clickIdParam} init parameter). */
  public ClikgateFilter() {
    this.helpers = new ClickIds();
  }

  /** Uses the client's click-ID parameter (from config when not set explicitly). */
  public ClikgateFilter(Clikgate client) {
    this.helpers = client.clickIds();
  }

  /** Options: whether to persist, the cookie lifetime in days and its domain. */
  public ClikgateFilter(Clikgate client, boolean persist, double days, @Nullable String domain) {
    this(client);
    this.persist = persist;
    this.days = days;
    this.domain = domain;
  }

  /**
   * Decide consent for the click-ID cookie per request (SPEC 13.2): true when the visitor allowed attribution or
   * doesn't need to. Null goes back to the edge rule.
   *
   * <pre>{@code
   * new ClikgateFilter(clikgate).consent(request -> myBanner.allowsMarketing(request));
   * }</pre>
   *
   * @return this filter
   */
  public ClikgateFilter consent(@Nullable Predicate<HttpServletRequest> consent) {
    this.consent = consent;
    return this;
  }

  /** {@link #consent(Predicate)} with a fixed answer for every request. */
  public ClikgateFilter consent(boolean consent) {
    return consent(request -> consent);
  }

  @Override
  public void init(FilterConfig config) {
    String param = config.getInitParameter("clickIdParam");
    if (param != null && !param.isEmpty()) {
      String p = param;
      this.helpers = new ClickIds(() -> p);
    }
    String persistParam = config.getInitParameter("persist");
    if (persistParam != null) {
      this.persist = Boolean.parseBoolean(persistParam);
    }
    String daysParam = config.getInitParameter("days");
    if (daysParam != null) {
      this.days = Double.parseDouble(daysParam);
    }
    String domainParam = config.getInitParameter("domain");
    if (domainParam != null && !domainParam.isEmpty()) {
      this.domain = domainParam;
    }
    String consentParam = config.getInitParameter("consent");
    if (consentParam != null && !consentParam.trim().isEmpty()) {
      consent(Boolean.parseBoolean(consentParam.trim()));
    }
  }

  @Override
  public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain) throws IOException, ServletException {
    if (req instanceof HttpServletRequest && res instanceof HttpServletResponse) {
      HttpServletRequest request = (HttpServletRequest) req;
      HttpServletResponse response = (HttpServletResponse) res;
      String url = url(request);
      Predicate<HttpServletRequest> hook = consent;
      Boolean allowed = hook == null ? null : hook.test(request);
      String clickId = helpers.fromRequest(url, request::getHeader, allowed);
      if (clickId != null) {
        request.setAttribute(ATTRIBUTE, clickId);
        if (persist && clickId.equals(helpers.fromQuery(url)) && helpers.cookieAllowed(request::getHeader, allowed)) {
          ClickIds.CookieOptions options = ClickIds.CookieOptions.defaults().days(days).domain(domain).secure(isSecure(request));
          helpers.persist(response::addHeader, clickId, options, Boolean.TRUE.equals(allowed) ? Boolean.TRUE : null);
        }
      }
    }
    chain.doFilter(req, res);
  }

  @Override
  public void destroy() {}

  /** The click ID the filter found for this request, or null. */
  public static @Nullable String clickId(ServletRequest request) {
    Object v = request.getAttribute(ATTRIBUTE);
    return v instanceof String ? (String) v : null;
  }

  /**
   * The visitor context for a goal: the click ID, how it was kept ({@code server_cookie},
   * {@code script_cookie}, {@code form}) and the browser engine and platform, parsed from the {@code User-Agent} in the
   * SDK (the User-Agent itself is never sent).
   *
   * <pre>{@code
   * clikgate.goal("account_opened", Goal.builder().reference("APP-55231").context(ClikgateFilter.context(clikgate, request)).build());
   * }</pre>
   */
  public static ClickContext context(Clikgate client, HttpServletRequest request) {
    return client.clickIds().context(url(request), request::getHeader);
  }

  /** {@link #context(Clikgate, HttpServletRequest)} with the visitor's consent for the cookie (SPEC 13.2; null: the edge rule). */
  public static ClickContext context(Clikgate client, HttpServletRequest request, @Nullable Boolean consent) {
    return client.clickIds().context(url(request), request::getHeader, consent);
  }

  static String url(HttpServletRequest request) {
    String q = request.getQueryString();
    return request.getRequestURI() + (q == null ? "" : "?" + q);
  }

  static boolean isSecure(HttpServletRequest request) {
    String proto = request.getHeader("X-Forwarded-Proto");
    if (proto != null && !proto.isEmpty()) {
      return "https".equalsIgnoreCase(proto.split(",")[0].trim());
    }
    return request.isSecure();
  }
}
