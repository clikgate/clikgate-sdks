package com.clikgate;

import com.clikgate.internal.Dates;
import java.time.Instant;
import java.time.OffsetDateTime;
import org.jspecify.annotations.Nullable;

/**
 * One cart event of {@link Carts#reportEvents(ReportCartEventsParams)}.
 *
 * <pre>{@code
 * CartEvent event = CartEvent.builder().eventId(eventId).type("add_to_cart").productId("sku_123").quantity(2).unitAmountMinor(450000).currency("NGN").build();
 * }</pre>
 */
public final class CartEvent {
  /** {@code add_to_cart} */
  public static final String ADD_TO_CART = "add_to_cart";

  /** {@code remove_from_cart} */
  public static final String REMOVE_FROM_CART = "remove_from_cart";

  /** {@code cart_viewed} */
  public static final String CART_VIEWED = "cart_viewed";

  /** {@code checkout_started} */
  public static final String CHECKOUT_STARTED = "checkout_started";

  final @Nullable String eventId;
  final @Nullable String type;
  final @Nullable String productId;
  final @Nullable Integer quantity;
  final @Nullable Long unitAmountMinor;
  final @Nullable String currency;
  final @Nullable String occurredAt;

  private CartEvent(Builder b) {
    this.eventId = b.eventId;
    this.type = b.type;
    this.productId = b.productId;
    this.quantity = b.quantity;
    this.unitAmountMinor = b.unitAmountMinor;
    this.currency = b.currency;
    this.occurredAt = b.occurredAt;
  }

  public static Builder builder() {
    return new Builder();
  }

  @Override
  public String toString() {
    return "CartEvent{eventId=" + eventId + ", type=" + type + ", productId=" + productId + ", quantity=" + quantity + "}";
  }

  /** Builder for {@link CartEvent}. */
  public static final class Builder {
    private @Nullable String eventId;
    private @Nullable String type;
    private @Nullable String productId;
    private @Nullable Integer quantity;
    private @Nullable Long unitAmountMinor;
    private @Nullable String currency;
    private @Nullable String occurredAt;

    Builder() {}

    /** Your own ID for the event (8 to 64 letters, digits, {@code -} or {@code _}): an event sent again is applied once. */
    public Builder eventId(@Nullable String eventId) {
      this.eventId = eventId;
      return this;
    }

    /** {@code add_to_cart}, {@code remove_from_cart}, {@code cart_viewed} or {@code checkout_started} (a string: values added later work). */
    public Builder type(@Nullable String type) {
      this.type = type;
      return this;
    }

    /** Your product ID. Needed for {@code add_to_cart} and {@code remove_from_cart}. */
    public Builder productId(@Nullable String productId) {
      this.productId = productId;
      return this;
    }

    /** {@code add_to_cart}: 1 when not sent. {@code remove_from_cart}: all of the product when not sent. */
    public Builder quantity(@Nullable Integer quantity) {
      this.quantity = quantity;
      return this;
    }

    /** The price of one unit in minor units (kobo, cents), with {@link #currency(String)}. */
    public Builder unitAmountMinor(@Nullable Long unitAmountMinor) {
      this.unitAmountMinor = unitAmountMinor;
      return this;
    }

    /** {@link #unitAmountMinor(Long)} from an {@code int} or {@code long}. */
    public Builder unitAmountMinor(long unitAmountMinor) {
      this.unitAmountMinor = unitAmountMinor;
      return this;
    }

    /** ISO 4217, e.g. {@code NGN}. */
    public Builder currency(@Nullable String currency) {
      this.currency = currency;
      return this;
    }

    /** When it happened (sent in UTC). Default: now. Events older than 7 days are dropped. */
    public Builder occurredAt(@Nullable Instant occurredAt) {
      this.occurredAt = occurredAt == null ? null : Dates.format(occurredAt);
      return this;
    }

    /** {@link #occurredAt(Instant)} with an offset. */
    public Builder occurredAt(@Nullable OffsetDateTime occurredAt) {
      this.occurredAt = occurredAt == null ? null : Dates.format(occurredAt);
      return this;
    }

    /** {@link #occurredAt(Instant)} as an RFC 3339 string, sent as given. */
    public Builder occurredAt(@Nullable String occurredAt) {
      this.occurredAt = occurredAt;
      return this;
    }

    public CartEvent build() {
      return new CartEvent(this);
    }
  }
}
