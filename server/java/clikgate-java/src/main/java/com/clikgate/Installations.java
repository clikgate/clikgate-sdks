package com.clikgate;

import com.clikgate.exception.InvalidRequestException;
import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.Dates;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Json;
import com.clikgate.model.PushResultOutcome;
import com.clikgate.model.PushResults;
import com.clikgate.model.UninstallCheckRequest;
import com.clikgate.model.UninstallTrackingSettings;
import com.clikgate.model.UninstallTrackingStatus;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Uninstalls reported by your server. Your server sends pushes with its own Apple push key and Firebase service
 * account; when Apple or Firebase answers that a device is gone, tell Clikgate. Clikgate never receives a device token
 * here, and no method takes one. The API key needs the {@code installs:write} scope.
 *
 * <p>Store the installation ID next to each device token: read the {@code Clikgate-Installation} header
 * ({@link Installation#parseHeader(String)}) on the call where your app registers its push token.
 *
 * <pre>{@code
 * if (PushResult.UNREGISTERED.equals(Installations.pushResultFromApns(status, body))) {
 *   clikgate.installations().reportUninstalled(installationId, ReportPushResultParams.builder().appId(appId).provider("apns").build());
 * }
 * }</pre>
 *
 * <p>Installation IDs are never logged and never put in the SDK's own error messages.
 */
public final class Installations {
  /** The most items {@link #reportPushResults(List)} takes in one call. The SDK never splits a batch on its own. */
  public static final int MAX_ITEMS = 500;

  private static final String PATH = "/v1/installations/push-results";

  private final Core core;

  Installations(Core core) {
    this.core = core;
  }

  /**
   * Report that the app was uninstalled: Apple or Firebase answered that the device is gone ({@code result}
   * {@code unregistered}). The same uninstall reported again is {@code duplicate}, never a second uninstall.
   *
   * <pre>{@code
   * PushResultOutcome outcome = clikgate.installations().reportUninstalled(installationId, ReportPushResultParams.builder().appId(appId).provider("apns").build());
   * }</pre>
   */
  public PushResultOutcome reportUninstalled(String installationId, ReportPushResultParams params) {
    return reportUninstalled(installationId, params, RequestOptions.NONE);
  }

  /** {@link #reportUninstalled(String, ReportPushResultParams)} with per-call options. */
  public PushResultOutcome reportUninstalled(String installationId, ReportPushResultParams params, RequestOptions options) {
    return single(installationId, "unregistered", params, true, options);
  }

  /**
   * Report that a push was delivered, so the app is still installed ({@code result} {@code still_installed}).
   *
   * <pre>{@code
   * clikgate.installations().reportStillInstalled(installationId, ReportPushResultParams.builder().appId(appId).provider("fcm").checkRequestId(request.getId()).build());
   * }</pre>
   */
  public PushResultOutcome reportStillInstalled(String installationId, ReportPushResultParams params) {
    return reportStillInstalled(installationId, params, RequestOptions.NONE);
  }

  /** {@link #reportStillInstalled(String, ReportPushResultParams)} with per-call options. */
  public PushResultOutcome reportStillInstalled(String installationId, ReportPushResultParams params, RequestOptions options) {
    return single(installationId, "still_installed", params, true, options);
  }

  /**
   * Report that your server has no push token for this installation, so it can't check it ({@code result}
   * {@code no_push_token}). {@code provider} is not sent.
   *
   * <pre>{@code
   * clikgate.installations().reportNoPushToken(installationId, ReportPushResultParams.builder().appId(appId).checkRequestId(request.getId()).build());
   * }</pre>
   */
  public PushResultOutcome reportNoPushToken(String installationId, ReportPushResultParams params) {
    return reportNoPushToken(installationId, params, RequestOptions.NONE);
  }

  /** {@link #reportNoPushToken(String, ReportPushResultParams)} with per-call options. */
  public PushResultOutcome reportNoPushToken(String installationId, ReportPushResultParams params, RequestOptions options) {
    return single(installationId, "no_push_token", params, false, options);
  }

  /**
   * Report up to 500 push results in one call. One bad item never fails the batch: each item's outcome says what
   * happened, in order. The SDK never splits a batch.
   *
   * <pre>{@code
   * PushResults results = clikgate.installations().reportPushResults(Arrays.asList(
   *     PushResult.builder().appId(appId).installationId(a).result("unregistered").provider("apns").build(),
   *     PushResult.builder().appId(appId).installationId(b).result("still_installed").provider("apns").checkRequestId(request.getId()).build()));
   * }</pre>
   */
  public PushResults reportPushResults(@Nullable List<PushResult> items) {
    return reportPushResults(items, RequestOptions.NONE);
  }

  /** {@link #reportPushResults(List)} with per-call options. */
  public PushResults reportPushResults(@Nullable List<PushResult> items, RequestOptions options) {
    if (items == null || items.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "Send at least one push result.", "items");
    }
    if (items.size() > MAX_ITEMS) {
      throw ErrorMapper.local("too_many_items", "Send at most " + MAX_ITEMS + " push results per call.", "items");
    }
    String now = now();
    List<Object> results = new ArrayList<>();
    for (int i = 0; i < items.size(); i++) {
      PushResult item = items.get(i);
      try {
        if (item == null) {
          throw ErrorMapper.local("invalid_argument", "Each push result must be set.", "items");
        }
        results.add(item(item.appId, item.installationId, required(item.result, "result"), item.observedAt, item.provider, item.checkRequestId, now));
      } catch (InvalidRequestException e) {
        throw e.withIndex(i);
      }
    }
    return new PushResults(post(results, options));
  }

  /**
   * An uninstall check request, with its status and the answers so far.
   *
   * <pre>{@code
   * UninstallCheckRequest request = clikgate.installations().getCheckRequest("ucr_01J…");
   * }</pre>
   */
  public UninstallCheckRequest getCheckRequest(String requestId) {
    return getCheckRequest(requestId, RequestOptions.NONE);
  }

  /** {@link #getCheckRequest(String)} with per-call options. */
  public UninstallCheckRequest getCheckRequest(String requestId, RequestOptions options) {
    String path = "/v1/uninstall-check-requests/" + Flows.segment(requestId, "request_id");
    return new UninstallCheckRequest(Links.asMap(core.requester.request(new ApiRequest("GET", path).options(options)).data));
  }

  /**
   * The app's uninstall tracking status: the switch, each route and what arrived (scope {@code apps:read}).
   *
   * <pre>{@code
   * UninstallTrackingStatus status = clikgate.installations().getUninstallTracking(appId);
   * }</pre>
   */
  public UninstallTrackingStatus getUninstallTracking(String appId) {
    return getUninstallTracking(appId, RequestOptions.NONE);
  }

  /** {@link #getUninstallTracking(String)} with per-call options. */
  public UninstallTrackingStatus getUninstallTracking(String appId, RequestOptions options) {
    String path = "/v1/apps/" + Flows.segment(appId, "app_id") + "/uninstall-tracking";
    return new UninstallTrackingStatus(Links.asMap(core.requester.request(new ApiRequest("GET", path).options(options)).data));
  }

  /**
   * Turn uninstall tracking and its routes on or off for one app (scope {@code apps:manage}). Only the settings you set
   * change. Returns the stored settings.
   *
   * <pre>{@code
   * clikgate.installations().updateUninstallTracking(appId, UpdateUninstallTrackingParams.builder().enabled(true).serverReports(true).build());
   * }</pre>
   */
  public UninstallTrackingSettings updateUninstallTracking(String appId, UpdateUninstallTrackingParams params) {
    return updateUninstallTracking(appId, params, RequestOptions.NONE);
  }

  /** {@link #updateUninstallTracking(String, UpdateUninstallTrackingParams)} with per-call options. */
  public UninstallTrackingSettings updateUninstallTracking(String appId, @Nullable UpdateUninstallTrackingParams params, RequestOptions options) {
    String path = "/v1/apps/" + Flows.segment(appId, "app_id") + "/sdk-settings";
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("uninstall_tracking", trackingBody(params == null ? UpdateUninstallTrackingParams.builder().build() : params));
    Map<String, ?> app = Links.asMap(core.requester.request(new ApiRequest("PATCH", path).body(body).options(options)).data);
    Object sdk = app == null ? null : app.get("sdk_settings");
    Object tracking = sdk instanceof Map ? ((Map<?, ?>) sdk).get("uninstall_tracking") : null;
    @SuppressWarnings("unchecked")
    Map<String, ?> fields = tracking instanceof Map ? (Map<String, ?>) tracking : null;
    return new UninstallTrackingSettings(fields);
  }

  static Map<String, @Nullable Object> trackingBody(UpdateUninstallTrackingParams p) {
    Map<String, @Nullable Object> routes = new LinkedHashMap<>();
    if (p.serverReports != null) {
      routes.put("server_reports", p.serverReports);
    }
    if (p.serverCheckRequests != null) {
      routes.put("server_check_requests", p.serverCheckRequests);
    }
    if (p.clikgatePush != null) {
      switch (p.clikgatePush) {
        case "on":
          routes.put("clikgate_push", Boolean.TRUE);
          break;
        case "off":
          routes.put("clikgate_push", Boolean.FALSE);
          break;
        case "follow_keys":
          routes.put("clikgate_push", null);
          break;
        default:
          throw ErrorMapper.local("invalid_argument", "clikgate_push must be on, off or follow_keys.", "clikgate_push");
      }
    }
    Map<String, @Nullable Object> tracking = new LinkedHashMap<>();
    if (p.enabled != null) {
      tracking.put("enabled", p.enabled);
    }
    if (!routes.isEmpty()) {
      tracking.put("routes", routes);
    }
    if (tracking.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "Give at least one uninstall tracking setting.", "settings");
    }
    return tracking;
  }

  private PushResultOutcome single(String installationId, String result, @Nullable ReportPushResultParams params, boolean withProvider, RequestOptions options) {
    String installation = required(installationId, "installation_id");
    ReportPushResultParams p = params == null ? ReportPushResultParams.builder().build() : params;
    Map<String, Object> item = item(p.appId, installation, result, p.observedAt, withProvider ? p.provider : null, p.checkRequestId, now());
    PushResults results = new PushResults(post(Collections.<Object>singletonList(item), options));
    List<PushResultOutcome> outcomes = results.getResults();
    return outcomes.isEmpty() ? new PushResultOutcome(null) : outcomes.get(0);
  }

  private static Map<String, Object> item(@Nullable String appId, @Nullable String installationId, String result, @Nullable String observedAt, @Nullable String provider, @Nullable String checkRequestId, String now) {
    Map<String, Object> m = new LinkedHashMap<>();
    m.put("app_id", required(appId, "app_id"));
    m.put("installation_id", required(installationId, "installation_id"));
    m.put("result", result);
    m.put("observed_at", observedAt != null ? observedAt : now);
    if (provider != null) {
      m.put("provider", provider);
    }
    if (checkRequestId != null) {
      m.put("check_request_id", checkRequestId);
    }
    return m;
  }

  /** A non-empty argument; the message names the argument, never its value. */
  private static String required(@Nullable String value, String name) {
    if (value == null || value.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", name + " must be a non-empty string.", name);
    }
    return value;
  }

  private String now() {
    return Dates.format(Instant.ofEpochMilli(core.requester.clock().nowMillis()));
  }

  private @Nullable Map<String, ?> post(List<Object> results, RequestOptions options) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("results", results);
    return Links.asMap(core.requester.request(new ApiRequest("POST", PATH).body(body).options(options)).data);
  }

  /** {@link #pushResultFromApns(int, String)} without a body. */
  public static String pushResultFromApns(int status) {
    return apns(status, null);
  }

  /**
   * Read Apple's answer to one push: {@code status} is the HTTP status and {@code body} the response body.
   * {@code 200} is {@link PushResult#DELIVERED}; {@code 410} with reason {@code Unregistered} is
   * {@link PushResult#UNREGISTERED}; anything else (also a body that isn't JSON) is {@link PushResult#OTHER}. Never
   * throws.
   *
   * <pre>{@code
   * String result = Installations.pushResultFromApns(response.statusCode(), response.body());
   * }</pre>
   */
  public static String pushResultFromApns(int status, @Nullable String body) {
    return apns(status, body);
  }

  /** {@link #pushResultFromApns(int, String)} with the body as bytes (UTF-8). */
  public static String pushResultFromApns(int status, byte @Nullable [] body) {
    return apns(status, body);
  }

  /** {@link #pushResultFromApns(int, String)} with the body already parsed. */
  public static String pushResultFromApns(int status, @Nullable Map<String, ?> body) {
    return apns(status, body);
  }

  private static String apns(int status, @Nullable Object body) {
    if (status == 200) {
      return PushResult.DELIVERED;
    }
    if (status != 410) {
      return PushResult.OTHER;
    }
    Object parsed = body;
    try {
      if (body instanceof byte[]) {
        parsed = Json.parse((byte[]) body);
      } else if (body instanceof String) {
        parsed = Json.parse((String) body);
      }
    } catch (Exception e) {
      return PushResult.OTHER;
    }
    return parsed instanceof Map && "Unregistered".equals(((Map<?, ?>) parsed).get("reason")) ? PushResult.UNREGISTERED : PushResult.OTHER;
  }

  /** {@link #pushResultFromFcm(String)} for a push that succeeded: {@link PushResult#DELIVERED}. */
  public static String pushResultFromFcm() {
    return PushResult.DELIVERED;
  }

  /**
   * Read Firebase's answer to one push from its error code. Null or {@code ""} is a success
   * ({@link PushResult#DELIVERED}). {@code UNREGISTERED}, {@code NOT_FOUND} (any case) or
   * {@code messaging/registration-token-not-registered} (with or without {@code messaging/}) is
   * {@link PushResult#UNREGISTERED}; any other code is {@link PushResult#OTHER}. Never throws.
   *
   * <pre>{@code
   * // Firebase Admin SDK: FirebaseMessagingException e
   * String result = Installations.pushResultFromFcm(e.getMessagingErrorCode() == null ? "UNKNOWN" : e.getMessagingErrorCode().name());
   * }</pre>
   */
  public static String pushResultFromFcm(@Nullable String error) {
    if (error == null || error.isEmpty()) {
      return PushResult.DELIVERED;
    }
    return fcmCode(error);
  }

  /**
   * {@link #pushResultFromFcm(String)} with the FCM HTTP v1 error body ({@code {"error": {"status", "details"}}}):
   * the first {@code error.details[].errorCode}, else {@code error.status}, is read as a code; a body without either
   * is {@link PushResult#OTHER}. Null is {@link PushResult#DELIVERED}. Never throws.
   */
  public static String pushResultFromFcm(@Nullable Map<String, ?> error) {
    if (error == null) {
      return PushResult.DELIVERED;
    }
    Object inner = error.get("error");
    if (!(inner instanceof Map)) {
      return PushResult.OTHER;
    }
    Map<?, ?> e = (Map<?, ?>) inner;
    Object details = e.get("details");
    if (details instanceof List) {
      for (Object d : (List<?>) details) {
        Object code = d instanceof Map ? ((Map<?, ?>) d).get("errorCode") : null;
        if (code instanceof String) {
          return fcmCode((String) code);
        }
      }
    }
    Object status = e.get("status");
    return status instanceof String ? fcmCode((String) status) : PushResult.OTHER;
  }

  private static String fcmCode(String code) {
    String c = code.trim().toLowerCase(Locale.ROOT);
    if (c.startsWith("messaging/")) {
      c = c.substring("messaging/".length());
    }
    return "unregistered".equals(c) || "not_found".equals(c) || "registration-token-not-registered".equals(c) ? PushResult.UNREGISTERED : PushResult.OTHER;
  }
}
