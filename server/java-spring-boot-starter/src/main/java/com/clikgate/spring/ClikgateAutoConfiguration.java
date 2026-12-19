package com.clikgate.spring;

import com.clikgate.ClickIds;
import com.clikgate.Clikgate;
import com.clikgate.Installation;
import com.clikgate.OnError;
import com.clikgate.PrivateMode;
import com.clikgate.SendMode;
import com.clikgate.messages.ContactFunction;
import com.clikgate.messages.EmailMessage;
import com.clikgate.messages.PushMessage;
import com.clikgate.messages.SendFunction;
import com.clikgate.messages.SmsMessage;
import com.clikgate.messages.ValuesFunction;
import com.clikgate.servlet.jakarta.ClikgateFilter;
import com.clikgate.servlet.jakarta.ClikgateInstallations;
import com.clikgate.signing.ApprovalCallback;
import com.clikgate.signing.SigningStatus;
import jakarta.mail.internet.MimeMessage;
import jakarta.servlet.http.HttpServletRequest;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import org.jspecify.annotations.Nullable;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.autoconfigure.AutoConfiguration;
import org.springframework.boot.autoconfigure.condition.ConditionalOnClass;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.autoconfigure.condition.ConditionalOnWebApplication;
import org.springframework.boot.actuate.info.InfoContributor;
import org.springframework.boot.context.properties.EnableConfigurationProperties;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Fallback;
import org.springframework.context.annotation.Lazy;
import org.springframework.core.MethodParameter;
import org.springframework.mail.javamail.JavaMailSender;
import org.springframework.web.bind.support.WebDataBinderFactory;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.RequestAttributes;
import org.springframework.web.method.support.HandlerMethodArgumentResolver;
import org.springframework.web.method.support.ModelAndViewContainer;
import org.springframework.web.servlet.config.annotation.WebMvcConfigurer;

/**
 * Auto-configures a {@link Clikgate} bean from {@code clikgate.*} properties (closed, and flushed, with the
 * application context), the click-ID servlet filter, {@link ClikgateClickId} parameters and, when
 * {@code clikgate.keep-route.enabled=true}, the {@code /cg/keep} route ({@link ClikgateKeepController}). Message
 * signing turns on by itself when the signing keys are in the environment ({@code CLIKGATE_SIGNING_KEY}, …) or in
 * {@code clikgate.signing.*}; the start-up line is logged at INFO on the {@code com.clikgate} logger, and with Spring
 * Boot Actuator the signing status (key IDs, rules, mode; never a key) is under {@code clikgate.signing} in
 * {@code /actuator/info}. The signing route is registered only with {@code clikgate.signing.path}.
 *
 * <p>With a {@code SendFunction} bean, or {@code clikgate.messages.mail.from}, the messages of your flows come in and are
 * sent from this application ({@code clikgate.messages.*}).
 */
@AutoConfiguration
@EnableConfigurationProperties(ClikgateProperties.class)
@ConditionalOnProperty(prefix = "clikgate", name = "enabled", havingValue = "true", matchIfMissing = true)
public class ClikgateAutoConfiguration {

  /** The one client (create one and reuse it). Spring closes it on shutdown, which flushes queued goals. */
  @Bean(destroyMethod = "close")
  @ConditionalOnMissingBean
  public Clikgate clikgate(ClikgateProperties p, ObjectProvider<OnError> onError, ObjectProvider<ApprovalCallback> approve) {
    Clikgate.Builder b =
        Clikgate.builder()
            .apiKey(p.getApiKey())
            .baseUrl(p.getBaseUrl())
            .timeout(p.getTimeout())
            .maxRetries(p.getMaxRetries())
            .sendMode("sync".equalsIgnoreCase(p.getSendMode()) ? SendMode.SYNC : SendMode.BACKGROUND)
            .privateMode(privateMode(p.getPrivateMode()))
            .clickIdParam(p.getClickIdParam())
            .batchSize(p.getBatchSize())
            .flushInterval(p.getFlushInterval())
            .maxQueueSize(p.getMaxQueueSize())
            .identitySecret(p.getIdentitySecret() == null || p.getIdentitySecret().isEmpty() ? null : p.getIdentitySecret())
            .identitySecrets(p.getIdentitySecrets().isEmpty() ? null : p.getIdentitySecrets())
            .shutdownHooks(false); // the context's lifecycle closes it
    if (p.getProxy() != null && !p.getProxy().isEmpty()) {
      b.proxy(p.getProxy());
    }
    OnError handler = onError.getIfAvailable();
    if (handler != null) {
      b.onError(handler);
    }
    ClikgateProperties.Signing sp = p.getSigning();
    // In approval mode, an ApprovalCallback bean of your own answers from your approval tool (signing.approve)
    ApprovalCallback callback = approve.getIfAvailable();
    b.signing(
        s -> {
          signing(s, sp, System::getenv);
          if (callback != null) s.approve(callback);
        });
    ClikgateProperties.Messages mp = p.getMessages();
    b.messages(
        m -> {
          if (mp.getVariableStyle() != null && !mp.getVariableStyle().isEmpty()) m.variableStyle(mp.getVariableStyle());
          m.valuesTimeout(mp.getValuesTimeout()).sendTimeout(mp.getSendTimeout()).concurrency(mp.getConcurrency());
        });
    return b.build();
  }

