package com.clikgate.spring;

import com.clikgate.messages.ContactFunction;
import com.clikgate.messages.EmailMessage;
import com.clikgate.messages.MessageChannel;
import com.clikgate.messages.MessageVariable;
import com.clikgate.messages.Messages;
import com.clikgate.messages.PushMessage;
import com.clikgate.messages.SendFunction;
import com.clikgate.messages.SmsMessage;
import com.clikgate.messages.ValuesFunction;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.Nullable;
import org.springframework.context.SmartLifecycle;

/**
 * Gives the application's functions to the client, connects once the context is up, and disconnects before anything else
 * of it is closed: the messages in hand are still sent with beans that work.
 */
final class ClikgateMessagesLifecycle implements SmartLifecycle {
  private static final Duration DRAIN = Duration.ofSeconds(10);

  private final Messages messages;
  private final boolean connect;
  private volatile boolean running;

  ClikgateMessagesLifecycle(
      Messages messages,
      ClikgateProperties.Messages properties,
      @Nullable ValuesFunction values,
      @Nullable ContactFunction contact,
      @Nullable SendFunction<? super EmailMessage> email,
      @Nullable SendFunction<? super SmsMessage> sms,
      @Nullable SendFunction<? super PushMessage> push) {
    String from = properties.getMail().getFrom();
    if (email == null && from != null && !from.isEmpty()) throw noMailSender();
    this.messages = messages;
    if (!properties.getVariables().isEmpty()) {
      List<MessageVariable> variables = new ArrayList<>();
      for (Map.Entry<String, String> item : properties.getVariables().entrySet()) variables.add(MessageVariable.of(item.getKey(), item.getValue()));
      messages.setVariables(variables);
    }
    if (values != null) messages.onValues(values);
    if (contact != null) messages.onContact(contact);
    if (email != null) messages.onSend(MessageChannel.EMAIL, email);
    if (sms != null) messages.onSend(MessageChannel.SMS, sms);
    if (push != null) messages.onSend(MessageChannel.PUSH, push);
    boolean route = properties.getPath() != null && !properties.getPath().isEmpty();
    Boolean wanted = properties.getConnect();
    this.connect = wanted != null ? wanted : !route && (email != null || sms != null || push != null);
  }

  static IllegalStateException noMailSender() {
    return new IllegalStateException(
        "clikgate.messages.mail.from is set, but there is no JavaMailSender to send with. Add spring-boot-starter-mail and set spring.mail.host, or take clikgate.messages.mail.from out.");
  }

  @Override
  public boolean isAutoStartup() {
    return connect;
  }

  @Override
  public void start() {
    messages.connect();
    running = true;
  }

  @Override
  public void stop() {
    running = false;
    messages.disconnect(DRAIN);
  }

  @Override
  public boolean isRunning() {
    return running;
  }
}
