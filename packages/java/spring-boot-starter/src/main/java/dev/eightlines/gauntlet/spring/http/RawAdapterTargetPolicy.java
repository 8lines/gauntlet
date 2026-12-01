package dev.eightlines.gauntlet.spring.http;

import dev.eightlines.gauntlet.core.model.Problem;
import java.util.Locale;
import java.util.Set;

/** Classifies original request targets that reached the servlet boundary. */
final class RawAdapterTargetPolicy {
  static final String PREFIX = "/_gauntlet/v1";
  private static final Set<String> KNOWN_ROOTS =
      Set.of("health", "manifest", "uploads", "operations", "runs", "data-sources");

  private RawAdapterTargetPolicy() {}

  static boolean targets(String target) {
    String path = decodedForRouting(pathFromTarget(target));
    return isAdapterPath(path);
  }

  /**
   * Locates the adapter path of a servlet request, or returns {@code null} for host routes.
   *
   * <p>The raw request URI includes the context path and, for a path-mapped dispatcher such as
   * {@code spring.mvc.servlet.path=/api}, the servlet path. The handler path is the
   * container-normalized path that Spring MVC routes on: the path info under a path mapping, or the
   * servlet path under the default mapping. A request is an adapter request when any of these views
   * reaches {@link #PREFIX}, so that the filter cannot be skipped by mounting the adapter below a
   * context or servlet path or by path parameters that the container strips.
   */
  static AdapterTarget locate(
      String requestUri, String contextPath, String servletPath, String pathInfo) {
    String raw = requestUri == null ? "" : requestUri;
    String context = contextPath == null ? "" : contextPath;
    String servlet = servletPath == null ? "" : servletPath;
    String handlerPath = pathInfo != null ? pathInfo : servlet;
    String mount = pathInfo != null ? context + servlet : context;
    String rawPath = raw.startsWith(mount) ? raw.substring(mount.length()) : raw;
    boolean adapter =
        targets(raw)
            || targets(rawPath)
            || targets(raw.startsWith(context) ? raw.substring(context.length()) : raw)
            || isAdapterPath(handlerPath)
            || isAdapterPath(servlet)
            || isAdapterPath(servlet + (pathInfo == null ? "" : pathInfo));
    return adapter ? new AdapterTarget(raw, rawPath, handlerPath) : null;
  }

  /**
   * Classifies an adapter request. Any path parameter, and any difference between the raw adapter
   * path and the path that the container normalized for routing, is an invalid path.
   */
  static Problem inspect(AdapterTarget target, String query, String method) {
    if (target.requestUri().contains(";") || !target.rawPath().equals(target.handlerPath())) {
      return invalidPath();
    }
    return inspect(query == null ? target.rawPath() : target.rawPath() + "?" + query, method);
  }

  static Problem inspect(String target, String method) {
    if (target == null || !target.startsWith("/")) return invalidPath();
    String path = target.split("[?#]", 2)[0];
    if (!isAdapterPath(path)
        || target.contains(";")
        || target.contains("?")
        || target.contains("#")
        || target.contains("%")
        || target.contains("\\")
        || target.contains("//")
        || target.endsWith("/")
        || target.chars().anyMatch(Character::isWhitespace)
        || target.contains("/./")
        || target.contains("/../")
        || target.endsWith("/.")
        || target.endsWith("/..")) {
      return invalidPath();
    }
    if (target.equals(PREFIX)) return routeNotFound();

    String[] segments = target.substring(PREFIX.length() + 1).split("/", -1);
    String expected = expectedMethod(segments);
    if (expected == null) {
      return KNOWN_ROOTS.contains(segments[0]) ? invalidPath() : routeNotFound();
    }
    return expected.equals(method.toUpperCase(Locale.ROOT))
        ? null
        : ProblemResponseFactory.problem("method-not-allowed", "Method not allowed", 405);
  }

  private static String expectedMethod(String[] segments) {
    if (segments.length == 1 && (segments[0].equals("health") || segments[0].equals("manifest"))) {
      return "GET";
    }
    if (segments.length == 1 && segments[0].equals("uploads")) return "POST";
    if (segments.length == 2 && segments[0].equals("operations") && safeId(segments[1])) {
      return "GET";
    }
    if (segments.length == 2 && segments[0].equals("runs") && safeId(segments[1])) {
      return "GET";
    }
    if (segments.length == 3
        && segments[0].equals("operations")
        && safeId(segments[1])
        && segments[2].equals("runs")) return "POST";
    if (segments.length == 3
        && segments[0].equals("data-sources")
        && safeId(segments[1])
        && (segments[2].equals("query") || segments[2].equals("resolve"))) return "POST";
    if (segments.length == 3
        && segments[0].equals("runs")
        && safeId(segments[1])
        && segments[2].equals("cancel")) return "POST";
    if (segments.length == 3
        && segments[0].equals("runs")
        && safeId(segments[1])
        && segments[2].equals("events")) return "GET";
    if (segments.length == 5
        && segments[0].equals("runs")
        && safeId(segments[1])
        && segments[2].equals("artifacts")
        && safeId(segments[3])
        && segments[4].equals("launch")) return "POST";
    return null;
  }

  private static boolean safeId(String value) {
    return value.matches("^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$");
  }

  private static boolean isAdapterPath(String path) {
    return path != null && (path.equals(PREFIX) || path.startsWith(PREFIX + "/"));
  }

  private static String pathFromTarget(String target) {
    if (target == null) return null;
    if (target.startsWith("/")) return target.split("[?#]", 2)[0];
    int scheme = target.indexOf("://");
    if (scheme < 1) return target.split("[?#]", 2)[0];
    int slash = target.indexOf('/', scheme + 3);
    return slash < 0 ? "/" : target.substring(slash).split("[?#]", 2)[0];
  }

  private static String decodedForRouting(String value) {
    if (value == null || !value.contains("%")) return value;
    var decoded = new StringBuilder(value.length());
    for (int index = 0; index < value.length(); index++) {
      char current = value.charAt(index);
      if (current == '%' && index + 2 < value.length()) {
        int high = Character.digit(value.charAt(index + 1), 16);
        int low = Character.digit(value.charAt(index + 2), 16);
        if (high >= 0 && low >= 0) {
          decoded.append((char) (high * 16 + low));
          index += 2;
          continue;
        }
      }
      decoded.append(current);
    }
    return decoded.toString();
  }

  /**
   * An adapter request as the filter sees it.
   *
   * @param requestUri the raw request URI, including any context and servlet path
   * @param rawPath the raw URI below the context path and a path-mapped servlet path
   * @param handlerPath the container-normalized path that Spring MVC routes on
   */
  record AdapterTarget(String requestUri, String rawPath, String handlerPath) {}

  private static Problem invalidPath() {
    return ProblemResponseFactory.problem("invalid-path", "Invalid path", 400);
  }

  private static Problem routeNotFound() {
    return ProblemResponseFactory.problem("route-not-found", "Route not found", 404);
  }
}
