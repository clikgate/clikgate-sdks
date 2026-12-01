package com.clikgate.signing;

import org.jspecify.annotations.Nullable;

/** The organisation's own answer for a request in approval mode: approved, refused, or not decided yet. */
public final class ApprovalAnswer {
  private final String decision;
  private final @Nullable String approver;

  private ApprovalAnswer(String decision, @Nullable String approver) {
    this.decision = decision;
    this.approver = approver == null ? null : approver.length() > 200 ? approver.substring(0, 200) : approver;
  }

  /** A person approved it; {@code approver} is who, for your own records (may be null). */
  public static ApprovalAnswer approved(@Nullable String approver) {
    return new ApprovalAnswer("approved", approver);
  }

  /** A person refused it. */
  public static ApprovalAnswer refused(@Nullable String approver) {
    return new ApprovalAnswer("refused", approver);
  }

  /** Nobody has decided yet: the request is held and offered again. */
  public static ApprovalAnswer pending() {
    return new ApprovalAnswer("pending", null);
  }

  /** {@code approved}, {@code refused} or {@code pending}. */
  public String getDecision() {
    return decision;
  }

  public @Nullable String getApprover() {
    return approver;
  }

  static ApprovalAnswer of(@Nullable Object value) {
    if (value instanceof ApprovalAnswer) return (ApprovalAnswer) value;
    if ("approved".equals(value) || "refused".equals(value) || "pending".equals(value)) return new ApprovalAnswer((String) value, null);
    if (Js.isObject(value)) {
      Object decision = Js.object(value).get("decision");
      Object approver = Js.object(value).get("approver");
      if ("approved".equals(decision) || "refused".equals(decision) || "pending".equals(decision)) {
        return new ApprovalAnswer((String) decision, approver instanceof String ? (String) approver : null);
      }
    }
    // Anything else is not a yes
    return pending();
  }
}
