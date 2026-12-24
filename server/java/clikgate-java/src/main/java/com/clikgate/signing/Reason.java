package com.clikgate.signing;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Why a request isn't signed: a fixed code and one plain sentence for the person who pressed Publish. The sentences
 * are part of the contract: every port writes the same words, and the vectors check them.
 */
public final class Reason {
  /** The longest value a reason carries; longer ones are cut. */
  public static final int MAX_VALUE = 120;
  /** The most reasons one answer carries. */
  public static final int MAX_REASONS = 20;

  private final String code;
  private final String message;
  private final @Nullable Integer document;
  private final @Nullable String path;
  private final @Nullable String language;
  private final @Nullable String value;
  private final @Nullable String kind;

  private Reason(String code, String message, Where where, @Nullable String value, @Nullable String kind) {
    this.code = code;
    this.message = message;
    this.document = where.document;
    this.path = where.path;
    this.language = where.language;
    this.value = value == null ? null : cut(value);
    this.kind = kind;
  }

  /** The same reason for a text as a phone shows it when a placeholder has no value: with its fallback text in its place. */
  Reason asShown() {
    return new Reason(this, message + " (with a fallback text filled in)");
  }

  /** A copy with another message; the value is kept as it was already cut. */
  private Reason(Reason from, String message) {
    this.code = from.code;
    this.message = message;
    this.document = from.document;
    this.path = from.path;
    this.language = from.language;
    this.value = from.value;
    this.kind = from.kind;
  }

  public String getCode() {
    return code;
  }

  public String getMessage() {
    return message;
  }

  /** Which of the request's documents (0 is the first). */
  public @Nullable Integer getDocument() {
    return document;
  }

  /** A JSON pointer into that document. */
  public @Nullable String getPath() {
    return path;
  }

  /** The language of the text, when the reason is about a text. */
  public @Nullable String getLanguage() {
    return language;
  }

  /** The part that was refused: a domain, a path, a word, a name. */
  public @Nullable String getValue() {
    return value;
  }

  /** For {@code contact_details}: what was found. */
  public @Nullable String getKind() {
    return kind;
  }

  /** {@code {"code", "message", "document"?, "path"?, "language"?, "value"?, "kind"?}}. */
  public Map<String, @Nullable Object> toMap() {
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("code", code);
    out.put("message", message);
    if (document != null) out.put("document", (long) document);
    if (path != null) out.put("path", path);
    if (language != null) out.put("language", language);
    if (value != null) out.put("value", value);
    if (kind != null) out.put("kind", kind);
    return out;
  }

  @Override
  public String toString() {
    return code + ": " + message;
  }

  static String cut(String value) {
    List<String> chars = Js.chars(value);
    if (chars.size() <= MAX_VALUE) return value;
    StringBuilder out = new StringBuilder();
    for (int i = 0; i < MAX_VALUE; i++) out.append(chars.get(i));
    return out.append('…').toString();
  }

  /** Where a reason points: the document, the path and the language. */
  static final class Where {
    static final Where NONE = new Where(null, null, null);
    final @Nullable Integer document;
    final @Nullable String path;
    final @Nullable String language;

    Where(@Nullable Integer document, @Nullable String path, @Nullable String language) {
      this.document = document;
      this.path = path;
      this.language = language;
    }

    static Where of(int document, @Nullable String path) {
      return new Where(document, path, null);
    }

    static Where of(int document) {
      return new Where(document, null, null);
    }
  }

  private static Reason make(String code, String message, Where where) {
    return new Reason(code, message, where, null, null);
  }

  private static Reason make(String code, String message, Where where, @Nullable String value) {
    return new Reason(code, message, where, value, null);
  }

  /** "English", "Yoruba", or the code itself for a language without a listed name. */
  static String languageName(String code) {
    Map<String, String> names = TextData.get().languageNames;
    String lower = Js.asciiLower(code);
    String found = names.get(lower);
    if (found == null) found = names.get(lower.split("-", -1)[0]);
    return found == null ? code : found;
  }

  private static String textOf(@Nullable String language) {
    return language == null ? "The text" : "The " + languageName(language) + " text";
  }

  private static String contactWords(String kind) {
    switch (kind) {
      case "phone_or_account_number":
        return "a phone or account number";
      case "ussd_code":
        return "a dial code";
      case "email_address":
        return "an email address";
      case "web_address":
        return "a web address";
      default:
        return "a social media name";
    }
  }

