package com.clikgate.messages;

import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The filled content of a push notification. */
public final class PushContent {
  private final @Nullable String appId;
  private final String title;
  private final String body;
  private final @Nullable String imageUrl;
  private final @Nullable String deepLink;
  private final @Nullable RichPush rich;

  PushContent(@Nullable String appId, String title, String body, @Nullable String imageUrl, @Nullable String deepLink, @Nullable RichPush rich) {
    this.appId = appId;
    this.title = title;
    this.body = body;
    this.imageUrl = imageUrl;
    this.deepLink = deepLink;
    this.rich = rich;
  }

  public @Nullable String getAppId() {
    return appId;
  }

  public String getTitle() {
    return title;
  }

  public String getBody() {
    return body;
  }

  public @Nullable String getImageUrl() {
    return imageUrl;
  }

  /** What opens when the notification is tapped. */
  public @Nullable String getDeepLink() {
    return deepLink;
  }

  /**
   * The rich push design, for the app's rich push add-on; null for a plain push. {@link #getTitle()} and
   * {@link #getBody()} stay the plain push. {@link RichPush#data(Message)} gives what the push carries for it.
   */
  public @Nullable RichPush getRich() {
    return rich;
  }

  Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("app_id", appId);
    out.put("title", title);
    out.put("body", body);
    out.put("image_url", imageUrl);
    out.put("deep_link", deepLink);
    out.put("rich", rich == null ? null : rich.toMap());
    return out;
  }

  /** Nothing of the content: this is what ends up in a log. */
  @Override
  public String toString() {
    return "PushContent{…}";
  }
}
