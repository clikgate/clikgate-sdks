package com.clikgate.signing;

import org.jspecify.annotations.Nullable;

/**
 * The organisation's own answer for a request in approval mode: approved, refused, or not decided yet. Every decision
 * names the exact documents it is for ({@link #getDocumentsSha256()}): an {@code approved} or {@code refused} without
 * it, or for other documents, counts as {@code pending}. In a callback, answer with {@link ApprovalView#approve} or
 * {@link ApprovalView#refuse}.
 */
public final class ApprovalAnswer {
  private static final String NOT_TIED = " without documents_sha256: it doesn't count. Answer with the hash of the documents it is for";

  private final String decision;
  private final @Nullable String documentsSha256;
  private final @Nullable String approver;

  private ApprovalAnswer(String decision, @Nullable String documentsSha256, @Nullable String approver) {
    this.decision = decision;
    this.documentsSha256 = documentsSha256;
    this.approver = approver;
  }

  /** A person approved the documents with this hash ({@link ApprovalView#getDocumentsSha256()}); {@code approver} is who (may be null). */
  public static ApprovalAnswer approved(String documentsSha256, @Nullable String approver) {
    return new ApprovalAnswer("approved", documentsSha256, approver);
  }

  /** A person refused the documents with this hash ({@link ApprovalView#getDocumentsSha256()}). */
  public static ApprovalAnswer refused(String documentsSha256, @Nullable String approver) {
    return new ApprovalAnswer("refused", documentsSha256, approver);
  }

  /** Nobody has decided yet: the request is held and offered again. */
  public static ApprovalAnswer pending() {
    return new ApprovalAnswer("pending", null, null);
  }

  /** A decision for the documents with this hash; what isn't a hash names nothing, and counts as pending. */
  static ApprovalAnswer answer(String decision, @Nullable String documentsSha256, @Nullable String approver) {
    return new ApprovalAnswer(decision, documentsSha256, approver);
  }

  /** A decision that names no documents, as a careless callback might give it: it counts as pending. */
  static ApprovalAnswer bare(String decision) {
    return new ApprovalAnswer(decision, null, null);
  }

  /** {@code approved}, {@code refused} or {@code pending}. */
  public String getDecision() {
    return decision;
  }

  /** The hash of the documents the decision is for. */
  public @Nullable String getDocumentsSha256() {
    return documentsSha256;
  }

  /** Who decided, for your own records. */
  public @Nullable String getApprover() {
    return approver;
  }

  /** A name as it is kept: control characters as spaces, and at most 200 code points. */
  static String approverName(String value) {
    StringBuilder clean = new StringBuilder(value.length());
    for (int i = 0; i < value.length(); i++) {
      char c = value.charAt(i);
      clean.append(c < 0x20 || c == 0x7f ? ' ' : c);
    }
    return Js.firstCodePoints(clean.toString(), 200);
  }

  /**
   * An answer as the approval step uses it. Anything that isn't a decision is {@code pending}, and so is a decision
   * that doesn't name the documents in front of the signer (with a warning).
   */
  static ApprovalAnswer of(@Nullable Object value, String digest, Approval.Warn warn) {
    String decision;
    Object sha;
    Object approver;
    if (value instanceof ApprovalAnswer) {
      ApprovalAnswer answer = (ApprovalAnswer) value;
      decision = answer.decision;
      sha = answer.documentsSha256;
      approver = answer.approver;
    } else if ("approved".equals(value) || "refused".equals(value)) {
      warn.warn("approval_answer_not_tied", "an approval answer said \"" + value + "\"" + NOT_TIED);
      return pending();
    } else if (Js.isObject(value)) {
      Object d = Js.object(value).get("decision");
      decision = d instanceof String ? (String) d : null;
      sha = Js.object(value).get("documents_sha256");
      approver = Js.object(value).get("approver");
    } else {
      return pending();
    }
    if (!"approved".equals(decision) && !"refused".equals(decision)) return pending();
    if (!(sha instanceof String)) {
      warn.warn("approval_answer_not_tied", "an approval answer said \"" + decision + "\"" + NOT_TIED);
      return pending();
    }
    if (!sha.equals(digest)) {
      warn.warn("approval_answer_not_tied", "an approval answer said \"" + decision + "\" for other documents than the ones in this request: it doesn't count");
      return pending();
    }
    String name = approver instanceof String && Bytes.isWellFormed((String) approver) ? approverName((String) approver) : null;
    return new ApprovalAnswer(decision, digest, name);
  }
}
