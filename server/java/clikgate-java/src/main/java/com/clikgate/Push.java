package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.model.PushCredential;
import com.clikgate.model.PushCredentialList;
import com.clikgate.model.PushSendingSettings;
import com.clikgate.model.PushSendingStatus;
import com.clikgate.model.PushTestResult;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Push sent by Clikgate: upload the app's Apple push key ({@code .p8}) or Firebase service account once, then let
 * Clikgate send the app's flow push messages. The same keys serve Clikgate's uninstall checks
 * ({@link Installations#updateUninstallTracking}); this switch is only for flow push messages, and it is off until
 * you turn it on.
 *
 * <pre>{@code
 * clikgate.push().setApnsCredentials(appId, ApnsCredentialsParams.builder().keyId(keyId).teamId(teamId).topic("com.shop.app").p8(p8).build());
 * clikgate.push().updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build());
 * }</pre>
 *
 * <p>The keys are encrypted at rest and never returned. The SDK never logs the {@code .p8} key, the service account or
 * the device token, and never puts them in its own error messages.
 */
public final class Push {
  private final Core core;

  Push(Core core) {
    this.core = core;
  }

  private static String app(@Nullable String appId) {
    return "/v1/apps/" + Flows.segment(appId, "app_id");
  }

  private @Nullable Map<String, ?> call(ApiRequest request, RequestOptions options) {
    return Links.asMap(core.requester.request(request.options(options)).data);
  }

  /**
   * The app's push sending status: both switches, the stored keys, devices with a token and the last 7 days (scope
   * {@code apps:read}).
   *
   * <pre>{@code
   * PushSendingStatus status = clikgate.push().getSendingStatus(appId);
   * if (status.canTurnOn()) { ... }
   * }</pre>
   */
  public PushSendingStatus getSendingStatus(String appId) {
    return getSendingStatus(appId, RequestOptions.NONE);
  }

  /** {@link #getSendingStatus(String)} with per-call options. */
  public PushSendingStatus getSendingStatus(String appId, RequestOptions options) {
    return new PushSendingStatus(call(new ApiRequest("GET", app(appId) + "/push-sending"), options));
  }

  /**
   * Turn sending of the app's flow push messages by Clikgate on or off (scope {@code apps:manage}). Only the settings
   * you set change. Turning it on needs a stored key that isn't marked invalid ({@code 400 push_credentials_missing}
   * otherwise); turning it off keeps the keys. Returns the stored settings.
   *
   * <pre>{@code
   * clikgate.push().updateSending(appId, UpdatePushSendingParams.builder().clikgateSends(true).build());
   * }</pre>
   */
  public PushSendingSettings updateSending(String appId, @Nullable UpdatePushSendingParams params) {
    return updateSending(appId, params, RequestOptions.NONE);
  }

  /** {@link #updateSending(String, UpdatePushSendingParams)} with per-call options. */
  public PushSendingSettings updateSending(String appId, @Nullable UpdatePushSendingParams params, RequestOptions options) {
    String path = app(appId) + "/sdk-settings";
    Map<String, Object> sending = new LinkedHashMap<>();
    if (params != null && params.clikgateSends != null) {
      sending.put("clikgate_sends", params.clikgateSends);
    }
    if (sending.isEmpty()) {
      throw ErrorMapper.local("invalid_argument", "Give at least one push sending setting.", "settings");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("push_sending", sending);
    Map<String, ?> appObject = call(new ApiRequest("PATCH", path).body(body), options);
    Object sdk = appObject == null ? null : appObject.get("sdk_settings");
    Object stored = sdk instanceof Map ? ((Map<?, ?>) sdk).get("push_sending") : null;
    @SuppressWarnings("unchecked")
    Map<String, ?> fields = stored instanceof Map ? (Map<String, ?>) stored : null;
    return new PushSendingSettings(fields);
  }

  /**
   * Store the app's Apple push key (scope {@code apps:manage}). A stored key is replaced, never added twice. The API
   * refuses a key it can't read ({@code 422 invalid_apns_key}) and an iOS app's topic that isn't its bundle ID
   * ({@code 422 topic_mismatch}).
   *
   * <pre>{@code
   * PushCredential key = clikgate.push().setApnsCredentials(appId, ApnsCredentialsParams.builder()
   *     .keyId("ABC123DEFG").teamId("DEF123GHIJ").topic("com.shop.app").p8(p8).build());
   * }</pre>
   */
  public PushCredential setApnsCredentials(String appId, @Nullable ApnsCredentialsParams params) {
    return setApnsCredentials(appId, params, RequestOptions.NONE);
  }

  /** {@link #setApnsCredentials(String, ApnsCredentialsParams)} with per-call options. */
  public PushCredential setApnsCredentials(String appId, @Nullable ApnsCredentialsParams params, RequestOptions options) {
    String path = app(appId) + "/push-credentials/apns";
    ApnsCredentialsParams p = params == null ? ApnsCredentialsParams.builder().build() : params;
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("key_id", Flows.required(p.keyId, "key_id"));
    body.put("team_id", Flows.required(p.teamId, "team_id"));
    body.put("topic", Flows.required(p.topic, "topic"));
    body.put("p8", Flows.required(p.p8, "p8"));
    if (p.environment != null) {
      body.put("environment", p.environment);
    }
    return new PushCredential(call(new ApiRequest("PUT", path).body(body), options));
  }

  /**
   * Store the app's Firebase service account (scope {@code apps:manage}): the file's text or the parsed file, sent as
   * given. A stored key is replaced. The API refuses one it can't use ({@code 422 invalid_service_account}).
   *
   * <pre>{@code
   * PushCredential key = clikgate.push().setFcmCredentials(appId, FcmCredentialsParams.builder()
   *     .projectId("shop-prod").serviceAccountJson(serviceAccountText).build());
   * }</pre>
   */
  public PushCredential setFcmCredentials(String appId, @Nullable FcmCredentialsParams params) {
    return setFcmCredentials(appId, params, RequestOptions.NONE);
  }

  /** {@link #setFcmCredentials(String, FcmCredentialsParams)} with per-call options. */
  public PushCredential setFcmCredentials(String appId, @Nullable FcmCredentialsParams params, RequestOptions options) {
    String path = app(appId) + "/push-credentials/fcm";
    FcmCredentialsParams p = params == null ? FcmCredentialsParams.builder().build() : params;
    String projectId = Flows.required(p.projectId, "project_id");
    Object serviceAccount = p.serviceAccountJson;
    if (serviceAccount == null
        || (serviceAccount instanceof String && ((String) serviceAccount).isEmpty())
        || (serviceAccount instanceof Map && ((Map<?, ?>) serviceAccount).isEmpty())) {
      throw ErrorMapper.local("invalid_argument", "service_account_json must be the service account file's text or its parsed map.", "service_account_json");
    }
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("project_id", projectId);
    body.put("service_account_json", serviceAccount);
    return new PushCredential(call(new ApiRequest("PUT", path).body(body), options));
  }

  /**
   * The app's stored push keys, status only (scope {@code apps:manage}).
   *
   * <pre>{@code
   * for (PushCredential key : clikgate.push().listCredentials(appId).getData()) System.out.println(key.getProvider() + " " + key.getStatus());
   * }</pre>
   */
  public PushCredentialList listCredentials(String appId) {
    return listCredentials(appId, RequestOptions.NONE);
  }

  /** {@link #listCredentials(String)} with per-call options. */
  public PushCredentialList listCredentials(String appId, RequestOptions options) {
    return new PushCredentialList(call(new ApiRequest("GET", app(appId) + "/push-credentials"), options));
  }

  /**
   * Delete one provider's stored key (scope {@code apps:manage}). No stored key for the provider is
   * {@code NotFoundException}.
   *
   * <pre>{@code
   * clikgate.push().deleteCredentials(appId, PushProvider.FCM);
   * }</pre>
   */
  public void deleteCredentials(String appId, String provider) {
    deleteCredentials(appId, provider, RequestOptions.NONE);
  }

  /** {@link #deleteCredentials(String, String)} with per-call options. */
  public void deleteCredentials(String appId, String provider, RequestOptions options) {
    String path = app(appId) + "/push-credentials/" + Flows.segment(provider, "provider");
    core.requester.request(new ApiRequest("DELETE", path).options(options));
  }

  /**
   * Send one silent check push with the stored key to a device push token of your own test device, and get Apple's or
   * Firebase's answer (scope {@code apps:manage}). {@code validateOnly} (Firebase only) checks the push without
   * delivering it.
   *
   * <pre>{@code
   * PushTestResult result = clikgate.push().testCredentials(appId, TestPushCredentialsParams.builder().provider(PushProvider.FCM).token(token).build());
   * if (!"accepted".equals(result.getResult())) System.out.println(result.getProviderReason());
   * }</pre>
   */
  public PushTestResult testCredentials(String appId, @Nullable TestPushCredentialsParams params) {
    return testCredentials(appId, params, RequestOptions.NONE);
  }

  /** {@link #testCredentials(String, TestPushCredentialsParams)} with per-call options. */
  public PushTestResult testCredentials(String appId, @Nullable TestPushCredentialsParams params, RequestOptions options) {
    String path = app(appId) + "/push-credentials/test";
    TestPushCredentialsParams p = params == null ? TestPushCredentialsParams.builder().build() : params;
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("provider", Flows.required(p.provider, "provider"));
    body.put("token", Flows.required(p.token, "token"));
    if (p.validateOnly != null) {
      body.put("validate_only", p.validateOnly);
    }
    return new PushTestResult(call(new ApiRequest("POST", path).body(body), options));
  }
}
