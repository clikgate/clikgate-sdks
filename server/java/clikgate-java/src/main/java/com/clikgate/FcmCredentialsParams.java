package com.clikgate;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The app's Firebase service account for {@link Push#setFcmCredentials}: the file's text or the parsed file, sent as
 * given. {@code toString()} leaves the service account out.
 *
 * <pre>{@code
 * String json = new String(Files.readAllBytes(Paths.get("service-account.json")), StandardCharsets.UTF_8);
 * clikgate.push().setFcmCredentials(appId, FcmCredentialsParams.builder().projectId("shop-prod").serviceAccountJson(json).build());
 * }</pre>
 */
public final class FcmCredentialsParams {
  final @Nullable String projectId;
  final @Nullable Object serviceAccountJson;

  private FcmCredentialsParams(Builder b) {
    this.projectId = b.projectId;
    this.serviceAccountJson = b.serviceAccountJson;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "FcmCredentialsParams{projectId=" + projectId + "}";
  }

  /** Builder for {@link FcmCredentialsParams}. */
  public static final class Builder {
    private @Nullable String projectId;
    private @Nullable Object serviceAccountJson;

    Builder() {}

    /** The Firebase project ID. */
    public Builder projectId(@Nullable String projectId) {
      this.projectId = projectId;
      return this;
    }

    /** The service account file from the Firebase console, as text. */
    public Builder serviceAccountJson(@Nullable String serviceAccountJson) {
      this.serviceAccountJson = serviceAccountJson;
      return this;
    }

    /** The service account file from the Firebase console, already parsed. */
    public Builder serviceAccountJson(@Nullable Map<String, ?> serviceAccountJson) {
      this.serviceAccountJson = serviceAccountJson;
      return this;
    }

    public FcmCredentialsParams build() {
      return new FcmCredentialsParams(this);
    }
  }
}
