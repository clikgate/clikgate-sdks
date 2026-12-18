package com.clikgate.model;

import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** An app's stored push keys ({@code push().listCredentials(…)}). */
public final class PushCredentialList extends WireObject {
  public PushCredentialList(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  /** {@code list} */
  public @Nullable String getObject() {
    return string("object");
  }

  public List<PushCredential> getData() {
    return objects("data", PushCredential::new);
  }
}
