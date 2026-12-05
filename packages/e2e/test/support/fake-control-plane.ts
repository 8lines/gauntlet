import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface RecordedRequest {
  method: string;
  path: string;
  authorization?: string;
  body?: unknown;
}

export interface FakeReply {
  status?: number;
  contentType?: string;
  body?: unknown;
}

export type FakeHandler = (request: RecordedRequest) => FakeReply | Promise<FakeReply>;

/** Handlers are keyed by "METHOD /path"; unmatched requests get a 404 problem. */
export async function startFakeControlPlane(handlers: Record<string, FakeHandler>): Promise<{
  url: string;
  requests: RecordedRequest[];
  close(): Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const raw = Buffer.concat(chunks).toString("utf8");
    const recorded: RecordedRequest = { method: req.method ?? "GET", path: new URL(req.url ?? "/", "http://x").pathname };
    if (req.headers.authorization !== undefined) recorded.authorization = req.headers.authorization;
    if (raw !== "") recorded.body = JSON.parse(raw);
    requests.push(recorded);
    const handler = handlers[`${recorded.method} ${recorded.path}`];
    const reply = handler ? await handler(recorded) : { status: 404, contentType: "application/problem+json", body: { title: "Not found" } };
    const body = typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body ?? {});
    res.writeHead(reply.status ?? 200, { "content-type": reply.contentType ?? "application/json" });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("fake control plane failed to bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve()))),
  };
}
