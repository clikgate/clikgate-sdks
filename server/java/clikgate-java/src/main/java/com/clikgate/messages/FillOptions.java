package com.clikgate.messages;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import org.jspecify.annotations.Nullable;

/** The options of {@link Messages#fill(String, java.util.Map, FillOptions)}. */
public final class FillOptions {
  final FillFormat format;
  final @Nullable List<FillVariable> variables;
  final @Nullable VariableStyle style;

  private FillOptions(FillFormat format, @Nullable List<FillVariable> variables, @Nullable VariableStyle style) {
    this.format = format;
    this.variables = variables;
    this.style = style;
  }

  /** @param format where the content goes */
  public static FillOptions of(FillFormat format) {
    return new FillOptions(format, null, null);
  }

  /** Default: the variables of {@code setVariables}, and {@code unsubscribe_url}. */
  public FillOptions variables(FillVariable... variables) {
    return variables(Arrays.asList(variables));
  }

  /** {@link #variables(FillVariable...)} */
  public FillOptions variables(Collection<FillVariable> variables) {
    return new FillOptions(format, new ArrayList<>(variables), style);
  }

  /** Default: the client's {@code variableStyle}. */
  public FillOptions style(VariableStyle style) {
    return new FillOptions(format, variables, style);
  }
}