  /**
   * Message signing from {@code clikgate.signing.*}. Spring binds {@code CLIKGATE_SIGNING_KEY} to
   * {@code clikgate.signing.key} by itself; keys that are just the environment variables are left to the SDK, so the
   * start-up line still says they came from the environment.
   */
  static void signing(com.clikgate.signing.SigningOptions s, ClikgateProperties.Signing sp, Function<String, @Nullable String> env) {
    if (!sp.isEnabled()) s.enabled(false);
    boolean given = own(sp.getKey(), env.apply("CLIKGATE_SIGNING_KEY")) || own(sp.getBackupKey(), env.apply("CLIKGATE_SIGNING_BACKUP_KEY")) || own(sp.getTestKey(), env.apply("CLIKGATE_SIGNING_TEST_KEY"));
    if (given) {
      s.key(sp.getKey()).backupKey(sp.getBackupKey()).testKey(sp.getTestKey());
    }
    if (sp.getRules() != null && !sp.getRules().isEmpty()) s.rules(sp.getRules());
    if (sp.getRequestKey() != null && !sp.getRequestKey().isEmpty()) s.requestKey(sp.getRequestKey());
    if (!sp.getAllowedIps().isEmpty()) s.allowedIps(sp.getAllowedIps());
    if (sp.getTrustedProxies() != 0) s.trustedProxies(sp.getTrustedProxies());
  }

  private static boolean own(List<String> value, @Nullable String environment) {
    if (value.isEmpty()) return false;
    List<String> fromEnvironment = new ArrayList<>();
    if (environment != null) {
      for (String item : environment.split("[\\s,]+")) {
        if (!item.isEmpty()) fromEnvironment.add(item);
      }
    }
    List<String> trimmed = new ArrayList<>();
    for (String item : value) {
      for (String part : item.split("[\\s,]+")) {
        if (!part.isEmpty()) trimmed.add(part);
      }
    }
    return !trimmed.equals(fromEnvironment);
  }

  static PrivateMode privateMode(String value) {
    switch (value.toLowerCase(Locale.ROOT)) {
      case "true":
      case "on":
        return PrivateMode.ON;
      case "false":
      case "off":
        return PrivateMode.OFF;
      default:
        return PrivateMode.AUTO;
    }
  }

  /** The click-ID filter for servlet web applications. */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(FilterRegistrationBean.class)
  @ConditionalOnProperty(prefix = "clikgate.filter", name = "enabled", havingValue = "true", matchIfMissing = true)
  static class FilterConfiguration {
    @Bean
    @ConditionalOnMissingBean(name = "clikgateFilter")
    FilterRegistrationBean<ClikgateFilter> clikgateFilter(Clikgate clikgate, ClikgateProperties p, ObjectProvider<ClikgateConsent> consent) {
      ClikgateFilter filter = new ClikgateFilter(clikgate, p.getCookie().isPersist(), p.getCookie().getDays(), p.getCookie().getDomain());
      // consent for the cookie (SPEC 13.2): a ClikgateConsent bean, else clikgate.cookie.consent, else the edge rule
      ClikgateConsent hook = consent.getIfAvailable();
      Boolean fixed = p.getCookie().getConsent();
      if (hook != null) {
        filter.consent(hook);
      } else if (fixed != null) {
        filter.consent(fixed.booleanValue());
      }
      FilterRegistrationBean<ClikgateFilter> reg = new FilterRegistrationBean<>(filter);
      reg.setName("clikgateFilter");
      reg.setOrder(p.getFilter().getOrder());
      reg.addUrlPatterns("/*");
      return reg;
    }
  }

