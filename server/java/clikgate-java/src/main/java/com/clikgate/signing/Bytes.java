package com.clikgate.signing;

import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CharsetDecoder;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.util.Base64;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.jspecify.annotations.Nullable;

/**
 * Byte and text encodings of the signing core: base32 (keys), base64url (signatures), hex (digests), strict UTF-8,
 * SHA-256, HMAC-SHA256 and a constant-time comparison.
 */
public final class Bytes {
  private static final String BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
  private static final char[] HEX = "0123456789abcdef".toCharArray();

  private Bytes() {}

  /** RFC 4648 base32, lowercase, no padding. */
  public static String base32Encode(byte[] bytes) {
    StringBuilder out = new StringBuilder();
    int buffer = 0;
    int bits = 0;
    for (byte b : bytes) {
      buffer = (buffer << 8) | (b & 0xff);
      bits += 8;
      while (bits >= 5) {
        bits -= 5;
        out.append(BASE32.charAt((buffer >>> bits) & 31));
      }
      buffer &= (1 << bits) - 1;
    }
    if (bits > 0) out.append(BASE32.charAt((buffer << (5 - bits)) & 31));
    return out.toString();
  }

  /**
   * Strict decoder for {@link #base32Encode}: lowercase letters and the digits 2 to 7 only, no padding, and the unused
   * low bits of the last character must be zero. Null for anything else.
   */
  public static byte @Nullable [] base32Decode(String text) {
    int rest = text.length() % 8;
    if (rest == 1 || rest == 3 || rest == 6) return null;
    byte[] out = new byte[(text.length() * 5) / 8];
    int buffer = 0;
    int bits = 0;
    int index = 0;
    for (int i = 0; i < text.length(); i++) {
      int value = BASE32.indexOf(text.charAt(i));
      if (value < 0) return null;
      buffer = (buffer << 5) | value;
      bits += 5;
      if (bits >= 8) {
        bits -= 8;
        out[index++] = (byte) ((buffer >>> bits) & 255);
        buffer &= (1 << bits) - 1;
      }
    }
    if (buffer != 0) return null;
    return out;
  }

  /** base64url without padding. */
  public static String base64UrlEncode(byte[] bytes) {
    return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
  }

  /** Strict base64url decoder: the URL alphabet only, no padding, canonical trailing bits. Null for anything else. */
  public static byte @Nullable [] base64UrlDecode(String text) {
    if (text.length() % 4 == 1) return null;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      boolean ok = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_';
      if (!ok) return null;
    }
    byte[] bytes;
    try {
      bytes = Base64.getUrlDecoder().decode(text);
    } catch (IllegalArgumentException e) {
      return null;
    }
    return base64UrlEncode(bytes).equals(text) ? bytes : null;
  }

  /** Lowercase hex. */
  public static String hexEncode(byte[] bytes) {
    char[] out = new char[bytes.length * 2];
    for (int i = 0; i < bytes.length; i++) {
      out[i * 2] = HEX[(bytes[i] >> 4) & 15];
      out[i * 2 + 1] = HEX[bytes[i] & 15];
    }
    return new String(out);
  }

  /** Lowercase hex only. Null for anything else. */
  public static byte @Nullable [] hexDecode(String text) {
    if (text.length() % 2 != 0) return null;
    byte[] out = new byte[text.length() / 2];
    for (int i = 0; i < out.length; i++) {
      int high = hexValue(text.charAt(i * 2));
      int low = hexValue(text.charAt(i * 2 + 1));
      if (high < 0 || low < 0) return null;
      out[i] = (byte) ((high << 4) | low);
    }
    return out;
  }

  private static int hexValue(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
  }

  public static byte[] utf8(String text) {
    return text.getBytes(StandardCharsets.UTF_8);
  }

  /** Strict UTF-8: null for invalid sequences (overlong forms, surrogates, truncated characters). A BOM is kept. */
  public static @Nullable String utf8Decode(byte[] bytes) {
    CharsetDecoder decoder = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT);
    try {
      CharBuffer chars = decoder.decode(ByteBuffer.wrap(bytes));
      return chars.toString();
    } catch (CharacterCodingException e) {
      return null;
    }
  }

  /** The number of UTF-8 bytes of a well-formed string. */
  public static long utf8Length(String text) {
    long length = 0;
    for (int i = 0; i < text.length(); i++) {
      char c = text.charAt(i);
      if (c < 0x80) length += 1;
      else if (c < 0x800) length += 2;
      else if (Character.isHighSurrogate(c) && i + 1 < text.length() && Character.isLowSurrogate(text.charAt(i + 1))) {
        length += 4;
        i++;
      } else length += 3;
    }
    return length;
  }

  /** True when the string has no lone surrogate, so it has exactly one UTF-8 encoding. */
  public static boolean isWellFormed(String text) {
    for (int i = 0; i < text.length(); i++) {
      char unit = text.charAt(i);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        if (i + 1 >= text.length()) return false;
        char next = text.charAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
        i++;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) {
        return false;
      }
    }
    return true;
  }

  public static byte[] sha256(byte[]... parts) {
    try {
      MessageDigest digest = MessageDigest.getInstance("SHA-256");
      for (byte[] part : parts) digest.update(part);
      return digest.digest();
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException("SHA-256 is not available", e);
    }
  }

  public static byte[] hmacSha256(byte[] key, byte[] message) {
    try {
      Mac mac = Mac.getInstance("HmacSHA256");
      // An empty key is a valid HMAC key; SecretKeySpec refuses it, so it is padded the way HMAC itself pads it
      mac.init(new SecretKeySpec(key.length == 0 ? new byte[1] : key, "HmacSHA256"));
      return mac.doFinal(message);
    } catch (GeneralSecurityException e) {
      throw new IllegalStateException("HMAC-SHA256 is not available", e);
    }
  }

  /** Constant-time comparison. A different length is a mismatch, still compared without an early exit. */
  public static boolean constantTimeEqual(byte[] a, byte[] b) {
    if (a.length != b.length) {
      MessageDigest.isEqual(a, a);
      return false;
    }
    return MessageDigest.isEqual(a, b);
  }

  public static byte[] concat(byte[]... parts) {
    int length = 0;
    for (byte[] part : parts) length += part.length;
    byte[] out = new byte[length];
    int offset = 0;
    for (byte[] part : parts) {
      System.arraycopy(part, 0, out, offset, part.length);
      offset += part.length;
    }
    return out;
  }

  static byte[] slice(byte[] bytes, int from, int to) {
    byte[] out = new byte[to - from];
    System.arraycopy(bytes, from, out, 0, out.length);
    return out;
  }
}
