package com.clikgate.signing;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.jspecify.annotations.Nullable;

/**
 * The two checks the signing route makes before it reads a request: the request key's signature (the scheme of
 * Clikgate's webhooks) and, optionally, where the request came from.
 */
public final class RouteChecks {
  private static final Pattern TIMESTAMP = Pattern.compile("[0-9]{1,12}");
  private static final Pattern V4 = Pattern.compile("([0-9]{1,3})\\.([0-9]{1,3})\\.([0-9]{1,3})\\.([0-9]{1,3})");
  private static final Pattern V6_CHARACTERS = Pattern.compile("[0-9A-Fa-f:.]{2,45}");
  private static final Pattern GROUP = Pattern.compile("[0-9A-Fa-f]{1,4}");
  private static final Pattern BITS = Pattern.compile("[0-9]{1,3}");

  private RouteChecks() {}

  /** The {@code Clikgate-Signature} value for a body: {@code t=<unix seconds>,v1=<hex HMAC-SHA256(key, "<t>." + body)>}. */
  public static String requestSignature(byte[] body, String requestKey, long timestamp) {
    byte[] mac = Bytes.hmacSha256(Bytes.utf8(requestKey), Bytes.concat(Bytes.utf8(timestamp + "."), body));
    return "t=" + timestamp + ",v1=" + Bytes.hexEncode(mac);
  }

  /** How old or how far ahead the timestamp of a request to the signing route may be, in seconds. */
  public static final long TOLERANCE_SECONDS = 300;

  /**
   * Checks the {@code Clikgate-Signature} header of a request to the signing route. The key is the UTF-8 bytes of the
   * whole request key. Returns null when the signature is good, else {@code missing_signature},
   * {@code malformed_signature}, {@code timestamp_outside_tolerance} or {@code no_matching_signature}.
   */
  public static @Nullable String checkRequestSignature(byte[] body, @Nullable String header, String requestKey, long nowSeconds) {
    // Spaces and tabs only: what may stand around a part of a header never depends on the runtime
    if (header == null || Js.trimSpaces(header).isEmpty()) return "missing_signature";
    String timestamp = null;
    List<String> candidates = new ArrayList<>();
    for (String part : header.split(",", -1)) {
      String trimmed = Js.trimSpaces(part);
      int equals = trimmed.indexOf('=');
      if (equals < 0) continue;
      String name = trimmed.substring(0, equals);
      String value = trimmed.substring(equals + 1);
      if (name.equals("t")) timestamp = value;
      else if (name.equals("v1")) candidates.add(value);
    }
    if (timestamp == null || !TIMESTAMP.matcher(timestamp).matches() || candidates.isEmpty()) return "malformed_signature";
    // Five minutes either way, always: the time check can't be turned off
    if (Math.abs(nowSeconds - Long.parseLong(timestamp)) > TOLERANCE_SECONDS) return "timestamp_outside_tolerance";
    byte[] expected = Bytes.utf8(Bytes.hexEncode(Bytes.hmacSha256(Bytes.utf8(requestKey), Bytes.concat(Bytes.utf8(timestamp + "."), body))));
    boolean match = false;
    for (String candidate : candidates) {
      if (Bytes.constantTimeEqual(expected, Bytes.utf8(candidate))) match = true;
    }
    return match ? null : "no_matching_signature";
  }