  /**
   * {@code POST /cg/keep}, only with {@code clikgate.keep-route.enabled=true}: nothing appears unasked.
   * With Spring Security, exclude the path from CSRF; see {@link ClikgateKeepController}.
   */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(WebMvcConfigurer.class)
  @ConditionalOnProperty(prefix = "clikgate.keep-route", name = "enabled", havingValue = "true")
  static class KeepRouteConfiguration {
    @Bean
    @ConditionalOnMissingBean
    ClikgateKeepController clikgateKeepController(Clikgate clikgate, ClikgateProperties p) {
      ClickIds.CookieOptions options =
          ClickIds.CookieOptions.defaults().days(p.getCookie().getDays()).domain(p.getCookie().getDomain()).secure(p.getKeepRoute().isSecure());
      return new ClikgateKeepController(clikgate.clickIds().keepRoute(options));
    }
  }

  /**
   * The message signing route at {@code clikgate.signing.path}, only when that is set: a backend with a long-lived
   * process needs no route (the client signs over its outgoing connection). With signing off (no keys) the route is
   * mounted all the same and answers every POST {@code 503 signing_off}: the start never fails for that.
   */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(WebMvcConfigurer.class)
  @ConditionalOnProperty(prefix = "clikgate.signing", name = "path")
  static class SigningRouteConfiguration {
    @Bean
    @ConditionalOnMissingBean
    ClikgateSigningController clikgateSigningController(Clikgate clikgate) {
      return new ClikgateSigningController(clikgate.signing().handler());
    }
  }

  /** The review page of approval links at {@code clikgate.signing.approvals-path}, only when that is set. */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(WebMvcConfigurer.class)
  @ConditionalOnProperty(prefix = "clikgate.signing", name = "approvals-path")
  static class SigningApprovalsConfiguration {
    @Bean
    @ConditionalOnMissingBean
    ClikgateSigningController.Approvals clikgateSigningApprovals(Clikgate clikgate) {
      return new ClikgateSigningController.Approvals(clikgate.signing().approvalsHandler());
    }
  }

  /** The messages of your flows: your functions are given to the client, which connects and disconnects with the context. */
  @Configuration(proxyBeanMethods = false)
  static class MessagesConfiguration {
    @Bean
    @Lazy(false)
    @ConditionalOnMissingBean
    ClikgateMessagesLifecycle clikgateMessagesLifecycle(
        Clikgate clikgate,
        ClikgateProperties p,
        ObjectProvider<ValuesFunction> values,
        ObjectProvider<ContactFunction> contact,
        ObjectProvider<SendFunction<? super EmailMessage>> email,
        ObjectProvider<SendFunction<? super SmsMessage>> sms,
        ObjectProvider<SendFunction<? super PushMessage>> push) {
      return new ClikgateMessagesLifecycle(clikgate.messages(), p.getMessages(), values.getIfAvailable(), contact.getIfAvailable(), email.getIfAvailable(), sms.getIfAvailable(), push.getIfAvailable());
    }
  }

  /**
   * With {@code clikgate.messages.mail.from}: a flow's emails are sent with the application's {@code JavaMailSender}. A
   * {@code SendFunction<EmailMessage>} bean of your own comes first.
   */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass({JavaMailSender.class, MimeMessage.class})
  @ConditionalOnProperty(prefix = "clikgate.messages.mail", name = "from")
  static class MessagesMailConfiguration {
    @Bean
    @Fallback
    @ConditionalOnMissingBean
    ClikgateMailSender clikgateMailSender(ClikgateProperties p, ObjectProvider<JavaMailSender> sender) {
      JavaMailSender mail = sender.getIfAvailable();
      if (mail == null) throw ClikgateMessagesLifecycle.noMailSender();
      return new ClikgateMailSender(mail, String.valueOf(p.getMessages().getMail().getFrom()), p.getMessages().getMail().getFromName());
    }
  }