  // Every refusal sentence, in one place

  static Reason invalidRequest() {
    return make("invalid_request", "Clikgate sent a signing request the signing service can't read", Where.NONE);
  }

  static Reason unsupportedProtocol() {
    return make("unsupported_protocol", "This request needs a newer version of the signing service", Where.NONE);
  }

  static Reason requestExpired() {
    return make("request_expired", "This signing request is too old. Publish again", Where.NONE);
  }

  static Reason organizationMismatch(Where where) {
    return make("organization_mismatch", "This request is for another organisation", where);
  }

  static Reason publisherNotAllowed() {
    return make("publisher_not_allowed", "Your signing rules don't let this account publish in-app messages", Where.NONE);
  }

  static Reason withdrawalNotProven() {
    return make("withdrawal_not_proven", "Clikgate asked to take a message away without showing that your signing service signed it", Where.NONE);
  }

  static Reason anyDomainNotAllowed(Where where) {
    return make("domain_not_allowed", "Your signing rules list the web domains a message may open. These settings would allow every domain", where);
  }

  static Reason rateLimited() {
    return make("rate_limited", "Your signing service is receiving too many requests. Try again later", Where.NONE);
  }

  static Reason noKeyForMode(String mode) {
    return make("no_key_for_mode", "Your signing service has no " + mode + " key", Where.NONE, mode);
  }

  static Reason modeNotServed(String mode) {
    return make("mode_not_served", "This signing server doesn't take " + mode + " requests: it is connected to Clikgate with a key for the other mode", Where.NONE, mode);
  }

  static Reason signingKeyRevoked() {
    return make("signing_key_revoked", "Your signing key was replaced. Ask your engineers to finish the key change on the signing server", Where.NONE);
  }

  static Reason notCanonical(Where where) {
    return make("not_canonical", "Clikgate sent a message the signing service can't read exactly", where);
  }

  static Reason unsupportedDocument(Where where) {
    return make("unsupported_document", "This message needs a newer version of the signing service", where);
  }

  static Reason invalidDocument(Where where) {
    return make("invalid_document", "Clikgate sent a message with a part the signing service can't accept", where);
  }

  static Reason modeMismatch(Where where) {
    return make("mode_mismatch", "A Test message and a Live message can't be signed as each other", where);
  }

  static Reason alreadyEnded(Where where) {
    return make("already_ended", "This message's end date has already passed", where);
  }

  static Reason windowTooLong(Where where, long days) {
    String text = Long.toString(days);
    return make("window_too_long", "Your signing service signs a message for at most " + text + " days at a time. Clikgate asks again before they are over", where, text);
  }

  /** {@code limit} is the limit's key in the signed settings: {@code per_day}, {@code per_week} or {@code overlays_per_session}. */
  static Reason limitTooHigh(Where where, String limit, long most) {
    String words = "per_day".equals(limit) ? "a day" : "per_week".equals(limit) ? "a week" : "overlays_per_session".equals(limit) ? "a session" : limit;
    String text = Long.toString(most);
    return make("limit_too_high", "Your signing rules allow at most " + text + " " + words, where, text);
  }

  static Reason quietDefaultsRequired(Where where) {
    return make("quiet_defaults_required", "Your signing rules keep the built-in quiet screens on", where);
  }

  static Reason unsupportedSchemaVersion(Where where) {
    return make("unsupported_schema_version", "This message uses a newer layout than the signing service knows. Update the Clikgate SDK on your signing server", where);
  }

  static Reason assetNotListed(Where where, String id) {
    return make("asset_not_listed", "An image in this message has no checksum to sign: " + cut(id), where, id);
  }

  static Reason invalidAsset(Where where, String id) {
    return make("invalid_asset", "An image's details can't be signed: " + cut(id), where, id);
  }

  static Reason linkNotListed(Where where, String id) {
    return make("link_not_listed", "A Clikgate link in this message has no destination to sign: " + cut(id), where, id);
  }

  static Reason invalidLink(Where where, String id) {
    return make("invalid_link", "A Clikgate link's destination can't be signed: " + cut(id), where, id);
  }

  static Reason startTooFar(Where where, long days) {
    String text = Long.toString(days);
    return make("start_too_far", "Your signing service signs a message at most " + text + " days before it starts. Clikgate asks again nearer the time", where, text);
  }

  static Reason domainNotAllowed(Where where, String host) {
    return make("domain_not_allowed", "Link not on your allowed domains: " + cut(host), where, host);
  }

