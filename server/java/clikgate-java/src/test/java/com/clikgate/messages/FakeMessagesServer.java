package com.clikgate.messages;

import com.clikgate.internal.Json;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;

/** A stand-in for Clikgate's side of the messages connection, over real HTTP. The test says what each poll is answered. */
final class FakeMessagesServer implements AutoCloseable {
  /** An answer; a null body holds the call open until the server is closed. */
  static final class Answer {
    final int status;
    final String body;

    Answer(int status, String body) {
      this.status = status;
      this.body = body;
    }

    static Answer ok(Map<String, Object> body) {
      return new Answer(200, Json.stringify(body));
    }

    static Answer error(int status, String code) {
      return new Answer(status, Json.stringify(Wire.json("error", Wire.json("type", "x", "code", code, "message", "No."))));
    }

    static final Answer NEVER = new Answer(0, null);
  }

  interface Lease {
    Answer answer(int poll) throws Exception;
  }

  /** Answers a call that isn't a poll; null for the usual answer. */
  interface Other {
    Answer answer(String path, Map<String, Object> body) throws Exception;
  }

  static final class Call {
    final String path;
    final Map<String, Object> body;

    Call(String path, Map<String, Object> body) {
      this.path = path;
      this.body = body;
    }
  }

  private final HttpServer server;
  private final CountDownLatch closed = new CountDownLatch(1);
  private final List<Call> calls = Collections.synchronizedList(new ArrayList<Call>());
  private final AtomicInteger polls = new AtomicInteger();
  private final Lease lease;
  volatile Other other = (path, body) -> null;

  FakeMessagesServer(Lease lease) throws IOException {
    this.lease = lease;
    server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.setExecutor(
        Executors.newCachedThreadPool(
            r -> {
              Thread t = new Thread(r, "fake-clikgate");
              t.setDaemon(true);
              return t;
            }));
    server.createContext("/", this::serve);
    server.start();
  }

  /** The first polls get these answers, the next ones none. */
  static FakeMessagesServer of(Answer... answers) throws IOException {
    return new FakeMessagesServer(poll -> poll < answers.length ? answers[poll] : Answer.NEVER);
  }

  static FakeMessagesServer offering(String... ids) throws IOException {
    return of(Answer.ok(Wire.leased(ids)));
  }

  String baseUrl() {
    return "http://127.0.0.1:" + server.getAddress().getPort();
  }

  int polls() {
    return polls.get();
  }

  List<Map<String, Object>> of(String end) {
    List<Map<String, Object>> out = new ArrayList<>();
    synchronized (calls) {
      for (Call call : calls) {
        if (call.path.endsWith(end)) out.add(call.body);
      }
    }
    return out;
  }

  private void serve(HttpExchange exchange) throws IOException {
    try {
      String path = exchange.getRequestURI().getPath();
      byte[] raw = read(exchange.getRequestBody());
      Map<String, Object> body = raw.length == 0 ? Wire.json() : Wire.map(Json.parse(raw));
      int poll = path.endsWith("/send-requests/lease") ? polls.getAndIncrement() : -1;
      calls.add(new Call(path, body));
      Answer answer = other.answer(path, body);
      if (answer == null) {
        if (poll >= 0) answer = lease.answer(poll);
        else if (path.endsWith("/lease")) answer = Answer.NEVER; // the connection of message signing
        else if (path.endsWith("/server")) answer = Answer.ok(Wire.json("object", "send_server", "variable_style", "{{ }}", "variables", Wire.json("accepted", 0, "refused", new ArrayList<>())));
        else answer = Answer.ok(Wire.json("id", "srq", "status", "ok"));
      }
      if (answer.body == null) {
        closed.await();
        return;
      }
      byte[] bytes = answer.body.getBytes(StandardCharsets.UTF_8);
      exchange.getResponseHeaders().set("Content-Type", "application/json");
      exchange.sendResponseHeaders(answer.status, bytes.length == 0 ? -1 : bytes.length);
      exchange.getResponseBody().write(bytes);
    } catch (Exception e) {
      throw new IOException(e);
    } finally {
      exchange.close();
    }
  }

  private static byte[] read(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] chunk = new byte[8192];
    int n;
    while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
    return out.toByteArray();
  }

  @Override
  public void close() {
    closed.countDown();
    server.stop(0);
  }
}