  /** The messages route at {@code clikgate.messages.path}, only when that is set. */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(WebMvcConfigurer.class)
  @ConditionalOnProperty(prefix = "clikgate.messages", name = "path")
  static class MessagesRouteConfiguration {
    @Bean
    @ConditionalOnMissingBean
    ClikgateMessagesController clikgateMessagesController(Clikgate clikgate, ClikgateProperties p) {
      List<String> secrets = p.getMessages().getWebhookSecret();
      return new ClikgateMessagesController(secrets.isEmpty() ? clikgate.messages().handler() : clikgate.messages().handler(secrets));
    }
  }

  /** With Spring Boot Actuator: the signing status under {@code clikgate.signing} in {@code /actuator/info}. */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnClass(name = "org.springframework.boot.actuate.info.InfoContributor")
  static class SigningInfoConfiguration {
    @Bean
    @ConditionalOnMissingBean(name = "clikgateSigningInfo")
    InfoContributor clikgateSigningInfo(Clikgate clikgate) {
      return builder -> builder.withDetail("clikgate", Map.of("signing", signingInfo(clikgate)));
    }
  }

  /** {@code on}, and when on the key IDs, where they came from, the rules and the mode. Never a key. */
  static Map<String, Object> signingInfo(Clikgate clikgate) {
    Map<String, Object> out = new LinkedHashMap<>();
    SigningStatus status = clikgate.signing().status();
    out.put("on", status != null);
    if (status != null) {
      List<Map<String, Object>> keys = new ArrayList<>();
      for (SigningStatus.Key key : status.getKeys()) {
        keys.add(new LinkedHashMap<>(Map.of("key_id", key.getKeyId(), "role", key.getRole().wire(), "algorithm", key.getAlgorithm(), "source", key.getSource(), "revoked", key.isRevoked())));
      }
      out.put("keys", keys);
      out.put("keys_from", status.getKeysFrom());
      out.put("rules", status.getRules());
      out.put("mode", status.getMode());
    }
    return out;
  }

  /** {@code @ClikgateClickId String clickId} and {@code @ClikgateInstallation Installation installation} in Spring MVC handlers. */
  @Configuration(proxyBeanMethods = false)
  @ConditionalOnWebApplication(type = ConditionalOnWebApplication.Type.SERVLET)
  @ConditionalOnClass(WebMvcConfigurer.class)
  static class MvcConfiguration implements WebMvcConfigurer {
    @Override
    public void addArgumentResolvers(List<HandlerMethodArgumentResolver> resolvers) {
      resolvers.add(new ClickIdArgumentResolver());
      resolvers.add(new InstallationArgumentResolver());
    }
  }

  /** Resolves {@link ClikgateClickId} parameters from the filter's request attribute. */
  static final class ClickIdArgumentResolver implements HandlerMethodArgumentResolver {
    @Override
    public boolean supportsParameter(MethodParameter parameter) {
      return parameter.hasParameterAnnotation(ClikgateClickId.class) && String.class.equals(parameter.getParameterType());
    }

    @Override
    public Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mav, NativeWebRequest request, WebDataBinderFactory binder) {
      return request.getAttribute(ClikgateFilter.ATTRIBUTE, RequestAttributes.SCOPE_REQUEST);
    }
  }

  /**
   * Resolves {@link ClikgateInstallation} parameters from the {@code Clikgate-Installation} header: null when it is
   * missing or invalid, never an error.
   */
  static final class InstallationArgumentResolver implements HandlerMethodArgumentResolver {
    @Override
    public boolean supportsParameter(MethodParameter parameter) {
      return parameter.hasParameterAnnotation(ClikgateInstallation.class) && Installation.class.equals(parameter.getParameterType());
    }

    @Override
    public @Nullable Object resolveArgument(MethodParameter parameter, ModelAndViewContainer mav, NativeWebRequest request, WebDataBinderFactory binder) {
      try {
        return ClikgateInstallations.from(request.getNativeRequest(HttpServletRequest.class));
      } catch (RuntimeException e) {
        return null;
      }
    }
  }
}
