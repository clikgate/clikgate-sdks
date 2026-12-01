package com.clikgate.signing;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What an approver is asked about: the request as Clikgate sent it, with the hash that names its documents. */
public final class ApprovalView {
  private final SigningRequest request;
  private final String documentsSha256;

  ApprovalView(SigningRequest request, String documentsSha256) {
    this.request = request;
    this.documentsSha256 = documentsSha256;
  }

  public String getId() {
    return request.id;
  }

  /** {@code publish} or {@code preview}. */
  public String getPurpose() {
    return request.purpose;
  }

  public String getMode() {
    return request.mode;
  }

  public String getOrganizationId() {
    return request.organizationId;
  }

  /** Who Clikgate says published it: a claim, not proof. */
  public SigningRequest.Person getPublisher() {
    return request.publisher;
  }

  public SigningRequest.@Nullable Person getApprover() {
    return request.approver;
  }

  public Map<String, @Nullable Object> getInfo() {
    return request.getInfo();
  }

  /** The canonical text of each document: exactly what would be signed. */
  public List<String> getDocuments() {
    return request.documents;
  }

  /** One hash for these documents, in this order. An approval is for this hash and nothing else. */
  public String getDocumentsSha256() {
    return documentsSha256;
  }

  /**
   * Approved, for exactly these documents. Keep what was approved by {@link #getDocumentsSha256()}, never by the
   * request ID alone.
   */
  public ApprovalAnswer approve(@Nullable String approver) {
    return ApprovalAnswer.approved(documentsSha256, approver);
  }

  /** Approved, for exactly these documents, with no approver's name. */
  public ApprovalAnswer approve() {
    return approve(null);
  }

  /** Refused, for exactly these documents. */
  public ApprovalAnswer refuse(@Nullable String approver) {
    return ApprovalAnswer.refused(documentsSha256, approver);
  }

  /** Refused, for exactly these documents, with no approver's name. */
  public ApprovalAnswer refuse() {
    return refuse(null);
  }

  Map<String, @Nullable Object> toMap(boolean withDocuments) {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("id", request.id);
    out.put("purpose", request.purpose);
    out.put("mode", request.mode);
    out.put("organization_id", request.organizationId);
    out.put("publisher", request.publisher.toMap());
    out.put("approver", request.approver == null ? null : request.approver.toMap());
    out.put("info", request.info);
    if (withDocuments) out.put("documents", new java.util.ArrayList<Object>(request.documents));
    out.put("documents_sha256", documentsSha256);
    return out;
  }
}
