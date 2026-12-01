package dev.eightlines.gauntlet.core.model;

import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.regex.Pattern;

/**
 * Runtime production signal that keeps an enabled adapter disabled.
 *
 * <p>The rules mirror {@code production-guard-vectors.json} in the protocol package: they are
 * checked in order and the first match wins, {@code equals} rules compare exactly and
 * case-sensitively, pattern rules use {@link #PRODUCTION_PATTERN}, and empty values never match.
 * {@code NODE_ENV} and {@code APP_ENV} are deliberately not signals because staging deployments
 * commonly run with production values for them.
 */
public record ProductionSignal(String variable, String value) {
  /** Production name token, matched case-insensitively anywhere in a name. */
  public static final Pattern PRODUCTION_PATTERN =
      Pattern.compile(
          "(^|[._:-])(prod|prd|production|live)[0-9]*($|[._:-])", Pattern.CASE_INSENSITIVE);

  private static final List<Rule> RULES =
      List.of(
          Rule.equalTo("VERCEL_ENV", "production"),
          Rule.equalToWhen("CONTEXT", "production", "NETLIFY", "true"),
          Rule.productionName("ENVIRONMENT"),
          Rule.productionName("DEPLOY_ENV"),
          Rule.productionName("DEPLOYMENT_ENVIRONMENT"),
          Rule.productionName("RAILWAY_ENVIRONMENT"),
          Rule.productionName("RAILWAY_ENVIRONMENT_NAME"));

  public ProductionSignal {
    Objects.requireNonNull(variable, "variable");
    Objects.requireNonNull(value, "value");
  }

  /** Returns whether a name contains a production token such as {@code prod} or {@code live01}. */
  public static boolean isProductionName(String value) {
    return value != null && !value.isEmpty() && PRODUCTION_PATTERN.matcher(value).find();
  }

  /** Returns the first production signal in a process environment, if any. */
  public static Optional<ProductionSignal> find(Map<String, String> environment) {
    if (environment == null) return Optional.empty();
    for (Rule rule : RULES) {
      String value = environment.get(rule.variable());
      if (value == null || value.isEmpty()) continue;
      if (rule.conditionVariable() != null
          && !rule.conditionValue().equals(environment.get(rule.conditionVariable()))) {
        continue;
      }
      boolean matches =
          rule.equalsValue() == null ? isProductionName(value) : rule.equalsValue().equals(value);
      if (matches) return Optional.of(new ProductionSignal(rule.variable(), value));
    }
    return Optional.empty();
  }

  private record Rule(
      String variable, String equalsValue, String conditionVariable, String conditionValue) {
    static Rule equalTo(String variable, String value) {
      return new Rule(variable, value, null, null);
    }

    static Rule equalToWhen(
        String variable, String value, String conditionVariable, String conditionValue) {
      return new Rule(variable, value, conditionVariable, conditionValue);
    }

    static Rule productionName(String variable) {
      return new Rule(variable, null, null, null);
    }
  }
}
