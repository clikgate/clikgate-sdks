package com.clikgate;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The parameters of {@link CreatorProgramme#addCreator}.
 *
 * <pre>{@code
 * AddCreatorParams.builder().displayName("Tola Styles").email("tola@example.com").externalUserId(user.getId()).build();
 * }</pre>
 */
public final class AddCreatorParams {
  private final Map<String, Object> values;

  private AddCreatorParams(Map<String, Object> values) {
    this.values = values;
  }

  public static Builder builder() {
    return new Builder();
  }

  Map<String, Object> wire() {
    return new LinkedHashMap<>(values);
  }

  @Nullable Object value(String wireName) {
    return values.get(wireName);
  }

  /** Builder for {@link AddCreatorParams}. */
  public static final class Builder {
    private final Map<String, Object> v = new LinkedHashMap<>();

    Builder() {}

    private Builder put(String key, @Nullable Object value) {
      if (value == null) {
        v.remove(key);
      } else {
        v.put(key, value);
      }
      return this;
    }

    /** The creator's name. */
    public Builder displayName(@Nullable String displayName) {
      return put("display_name", displayName);
    }

    /** The creator's email (never logged). */
    public Builder email(@Nullable String email) {
      return put("email", email);
    }

    /** The creator's social handles. */
    public Builder handles(@Nullable List<String> handles) {
      return put("handles", handles == null ? null : new ArrayList<String>(handles));
    }

    /** The creator's social handles. */
    public Builder handles(String... handles) {
      return handles(Arrays.asList(handles));
    }

    /** The creator's code. */
    public Builder code(@Nullable String code) {
      return put("code", code);
    }

    /** Whether Clikgate emails the invitation (true on the API when unset). */
    public Builder sendInvitation(@Nullable Boolean sendInvitation) {
      return put("send_invitation", sendInvitation);
    }

    /** The creator group. */
    public Builder groupId(@Nullable String groupId) {
      return put("group_id", groupId);
    }

    /** Your own user ID: links the creator to that user of your app as it adds them (never logged). */
    public Builder externalUserId(@Nullable String externalUserId) {
      return put("external_user_id", externalUserId);
    }

    public AddCreatorParams build() {
      return new AddCreatorParams(new LinkedHashMap<>(v));
    }
  }
}
