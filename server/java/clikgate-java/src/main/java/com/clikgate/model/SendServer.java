package com.clikgate.model;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** The answer of {@code messages().declare()} ({@code object} {@code send_server}). */
public final class SendServer extends WireObject {
  public SendServer(@Nullable Map<String, ?> fields) {
    super(fields);
  }

  public @Nullable String getVariableStyle() {
    return string("variable_style");
  }

  private Variables variables() {
    Variables variables = object("variables", Variables::new);
    return variables == null ? new Variables(Collections.<String, Object>emptyMap()) : variables;
  }

  /** How many of the variables Clikgate took. */
  public long getAcceptedVariables() {
    return variables().longOrZero("accepted");
  }

  /** The variables Clikgate didn't take, and why. */
  public List<RefusedVariable> getRefusedVariables() {
    return variables().objects("refused", RefusedVariable::new);
  }

  private static final class Variables extends WireObject {
    Variables(@Nullable Map<String, ?> fields) {
      super(fields);
    }
  }

  /** A variable that wasn't taken. */
  public static final class RefusedVariable extends WireObject {
    public RefusedVariable(@Nullable Map<String, ?> fields) {
      super(fields);
    }

    public @Nullable String getName() {
      return string("name");
    }

    /** {@code invalid_name}, {@code too_many}, … A string: new values may be added. */
    public @Nullable String getCode() {
      return string("code");
    }
  }
}
