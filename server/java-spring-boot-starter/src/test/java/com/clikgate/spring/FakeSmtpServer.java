package com.clikgate.spring;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;

/** An SMTP server on this machine that keeps what it is sent, and answers a step as the test says ("drop" hangs up). */
final class FakeSmtpServer implements AutoCloseable {
  final List<String> emails = new CopyOnWriteArrayList<>();
  final List<String> commands = new CopyOnWriteArrayList<>();
  /** By step: MAIL, RCPT, DATA, "." for the end of the email, AUTH, QUIT. */
  final Map<String, String> answers = new ConcurrentHashMap<>();
  private final ServerSocket listener;

  FakeSmtpServer() throws IOException {
    listener = new ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"));
    Thread accept =
        new Thread(
            () -> {
              while (!listener.isClosed()) {
                try {
                  Socket socket = listener.accept();
                  Thread one = new Thread(() -> serve(socket));
                  one.setDaemon(true);
                  one.start();
                } catch (IOException e) {
                  return;
                }
              }
            });
    accept.setDaemon(true);
    accept.start();
  }

  int port() {
    return listener.getLocalPort();
  }

  private boolean answer(OutputStream out, String step, String usual) throws IOException {
    String line = answers.getOrDefault(step, usual);
    if (line.equals("drop")) return false;
    out.write((line + "\r\n").getBytes(StandardCharsets.US_ASCII));
    out.flush();
    return true;
  }

  private void serve(Socket socket) {
    try (Socket s = socket) {
      BufferedReader in = new BufferedReader(new InputStreamReader(s.getInputStream(), StandardCharsets.UTF_8));
      OutputStream out = s.getOutputStream();
      answer(out, "hello", "220 fake");
      String line;
      while ((line = in.readLine()) != null) {
        String step = line.split("[ :]")[0].toUpperCase();
        commands.add(line);
        switch (step) {
          case "EHLO":
            answer(out, step, answers.containsKey("AUTH") ? "250-fake\r\n250 AUTH PLAIN" : "250 fake");
            break;
          case "DATA":
            if (!answer(out, step, "354 go on")) return;
            if (answers.containsKey(step)) break;
            StringBuilder email = new StringBuilder();
            while ((line = in.readLine()) != null && !line.equals(".")) email.append(line).append('\n');
            emails.add(email.toString());
            if (!answer(out, ".", "250 taken")) return;
            break;
          case "QUIT":
            answer(out, step, "221 bye");
            return;
          default:
            if (!answer(out, step, "250 ok")) return;
        }
      }
    } catch (IOException e) {
      // the client went away
    }
  }

  @Override
  public void close() throws IOException {
    listener.close();
  }
}
