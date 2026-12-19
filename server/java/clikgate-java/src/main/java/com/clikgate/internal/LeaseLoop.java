package com.clikgate.internal;

import java.util.concurrent.ThreadLocalRandom;
import java.util.function.DoubleSupplier;
import org.jspecify.annotations.Nullable;

/**
 * Internal: the loop under every outgoing connection: ask with a long poll, hand out what came back, pace the next
 * turn. It knows nothing of what is asked for: a connection says what one turn does, what a failure was and what to
 * log. Two connections are two loops, and neither waits for the other. The thread is a daemon: it never keeps the JVM
 * alive.
 */
public final class LeaseLoop {
  /** The shortest time between two polls that brought nothing, in milliseconds. */
  public static final long MIN_POLL_INTERVAL_MS = 1000;
  /** The longest wait after a failed poll, in milliseconds. */
  public static final long MAX_BACKOFF_MS = 30_000;
  /** The wait after Clikgate refused the API key, in milliseconds. */
  public static final long AUTH_BACKOFF_MS = 60_000;

  /** What a connection does in the loop. */
  public interface Turns {
    /** One turn. Returns how many requests it was given; throws when Clikgate can't be reached or refuses the call. */
    int turn() throws Exception;

    /** True when there is nothing to ask for now: the loop looks again after a minute. */
    default boolean idle() {
      return false;
    }

    /** The HTTP status Clikgate refused a turn with, or null when it never answered. */
    @Nullable Integer statusOf(Exception error);

    /** A turn was refused with 401 or 403; {@code first} until a turn works again. */
    void refused(Exception error, boolean first);

    /** The third turn in a row failed. */
    void unreachable();
  }

  /** How the loop waits between turns (tests replace it). */
  @FunctionalInterface
  public interface Sleeper {
    void sleep(long millis) throws InterruptedException;
  }

  private final Turns turns;
  private final String name;
  private final @Nullable Sleeper sleeper;
  private final DoubleSupplier random;
  private final Object monitor = new Object();
  private volatile boolean running;
  private @Nullable Thread thread;
  private volatile boolean refusedBefore;

  /** @param name the name of the loop's thread */
  public LeaseLoop(Turns turns, String name, @Nullable Sleeper sleeper, @Nullable DoubleSupplier random) {
    this.turns = turns;
    this.name = name;
    this.sleeper = sleeper;
    this.random = random != null ? random : () -> ThreadLocalRandom.current().nextDouble();
  }

  /** Full jitter: a random wait up to 500 ms doubled for each failure in a row, capped at 30 s. */
  public static long backoffMs(int failures, double random) {
    return (long) Math.floor(random * Math.min(MAX_BACKOFF_MS, 500L * (1L << Math.min(failures, 16))));
  }

  public boolean isRunning() {
    return running;
  }

  /** Starts the turns on a daemon thread. Calling it again does nothing. */
  public synchronized void start() {
    if (running) return;
    running = true;
    Thread t = new Thread(this::run, name);
    t.setDaemon(true);
    thread = t;
    t.start();
  }

  private void pause(long millis) throws InterruptedException {
    if (millis <= 0) return;
    if (sleeper != null) {
      sleeper.sleep(millis);
      return;
    }
    synchronized (monitor) {
      long until = System.nanoTime() + millis * 1_000_000L;
      long left = millis;
      while (running && left > 0) {
        monitor.wait(left);
        left = (until - System.nanoTime()) / 1_000_000L;
      }
    }
  }

  private void run() {
    int failures = 0;
    while (running) {
      try {
        long started = System.nanoTime();
        int given = turns.turn();
        failures = 0;
        refusedBefore = false;
        if (turns.idle()) pause(AUTH_BACKOFF_MS);
        // A long poll paces the loop by itself; an empty answer that came back at once must not become a busy loop
        else if (given == 0 && (System.nanoTime() - started) / 1_000_000L < MIN_POLL_INTERVAL_MS) pause(MIN_POLL_INTERVAL_MS);
      } catch (InterruptedException e) {
        break;
      } catch (Exception e) {
        if (!running) break;
        Integer status = turns.statusOf(e);
        try {
          if (status != null && (status == 401 || status == 403)) {
            turns.refused(e, !refusedBefore);
            refusedBefore = true;
            pause(AUTH_BACKOFF_MS);
          } else {
            failures++;
            if (failures == 3) turns.unreachable();
            pause(backoffMs(failures, random.getAsDouble()));
          }
        } catch (InterruptedException interrupted) {
          break;
        }
      }
    }
  }

  /**
   * Stops the turns, and waits at most {@code joinMillis} for the thread. A poll that is waiting is left to end by
   * itself; its answer is no longer used.
   */
  public void stop(long joinMillis) {
    running = false;
    synchronized (monitor) {
      monitor.notifyAll();
    }
    Thread t = thread;
    if (t != null && joinMillis > 0) {
      try {
        t.join(joinMillis);
      } catch (InterruptedException e) {
        Thread.currentThread().interrupt();
      }
    }
  }
}
