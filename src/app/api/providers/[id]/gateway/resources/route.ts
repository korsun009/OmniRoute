import { requireManagementAuth } from "@/lib/api/requireManagementAuth";
import { getProviderConnectionById } from "@/lib/db/providers";
import { gatewayFetch } from "@/lib/providers/gatewayTransport";
import { gateway } from "@omniroute/open-sse/config/nativeGateways.ts";
import { resourcePath, readBoundedJson } from "@omniroute/open-sse/config/gatewayContracts.ts";
import {
  readRequestBodyWithLimit,
  RequestBodyTooLargeError,
} from "@/shared/middleware/bodySizeGuard";

const json = (data: unknown, status = 200) =>
  Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
async function upload(request: Request, voices: boolean) {
  const type = request.headers.get("content-type") || "";
  if (!type.startsWith("multipart/form-data;")) throw Error();
  const bytes = await readRequestBodyWithLimit(request, 51 * 1024 * 1024);
  const data = await new Response(bytes, { headers: { "Content-Type": type } }).formData();
  const body = new FormData();
  const field = voices ? "files" : "file";
  const files = data.getAll(field);
  if (!files.length || files.length > (voices ? 5 : 1)) throw Error();
  let size = 0;
  for (const file of files) {
    if (typeof file === "string" || !file.size || (voices && !file.type.startsWith("audio/")))
      throw Error();
    size += file.size;
    body.append(field, file);
  }
  if (size > 50 * 1024 * 1024) throw new RequestBodyTooLargeError(50 * 1024 * 1024);
  if (voices) {
    const name = data.get("name");
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 200 ||
      data.get("consent") !== "true"
    )
      throw Error();
    body.set("name", name.trim());
    body.set("consent", "true");
    for (const key of ["description", "labels", "remove_background_noise"]) {
      const value = data.get(key);
      if (typeof value === "string" && value.length <= 2048) body.set(key, value);
    }
  }
  return body;
}

async function handle(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const rejection = await requireManagementAuth(request, { alwaysRequireAuth: true });
  if (rejection) return rejection;
  const { method } = request;
  if (
    method !== "GET" &&
    (request.headers.get("x-omniroute-resource") !== "1" ||
      ["cross-site", "same-site"].includes(request.headers.get("sec-fetch-site") || ""))
  )
    return json({ error: "Dashboard request required" }, 403);
  const { id } = await params;
  const connection = await getProviderConnectionById(id);
  const provider = String(connection?.provider ?? "");
  const config = gateway(provider);
  if (!config || !connection?.apiKey) return json({ error: "Connection unavailable" }, 404);
  const q = new URL(request.url).searchParams;
  const kind = q.get("kind") || "",
    item = q.get("item") || "",
    action = q.get("action") || "";
  let path: string, body: BodyInit | undefined;
  const headers = new Headers({ Authorization: "Bearer " + connection.apiKey });
  try {
    path = resourcePath(provider, kind, method, item, action);
    if (method === "GET" && !item && !action && kind === "files") {
      const cursor = q.get("cursor");
      if (cursor && !/^[a-zA-Z0-9_-]{1,256}$/.test(cursor)) throw Error();
      if (provider === "polza" && cursor && !/^[1-9]\d{0,5}$/.test(cursor)) throw Error();
      path +=
        "?limit=30" +
        (cursor
          ? (provider === "routerai" ? "&after=" : "&page=") + encodeURIComponent(cursor)
          : "");
    }
    if (method === "POST" && !item) body = await upload(request, kind === "voices");
    if (action === "copy") {
      headers.set("Content-Type", "application/json");
      body = JSON.stringify({ copyId: crypto.randomUUID() });
    }
  } catch (e) {
    return e instanceof RequestBodyTooLargeError
      ? json({ error: "Upload too large" }, 413)
      : json({ error: "Invalid resource request" }, 400);
  }
  try {
    const result = await gatewayFetch(provider, id, config.base + "/" + path, {
      method,
      headers,
      body,
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
    });
    if (!result.ok) {
      void result.body?.cancel();
      return json(
        { error: "Provider HTTP " + result.status },
        result.status >= 400 ? result.status : 502
      );
    }
    if (action === "content")
      return new Response(result.body, {
        headers: {
          "Content-Disposition": "attachment",
          "Content-Type": "application/octet-stream",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    if (result.status === 204 || result.headers.get("content-length") === "0")
      return json({ ok: true });
    if (method === "DELETE") {
      void result.body?.cancel();
      return json({ ok: true });
    }
    return json(await readBoundedJson(result, 4 * 1024 * 1024, true));
  } catch {
    return json({ error: "Gateway unavailable" }, 502);
  }
}
export { handle as GET, handle as POST, handle as PATCH, handle as DELETE };
