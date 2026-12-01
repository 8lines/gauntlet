package dev.eightlines.gauntlet.spring;

import static org.assertj.core.api.Assertions.assertThat;

import dev.eightlines.gauntlet.spring.fixture.FixtureApplication;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.builder.SpringApplicationBuilder;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.boot.web.server.context.WebServerApplicationContext;
import org.springframework.context.ConfigurableApplicationContext;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

/** Real-connector checks for the production guard, mounted adapters and streamed body limits. */
@ExtendWith(OutputCaptureExtension.class)
class ProductionGuardTomcatHttpTest {
  private static final int MAX_JSON_BYTES = 4 * 1024 * 1024;

  @Test
  void activeProductionProfileKeepsAnEnabledAdapterDisabledWithoutFailingStartup(
      CapturedOutput output) throws Exception {
    try (var context = start(true, Map.of(), "spring.profiles.active=staging,prod")) {
      int port = port(context);

      String manifest = get(port, "/_gauntlet/v1/manifest");
      String host = get(port, "/host-route");

      assertThat(manifest).startsWith("HTTP/1.1 503");
      assertThat(manifest).contains("urn:gauntlet:problem:adapter-disabled");
      assertThat(host).startsWith("HTTP/1.1 404");
    }
    List<String> errors = guardErrors(output);
    assertThat(errors).hasSize(1);
    assertThat(errors.getFirst()).contains("active Spring profile prod");
  }

  @Test
  void environmentSignalKeepsAnEnabledAdapterDisabled(CapturedOutput output) throws Exception {
    try (var context = start(true, Map.of("VERCEL_ENV", "production"))) {
      String manifest = get(port(context), "/_gauntlet/v1/manifest");

      assertThat(manifest).startsWith("HTTP/1.1 503");
      assertThat(manifest).contains("urn:gauntlet:problem:adapter-disabled");
    }
    List<String> errors = guardErrors(output);
    assertThat(errors).hasSize(1);
    assertThat(errors.getFirst()).contains("environment variable VERCEL_ENV");
  }

  @Test
  void disabledAdapterStaysDisabledUnderAServletPath() throws Exception {
    try (var context = start(false, Map.of(), "spring.mvc.servlet.path=/api")) {
      int port = port(context);
      for (String path :
          List.of(
              "/api/_gauntlet/v1/health",
              "/api/_gauntlet/v1/manifest",
              "/api/_gauntlet/v1/operations/applications.finalize")) {
        String response = get(port, path);

        assertThat(response).as(path).startsWith("HTTP/1.1 503");
        assertThat(response).as(path).contains("urn:gauntlet:problem:adapter-disabled");
      }
    }
  }

  @Test
  void enabledAdapterUnderAContextAndServletPathKeepsCanonicalChecks() throws Exception {
    try (var context =
        start(true, Map.of(), "server.servlet.context-path=/ctx", "spring.mvc.servlet.path=/api")) {
      int port = port(context);

      assertThat(get(port, "/ctx/api/_gauntlet/v1/manifest")).startsWith("HTTP/1.1 200");
      assertThat(exchange(port, request("POST", "/ctx/api/_gauntlet/v1/manifest")))
          .startsWith("HTTP/1.1 405");
      assertThat(get(port, "/ctx/api/_gauntlet;x/v1/health")).startsWith("HTTP/1.1 400");
      assertThat(get(port, "/ctx/api;x/_gauntlet/v1/health")).startsWith("HTTP/1.1 400");
    }
  }

  @Test
  void pathParametersInTheAdapterPathAreInvalid() throws Exception {
    try (var context = start(true, Map.of())) {
      int port = port(context);
      for (String path :
          List.of(
              "/_gauntlet;x/v1/health",
              "/_gauntlet/v1;x/health",
              "/_gauntlet/v1/health;x",
              "/_gauntlet/v1/health;")) {
        String response = get(port, path);

        assertThat(response).as(path).startsWith("HTTP/1.1 400");
        assertThat(response).as(path).contains("urn:gauntlet:problem:invalid-path");
      }
      assertThat(get(port, "/_gauntlet/v1/health")).startsWith("HTTP/1.1 200");
    }
  }

  @Test
  void chunkedBodiesWithoutContentLengthAreRefusedOverTheLimit() throws Exception {
    try (var context = start(true, Map.of())) {
      int port = port(context);
      try (var socket = new Socket()) {
        socket.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 2_000);
        socket.setSoTimeout(15_000);
        var out = socket.getOutputStream();
        String head =
            "POST /_gauntlet/v1/operations/applications.finalize/runs HTTP/1.1\r\n"
                + "Host: 127.0.0.1:"
                + port
                + "\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.ISO_8859_1));
        byte[] chunk = new byte[MAX_JSON_BYTES + 1];
        java.util.Arrays.fill(chunk, (byte) ' ');
        out.write((Integer.toHexString(chunk.length) + "\r\n").getBytes(StandardCharsets.US_ASCII));
        out.write(chunk);
        out.write("\r\n0\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
        out.flush();

        assertThat(statusLine(socket.getInputStream())).startsWith("HTTP/1.1 413");
      }
    }
  }

  private static List<String> guardErrors(CapturedOutput output) {
    var errors = new ArrayList<String>();
    output
        .getAll()
        .lines()
        .filter(line -> line.contains("ERROR") && line.contains("production signal"))
        .forEach(errors::add);
    return errors;
  }

  private static ConfigurableApplicationContext start(
      boolean enabled, Map<String, String> variables, String... properties) {
    var builder =
        new SpringApplicationBuilder(FixtureApplication.class)
            .properties(
                "server.address=127.0.0.1",
                "server.port=0",
                "spring.main.banner-mode=off",
                "logging.level.root=OFF",
                "logging.level.dev.eightlines.gauntlet=ERROR",
                "gauntlet.enabled=" + enabled)
            .properties(properties)
            .initializers(
                context ->
                    context
                        .getEnvironment()
                        .getPropertySources()
                        .replace(
                            StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                            new SystemEnvironmentPropertySource(
                                StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                                new HashMap<String, Object>(variables))));
    if (enabled) {
      builder.properties(
          "gauntlet.application.id=fixture-app",
          "gauntlet.application.label=Fixture application",
          "gauntlet.application.environment.name=fixture-test",
          "gauntlet.application.environment.kind=test",
          "gauntlet.idempotency-secret=fixture-idempotency-secret-32-bytes-long");
    }
    return builder.run();
  }

  private static int port(ConfigurableApplicationContext context) {
    return ((WebServerApplicationContext) context).getWebServer().getPort();
  }

  private static String request(String method, String path) {
    return method + " " + path + " HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
  }

  private static String get(int port, String path) throws Exception {
    return exchange(port, request("GET", path));
  }

  private static String exchange(int port, String request) throws Exception {
    try (var socket = new Socket()) {
      socket.connect(new InetSocketAddress(InetAddress.getLoopbackAddress(), port), 2_000);
      socket.setSoTimeout(5_000);
      socket.getOutputStream().write(request.getBytes(StandardCharsets.ISO_8859_1));
      socket.getOutputStream().flush();
      var response = new ByteArrayOutputStream();
      socket.getInputStream().transferTo(response);
      return response.toString(StandardCharsets.UTF_8);
    }
  }

  private static String statusLine(InputStream input) throws Exception {
    var line = new ByteArrayOutputStream();
    int previous = -1;
    for (int current = input.read(); current >= 0; current = input.read()) {
      if (previous == '\r' && current == '\n') break;
      if (previous >= 0) line.write(previous);
      previous = current;
    }
    return line.toString(StandardCharsets.ISO_8859_1);
  }
}