  static Reason clikgateLinkRequired(Where where, String host) {
    return make("clikgate_link_required", "Use a Clikgate link button for " + cut(host) + ", so that where it leads is signed with the message", where, host);
  }

  static Reason appLinkOnLinkDomain(Where where, String host, String page) {
    return make("clikgate_link_required", cut(host) + " is a domain your Clikgate links are on. Use a Clikgate link button, or the page's own path in your app: " + cut(page), where, host);
  }

  static Reason invalidWebAddress(Where where, String address, String problem) {
    String message = problem.equals("not_https") ? "Only https web addresses can be used: " + cut(address) : "This web address can't be used: " + cut(address);
    return make("invalid_address", message, where, address);
  }

  static Reason invalidAppAddress(Where where, String address) {
    return make("invalid_address", "This app page can't be used: " + cut(address), where, address);
  }

  static Reason webParameterNotAllowed(Where where, String host, String name) {
    return make("parameter_not_allowed", "The web address on " + cut(host) + " can't carry \"" + cut(name) + "\"", where, name);
  }

  static Reason pathParameterNotAllowed(Where where, String path, String name) {
    return make("parameter_not_allowed", "The app page " + cut(path) + " can't carry \"" + cut(name) + "\"", where, name);
  }

  static Reason customValueNotAllowed(Where where, String key, String name) {
    return make("parameter_not_allowed", "The custom action " + cut(key) + " can't carry \"" + cut(name) + "\"", where, name);
  }

  static Reason pathNotAllowed(Where where, String path) {
    return make("path_not_allowed", "App page not on your allowed paths: " + cut(path), where, path);
  }

  static Reason pathNumberNotAllowed(Where where, String path) {
    return make("path_not_allowed", "This app page carries a long number, which your signing rules don't allow: " + cut(path), where, path);
  }

  static Reason schemeNotAllowed(Where where, String scheme) {
    return make("scheme_not_allowed", "Only your own app's links can be used: " + cut(scheme) + "://", where, scheme);
  }

  static Reason customActionNotAllowed(Where where, String key) {
    return make("custom_action_not_allowed", "Custom action not on your allowed list: " + cut(key), where, key);
  }

  static Reason unknownAction(Where where, String type) {
    return make("unknown_action", "This button has an action the signing service doesn't know: " + cut(type), where, type);
  }

  static Reason invalidAction(Where where) {
    return make("invalid_action", "This button's action isn't set up correctly", where);
  }

  static Reason addressOutsideAction(Where where, String value) {
    return make("address_outside_action", "An address was found outside a button's action: " + cut(value), where, value);
  }

  static Reason textDirection(Where where) {
    return make("text_direction", textOf(where.language) + " has hidden marks that change the order it is read in", where);
  }

  static Reason secretRequest(Where where, String words) {
    return make("secret_request", textOf(where.language) + " asks for a PIN, password or other secret: \"" + cut(words) + "\"", where, words);
  }

  static Reason blockedWord(Where where, String word) {
    return make("blocked_word", textOf(where.language) + " has a blocked word: \"" + cut(word) + "\"", where, word);
  }

  static Reason contactDetails(Where where, String kind, String value) {
    return new Reason("contact_details", textOf(where.language) + " has " + contactWords(kind) + ": " + cut(value), where, value, kind);
  }

  static Reason placeholderNotAllowed(Where where, String name) {
    return make("placeholder_not_allowed", textOf(where.language) + " uses {" + cut(name) + "}, which your signing rules don't allow", where, name);
  }

  static Reason placeholderJoined(Where where, String name) {
    return make("placeholder_not_allowed", textOf(where.language) + " has {" + cut(name) + "} written against the text next to it. Leave a space on both sides of it", where, name);
  }

  static Reason translationKeyNotAllowed(Where where, String key) {
    return make("translation_key_not_allowed", "This message shows one of your app's own texts, which your signing rules don't list: " + cut(key), where, key);
  }

  static Reason languageNotAllowed(Where where, String code) {
    return make("language_not_allowed", "Your signing rules don't cover this language: " + cut(code), where, code);
  }

  static Reason refusedByApprover() {
    return make("refused_by_approver", "Refused by your organisation's approver", Where.NONE);
  }

  static Reason approvalTimedOut() {
    return make("approval_timed_out", "Nobody in your organisation approved this message in time", Where.NONE);
  }
}
