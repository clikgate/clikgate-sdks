package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.ErrorMapper;
import com.clikgate.internal.Requester;
import com.clikgate.model.Customer;
import com.clikgate.model.CustomerDeletion;
import com.clikgate.model.CustomerPage;
import com.clikgate.model.CustomerTimeline;
import com.clikgate.model.Page;
import com.clikgate.model.TagList;
import com.clikgate.http.TransportResponse;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * The Customer Trail: each customer's first arrival, everything they did since and what they have paid so far, by
 * your own customer ID. Customer IDs are always sent in the request body, never in a URL, and the SDK never logs them
 * or puts them in its own error messages. Growth plan and above.
 */
public final class Customers {
  private final Core core;

  Customers(Core core) {
    this.core = core;
  }

  private static Map<String, @Nullable Object> body(String customerId) {
    Map<String, @Nullable Object> body = new LinkedHashMap<>();
    body.put("customer_id", Requester.requireId(customerId, "customer_id"));
    return body;
  }

  private Object post(String path, Map<String, ?> body, RequestOptions options) {
    return core.requester.request(new ApiRequest("POST", path).body(body).options(options)).data;
  }

  /**
   * A customer by your own customer ID (the one identify sent): first arrival, status, payments so far, segments and
   * attributes. Throws {@code NotFoundException} ({@code customer_not_found}) for an ID nobody identified.
   *
   * <pre>{@code
   * Customer customer = clikgate.customers().get(user.getId());
   * System.out.println(customer.getStatus().getName() + " " + customer.getPaidSoFar().getAmountMinor());
   * }</pre>
   */
  public Customer get(String customerId) {
    return get(customerId, RequestOptions.NONE);
  }

  /** {@link #get(String)} with per-call options. */
  public Customer get(String customerId, RequestOptions options) {
    return new Customer(Links.asMap(post("/v1/customers/lookup", body(customerId), options)));
  }

  /**
   * One page of customers, filtered and sorted. The next page: the same params with {@code cursor(page.getNextCursor())}.
   *
   * <pre>{@code
   * CustomerPage page = clikgate.customers().listPage(ListCustomersParams.builder().sort("-paid_minor").limit(50).build());
   * }</pre>
   */
  public CustomerPage listPage(ListCustomersParams params) {
    return listPage(params, RequestOptions.NONE);
  }

  /** {@link #listPage(ListCustomersParams)} with per-call options. */
  public CustomerPage listPage(ListCustomersParams params, RequestOptions options) {
    return new CustomerPage(Links.asMap(post("/v1/customers/search", params.wire(null), options)));
  }

  /**
   * Every customer matching the filters, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (Customer c : clikgate.customers().list(ListCustomersParams.builder().filters(CustomerFilters.builder().status("repeat").build()).build())) {
   *   System.out.println(c.getCustomerId());
   * }
   * }</pre>
   */
  public Iterable<Customer> list(ListCustomersParams params) {
    return list(params, RequestOptions.NONE);
  }

  /** {@link #list(ListCustomersParams)} with per-call options. */
  public Iterable<Customer> list(ListCustomersParams params, RequestOptions options) {
    return new Pager<>(cursor -> new Page<>(Links.asMap(post("/v1/customers/search", params.wire(cursor), options)), Customer::new));
  }

  /**
   * The first page of a customer's timeline, newest first.
   *
   * <pre>{@code
   * CustomerTimeline timeline = clikgate.customers().timeline(user.getId());
   * }</pre>
   */
  public CustomerTimeline timeline(String customerId) {
    return timeline(customerId, CustomerTimelineParams.builder().build(), RequestOptions.NONE);
  }

  /**
   * One page of a customer's timeline, newest first. The next page: {@code before(page.getNextCursor())}.
   *
   * <pre>{@code
   * CustomerTimeline older = clikgate.customers().timeline(user.getId(), CustomerTimelineParams.builder().before(timeline.getNextCursor()).build());
   * }</pre>
   */
  public CustomerTimeline timeline(String customerId, CustomerTimelineParams params) {
    return timeline(customerId, params, RequestOptions.NONE);
  }

  /** {@link #timeline(String, CustomerTimelineParams)} with per-call options. */
  public CustomerTimeline timeline(String customerId, CustomerTimelineParams params, RequestOptions options) {
    Map<String, @Nullable Object> body = body(customerId);
    body.putAll(params.wire());
    return new CustomerTimeline(Links.asMap(post("/v1/customers/timeline", body, options)));
  }

  /**
   * Set up to 50 custom attributes on a customer; a null value removes one. Names are short code names
   * ({@code ^[a-z][a-z0-9_]{0,39}$}); values are text up to 100 characters, numbers or true/false.
   *
   * <p>The API refuses ({@code InvalidRequestException}, {@code attribute_not_allowed}) values that look like an email
   * address, a phone number, a BVN or NIN, a card or bank account number, and names that name a person or contact
   * details ({@code name}, {@code email}, {@code phone}, {@code address}, …). Never store names or contact details.
   *
   * <pre>{@code
   * Map<String, Object> attributes = new HashMap<>();
   * attributes.put("plan", "gold");
   * attributes.put("trial_source", null);   // removes it
   * clikgate.customers().setAttributes(user.getId(), attributes);
   * }</pre>
   */
  public Customer setAttributes(String customerId, @Nullable Map<String, ?> attributes) {
    return setAttributes(customerId, attributes, RequestOptions.NONE);
  }

