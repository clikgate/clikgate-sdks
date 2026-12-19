package com.clikgate.messages;

import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.SynchronousQueue;
import java.util.concurrent.ThreadFactory;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.jspecify.annotations.Nullable;

/**
 * Calling the application's functions, each on a thread of its own and within a time limit. A function that is too slow
 * is interrupted and left behind: it may go on, and what it returns is no longer used. What a function throws never
 * leaves here, only the name of its class.
 */
final class Calls {
  /** Functions that were left behind and still run: at this many, the connection takes nothing new in. */
  static final int MAX_HUNG = 50;

  private static final int WAITING = 0;
  private static final int RUNNING = 1;
  private static final int DONE = 2;
  private static final int LEFT = 3;

  private final ExecutorService threads = daemonThreads("clikgate-messages-call");
  private final Object hungLock = new Object();
  private int hung;

  /**
   * As many daemon threads as there is work for: they never keep the JVM alive, and an idle one ends after some seconds.
   * They have the class loader of whoever made the client, so that a function finds what it would find there (a mail
   * provider, for example).
   */
  static ExecutorService daemonThreads(final String name) {
    final ClassLoader loader = Thread.currentThread().getContextClassLoader();
    ThreadFactory factory =
        work -> {
          Thread thread = new Thread(work, name);
          thread.setDaemon(true);
          thread.setContextClassLoader(loader);
          return thread;
        };
    return new ThreadPoolExecutor(0, Integer.MAX_VALUE, 10, TimeUnit.SECONDS, new SynchronousQueue<Runnable>(), factory);
  }

  /** What became of a call: its value, or why there is none. */
  static final class Called<T> {
    final @Nullable T value;
    /** Null when the function returned. */
    final @Nullable String why;
    /** False when the function never ran at all. */
    final boolean ran;

    private Called(@Nullable T value, @Nullable String why, boolean ran) {
      this.value = value;
      this.why = why;
      this.ran = ran;
    }

    boolean ok() {
      return why == null;
    }
  }

  /** How many functions were left behind and still run. */
  int hung() {
    synchronized (hungLock) {
      return hung;
    }
  }

  private final class Job<T> implements Runnable {
    private final Callable<T> function;
    private int state = WAITING;
    private @Nullable Thread thread;
    private @Nullable Called<T> result;

    Job(Callable<T> function) {
      this.function = function;
    }

    @Override
    public void run() {
      synchronized (this) {
        if (state != WAITING) return;
        state = RUNNING;
        thread = Thread.currentThread();
      }
      Called<T> called;
      try {
        called = new Called<>(function.call(), null, true);
      } catch (Throwable e) { // an Error of the application too: the message must still be answered
        called = new Called<>(null, "threw " + Text.className(e), true);
      }
      boolean late;
      synchronized (this) {
        late = state == LEFT;
        if (!late) {
          state = DONE;
          result = called;
        }
        thread = null;
        notifyAll();
      }
      // Asked to stop too late: the thread's next job isn't
      Thread.interrupted();
      if (late) {
        synchronized (hungLock) {
          hung--;
        }
      }
    }

    /** Waits for the result; the time of the caller's own interruption is not cut short, and the flag is kept. */
    synchronized Called<T> await(long limitMillis) {
      long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(limitMillis);
      boolean interrupted = false;
      while (state != DONE) {
        long left = until - System.nanoTime();
        if (left <= 0) break;
        try {
          TimeUnit.NANOSECONDS.timedWait(this, left);
        } catch (InterruptedException e) {
          interrupted = true;
        }
      }
      if (interrupted) Thread.currentThread().interrupt();
      if (result != null) return result;
      boolean ran = state == RUNNING;
      state = LEFT;
      if (ran) {
        synchronized (hungLock) {
          hung++;
        }
        if (thread != null) thread.interrupt();
      }
      return new Called<>(null, ran ? "took longer than " + limitMillis + " ms" : "could not be called in time", ran);
    }

    synchronized void cancel() {
      if (state == WAITING) state = LEFT;
    }
  }

  /** Calls a function, and waits at most {@code limitMillis} for it. Never throws. */
  <T> Called<T> call(Callable<T> function, long limitMillis) {
    Job<T> job = new Job<>(function);
    try {
      threads.execute(job);
    } catch (RuntimeException | OutOfMemoryError e) { // no thread can be made
      job.cancel();
      return new Called<>(null, "could not be called", false);
    }
    return job.await(limitMillis);
  }
}
