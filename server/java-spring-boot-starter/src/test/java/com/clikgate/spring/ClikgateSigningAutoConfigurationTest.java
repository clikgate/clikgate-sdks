package com.clikgate.spring;

import static org.assertj.core.api.Assertions.assertThat;

import com.clikgate.Clikgate;
import com.clikgate.signing.KeyAlgorithm;
import com.clikgate.signing.RouteChecks;
import com.clikgate.signing.SigningKeyRole;
import com.clikgate.signing.SigningKeys;
import com.clikgate.signing.SigningOptions;
import com.clikgate.signing.SigningStatus;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.springframework.boot.actuate.info.Info;
import org.springframework.boot.actuate.info.InfoContributor;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.boot.test.context.runner.WebApplicationContextRunner;
import org.springframework.mock.web.MockHttpServletRequest;
import org.springframework.mock.web.MockHttpServletResponse;

class ClikgateSigningAutoConfigurationTest {
  private static final String REQUEST_KEY = "cgrk_" + String.join("", Collections.nCopies(52, "k"));
  private static final String BODY =
      "{\"protocol\":1,\"id\":\"sgr_spring_1\",\"purpose\":\"setup_check\",\"organization_id\":\"org_01JE0000000000000000000000\",\"mode\":\"live\","
          + "\"created_at\":1796083255,\"expires_at\":4102444800,\"publisher\":{\"type\":\"user\",\"email\":\"ada@payease.com\",\"role\":\"owner\"},\"approver\":null,"
          + "\"documents\":[\"{\\\"mode\\\":\\\"live\\\",\\\"nonce\\\":\\\"0123456789abcdef0123456789abcdef\\\",\\\"org\\\":\\\"org_01JE0000000000000000000000\\\",\\\"type\\\":\\\"setup_check\\\",\\\"v\\\":1}\"],"
          + "\"info\":{},\"approvals\":[],\"signer_state\":null}";

  private static String key(SigningKeyRole role, int fill) {
    byte[] seed = new byte[32];
    Arrays.fill(seed, (byte) fill);
    return SigningKeys.formatSecretKey(SigningKeys.makeSecretKey(role, KeyAlgorithm.ED25519, seed));
  }

  private static String keyId(String secret) {
    return SigningKeys.publicKeyOf(SigningKeys.parseSecretKey(secret)).getKeyId();
  }

  // A test API key with only a live key: the outgoing connection has nothing to ask Clikgate for
  private static final String[] BASE = {"clikgate.api-key=cg_test_spring000", "clikgate.private-mode=false"};

  @Test
  void keysFromPropertiesTurnSigningOn() {
    String live = key(SigningKeyRole.LIVE, 1);
    String backup = key(SigningKeyRole.BACKUP, 2);
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues("clikgate.signing.key=" + live, "clikgate.signing.backup-key=" + backup, "clikgate.signing.request-key=" + REQUEST_KEY)
        .run(ctx -> {
          Clikgate clikgate = ctx.getBean(Clikgate.class);
          assertThat(clikgate.signing().isOn()).isTrue();
          SigningStatus status = clikgate.signing().status();
          assertThat(status).isNotNull();
          assertThat(status.getKeysFrom()).isEqualTo("code");
          assertThat(status.getKeys()).extracting(SigningStatus.Key::getKeyId).containsExactly(keyId(live), keyId(backup));
          // Actuator: key IDs and rules, never a key
          InfoContributor info = ctx.getBean("clikgateSigningInfo", InfoContributor.class);
          Info.Builder builder = new Info.Builder();
          info.contribute(builder);
          String shown = builder.build().getDetails().toString();
          assertThat(shown).contains(keyId(live)).contains("built-in").doesNotContain("cgsk_");
          assertThat(ctx).doesNotHaveBean(ClikgateSigningController.class); // the route only with clikgate.signing.path
        });
  }

  @Test
  void offWithoutKeysOrWhenDisabled() {
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .run(ctx -> assertThat(ctx.getBean(Clikgate.class).signing().isOn()).isFalse());
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues("clikgate.signing.key=" + key(SigningKeyRole.LIVE, 1), "clikgate.signing.enabled=false")
        .run(ctx -> assertThat(ctx.getBean(Clikgate.class).signing().isOn()).isFalse());
  }

