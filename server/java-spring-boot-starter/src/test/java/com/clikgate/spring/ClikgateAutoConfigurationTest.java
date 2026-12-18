package com.clikgate.spring;

import static org.assertj.core.api.Assertions.assertThat;

import com.clikgate.Clikgate;
import com.clikgate.servlet.jakarta.ClikgateFilter;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.context.runner.WebApplicationContextRunner;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

class ClikgateAutoConfigurationTest {
  private static final String CID = "clk_01JCK8Z9V7Q4M2N6P8R0S2T4W6";

  @Test
  void createsTheClientFromProperties() {
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false", "clikgate.timeout=3s")
        .run(ctx -> {
          assertThat(ctx).hasSingleBean(Clikgate.class);
          assertThat(ctx.getBean(Clikgate.class).mode()).isEqualTo("test");
          assertThat(ctx.getBean(Clikgate.class).payments()).isNotNull(); // payment confirmations on the bean
          assertThat(ctx.getBean(Clikgate.class).payments().buildFromPaystack("{\"data\":{\"reference\":\"T_1\",\"status\":\"success\",\"amount\":750000,\"currency\":\"NGN\"}}"))
              .containsEntry("amount", "7500").containsEntry("reference", "T_1");
          assertThat(ctx).doesNotHaveBean(FilterRegistrationBean.class); // not a web application
        });
  }

  @Test
  void theTypedResourcesAreOnTheBean() {
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false")
        .run(ctx -> {
          Clikgate c = ctx.getBean(Clikgate.class);
          assertThat(c.referrals()).isNotNull();
          assertThat(c.privacy()).isNotNull();
          assertThat(c.people()).isNotNull();
          assertThat(c.customers()).isNotNull();
          assertThat(c.segments()).isNotNull();
          assertThat(c.questionAnswers()).isNotNull();
          assertThat(c.installs()).isNotNull();
          assertThat(c.codes()).isNotNull();
          assertThat(c.links()).isNotNull();
        });
  }

  @Test
  void identitySecretsComeFromProperties() {
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.api-key=cg_test_spring000", "clikgate.identity-secret=cgis_spring_single", "clikgate.identity-secrets.app_rider=cgis_spring_rider")
        .run(ctx -> {
          Clikgate c = ctx.getBean(Clikgate.class);
          String token = c.createIdentityToken("user_42");
          long issued = Long.parseLong(token.substring(token.lastIndexOf('.') + 1));
          assertThat(token).isEqualTo(com.clikgate.IdentityTokens.create("user_42", "cgis_spring_single", issued));
          String rider = c.createIdentityToken("user_42", "app_rider");
          long riderIssued = Long.parseLong(rider.substring(rider.lastIndexOf('.') + 1));
          assertThat(rider).isEqualTo(com.clikgate.IdentityTokens.create("user_42", "cgis_spring_rider", riderIssued));
        });
  }

  @Test
  void canBeDisabled() {
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.enabled=false")
        .run(ctx -> assertThat(ctx).doesNotHaveBean(Clikgate.class));
  }

  @Test
  @SuppressWarnings("unchecked")
  void registersTheFilterInServletApps() throws Exception {
    new WebApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false")
        .run(ctx -> {
          FilterRegistrationBean<ClikgateFilter> reg = ctx.getBean(FilterRegistrationBean.class);
          MockHttpServletRequest req = new MockHttpServletRequest("GET", "/landing");
          req.setQueryString("cgid=" + CID);
          req.setSecure(true);
          MockHttpServletResponse res = new MockHttpServletResponse();
          RequestContextHolder.setRequestAttributes(new ServletRequestAttributes(req));
          try {
            reg.getFilter().doFilter(req, res, (rq, rs) -> assertThat(ClikgateContext.currentClickId()).isEqualTo(CID));
          } finally {
            RequestContextHolder.resetRequestAttributes();
          }
          // MockHttpServletResponse re-renders Set-Cookie (it adds Expires): check the attributes
          assertThat(res.getHeaders("Set-Cookie")).hasSize(2);
          assertThat(res.getHeaders("Set-Cookie").get(0)).startsWith("_cg_cgid=" + CID + "; Path=/; Max-Age=2592000").contains("SameSite=Lax", "Secure").doesNotContain("HttpOnly");
          assertThat(res.getHeaders("Set-Cookie").get(1)).startsWith("_cg_kept=s; Path=/; Max-Age=2592000").contains("SameSite=Lax", "Secure").doesNotContain("HttpOnly");
          assertThat(ctx).doesNotHaveBean(ClikgateKeepController.class); // off unless clikgate.keep-route.enabled=true
        });
  }

