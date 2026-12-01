package dev.eightlines.gauntlet.spring.http;

import dev.eightlines.gauntlet.core.model.Problem;
import dev.eightlines.gauntlet.spring.catalog.SpringAdapterException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;

@RestControllerAdvice(assignableTypes = {AdapterV1Controller.class, CapabilityController.class})
public final class ProtocolExceptionHandler {
  private final ProblemResponseFactory problems;
  private final AdapterEnabledGate gate;

  public ProtocolExceptionHandler(ProblemResponseFactory problems, AdapterEnabledGate gate) {
    this.problems = problems;
    this.gate = gate;
  }

  @ExceptionHandler(RequestProblemException.class)
  public ResponseEntity<byte[]> requestProblem(RequestProblemException exception) {
    return respond(exception.problem());
  }

  @ExceptionHandler(SpringAdapterException.class)
  public ResponseEntity<byte[]> catalogProblem(SpringAdapterException exception) {
    return respond(exception.problem());
  }

  @ExceptionHandler(HttpMediaTypeNotSupportedException.class)
  public ResponseEntity<byte[]> unsupportedMedia() {
    return respond(
        ProblemResponseFactory.problem("unsupported-media-type", "Unsupported media type", 415));
  }

  @ExceptionHandler({
    MissingServletRequestPartException.class,
    MissingServletRequestParameterException.class,
    MultipartException.class
  })
  public ResponseEntity<byte[]> invalidMultipart() {
    return respond(ProblemResponseFactory.validation(java.util.List.of()));
  }

  @ExceptionHandler(Throwable.class)
  public ResponseEntity<byte[]> unexpected() {
    if (!gate.isEnabled()) return problems.response(AdapterEnabledGate.disabledProblem());
    return problems.internal();
  }

  /** A disabled adapter answers every failure of its handlers with the disabled problem. */
  private ResponseEntity<byte[]> respond(Problem problem) {
    return problems.response(gate.isEnabled() ? problem : AdapterEnabledGate.disabledProblem());
  }
}
