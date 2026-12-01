package com.clikgate.signing;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicInteger;
import org.jspecify.annotations.Nullable;

/**
 * A stand-in for Clikgate's side of the outgoing connection, over real HTTP: a queue of signing requests, each leased
 * to one worker at a time (one atomic step), one stored answer per request (the first valid one), signatures checked
 * against the registered public keys, presence and revocations recorded.
 */
final class FakeLeaseServer implements AutoCloseable {
  static final String API_KEY = "cg_live_fakeserverkey000000000000";

  final HttpServer server;
  final List<SigningPublicKey> registered = Collections.synchronizedList(new ArrayList<SigningPublicKey>());
  final List<String> revoked = Collections.synchronizedList(new ArrayList<String>());
  final List<Map<String, @Nullable Object>> revocations = Collections.synchronizedList(new ArrayList<Map<String, @Nullable Object>>());
  final List<Map<String, @Nullable Object>> leaseBodies = Collections.synchronizedList(new ArrayList<Map<String, @Nullable Object>>());
  final List<String> workerIds = Collections.synchronizedList(new ArrayList<String>());
  final AtomicInteger leaseCalls = new AtomicInteger();
  final AtomicInteger alreadyCompleted = new AtomicInteger();
  final AtomicInteger rejected = new AtomicInteger();
  final Map<String, Integer> timesLeased = new LinkedHashMap<>();
  final Map<String, Map<String, @Nullable Object>> results = new LinkedHashMap<>();
  final Map<String, String> approvals = new LinkedHashMap<>();
  private final Map<String, Map<String, @Nullable Object>> requests = new LinkedHashMap<>();
  private final Map<String, String[]> leases = new LinkedHashMap<>(); // request id -> {lease id, worker id}
  private final List<String> pending = new ArrayList<>();
  private int leaseCounter;

  FakeLeaseServer() throws IOException {
    server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    server.setExecutor(Executors.newCachedThreadPool(r -> {
      Thread t = new Thread(r, "fake-clikgate");
      t.setDaemon(true);
      return t;
    }));
    server.createContext("/", this::serve);
    server.start();
  }

  String baseUrl() {
    return "http://127.0.0.1:" + server.getAddress().getPort();
  }

  synchronized void add(Map<String, @Nullable Object> request) {
    String id = (String) request.get("id");
    requests.put(id, request);
    pending.add(id);
    notifyAll();
  }

  synchronized int done() {
    return results.size();
  }

