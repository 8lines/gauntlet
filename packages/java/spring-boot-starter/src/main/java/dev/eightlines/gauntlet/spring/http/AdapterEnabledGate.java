package dev.eightlines.gauntlet.spring.http;

import dev.eightlines.gauntlet.core.model.Problem;
import dev.eightlines.gauntlet.core.model.ProductionSignal;
import dev.eightlines.gauntlet.spring.GauntletProperties;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import org.apache.commons.logging.Log;
import org.apache.commons.logging.LogFactory;
import org.springframework.core.env.ConfigurableEnvironment;
import org.springframework.core.env.Environment;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.StandardEnvironment;

/**
 * Decides once, at startup, whether the adapter serves requests.
 *
 * <p>An adapter configured with {@code gauntlet.enabled=true} still stays disabled when the process
 * shows a production signal: one of the Core {@link ProductionSignal} environment variables, or an
 * active Spring profile whose name matches {@link ProductionSignal#PRODUCTION_PATTERN}. The guard
 * has no opt-out; it logs one error and never fails application startup.
 */
public final class AdapterEnabledGate {
  private static final Log LOG = LogFactory.getLog(AdapterEnabledGate.class);

  private final boolean enabled;
  private final String productionSignal;

  /** Evaluates the process environment only, without Spring profiles. */
  public AdapterEnabledGate(GauntletProperties properties) {
    this(properties, System.getenv(), new String[0]);
  }

  /** Evaluates the Spring system-environment property source and the active Spring profiles. */
  public AdapterEnabledGate(GauntletProperties properties, Environment environment) {
    this(
        properties,
        systemEnvironment(Objects.requireNonNull(environment, "environment")),
        environment.getActiveProfiles());
  }

  private AdapterEnabledGate(
      GauntletProperties properties, Map<String, String> variables, String[] activeProfiles) {
    boolean configured = Objects.requireNonNull(properties, "properties").enabled();
    String signal = configured ? findSignal(variables, activeProfiles) : null;
    if (signal != null) {
      LOG.error(
          "Gauntlet adapter stays disabled although gauntlet.enabled=true: production signal "
              + signal
              + " detected. Remove the signal or disable the adapter in this deployment.");
    }
    this.enabled = configured && signal == null;
    this.productionSignal = signal;
  }

  public boolean isEnabled() {
    return enabled;
  }

  /** The production signal that keeps an enabled adapter disabled, if any. */
  public Optional<String> productionSignal() {
    return Optional.ofNullable(productionSignal);
  }

  /** Throws the disabled problem unless the adapter serves requests. */
  public void requireEnabled() {
    if (!enabled) throw new RequestProblemException(disabledProblem());
  }

  static Problem disabledProblem() {
    return ProblemResponseFactory.problem("adapter-disabled", "Adapter disabled", 503);
  }

  private static String findSignal(Map<String, String> variables, String[] activeProfiles) {
    Optional<ProductionSignal> variable = ProductionSignal.find(variables);
    if (variable.isPresent()) return "environment variable " + variable.orElseThrow().variable();
    return Arrays.stream(activeProfiles == null ? new String[0] : activeProfiles)
        .filter(ProductionSignal::isProductionName)
        .findFirst()
        .map(profile -> "active Spring profile " + profile)
        .orElse(null);
  }

  private static Map<String, String> systemEnvironment(Environment environment) {
    if (environment instanceof ConfigurableEnvironment configurable) {
      PropertySource<?> source =
          configurable
              .getPropertySources()
              .get(StandardEnvironment.SYSTEM_ENVIRONMENT_PROPERTY_SOURCE_NAME);
      if (source != null && source.getSource() instanceof Map<?, ?> raw) {
        var variables = new HashMap<String, String>();
        raw.forEach(
            (key, value) -> {
              if (key instanceof String name && value instanceof String text) {
                variables.put(name, text);
              }
            });
        return variables;
      }
    }
    return System.getenv();
  }
}
