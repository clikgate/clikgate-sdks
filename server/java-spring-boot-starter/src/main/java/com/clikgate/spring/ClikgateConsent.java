package com.clikgate.spring;

import jakarta.servlet.http.HttpServletRequest;
import java.util.function.Predicate;

/**
 * Consent for the click-ID cookie, per request: true when the visitor allowed attribution or doesn't need to. Declare
 * one bean and the click-ID filter reads and writes the {@code _cg_<param>} cookie only when it answers true (it wins
 * over {@code clikgate.cookie.consent}). Without it, the cookie is used when the web script marked it ({@code _cg_ok=1})
 * or when the visitor's country (from your CDN's header) is unknown or outside the EEA, the UK and Switzerland.
 *
 * <pre>{@code
 * @Bean
 * ClikgateConsent clikgateConsent() {
 *   return request -> myConsentBanner.allowsMarketing(request);
 * }
 * }</pre>
 */
@FunctionalInterface
public interface ClikgateConsent extends Predicate<HttpServletRequest> {}
