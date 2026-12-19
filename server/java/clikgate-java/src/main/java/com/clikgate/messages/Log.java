package com.clikgate.messages;

import com.clikgate.ClikgateLogger;

/** The client's logger, with one start for every line of this area. A broken logger never breaks a send. */
final class Log {
  private static final String START = "Clikgate messages: ";
  private final ClikgateLogger logger;

  Log(ClikgateLogger logger) {
    this.logger = logger;
  }

  void info(String code, String text) {
    try {
      logger.info(code, START + text);
    } catch (RuntimeException ignored) {
      // the send goes on
    }
  }

  void warn(String code, String text) {
    try {
      logger.warn(code, START + text);
    } catch (RuntimeException ignored) {
      // the send goes on
    }
  }

  void error(String code, String text) {
    try {
      logger.error(code, START + text);
    } catch (RuntimeException ignored) {
      // the send goes on
    }
  }

  void debug(String code, String text) {
    try {
      logger.debug(code, START + text);
    } catch (RuntimeException ignored) {
      // the send goes on
    }
  }
}