  /** {@link #setAttributes(String, Map)} with per-call options. */
  public Customer setAttributes(String customerId, @Nullable Map<String, ?> attributes, RequestOptions options) {
    Map<String, @Nullable Object> body = body(customerId);
    if (attributes == null) {
      throw ErrorMapper.local("invalid_argument", "attributes must be a map of attribute names to values.", "attributes");
    }
    body.put("attributes", new LinkedHashMap<String, Object>(attributes));
    return new Customer(Links.asMap(post("/v1/customers/attributes", body, options)));
  }

  /**
   * Add and remove a customer's tags in one call (up to 20 each per call, up to 50 per customer, 40 characters each).
   * The API refuses ({@code InvalidRequestException}, {@code tag_not_allowed}) tags that look like an email address, a
   * phone number or another contact detail. Never store names or contact details as tags.
   *
   * <pre>{@code
   * Customer customer = clikgate.customers().setTags(user.getId(), Arrays.asList("vip"), Arrays.asList("trial"));
   * List<String> tags = customer.getTags();
   * }</pre>
   *
   * @param add tags to add, or null
   * @param remove tags to remove, or null
   */
  public Customer setTags(String customerId, @Nullable List<String> add, @Nullable List<String> remove) {
    return setTags(customerId, add, remove, RequestOptions.NONE);
  }

  /** {@link #setTags(String, List, List)} with per-call options. */
  public Customer setTags(String customerId, @Nullable List<String> add, @Nullable List<String> remove, RequestOptions options) {
    Map<String, @Nullable Object> body = body(customerId);
    if (add != null) {
      body.put("add", new ArrayList<>(add));
    }
    if (remove != null) {
      body.put("remove", new ArrayList<>(remove));
    }
    return new Customer(Links.asMap(post("/v1/customers/tags", body, options)));
  }

  /**
   * The tags your customers have, most used first (up to 200), with how many customers have each (null when fewer
   * than 10). No customer IDs. Find the customers with a tag with {@code CustomerFilters.builder().tag(…)}.
   *
   * <pre>{@code
   * for (TagCount t : clikgate.customers().listTags().getData()) System.out.println(t.getTag() + " " + t.getCustomersText());
   * }</pre>
   */
  public TagList listTags() {
    return listTags(RequestOptions.NONE);
  }

  /** {@link #listTags()} with per-call options. */
  public TagList listTags(RequestOptions options) {
    return new TagList(Links.asMap(core.requester.request(new ApiRequest("GET", "/v1/customers/tags").options(options)).data));
  }

  /**
   * The Customer Trail as a CSV file: a saved view's filters with {@code filters} on top, the customer ID search if
   * any, and the columns in order. Returns the file's text. Recorded in your organisation's audit log (never the
   * customer ID).
   *
   * <pre>{@code
   * String csv = clikgate.customers().export(ExportCustomersParams.builder().columns(ExportColumn.CUSTOMER_ID, ExportColumn.STATUS).build());
   * Files.write(Paths.get("customers.csv"), csv.getBytes(StandardCharsets.UTF_8));
   * }</pre>
   */
  public String export(ExportCustomersParams params) {
    return export(params, RequestOptions.NONE);
  }

  /** {@link #export(ExportCustomersParams)} with per-call options. */
  public String export(ExportCustomersParams params, RequestOptions options) {
    TransportResponse res = core.requester.send(new ApiRequest("POST", "/v1/customers/export").body(params.wire()).options(options));
    return new String(res.getBody(), StandardCharsets.UTF_8);
  }

  /**
   * Delete a customer from the Customer Trail: their trail, attributes and segment memberships go at once, and a
   * confirmation record (without the ID) is kept. To erase their clicks, installs and goal events too, use
   * {@code privacy().createRequest}.
   *
   * <pre>{@code
   * CustomerDeletion deletion = clikgate.customers().delete(user.getId());
   * }</pre>
   */
  public CustomerDeletion delete(String customerId) {
    return delete(customerId, RequestOptions.NONE);
  }

  /** {@link #delete(String)} with per-call options. */
  public CustomerDeletion delete(String customerId, RequestOptions options) {
    return new CustomerDeletion(Links.asMap(post("/v1/customer-deletions", body(customerId), options)));
  }

  /**
   * A deletion's confirmation record.
   *
   * <pre>{@code
   * CustomerDeletion deletion = clikgate.customers().getDeletion("ctd_01J…");
   * }</pre>
   */
  public CustomerDeletion getDeletion(String deletionId) {
    return getDeletion(deletionId, RequestOptions.NONE);
  }

  /** {@link #getDeletion(String)} with per-call options. */
  public CustomerDeletion getDeletion(String deletionId, RequestOptions options) {
    String path = "/v1/customer-deletions/" + Requester.encodePathSegment(Requester.requireId(deletionId, "deletion_id"));
    return new CustomerDeletion(Links.asMap(core.requester.request(new ApiRequest("GET", path).options(options)).data));
  }
}