  /** An IP address as bytes: 4 for IPv4, 16 for IPv6. An IPv6 address that wraps an IPv4 one comes back as IPv4. */
  public static byte @Nullable [] readIpAddress(String text) {
    Matcher v4 = V4.matcher(text);
    if (v4.matches()) {
      byte[] out = new byte[4];
      for (int i = 0; i < 4; i++) {
        String part = v4.group(i + 1);
        int value = Integer.parseInt(part);
        if (value > 255 || (part.length() > 1 && part.startsWith("0"))) return null;
        out[i] = (byte) value;
      }
      return out;
    }
    String address = text;
    if (address.startsWith("[") && address.endsWith("]") && address.length() >= 2) address = address.substring(1, address.length() - 1);
    int zone = address.indexOf('%');
    if (zone >= 0) address = address.substring(0, zone);
    if (!V6_CHARACTERS.matcher(address).matches()) return null;
    List<Integer> tail = new ArrayList<>();
    int lastColon = address.lastIndexOf(':');
    if (address.contains(".")) {
      if (lastColon < 0) return null;
      byte[] embedded = readIpAddress(address.substring(lastColon + 1));
      if (embedded == null || embedded.length != 4) return null;
      tail.add(((embedded[0] & 0xff) << 8) | (embedded[1] & 0xff));
      tail.add(((embedded[2] & 0xff) << 8) | (embedded[3] & 0xff));
      address = address.substring(0, lastColon + 1);
      if (!address.endsWith("::")) address = address.substring(0, address.length() - 1);
    }
    String[] halves = address.split("::", -1);
    if (halves.length > 2) return null;
    List<Integer> head = groups(halves[0]);
    List<Integer> rest = halves.length == 2 ? groups(halves[1]) : new ArrayList<Integer>();
    if (head == null || rest == null) return null;
    int total = head.size() + rest.size() + tail.size();
    if (halves.length == 2 ? total > 7 : total != 8) return null;
    List<Integer> all = new ArrayList<>(head);
    for (int i = 0; i < 8 - total; i++) all.add(0);
    all.addAll(rest);
    all.addAll(tail);
    byte[] bytes = new byte[16];
    for (int i = 0; i < 8; i++) {
      bytes[i * 2] = (byte) (all.get(i) >> 8);
      bytes[i * 2 + 1] = (byte) (all.get(i) & 255);
    }
    boolean mapped = (bytes[10] & 0xff) == 255 && (bytes[11] & 0xff) == 255;
    for (int i = 0; i < 10; i++) mapped &= bytes[i] == 0;
    if (mapped) return Bytes.slice(bytes, 12, 16);
    return bytes;
  }

  private static @Nullable List<Integer> groups(String part) {
    List<Integer> out = new ArrayList<>();
    if (part.isEmpty()) return out;
    for (String group : part.split(":", -1)) {
      if (!GROUP.matcher(group).matches()) return null;
      out.add(Integer.parseInt(group, 16));
    }
    return out;
  }

  /** An address range: {@code 203.0.113.0/24}, {@code 2001:db8::/32}, or a single address. */
  public static final class AddressRange {
    final byte[] address;
    final int bits;

    AddressRange(byte[] address, int bits) {
      this.address = address;
      this.bits = bits;
    }
  }

  /** Reads an address range, or null when it isn't one. */
  public static @Nullable AddressRange readAddressRange(String text) {
    int slash = text.indexOf('/');
    byte[] address = readIpAddress(slash < 0 ? text : text.substring(0, slash));
    if (address == null) return null;
    int size = address.length * 8;
    int bits = slash < 0 ? size : BITS.matcher(text.substring(slash + 1)).matches() ? Integer.parseInt(text.substring(slash + 1)) : -1;
    if (bits < 0 || bits > size) return null;
    return new AddressRange(address, bits);
  }

  static boolean addressInRange(byte[] address, AddressRange range) {
    if (address.length != range.address.length) return false;
    for (int bit = 0; bit < range.bits; bit += 8) {
      int width = Math.min(8, range.bits - bit);
      int mask = (0xff << (8 - width)) & 0xff;
      if (((address[bit >> 3] & 0xff) & mask) != ((range.address[bit >> 3] & 0xff) & mask)) return false;
    }
    return true;
  }

  /**
   * The address a request came from. With {@code trustedProxies} 0 it is the connection's own address. With {@code n}
   * proxies of your own in front, it is the {@code n}-th entry from the right of {@code X-Forwarded-For}; if there
   * aren't that many there is no address, and the request is refused.
   */
  public static @Nullable String clientAddress(@Nullable String remoteAddress, @Nullable String forwardedFor, int trustedProxies) {
    if (trustedProxies <= 0) return remoteAddress;
    List<String> entries = new ArrayList<>();
    for (String item : (forwardedFor == null ? "" : forwardedFor).split(",", -1)) {
      String trimmed = Js.trimSpaces(item);
      if (!trimmed.isEmpty()) entries.add(trimmed);
    }
    int index = entries.size() - trustedProxies;
    return index >= 0 && index < entries.size() ? entries.get(index) : null;
  }

  /** True when the address is inside one of the ranges. An address that can't be read is never allowed. */
  public static boolean addressAllowed(@Nullable String address, List<AddressRange> ranges) {
    if (address == null) return false;
    byte[] bytes = readIpAddress(address);
    if (bytes == null) return false;
    for (AddressRange range : ranges) {
      if (addressInRange(bytes, range)) return true;
    }
    return false;
  }
}
