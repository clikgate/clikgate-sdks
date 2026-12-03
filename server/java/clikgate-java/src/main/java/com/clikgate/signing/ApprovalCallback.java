package com.clikgate.signing;

/**
 * Your own answer for a request in approval mode: look it up in, or add it to, your own approval tool. Called each
 * time the request is offered, so answer {@link ApprovalAnswer#pending()} until a person has decided. Anything it
 * throws counts as pending.
 */
@FunctionalInterface
public interface ApprovalCallback {
  ApprovalAnswer decide(ApprovalView request) throws Exception;
}
