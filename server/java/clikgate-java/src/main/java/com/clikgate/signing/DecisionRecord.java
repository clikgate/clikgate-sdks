package com.clikgate.signing;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/** What the signer decided about one request, for the organisation's own audit log. Never holds message text. */
public final class DecisionRecord {
  private final String requestId;
  private final String status;
  private final String purpose;
  private final String mode;
  private final String organizationId;
  private final String publisher;
  private final List<String> reasonCodes;
  private final List<String> keyIds;
  private final int documents;

  DecisionRecord(String requestId, String status, String purpose, String mode, String organizationId, String publisher, List<String> reasonCodes, List<String> keyIds, int documents) {
    this.requestId = requestId;
    this.status = status;
    this.purpose = purpose;
    this.mode = mode;
    this.organizationId = organizationId;
    this.publisher = publisher;
    this.reasonCodes = Collections.unmodifiableList(reasonCodes);
    this.keyIds = Collections.unmodifiableList(keyIds);
    this.documents = documents;
  }

  public String getRequestId() {
    return requestId;
  }

  /** {@code signed}, {@code refused} or {@code held}. */
  public String getStatus() {
    return status;
  }

  public String getPurpose() {
    return purpose;
  }

  public String getMode() {
    return mode;
  }

  public String getOrganizationId() {
    return organizationId;
  }

  /** The publisher's email, or {@code api_key:<prefix>}: what Clikgate claims. */
  public String getPublisher() {
    return publisher;
  }

  public List<String> getReasonCodes() {
    return reasonCodes;
  }

  public List<String> getKeyIds() {
    return keyIds;
  }

  public int getDocuments() {
    return documents;
  }

  public Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("request_id", requestId);
    out.put("status", status);
    out.put("purpose", purpose);
    out.put("mode", mode);
    out.put("organization_id", organizationId);
    out.put("publisher", publisher);
    out.put("reason_codes", new java.util.ArrayList<Object>(reasonCodes));
    out.put("key_ids", new java.util.ArrayList<Object>(keyIds));
    out.put("documents", (long) documents);
    return out;
  }
}
