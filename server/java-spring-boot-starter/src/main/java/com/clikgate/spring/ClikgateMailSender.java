package com.clikgate.spring;

import com.clikgate.messages.EmailContent;
import com.clikgate.messages.EmailMessage;
import com.clikgate.messages.SendFunction;
import com.clikgate.messages.SendOutcome;
import jakarta.mail.MessagingException;
import jakarta.mail.Multipart;
import jakarta.mail.internet.AddressException;
import jakarta.mail.internet.InternetAddress;
import jakarta.mail.internet.MimeBodyPart;
import jakarta.mail.internet.MimeMessage;
import jakarta.mail.internet.MimeMultipart;
import java.io.UnsupportedEncodingException;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import org.springframework.mail.MailAuthenticationException;
import org.springframework.mail.MailSendException;
import org.springframework.mail.javamail.JavaMailSender;

/**
 * Sends a flow's emails with the {@link JavaMailSender} the application has already. Made for you with
 * {@code clikgate.messages.mail.from}; declare it yourself to send with another {@code JavaMailSender}. It needs a
 * {@code ContactFunction} bean that returns the customer's email address.
 *
 * <p>An email is tried again only when it is certain that it wasn't taken: there was no connection to the SMTP server, or
 * the server itself refused it for now. A connection that is lost on the way, and any other error, is {@code failed}.
 *
 * <p>JavaMail waits for ever by default: set {@code spring.mail.properties.mail.smtp.connectiontimeout}, {@code timeout}
 * and {@code writetimeout}.
 */
public class ClikgateMailSender implements SendFunction<EmailMessage> {
  private final JavaMailSender sender;
  private final String from;
  private final @Nullable String fromName;

  /**
   * @param from the address the emails are sent from
   * @param fromName the sender's name, when a message has none of its own
   */
  public ClikgateMailSender(JavaMailSender sender, String from, @Nullable String fromName) {
    try {
      new InternetAddress(from, true);
    } catch (AddressException e) {
      throw new IllegalArgumentException("clikgate.messages.mail.from must be an email address, like hello@shop.example.");
    }
    if (from.indexOf('<') >= 0 || from.indexOf('@') < 0) throw new IllegalArgumentException("clikgate.messages.mail.from must be an email address only. The name goes in clikgate.messages.mail.from-name.");
    this.sender = sender;
    this.from = from;
    this.fromName = fromName == null || fromName.isEmpty() ? null : fromName;
  }

  @Override
  public @Nullable SendOutcome send(EmailMessage message) throws Exception {
    EmailContent email = message.getEmail();
    String to = message.getContactText();
    // Without a ContactFunction there is no address, and a template at a provider isn't ours to fill
    if (to == null || (email.getHtml() == null && email.getText() == null)) return SendOutcome.failed(SendOutcome.NOT_CONFIGURED);
    MimeMessage mime = mime(message, email, to);
    try {
      sender.send(mime);
    } catch (MailAuthenticationException e) {
      return refusedForNow(e.getCause()) ? SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE) : SendOutcome.failed(SendOutcome.NOT_CONFIGURED);
    } catch (MailSendException e) {
      SendOutcome outcome = outcome(e);
      if (outcome == null) throw e;
      return outcome;
    }
    return SendOutcome.accepted();
  }

  private MimeMessage mime(EmailMessage message, EmailContent email, String to) throws MessagingException, UnsupportedEncodingException {
    MimeMessage mime = sender.createMimeMessage();
    mime.setFrom(new InternetAddress(from, email.getFromName() == null ? fromName : email.getFromName(), "UTF-8"));
    mime.setRecipient(MimeMessage.RecipientType.TO, new InternetAddress(to, true));
    mime.setSubject(email.getSubject(), "UTF-8");
    if (email.getHtml() == null) {
      mime.setText(email.getText(), "UTF-8");
    } else if (email.getText() == null) {
      mime.setText(email.getHtml(), "UTF-8", "html");
    } else {
      Multipart both = new MimeMultipart("alternative");
      for (String subtype : new String[] {"plain", "html"}) {
        MimeBodyPart part = new MimeBodyPart();
        part.setText(subtype.equals("html") ? email.getHtml() : email.getText(), "UTF-8", subtype);
        both.addBodyPart(part);
      }
      mime.setContent(both);
    }
    for (Map.Entry<String, String> header : email.getHeaders().entrySet()) mime.setHeader(header.getKey(), header.getValue());
    // The same for every try of one message
    mime.setHeader("Message-ID", "<" + message.getId() + from.substring(from.lastIndexOf('@')) + ">");
    return mime;
  }

  /** What is certain about an email that wasn't sent as it should be; null when nothing is. */
  private static @Nullable SendOutcome outcome(MailSendException error) {
    // Spring says this when only closing the connection failed, after the email was taken
    if (error.getFailedMessages().isEmpty() && error.getMessageExceptions().length == 0) return error.getCause() == null ? null : SendOutcome.accepted();
    Exception failure = error.getFailedMessages().size() == 1 ? error.getFailedMessages().values().iterator().next() : null;
    if (failure == null) return null;
    if (failure == error.getCause()) return SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE); // there was no connection
    return refusal(failure);
  }

  /** The SMTP server's own answer that it didn't take the email, or null when there is none. */
  private static @Nullable SendOutcome refusal(Exception failure) {
    boolean permanent = false;
    boolean signIn = false;
    boolean forNow = false;
    Exception next = failure;
    for (int i = 0; next != null && i < 20; i++) {
      int code = returnCode(next);
      signIn |= code == 530 || code == 535; // it wants a sign-in, or another one
      permanent |= code >= 500 && code <= 599;
      forNow |= code >= 400 && code <= 499;
      next = next instanceof MessagingException ? ((MessagingException) next).getNextException() : null;
    }
    if (permanent == forNow) return null;
    if (signIn) return SendOutcome.failed(SendOutcome.NOT_CONFIGURED);
    return permanent ? SendOutcome.failed(SendOutcome.PROVIDER_REJECTED) : SendOutcome.retry(SendOutcome.PROVIDER_UNAVAILABLE);
  }

  /** The SMTP provider's exceptions have the server's code; which classes they are depends on the provider. */
  private static int returnCode(Exception error) {
    try {
      Object code = error.getClass().getMethod("getReturnCode").invoke(error);
      return code instanceof Integer ? (Integer) code : 0;
    } catch (ReflectiveOperationException | RuntimeException e) {
      return 0;
    }
  }

  /** True when the server's answer to the sign-in starts with a 4: "454 4.7.0 Temporary authentication failure". */
  private static boolean refusedForNow(@Nullable Throwable signIn) {
    String answer = signIn == null ? null : signIn.getMessage();
    return answer != null && answer.matches("(?s)4[0-9]{2}[ -].*");
  }
}
