package dev.eightlines.gauntlet.spring;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import dev.eightlines.gauntlet.spring.fixture.FixtureApplication;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.RequestBuilder;

/**
 * The disabled gate is enforced by every Gauntlet handler, not only by the raw prefix filter: a
 * request that reaches MVC without the filter (for example under a servlet path the filter does not
 * recognise) still gets the disabled problem and never runs adapter code.
 */
@SpringBootTest(
    classes = FixtureApplication.class,
    properties = {"gauntlet.enabled=false"})
@AutoConfigureMockMvc(addFilters = false)
class AdapterDisabledWithoutFilterHttpTest {
  @Autowired MockMvc mvc;

  @Test
  void everyAdapterHandlerReturnsTheDisabledProblemWithoutTheFilter() throws Exception {
    String json = "{\"operationRevision\":\"sha256:" + "0".repeat(64) + "\",\"input\":{}}";
    List<RequestBuilder> requests =
        List.of(
            get("/_gauntlet/v1/health"),
            get("/_gauntlet/v1/manifest"),
            get("/_gauntlet/v1/operations/applications.finalize"),
            post("/_gauntlet/v1/operations/applications.finalize/runs")
                .contentType(MediaType.APPLICATION_JSON)
                .content(json),
            get("/_gauntlet/v1/runs/run-1"),
            post("/_gauntlet/v1/data-sources/applications/query")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{}"),
            post("/_gauntlet/v1/data-sources/applications/resolve")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"values\":[]}"),
            post("/_gauntlet/v1/runs/run-1/cancel"),
            get("/_gauntlet/v1/runs/run-1/events"),
            multipart("/_gauntlet/v1/uploads")
                .file(new MockMultipartFile("file", "a.txt", "text/plain", new byte[] {1})),
            post("/_gauntlet/v1/runs/run-1/artifacts/artifact-1/launch"));
    for (RequestBuilder request : requests) {
      mvc.perform(request)
          .andExpect(status().isServiceUnavailable())
          .andExpect(jsonPath("$.type").value("urn:gauntlet:problem:adapter-disabled"));
    }
  }
}
