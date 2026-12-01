package com.clikgate.signing;

import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The signing calls of Clikgate's API, over the outgoing connection: the signer asks for work with a long poll and
 * sends each answer back. Nothing is opened for Clikgate to call in.
 */
public interface SigningApi {
  /** {@code live} or {@code test}, from the API key. */
  String mode();

  /** {@code POST /v1/signing/requests/lease}: waits up to {@code wait_seconds} for requests. */
  LeaseAnswer lease(Map<String, @Nullable Object> body) throws Exception;

  /**
   * {@code POST /v1/signing/requests/{id}/result}. Returns {@code accepted}, or why the answer wasn't taken:
   * {@code lease_expired}, {@code already_completed}, {@code signature_rejected}, {@code key_revoked}.
   */
  String result(String requestId, String leaseId, SigningResponse response) throws Exception;

  /** {@code GET /v1/signing/requests/{id}}: the request, for the review page. */
  @Nullable Object getRequest(String requestId) throws Exception;

  /** {@code POST /v1/signing/requests/{id}/approval}: hands in a decision made on the review page. */
  void submitApproval(String requestId, String token) throws Exception;

  /** {@code POST /v1/signing/revocations}: a revocation notice. */
  void submitRevocation(Map<String, @Nullable Object> notice) throws Exception;

  /** One leased request: the lease, how long it lasts and the request as Clikgate sent it. */
  final class Leased {
    private final String leaseId;
    private final long leaseSeconds;
    private final @Nullable Object request;
    private final boolean hasRequest;

    public Leased(String leaseId, long leaseSeconds, @Nullable Object request) {
      this(leaseId, leaseSeconds, request, true);
    }

    /** {@code hasRequest} is false when the lease carried no request at all. */
    public Leased(String leaseId, long leaseSeconds, @Nullable Object request, boolean hasRequest) {
      this.leaseId = leaseId;
      this.leaseSeconds = leaseSeconds;
      this.request = request;
      this.hasRequest = hasRequest;
    }

    /** False when the lease carried no request at all. */
    public boolean hasRequest() {
      return hasRequest;
    }

    public String getLeaseId() {
      return leaseId;
    }

    public long getLeaseSeconds() {
      return leaseSeconds;
    }

    public @Nullable Object getRequest() {
      return request;
    }
  }

  /** What a lease call brought: requests for this signer and the key IDs Clikgate knows are revoked. */
  final class LeaseAnswer {
    private final List<Leased> requests;
    private final List<String> revokedKeyIds;

    public LeaseAnswer(List<Leased> requests, List<String> revokedKeyIds) {
      this.requests = Collections.unmodifiableList(requests);
      this.revokedKeyIds = Collections.unmodifiableList(revokedKeyIds);
    }

    public List<Leased> getRequests() {
      return requests;
    }

    public List<String> getRevokedKeyIds() {
      return revokedKeyIds;
    }
  }

  /** Clikgate refused or failed a call. */
  final class ApiException extends Exception {
    private static final long serialVersionUID = 1L;
    private final int status;
    private final String code;

    public ApiException(int status, String code) {
      super("Clikgate answered " + status + " " + code);
      this.status = status;
      this.code = code;
    }

    public int getStatus() {
      return status;
    }

    public String getCode() {
      return code;
    }
  }
}
