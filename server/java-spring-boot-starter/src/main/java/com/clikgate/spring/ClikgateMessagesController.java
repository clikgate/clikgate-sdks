package com.clikgate.spring;

import com.clikgate.messages.MessagesRoute;
import com.clikgate.servlet.jakarta.ClikgateMessagesServlet;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import org.springframework.stereotype.Controller;
import org.springframework.web.bind.annotation.RequestMapping;

/**
 * The messages route at {@code clikgate.messages.path}, for backends that can't keep a connection open. Clikgate posts
 * each message of a flow here, signed with the webhook endpoint's secret ({@code clikgate.messages.webhook-secret} or
 * {@code CLIKGATE_WEBHOOK_SECRET}). Every method is mapped so the route answers {@code 405} itself; the body is never
 * echoed or logged. With Spring Security, exclude the path from CSRF and permit it: the route checks the signature
 * itself. No filter in front of it may read the body.
 */
@Controller
public class ClikgateMessagesController {
  private final MessagesRoute route;

  public ClikgateMessagesController(MessagesRoute route) {
    this.route = route;
  }

  @RequestMapping(path = "${clikgate.messages.path}")
  public void message(HttpServletRequest request, HttpServletResponse response) throws IOException {
    ClikgateMessagesServlet.answer(route, request, response);
  }
}
