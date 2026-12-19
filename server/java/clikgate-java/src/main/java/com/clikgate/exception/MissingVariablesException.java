package com.clikgate.exception;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import org.jspecify.annotations.Nullable;

/**
 * {@code messages().fill(…)}: variables without a usable value and without a fallback. It holds their names only, never
 * the content or a value.
 */
public class MissingVariablesException extends ClikgateException {
  private static final long serialVersionUID = 1L;

  private final ArrayList<String> names;

  public MissingVariablesException(List<String> names) {
    super("No value and no fallback for: " + String.join(", ", names) + ".", "missing_variable", null, null, (@Nullable String) null, null, null);
    this.names = new ArrayList<>(names);
  }

  /** Every such name once, in order of first use. */
  public List<String> getNames() {
    return Collections.unmodifiableList(names);
  }
}