  private static byte[] read(InputStream in) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] chunk = new byte[8192];
    int n;
    while ((n = in.read(chunk)) > 0) out.write(chunk, 0, n);
    return out.toByteArray();
  }

  private static void send(HttpExchange exchange, int status, @Nullable Object body) throws IOException {
    byte[] bytes = body == null ? new byte[0] : Json.bytes(body);
    exchange.getResponseHeaders().set("Content-Type", "application/json");
    exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
    if (bytes.length > 0) {
      try (OutputStream out = exchange.getResponseBody()) {
        out.write(bytes);
      }
    }
    exchange.close();
  }

  private static Map<String, @Nullable Object> error(String code) {
    Map<String, @Nullable Object> e = new LinkedHashMap<>();
    e.put("code", code);
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("error", e);
    return out;
  }

  private void serve(HttpExchange exchange) throws IOException {
    try {
      if (!("Bearer " + API_KEY).equals(exchange.getRequestHeaders().getFirst("Authorization"))) {
        send(exchange, 401, error("invalid_api_key"));
        return;
      }
      String path = exchange.getRequestURI().getPath();
      String method = exchange.getRequestMethod();
      byte[] raw = read(exchange.getRequestBody());
      Object body = raw.length == 0 ? null : Json.parse(new String(raw, StandardCharsets.UTF_8));
      if (method.equals("POST") && path.equals("/v1/signing/requests/lease")) {
        send(exchange, 200, lease(Js.object(body)));
      } else if (method.equals("POST") && path.matches("/v1/signing/requests/[^/]+/result")) {
        String id = path.split("/")[4];
        Object[] answer = result(id, Js.object(body));
        send(exchange, (Integer) answer[0], answer[1]);
      } else if (method.equals("GET") && path.matches("/v1/signing/requests/[^/]+")) {
        Map<String, @Nullable Object> request;
        synchronized (this) {
          request = requests.get(path.split("/")[4]);
        }
        send(exchange, request == null ? 404 : 200, request == null ? error("not_found") : request);
      } else if (method.equals("POST") && path.matches("/v1/signing/requests/[^/]+/approval")) {
        synchronized (this) {
          String id = path.split("/")[4];
          approvals.put(id, (String) Js.object(body).get("token"));
          pending.add(id);
          notifyAll();
        }
        send(exchange, 200, new LinkedHashMap<String, Object>());
      } else if (method.equals("POST") && path.equals("/v1/signing/revocations")) {
        revocations.add(Js.object(body));
        send(exchange, 200, new LinkedHashMap<String, Object>());
      } else if (method.equals("GET") && path.equals("/v1/server-sdk/config")) {
        Map<String, @Nullable Object> config = new LinkedHashMap<>();
        config.put("mode", "live");
        config.put("organization_id", "org_01JE0000000000000000000000");
        config.put("private_mode", false);
        send(exchange, 200, config);
      } else {
        send(exchange, 404, error("not_found"));
      }
    } catch (RuntimeException | InterruptedException e) {
      send(exchange, 500, error("internal_error"));
    }
  }

  private synchronized Map<String, @Nullable Object> lease(Map<String, @Nullable Object> body) throws InterruptedException {
    leaseCalls.incrementAndGet();
    leaseBodies.add(body);
    String worker = (String) body.get("worker_id");
    if (!workerIds.contains(worker)) workerIds.add(worker);
    long wait = Math.min(1500, Js.whole(body.get("wait_seconds")) * 1000);
    long until = System.currentTimeMillis() + wait;
    while (pending.isEmpty() && System.currentTimeMillis() < until) wait(Math.max(1, until - System.currentTimeMillis()));
    int max = (int) Js.whole(body.get("max_requests"));
    List<Object> given = new ArrayList<>();
    while (!pending.isEmpty() && given.size() < max) {
      // One atomic step: the request leaves the queue and is leased to this worker only
      String id = pending.remove(0);
      String lease = "lse_" + (++leaseCounter);
      leases.put(id, new String[] {lease, worker});
      timesLeased.merge(id, 1, Integer::sum);
      Map<String, @Nullable Object> request = new LinkedHashMap<>(requests.get(id));
      List<Object> tokens = new ArrayList<>();
      if (approvals.containsKey(id)) tokens.add(approvals.get(id));
      request.put("approvals", tokens);
      Map<String, @Nullable Object> leased = new LinkedHashMap<>();
      leased.put("lease_id", lease);
      leased.put("lease_seconds", 30L);
      leased.put("request", request);
      given.add(leased);
    }
    Map<String, @Nullable Object> out = new LinkedHashMap<>();
    out.put("requests", given);
    out.put("revoked_key_ids", new ArrayList<Object>(revoked));
    return out;
  }

  private synchronized Object[] result(String id, Map<String, @Nullable Object> body) {
    String[] lease = leases.get(id);
    Map<String, @Nullable Object> response = Js.object(body.get("response"));
    if (results.containsKey(id)) {
      alreadyCompleted.incrementAndGet();
      return new Object[] {409, error("already_completed")};
    }
    if (lease == null || !lease[0].equals(body.get("lease_id"))) return new Object[] {409, error("lease_expired")};
    if ("signed".equals(response.get("status"))) {
      List<String> documents = Vectors.strings(requests.get(id).get("documents"));
      List<@Nullable Object> perDocument = Js.array(response.get("signatures"));
      for (int i = 0; i < documents.size(); i++) {
        for (Object one : Js.array(perDocument.get(i))) {
          DocumentSignature s = DocumentSignature.from(one);
          SigningPublicKey key = null;
          for (SigningPublicKey k : registered) {
            if (s != null && k.getKeyId().equals(s.getKid())) key = k;
          }
          if (key == null || !Signatures.verify(key, "inapp-message", documents.get(i).getBytes(StandardCharsets.UTF_8), s)) {
            rejected.incrementAndGet();
            return new Object[] {422, error("signature_rejected")};
          }
          if (revoked.contains(key.getKeyId())) return new Object[] {409, error("key_revoked")};
        }
      }
    }
    if ("held".equals(response.get("status"))) {
      // Held: kept open, offered again when a decision is handed in
      leases.remove(id);
      Map<String, @Nullable Object> request = new LinkedHashMap<>(requests.get(id));
      request.put("signer_state", response.get("signer_state"));
      requests.put(id, request);
      return new Object[] {200, new LinkedHashMap<String, Object>()};
    }
    results.put(id, response);
    notifyAll();
    return new Object[] {200, new LinkedHashMap<String, Object>()};
  }

  synchronized boolean awaitResults(int count, long millis) throws InterruptedException {
    long until = System.currentTimeMillis() + millis;
    while (results.size() < count && System.currentTimeMillis() < until) wait(Math.max(1, until - System.currentTimeMillis()));
    return results.size() >= count;
  }

  @Override
  public void close() {
    server.stop(0);
  }
}
