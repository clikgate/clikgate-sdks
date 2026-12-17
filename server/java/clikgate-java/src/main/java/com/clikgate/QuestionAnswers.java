package com.clikgate;

import com.clikgate.http.RequestOptions;
import com.clikgate.http.TransportResponse;
import com.clikgate.internal.ApiRequest;
import com.clikgate.internal.Core;
import com.clikgate.internal.Requester;
import com.clikgate.model.Page;
import com.clikgate.model.QuestionAnswer;
import com.clikgate.model.QuestionAnswerPage;
import com.clikgate.model.QuestionSummary;
import java.nio.charset.StandardCharsets;
import java.util.LinkedHashMap;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Answers to the question blocks of your in-app messages: choices, ratings, short text (masked) and skips, by message
 * or by your own customer ID, and the results per question. Groups of 1 to 9 people are never shown as numbers.
 */
public final class QuestionAnswers {
  private static final String PATH = "/v1/question-answers";
  private final Core core;

  QuestionAnswers(Core core) {
    this.core = core;
  }

  private static Map<String, Object> messageQuery(String messageId) {
    Map<String, Object> query = new LinkedHashMap<>();
    query.put("message_id", Requester.requireId(messageId, "message_id"));
    return query;
  }

  private @Nullable Object fetch(String messageId, @Nullable String questionId, @Nullable Integer limit, @Nullable String startingAfter, RequestOptions options) {
    Map<String, Object> query = messageQuery(messageId);
    if (questionId != null) {
      query.put("question_id", questionId);
    }
    if (limit != null) {
      query.put("limit", limit);
    }
    if (startingAfter != null) {
      query.put("starting_after", startingAfter);
    }
    return core.requester.request(new ApiRequest("GET", PATH, query).options(options)).data;
  }

  /**
   * One page of a message's answers, newest first.
   *
   * <pre>{@code
   * QuestionAnswerPage page = clikgate.questionAnswers().listPage("iam_01J…", "q_size", 200, null);
   * }</pre>
   *
   * @param questionId keep one question (its block id), or null
   * @param limit page size (1-500, default 100), or null
   * @param startingAfter a page's {@code getNextCursor()}, or null for the first page
   */
  public QuestionAnswerPage listPage(String messageId, @Nullable String questionId, @Nullable Integer limit, @Nullable String startingAfter) {
    return listPage(messageId, questionId, limit, startingAfter, RequestOptions.NONE);
  }

  /** {@link #listPage(String, String, Integer, String)} with per-call options. */
  public QuestionAnswerPage listPage(String messageId, @Nullable String questionId, @Nullable Integer limit, @Nullable String startingAfter, RequestOptions options) {
    return new QuestionAnswerPage(Links.asMap(fetch(messageId, questionId, limit, startingAfter, options)));
  }

  /**
   * Every answer to a message, newest first, fetching pages lazily as you iterate.
   *
   * <pre>{@code
   * for (QuestionAnswer a : clikgate.questionAnswers().list("iam_01J…")) System.out.println(a.getOptionIds());
   * }</pre>
   */
  public Iterable<QuestionAnswer> list(String messageId) {
    return list(messageId, null, null, RequestOptions.NONE);
  }

  /** {@link #list(String)} for one question, with a page size (1-500). */
  public Iterable<QuestionAnswer> list(String messageId, @Nullable String questionId, @Nullable Integer limit) {
    return list(messageId, questionId, limit, RequestOptions.NONE);
  }

  /** {@link #list(String, String, Integer)} with per-call options. */
  public Iterable<QuestionAnswer> list(String messageId, @Nullable String questionId, @Nullable Integer limit, RequestOptions options) {
    Requester.requireId(messageId, "message_id");
    return new Pager<>(cursor -> new Page<>(Links.asMap(fetch(messageId, questionId, limit, cursor, options)), QuestionAnswer::new));
  }

  private @Nullable Object fetchLookup(String customerId, @Nullable String messageId, @Nullable Integer limit, @Nullable String startingAfter, RequestOptions options) {
    Map<String, Object> body = new LinkedHashMap<>();
    body.put("customer_id", Requester.requireId(customerId, "customer_id"));
    if (messageId != null) {
      body.put("message_id", messageId);
    }
    if (limit != null) {
      body.put("limit", limit);
    }
    if (startingAfter != null) {
      body.put("starting_after", startingAfter);
    }
    return core.requester.request(new ApiRequest("POST", PATH + "/lookup").body(body).options(options)).data;
  }