  private static MockHttpServletResponse keep(ClikgateKeepController controller, String method, String body, String... headers) throws Exception {
    MockHttpServletRequest req = new MockHttpServletRequest(method, "/cg/keep");
    req.addHeader("Host", "shop.example.com");
    for (int i = 0; i < headers.length; i += 2) {
      req.addHeader(headers[i], headers[i + 1]);
    }
    req.setContent(body.getBytes(java.nio.charset.StandardCharsets.UTF_8));
    MockHttpServletResponse res = new MockHttpServletResponse();
    controller.keep(req, res);
    assertThat(res.getHeader("Cache-Control")).isEqualTo("no-store, private");
    assertThat(res.getContentAsString()).isEmpty();
    assertThat(res.getRedirectedUrl()).isNull();
    assertThat(res.getHeader("Location")).isNull();
    return res;
  }

  @Test
  void keepRouteWhenEnabled() {
    new WebApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false", "clikgate.keep-route.enabled=true", "clikgate.cookie.days=90")
        .run(ctx -> {
          ClikgateKeepController controller = ctx.getBean(ClikgateKeepController.class);
          String body = "{\"click_id\":\"" + CID + "\",\"page_click_id\":\"" + CID + "\",\"attribution\":\"allowed\"}";
          MockHttpServletResponse ok = keep(controller, "POST", body, "Sec-Fetch-Site", "same-origin");
          assertThat(ok.getStatus()).isEqualTo(204);
          assertThat(ok.getHeaders("Set-Cookie")).hasSize(3);
          assertThat(ok.getHeaders("Set-Cookie").get(0)).startsWith("_cg_cgid=" + CID + "; Path=/; Max-Age=7776000").contains("SameSite=Lax", "Secure").doesNotContain("HttpOnly");
          assertThat(ok.getHeaders("Set-Cookie").get(1)).startsWith("_cg_kept=s; Path=/; Max-Age=7776000").contains("Secure");
          assertThat(ok.getHeaders("Set-Cookie").get(2)).startsWith("_cg_ok=1; Path=/; Max-Age=7776000").contains("Secure");
          // an older web script (no statement): the edge rule decides on the request (SPEC 13.2)
          String old = "{\"click_id\":\"" + CID + "\",\"page_click_id\":\"" + CID + "\"}";
          MockHttpServletResponse unstated = keep(controller, "POST", old, "Sec-Fetch-Site", "same-origin", "CF-IPCountry", "DE");
          assertThat(unstated.getStatus()).isEqualTo(400);
          assertThat(unstated.getHeaders("Set-Cookie")).isEmpty();
          MockHttpServletResponse asBefore = keep(controller, "POST", old, "Sec-Fetch-Site", "same-origin", "CF-IPCountry", "NG");
          assertThat(asBefore.getStatus()).isEqualTo(204);
          assertThat(asBefore.getHeaders("Set-Cookie")).hasSize(2);
          assertThat(keep(controller, "POST", body, "Origin", "https://evil.example.net").getStatus()).isEqualTo(403);
          assertThat(keep(controller, "POST", body, "Origin", "https://shop.example.com:8443").getStatus()).isEqualTo(403);
          assertThat(keep(controller, "POST", body, "Origin", "https://shop.example.com").getStatus()).isEqualTo(204);
          MockHttpServletResponse get = keep(controller, "GET", "", "Sec-Fetch-Site", "same-origin");
          assertThat(get.getStatus()).isEqualTo(405);
          assertThat(get.getHeader("Allow")).isEqualTo("POST");
          MockHttpServletResponse bad = keep(controller, "POST", "{\"click_id\":\"<script>\",\"page_click_id\":\"<script>\",\"attribution\":\"allowed\"}", "Sec-Fetch-Site", "same-origin");
          assertThat(bad.getStatus()).isEqualTo(400);
          assertThat(bad.getHeaders("Set-Cookie")).isEmpty();
        });
  }

