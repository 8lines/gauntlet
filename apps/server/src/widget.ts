import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import fastifyStatic from "@fastify/static";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { injectBasePath } from "./base-path.js";
import type { StaticTargetConfig } from "./static-target-provider.js";

export interface WidgetOptions {
  readonly enabled: boolean;
  /** Directory containing index.html, loader.js and optional assets/. Required when enabled. */
  readonly dir?: string;
}

export interface WidgetConfigDocument {
  readonly targets: Readonly<Record<string, readonly string[]>>;
}

const HASHED_ASSET = /^.+-[A-Za-z0-9_-]{8,}\.([A-Za-z0-9]+)$/;

/**
 * Shared with `app.ts`'s dashboard static handler. Defined here — the module
 * `app.ts` imports `registerWidget` from — so both can import one literal
 * without an import cycle.
 */
export const FRAME_ANCESTORS_NONE = "frame-ancestors 'none'";

/**
 * The document policy of Gauntlet's own HTML, completed by a `frame-ancestors` directive. The
 * built dashboard and widget load only their own hashed scripts, styles and fonts and call only
 * their own origin, without inline scripts or eval. Styles allow `'unsafe-inline'` because the
 * Radix UI scroll lock injects a `<style>` element at runtime.
 */
export const DOCUMENT_POLICY = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
  + "connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'";

/** The complete `Content-Security-Policy` of an HTML response that the given frame policy may embed. */
export function contentSecurityPolicy(framePolicy: string): string {
  return `${DOCUMENT_POLICY}; ${framePolicy}`;
}

function widgetFilesMissing(): TypeError {
  return new TypeError("Widget files are missing");
}

function invalidWidgetOptions(): TypeError {
  return new TypeError("Invalid widget options");
}

export function widgetConfigDocument(targets: readonly StaticTargetConfig[]): WidgetConfigDocument {
  const entries: Record<string, readonly string[]> = {};
  for (const target of targets) {
    if (target.widget !== undefined) entries[target.id] = target.widget.origins;
  }
  return Object.freeze({ targets: Object.freeze(entries) });
}

export function widgetFramePolicy(targets: readonly StaticTargetConfig[]): string {
  const origins = [...new Set(targets.flatMap((target) => target.widget?.origins ?? []))].sort();
  return origins.length === 0 ? FRAME_ANCESTORS_NONE : `frame-ancestors ${origins.join(" ")}`;
}

interface CachedFile {
  readonly body: Buffer;
  readonly etag: string;
}

async function regularFile(path: string, transform?: (text: string) => string): Promise<CachedFile> {
  if (!(await lstat(path)).isFile()) throw widgetFilesMissing();
  const original = await readFile(path);
  const body = transform === undefined ? original : Buffer.from(transform(original.toString("utf8")), "utf8");
  return { body, etag: `"${createHash("sha256").update(body).digest("base64url")}"` };
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

function sendCached(
  request: FastifyRequest,
  reply: FastifyReply,
  file: CachedFile,
  headers: Readonly<Record<string, string>>,
): FastifyReply {
  reply.headers({ ...headers, "cache-control": "no-cache", etag: file.etag });
  if (request.headers["if-none-match"] === file.etag) return reply.code(304).send();
  return reply.send(file.body);
}

export async function registerWidget(
  app: FastifyInstance,
  options: WidgetOptions,
  targets: readonly StaticTargetConfig[],
  basePath = "",
): Promise<void> {
  if (typeof options.enabled !== "boolean") throw invalidWidgetOptions();
  if (!options.enabled) return;
  if (options.dir === undefined) throw widgetFilesMissing();
  let root: string;
  let panel: CachedFile;
  let loader: CachedFile;
  try {
    root = resolve(options.dir);
    // The panel's own asset URLs are relative to `<basePath>/widget/`; its API client and links
    // read the base path from the injected meta element.
    panel = await regularFile(
      resolve(root, "index.html"),
      basePath === "" ? undefined : (html) => injectBasePath(html, basePath, { baseHref: false }),
    );
    loader = await regularFile(resolve(root, "loader.js"));
  } catch {
    throw widgetFilesMissing();
  }

  const framePolicy = widgetFramePolicy(targets);
  const config = JSON.stringify(widgetConfigDocument(targets));

  app.get("/widget/loader.js", (request, reply) => sendCached(request, reply, loader, {
    "content-type": "text/javascript; charset=utf-8",
    "cross-origin-resource-policy": "cross-origin",
    "x-content-type-options": "nosniff",
  }));
  app.get("/widget/", (request, reply) => sendCached(request, reply, panel, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": contentSecurityPolicy(framePolicy),
  }));
  app.get("/widget/config.json", (_request, reply) => reply
    .header("cache-control", "no-cache")
    .type("application/json; charset=utf-8")
    .send(config));

  const assets = resolve(root, "assets");
  if (await isDirectory(assets)) {
    await app.register(fastifyStatic, {
      root: assets,
      prefix: "/widget/assets/",
      decorateReply: false,
      wildcard: false,
      index: false,
      cacheControl: false,
      setHeaders: (reply, path) => {
        const name = relative(assets, path).split(sep).join("/");
        const hashed = HASHED_ASSET.exec(name);
        reply.header(
          "cache-control",
          hashed !== null && hashed[1]!.toLowerCase() !== "html"
            ? "public, max-age=31536000, immutable"
            : "no-cache",
        );
        if (name.toLowerCase().endsWith(".html")) {
          reply.header("content-security-policy", contentSecurityPolicy(FRAME_ANCESTORS_NONE));
        }
      },
    });
  }
}