  /**
   * One page of a customer's answers by your own customer ID (sent in the body, never in a URL), newest first. The
   * next page: the same call with {@code startingAfter = page.getNextCursor()}.
   *
   * <pre>{@code
   * QuestionAnswerPage page = clikgate.questionAnswers().lookupPage(user.getId(), "iam_01J…", 50, null);
   * }</pre>
   *
   * @param messageId keep one message ({@code iam_…}), or null
   * @param limit 1-500 per page (default 100), or null
   * @param startingAfter a page's {@code getNextCursor()}, or null for the first page
   */
  public QuestionAnswerPage lookupPage(String customerId, @Nullable String messageId, @Nullable Integer limit, @Nullable String startingAfter) {
    return lookupPage(customerId, messageId, limit, startingAfter, RequestOptions.NONE);
  }

  /** {@link #lookupPage(String, String, Integer, String)} with per-call options. */
  public QuestionAnswerPage lookupPage(String customerId, @Nullable String messageId, @Nullable Integer limit, @Nullable String startingAfter, RequestOptions options) {
    return new QuestionAnswerPage(Links.asMap(fetchLookup(customerId, messageId, limit, startingAfter, options)));
  }

  /**
   * Every answer of one customer, newest first, fetching pages lazily as you iterate (each page is a POST with the
   * previous page's cursor in the body).
   *
   * <pre>{@code
   * for (QuestionAnswer a : clikgate.questionAnswers().lookup(user.getId())) System.out.println(a.getMessageId());
   * }</pre>
   */
  public Iterable<QuestionAnswer> lookup(String customerId) {
    return lookup(customerId, null, null, RequestOptions.NONE);
  }

  /**
   * {@link #lookup(String)} for one message, with a page size.
   *
   * @param messageId keep one message ({@code iam_…}), or null
   * @param limit 1-500 per page (default 100), or null
   */
  public Iterable<QuestionAnswer> lookup(String customerId, @Nullable String messageId, @Nullable Integer limit) {
    return lookup(customerId, messageId, limit, RequestOptions.NONE);
  }

  /** {@link #lookup(String, String, Integer)} with per-call options. */
  public Iterable<QuestionAnswer> lookup(String customerId, @Nullable String messageId, @Nullable Integer limit, RequestOptions options) {
    Requester.requireId(customerId, "customer_id");
    return new Pager<>(cursor -> new Page<>(Links.asMap(fetchLookup(customerId, messageId, limit, cursor, options)), QuestionAnswer::new));
  }

  /**
   * The results of a message's questions: responses, count and share per option, average rating, and the anonymous
   * totals. Groups of 1 to 9 are null ("Fewer than 10").
   *
   * <pre>{@code
   * QuestionSummary summary = clikgate.questionAnswers().summary("iam_01J…");
   * }</pre>
   */
  public QuestionSummary summary(String messageId) {
    return summary(messageId, RequestOptions.NONE);
  }

  /** {@link #summary(String)} with per-call options. */
  public QuestionSummary summary(String messageId, RequestOptions options) {
    return new QuestionSummary(Links.asMap(core.requester.request(new ApiRequest("GET", PATH + "/summary", messageQuery(messageId)).options(options)).data));
  }

  /**
   * A message's answers as a CSV file; returns the file's text. The {@code text} column is filled only for Owners and
   * Admins. Recorded in your organisation's audit log.
   *
   * <pre>{@code
   * String csv = clikgate.questionAnswers().export("iam_01J…");
   * }</pre>
   */
  public String export(String messageId) {
    return export(messageId, RequestOptions.NONE);
  }

  /** {@link #export(String)} with per-call options. */
  public String export(String messageId, RequestOptions options) {
    TransportResponse res = core.requester.send(new ApiRequest("GET", PATH + "/export", messageQuery(messageId)).options(options));
    return new String(res.getBody(), StandardCharsets.UTF_8);
  }
}
