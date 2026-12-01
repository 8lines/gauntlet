package dev.eightlines.gauntlet.core;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

import dev.eightlines.gauntlet.core.model.EnvironmentDescriptor;
import dev.eightlines.gauntlet.core.model.EnvironmentKind;
import dev.eightlines.gauntlet.core.model.ProductionSignal;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** Binds Core to the language-neutral {@code production-guard-vectors.json} fixture. */
class ProductionGuardVectorsTest {
  private static final ObjectMapper MAPPER = new ObjectMapper();

  @Test
  void productionPatternIsTheSharedFixturePattern() {
    assertEquals(
        fixture().get("productionPattern").asString(),
        ProductionSignal.PRODUCTION_PATTERN.pattern());
  }

  @Test
  void everyRejectedEnvironmentNameIsRefusedByTheDescriptor() {
    List<String> names = strings(fixture().get("environmentNames").get("rejected"));
    assertFalse(names.isEmpty());
    for (String name : names) {
      assertTrue(ProductionSignal.isProductionName(name), name);
      var error =
          assertThrows(
              IllegalArgumentException.class,
              () -> new EnvironmentDescriptor(name, EnvironmentKind.STAGING),
              name);
      assertEquals("Invalid non-production environment descriptor", error.getMessage());
    }
  }

  @Test
  void everyAcceptedEnvironmentNameIsKeptByTheDescriptor() {
    List<String> names = strings(fixture().get("environmentNames").get("accepted"));
    assertFalse(names.isEmpty());
    for (String name : names) {
      assertFalse(ProductionSignal.isProductionName(name), name);
      assertEquals(name, new EnvironmentDescriptor(name, EnvironmentKind.STAGING).name());
    }
  }

  @Test
  void everyProductionSignalCaseMatchesTheFixture() {
    JsonNode cases = fixture().get("productionSignals").get("cases");
    assertTrue(cases.size() > 0);
    for (JsonNode vector : cases) {
      String id = vector.get("id").asString();
      Map<String, String> env = new LinkedHashMap<>();
      vector
          .get("env")
          .properties()
          .forEach(entry -> env.put(entry.getKey(), entry.getValue().asString()));
      Optional<ProductionSignal> signal = ProductionSignal.find(env);
      assertEquals(vector.get("production").asBoolean(), signal.isPresent(), id);
      if (signal.isPresent()) {
        String variable = vector.get("variable").asString();
        assertEquals(variable, signal.orElseThrow().variable(), id);
        assertEquals(env.get(variable), signal.orElseThrow().value(), id);
      }
    }
  }

  @Test
  void everyFixtureRuleIsImplementedInItsDeclaredPosition() {
    JsonNode rules = fixture().get("productionSignals").get("rules");
    assertTrue(rules.size() > 0);
    Map<String, String> all = new LinkedHashMap<>();
    List<String> variables = new ArrayList<>();
    for (JsonNode rule : rules) {
      String variable = rule.get("variable").asString();
      String value = rule.has("equals") ? rule.get("equals").asString() : "prod";
      Map<String, String> env = new LinkedHashMap<>();
      env.put(variable, value);
      if (rule.has("when")) {
        env.put(
            rule.get("when").get("variable").asString(), rule.get("when").get("equals").asString());
        Map<String, String> withoutCondition = Map.of(variable, value);
        assertTrue(ProductionSignal.find(withoutCondition).isEmpty(), variable);
      }
      assertEquals(Optional.of(new ProductionSignal(variable, value)), ProductionSignal.find(env));
      all.putAll(env);
      variables.add(variable);
    }
    // Later rules never shadow earlier ones: with every rule satisfied, the first one wins.
    assertEquals(variables.getFirst(), ProductionSignal.find(all).orElseThrow().variable());
  }

  @Test
  void emptyValuesAndNullEnvironmentsNeverSignal() {
    var env = new LinkedHashMap<String, String>();
    env.put("VERCEL_ENV", "");
    env.put("ENVIRONMENT", "");
    env.put("DEPLOY_ENV", null);
    assertTrue(ProductionSignal.find(env).isEmpty());
    assertTrue(ProductionSignal.find(null).isEmpty());
  }

  private static List<String> strings(JsonNode array) {
    var values = new ArrayList<String>();
    array.forEach(value -> values.add(value.asString()));
    return values;
  }

  private static JsonNode fixture() {
    String configured = System.getProperty("gauntletProtocolFixtures");
    if (configured == null || configured.isBlank()) {
      throw new IllegalStateException("gauntletProtocolFixtures is not configured");
    }
    Path path = Path.of(configured).resolve("production-guard-vectors.json");
    try {
      if (!Files.isRegularFile(path, LinkOption.NOFOLLOW_LINKS)) {
        throw new IllegalStateException("production-guard-vectors.json is missing");
      }
      return MAPPER.readTree(Files.readAllBytes(path));
    } catch (IOException exception) {
      throw new IllegalStateException("production-guard-vectors.json is unreadable", exception);
    }
  }
}
