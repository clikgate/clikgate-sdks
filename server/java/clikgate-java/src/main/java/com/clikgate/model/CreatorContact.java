package com.clikgate.model;

import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The creator's contact details in a reward event, sent only when no user of your app is linked, so your server can match the creator itself. Unknown fields are kept in {@link #toMap()}. */
public final class CreatorContact extends WireObject {
  public CreatorContact(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getId() {
    return string("id");
  }

  public @Nullable String getCode() {
    return string("code");
  }

  public @Nullable String getDisplayName() {
    return string("display_name");
  }

  public @Nullable String getEmail() {
    return string("email");
  }
}