  /** Run the registered filter on one request: the click ID the application saw and the cookie names set. */
  @SuppressWarnings("unchecked")
  private static Object[] landing(org.springframework.context.ApplicationContext ctx, String query, String... headers) throws Exception {
    FilterRegistrationBean<ClikgateFilter> reg = ctx.getBean(FilterRegistrationBean.class);
    MockHttpServletRequest req = new MockHttpServletRequest("GET", "/landing");
    req.setQueryString(query);
    req.setSecure(true);
    for (int i = 0; i + 1 < headers.length; i += 2) {
      req.addHeader(headers[i], headers[i + 1]);
    }
    MockHttpServletResponse res = new MockHttpServletResponse();
    reg.getFilter().doFilter(req, res, (rq, rs) -> {});
    java.util.List<String> names = new java.util.ArrayList<>();
    for (String c : res.getHeaders("Set-Cookie")) {
      names.add(c.substring(0, c.indexOf('=')));
    }
    return new Object[] {ClikgateFilter.clickId(req), names};
  }

  private static WebApplicationContextRunner web(String... properties) {
    return new WebApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues("clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false")
        .withPropertyValues(properties);
  }

  @Test
  void withoutConsentInTheEeaTheCookieIsNotKeptOrRead() {
    web().run(ctx -> {
      assertThat(landing(ctx, "cgid=" + CID, "CF-IPCountry", "DE")).containsExactly(CID, java.util.Collections.emptyList());
      assertThat(landing(ctx, null, "CF-IPCountry", "DE", "Cookie", "_cg_cgid=" + CID)).containsExactly(null, java.util.Collections.emptyList());
      // the web script's marker allows it
      assertThat(landing(ctx, null, "CF-IPCountry", "DE", "Cookie", "_cg_cgid=" + CID + "; _cg_ok=1")).containsExactly(CID, java.util.Collections.emptyList());
    });
  }

  @Test
  void aConsentBeanKeepsTheCookieWithTheMarker() {
    web("clikgate.cookie.consent=false")
        .withBean(ClikgateConsent.class, () -> request -> "yes".equals(request.getHeader("X-Banner")))
        .run(ctx -> {
          assertThat(landing(ctx, "cgid=" + CID, "CF-IPCountry", "DE", "X-Banner", "yes")).containsExactly(CID, java.util.Arrays.asList("_cg_cgid", "_cg_kept", "_cg_ok"));
          assertThat(landing(ctx, "cgid=" + CID, "CF-IPCountry", "NG")).containsExactly(CID, java.util.Collections.emptyList());
        });
  }

  @Test
  void consentFalseInNigeriaDoesNotReadTheCookie() {
    web("clikgate.cookie.consent=false").run(ctx -> {
      assertThat(landing(ctx, null, "CF-IPCountry", "NG", "Cookie", "_cg_cgid=" + CID + "; _cg_ok=1")).containsExactly(null, java.util.Collections.emptyList());
      assertThat(landing(ctx, "cgid=" + CID, "CF-IPCountry", "NG")).containsExactly(CID, java.util.Collections.emptyList());
    });
    web("clikgate.cookie.consent=true").run(ctx -> assertThat(landing(ctx, "cgid=" + CID, "CF-IPCountry", "DE")).containsExactly(CID, java.util.Arrays.asList("_cg_cgid", "_cg_kept", "_cg_ok")));
  }

  @Test
  void inNigeriaAsBefore() {
    web().run(ctx -> {
      assertThat(landing(ctx, "cgid=" + CID, "CF-IPCountry", "NG")).containsExactly(CID, java.util.Arrays.asList("_cg_cgid", "_cg_kept"));
      assertThat(landing(ctx, null, "CF-IPCountry", "NG", "Cookie", "_cg_cgid=" + CID)).containsExactly(CID, java.util.Collections.emptyList());
    });
  }
}