  @Test
  void theRouteAtItsPath() {
    new WebApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues("clikgate.signing.key=" + key(SigningKeyRole.LIVE, 1), "clikgate.signing.request-key=" + REQUEST_KEY, "clikgate.signing.path=/clikgate/sign")
        .run(ctx -> {
          ClikgateSigningController controller = ctx.getBean(ClikgateSigningController.class);
          byte[] body = BODY.getBytes(StandardCharsets.UTF_8);
          MockHttpServletRequest signed = new MockHttpServletRequest("POST", "/clikgate/sign");
          signed.setContent(body);
          signed.addHeader("Clikgate-Signature", RouteChecks.requestSignature(body, REQUEST_KEY, System.currentTimeMillis() / 1000));
          MockHttpServletResponse ok = new MockHttpServletResponse();
          controller.sign(signed, ok);
          assertThat(ok.getStatus()).isEqualTo(200);
          assertThat(ok.getContentAsString()).contains("\"status\":\"signed\"");
          assertThat(ok.getHeader("Cache-Control")).isEqualTo("no-store");
          MockHttpServletRequest stranger = new MockHttpServletRequest("POST", "/clikgate/sign");
          stranger.setContent(body);
          MockHttpServletResponse refused = new MockHttpServletResponse();
          controller.sign(stranger, refused);
          assertThat(refused.getStatus()).isEqualTo(401);
        });
  }

  @Test
  void theRouteWithoutKeysAnswersSigningOff() {
    new WebApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues("clikgate.signing.path=/clikgate/sign")
        .run(
            ctx -> {
              assertThat(ctx).hasNotFailed();
              ClikgateSigningController controller = ctx.getBean(ClikgateSigningController.class);
              MockHttpServletRequest request = new MockHttpServletRequest("POST", "/clikgate/sign");
              request.setContent("{}".getBytes(java.nio.charset.StandardCharsets.UTF_8));
              MockHttpServletResponse off = new MockHttpServletResponse();
              controller.sign(request, off);
              assertThat(off.getStatus()).isEqualTo(503);
              assertThat(off.getContentAsString()).contains("signing_off");
              assertThat(off.getHeader("Cache-Control")).isEqualTo("no-store");
            });
  }

  @Test
  void anApprovalCallbackBeanAnswersInApprovalMode() throws Exception {
    java.nio.file.Path rules = java.nio.file.Files.createTempFile("clikgate-signing", ".yaml");
    rules.toFile().deleteOnExit();
    java.nio.file.Files.write(rules, "mode: approval\n".getBytes(java.nio.charset.StandardCharsets.UTF_8));
    String[] signing = {"clikgate.signing.key=" + key(SigningKeyRole.LIVE, 1), "clikgate.signing.rules=" + rules};
    // Approval mode with no way to ask anybody stops the start
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues(signing)
        .run(ctx -> assertThat(ctx).hasFailed().getFailure().rootCause().hasMessageContaining("Approval mode needs a way to ask your people"));
    // An ApprovalCallback bean of the application's own is that way
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues(signing)
        .withBean(com.clikgate.signing.ApprovalCallback.class, () -> view -> com.clikgate.signing.ApprovalAnswer.pending())
        .run(ctx -> assertThat(ctx).hasNotFailed());
  }

  @Test
  void aBadKeyStopsTheStartWithoutShowingIt() {
    String test = key(SigningKeyRole.TEST, 3);
    new ApplicationContextRunner()
        .withConfiguration(AutoConfigurations.of(ClikgateAutoConfiguration.class))
        .withPropertyValues(BASE)
        .withPropertyValues("clikgate.signing.key=" + test)
        .run(ctx -> assertThat(ctx).hasFailed().getFailure().rootCause().hasMessageContaining("signing.key holds a test key").hasMessageNotContaining(test.substring(10)));
  }

  @Test
  void keysThatAreTheEnvironmentVariablesStayFromTheEnvironment() {
    // Spring binds CLIKGATE_SIGNING_KEY to clikgate.signing.key; the start-up line must still say "the environment"
    String live = key(SigningKeyRole.LIVE, 1);
    Map<String, String> env = Collections.singletonMap("CLIKGATE_SIGNING_KEY", live);
    ClikgateProperties.Signing sp = new ClikgateProperties.Signing();
    sp.setKey(List.of(live));
    SigningOptions options = new SigningOptions();
    ClikgateAutoConfiguration.signing(options, sp, env::get);
    options.env(env);
    try (Clikgate clikgate = Clikgate.builder().apiKey("cg_test_spring000").shutdownHooks(false).signing(options).build()) {
      SigningStatus status = clikgate.signing().status();
      assertThat(status).isNotNull();
      assertThat(status.getKeysFrom()).isEqualTo("the environment");
    }
    sp.setKey(List.of(key(SigningKeyRole.LIVE, 9)));
    SigningOptions own = new SigningOptions();
    ClikgateAutoConfiguration.signing(own, sp, env::get);
    own.env(env);
    try (Clikgate clikgate = Clikgate.builder().apiKey("cg_test_spring000").shutdownHooks(false).signing(own).build()) {
      assertThat(clikgate.signing().status().getKeysFrom()).isEqualTo("code");
    }
  }
}
