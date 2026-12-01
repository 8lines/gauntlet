package dev.eightlines.gauntlet.spring.http;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockHttpServletRequest;

class RequestEnvelopeBoundedReadTest {
  @Test
  void endlessBodyWithoutContentLengthIsRefusedAfterTheLimitIsCrossed() {
    var consumed = new AtomicLong();
    var request = new EndlessBodyRequest(consumed);

    assertThatThrownBy(() -> new RequestEnvelopeValidator().parse(request))
        .isInstanceOfSatisfying(
            RequestProblemException.class,
            exception -> {
              assertThat(exception.problem().type())
                  .isEqualTo("urn:gauntlet:problem:request-too-large");
              assertThat(exception.problem().status()).isEqualTo(413);
            });
    assertThat(consumed.get()).isEqualTo(RequestEnvelopeValidator.MAX_JSON_BYTES + 1L);
  }

  @Test
  void declaredOversizeLengthIsRefusedBeforeReading() {
    var consumed = new AtomicLong();
    var request = new EndlessBodyRequest(consumed);
    request.addHeader("Content-Length", RequestEnvelopeValidator.MAX_JSON_BYTES + 1L);

    assertThatThrownBy(() -> new RequestEnvelopeValidator().parse(request))
        .isInstanceOf(RequestProblemException.class);
    assertThat(consumed.get()).isZero();
  }

  @Test
  void mediaTypeIsCheckedBeforeTheBodyIsRead() {
    var consumed = new AtomicLong();
    var request = new EndlessBodyRequest(consumed);
    request.setContentType("text/plain");

    assertThatThrownBy(() -> new RequestEnvelopeValidator().parse(request))
        .isInstanceOfSatisfying(
            RequestProblemException.class,
            exception -> assertThat(exception.problem().status()).isEqualTo(415));
    assertThat(consumed.get()).isZero();
  }

  @Test
  void boundedBodyIsParsed() {
    var request = new MockHttpServletRequest("POST", "/_gauntlet/v1/data-sources/a/query");
    request.setContentType("application/json");
    request.setContent("{\"search\":\"x\"}".getBytes(java.nio.charset.StandardCharsets.UTF_8));

    assertThat(new RequestEnvelopeValidator().parse(request).get("search").unwrap()).isEqualTo("x");
  }

  /** A chunked request: no Content-Length, and a body that never ends. */
  private static final class EndlessBodyRequest extends MockHttpServletRequest {
    private final AtomicLong consumed;

    private EndlessBodyRequest(AtomicLong consumed) {
      super("POST", "/_gauntlet/v1/operations/applications.finalize/runs");
      this.consumed = consumed;
      setContentType("application/json");
    }

    @Override
    public long getContentLengthLong() {
      String declared = getHeader("Content-Length");
      return declared == null ? -1L : Long.parseLong(declared);
    }

    @Override
    public ServletInputStream getInputStream() {
      return new ServletInputStream() {
        @Override
        public int read() {
          consumed.incrementAndGet();
          return ' ';
        }

        @Override
        public boolean isFinished() {
          return false;
        }

        @Override
        public boolean isReady() {
          return true;
        }

        @Override
        public void setReadListener(ReadListener listener) {
          throw new UnsupportedOperationException();
        }
      };
    }
  }
}
