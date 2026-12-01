package dev.eightlines.gauntlet.spring.http;

import static org.assertj.core.api.Assertions.assertThat;

import dev.eightlines.gauntlet.spring.GauntletApplicationProperties;
import dev.eightlines.gauntlet.spring.GauntletEnvironmentProperties;
import dev.eightlines.gauntlet.spring.GauntletProperties;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.env.SystemEnvironmentPropertySource;

@ExtendWith(OutputCaptureExtension.class)
class AdapterEnabledGateTest {
  @Test
  void enabledAdapterWithoutProductionSignalsStaysEnabled() {
    var gate =
        new AdapterEnabledGate(
            properties(true),
            environment(Map.of("NODE_ENV", "production", "APP_ENV", "prod"), "staging", "qa"));

    assertThat(gate.isEnabled()).isTrue();
    assertThat(gate.productionSignal()).isEmpty();
  }

  @Test
  void environmentSignalKeepsAnEnabledAdapterDisabledAndLogsOneError(CapturedOutput output) {
    var gate =
        new AdapterEnabledGate(
            properties(true), environment(Map.of("RAILWAY_ENVIRONMENT_NAME", "production")));

    assertThat(gate.isEnabled()).isFalse();
    assertThat(gate.isEnabled()).isFalse();
    assertThat(gate.productionSignal()).contains("environment variable RAILWAY_ENVIRONMENT_NAME");
    assertThat(errorLines(output)).hasSize(1);
    assertThat(errorLines(output).getFirst()).contains("RAILWAY_ENVIRONMENT_NAME");
  }

  @Test
  void activeProductionProfilesAreSignals(CapturedOutput output) {
    for (String profile : List.of("prod", "production", "live", "prd", "PROD", "eu-prod2")) {
      var gate = new AdapterEnabledGate(properties(true), environment(Map.of(), "dev", profile));

      assertThat(gate.isEnabled()).as(profile).isFalse();
      assertThat(gate.productionSignal()).as(profile).contains("active Spring profile " + profile);
    }
    assertThat(errorLines(output)).hasSize(6);
  }

  @Test
  void nonProductionProfilesAreNotSignals() {
    for (String profile : List.of("product-demo", "liveness-check", "prodigy", "default")) {
      var gate = new AdapterEnabledGate(properties(true), environment(Map.of(), profile));

      assertThat(gate.isEnabled()).as(profile).isTrue();
    }
  }

  @Test
  void environmentSignalsWinOverProfiles() {
    var gate =
        new AdapterEnabledGate(
            properties(true), environment(Map.of("VERCEL_ENV", "production"), "prod"));

    assertThat(gate.productionSignal()).contains("environment variable VERCEL_ENV");
  }

  @Test
  void disabledAdapterIsNotEvaluatedOrLogged(CapturedOutput output) {
    var gate =
        new AdapterEnabledGate(
            properties(false), environment(Map.of("VERCEL_ENV", "production"), "prod"));

    assertThat(gate.isEnabled()).isFalse();
    assertThat(gate.productionSignal()).isEmpty();
    assertThat(errorLines(output)).isEmpty();
  }

  private static List<String> errorLines(CapturedOutput output) {
    return output.getAll().lines().filter(line -> line.contains("ERROR")).toList();
  }

  private static StandardEnvironment environment(
      Map<String, String> variables, String... profiles) {
    var environment = new StandardEnvironment();
    environment
        .getPropertySources()
        .replace(
            StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
            new SystemEnvironmentPropertySource(
                StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME,
                new HashMap<String, Object>(variables)));
    environment.setActiveProfiles(profiles);
    return environment;
  }

  private static GauntletProperties properties(boolean enabled) {
    return new GauntletProperties(
        enabled,
        enabled
            ? new GauntletApplicationProperties(
                "fixture", "Fixture", new GauntletEnvironmentProperties("fixture-test", "test"))
            : null,
        List.of());
  }
}
