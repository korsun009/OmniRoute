import { record } from "./nativeGateways.ts";

type Fields = Record<string, unknown>;
const validId = (s: string) => /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(s);
const validPrice = (v: unknown): v is number =>
  typeof v === "number" && Number.isFinite(v) && v >= 0;
export function gatewayUsage(
  id: string,
  raw: unknown,
  rate = Number(process.env.OMNIROUTE_RUB_PER_USD)
): Fields {
  const { cost, ...usage } = record(raw);
  const rub = usage.cost_rub ?? (id !== "proxyapi" ? cost : undefined);
  if (validPrice(rub)) {
    usage.cost_rub = rub;
    const usd = rub / rate;
    if (!validPrice(usage.cost_usd) && validPrice(rate) && rate > 0 && validPrice(usd))
      usage.cost_usd = usd;
  }
  return usage;
}

export async function readBoundedJson(
  response: Response,
  limit = 4 * 1024 * 1024,
  allowList = false
): Promise<Fields> {
  const r = response.body?.getReader();
  if (!r) throw Error("Missing JSON");
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    if (Number(response.headers.get("content-length")) > limit) throw Error("Response too large");
    for (;;) {
      const { done, value } = await r.read();
      if (done) break;
      size += value.length;
      if (size > limit) throw Error("Response too large");
      chunks.push(value);
    }
  } catch (e) {
    void r.cancel().catch(() => undefined);
    throw e;
  } finally {
    r.releaseLock();
  }
  const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  if (allowList && Array.isArray(parsed)) return { data: parsed };
  if (!parsed || Array.isArray(parsed) || typeof parsed !== "object")
    throw Error("Invalid JSON response");
  return record(parsed);
}
function normalizeUsage(id: string, obj: Fields, rate?: number) {
  for (const parent of [obj, record(obj.response), record(obj.message)]) {
    if (parent.usage && typeof parent.usage === "object")
      parent.usage = gatewayUsage(id, parent.usage, rate);
  }
  return obj;
}
function normalizeLine(id: string, line: string, rate?: number) {
  if (!line.startsWith("data:") || !line.includes('"usage"')) return line;
  const data = line.slice(5).trim();
  if (!data.startsWith("{")) return line;
  try {
    const result = normalizeUsage(id, JSON.parse(data), rate);
    return (
      (line.startsWith("data: ") ? "data: " : "data:") +
      JSON.stringify(result) +
      (line.endsWith("\r") ? "\r" : "")
    );
  } catch {
    // Preserve multi-line event fragments for the existing SSE parser.
    return line;
  }
}
// Adapt billing before the common OpenAI pipeline interprets a bare usage.cost as USD.
export async function normalizeGatewayResult(
  id: string,
  response: Response,
  rate?: number
): Promise<Response> {
  if (!response.ok || !response.body) return response;
  const headers = new Headers(response.headers);
  const type = headers.get("content-type") || "";
  for (const k of ["content-length", "content-encoding", "etag", "content-md5"]) headers.delete(k);
  const opts = { status: response.status, statusText: response.statusText, headers };
  if (type.includes("application/json")) {
    const result = normalizeUsage(id, await readBoundedJson(response, 64 * 1024 * 1024), rate);
    return Response.json(result, opts);
  }
  if (!type.includes("text/event-stream")) return response;
  let pending = "";
  const stream = response.body
    .pipeThrough(new TextDecoderStream())
    .pipeThrough(
      new TransformStream<string, string>({
        transform(chunk, c) {
          const lines = (pending + chunk).split("\n");
          pending = lines.pop() || "";
          if (pending.length > 32 * 1024 * 1024) throw Error("Oversized event");
          for (const line of lines) c.enqueue(normalizeLine(id, line, rate) + "\n");
        },
        flush(c) {
          if (pending) c.enqueue(normalizeLine(id, pending, rate));
        },
      })
    )
    .pipeThrough(new TextEncoderStream());
  return new Response(stream, opts);
}
export function downloadSuffix(path: string, q: URLSearchParams) {
  if (!["videos", "3d"].includes(path)) throw Error("No content handler");
  if (!q.size) return "/content";
  const key = path === "videos" ? "index" : "asset";
  const value = q.get(key) ?? "";
  if (q.size !== 1 || !(key === "index" ? /^(0|[1-9][0-9]{0,3})$/.test(value) : validId(value)))
    throw Error("Invalid content selector");
  return "/content?" + key + "=" + encodeURIComponent(value);
}

export function localizeJob<T extends Fields>(
  payload: T,
  endpoint: string,
  sourceId: string,
  token: string
): T & { id: string; polling_url: string } {
  const local = "/v1/gateway-jobs/" + token;
  const upstream = endpoint + "/" + encodeURIComponent(sourceId);
  const path = endpoint.split("/").pop()!;
  const result = { ...payload, id: token, polling_url: local };
  delete result.task_id;
  delete result.taskId;
  return JSON.parse(
    JSON.stringify(result, (_key, v) => {
      if (typeof v !== "string") return v;
      if (v === upstream) return local;
      if (v !== upstream + "/content" && !v.startsWith(upstream + "/content?")) return v;
      return local + downloadSuffix(path, new URL(v).searchParams);
    })
  );
}
export function operationBody(raw: unknown) {
  const input = record(raw);
  if (
    Object.keys(input).some((k) => !["operation", "params", "async"].includes(k)) ||
    typeof input.operation !== "string" ||
    !validId(input.operation)
  )
    throw Error("Unsupported operation");
  if (input.params !== undefined && record(input.params) !== input.params)
    throw Error("Invalid operation parameters");
  if (input.async !== undefined && typeof input.async !== "boolean") throw Error("Invalid mode");
  return { operation: input.operation, params: record(input.params), async: input.async ?? true };
}
// Authenticated admin surface only. No caller-supplied paths, hosts or HTTP methods.
export function resourcePath(id: string, kind: string, method: string, item = "", action = "") {
  if (item && !validId(item)) throw Error("Invalid resource ID");
  const op = method + " " + (item ? "item" : "list") + " " + action;
  const key = encodeURIComponent(item);
  if (id === "routerai" && kind === "files") {
    if (["GET list ", "POST list "].includes(op)) return "files";
    if (["GET item ", "DELETE item "].includes(op)) return "files/" + key;
    if (op === "GET item content") return "files/" + key + "/content";
  }
  if (id === "polza" && kind === "files") {
    if (op === "GET list ") return "storage/files";
    if (op === "POST list ") return "storage/upload";
    if (op === "GET list stats") return "storage/stats";
    if (["GET item ", "DELETE item "].includes(op)) return "storage/files/" + key;
    if (["PATCH item keep", "POST item copy"].includes(op))
      return "storage/files/" + key + "/" + action;
  }
  if (id === "polza" && kind === "voices") {
    if (["GET list ", "POST list "].includes(op)) return "media/voices";
    if (op === "DELETE item ") return "media/voices/" + key;
  }
  throw Error("Unsupported resource operation");
}

export async function routerEdit(input: FormData | Fields, model: string) {
  const data: Fields = { model };
  const refs: unknown[] = [];
  async function reference(file: unknown) {
    if (typeof file === "string" && /^rai_file_[\w-]+$/.test(file))
      return { type: "file", file: { file_id: file } };
    let url: string;
    if (
      file instanceof Blob &&
      /^image\/(png|jpeg|webp|gif)$/.test(file.type) &&
      file.size <= 20 * 1024 * 1024
    )
      url =
        "data:" + file.type + ";base64," + Buffer.from(await file.arrayBuffer()).toString("base64");
    else if (
      typeof file === "string" &&
      /^(https:\/\/|data:image\/(png|jpeg|webp|gif);base64,)/.test(file)
    )
      url = file;
    else if (
      typeof record(record(file).image_url).url === "string" ||
      typeof record(record(file).file).file_id === "string"
    )
      return file;
    else throw Error("Invalid input image");
    return { type: "image_url", image_url: { url } };
  }
  const entries = input instanceof FormData ? input.entries() : Object.entries(input);
  for (const [k, v] of entries) {
    if (k === "image" || k === "image[]" || k === "images" || k === "input_references") {
      for (const f of Array.isArray(v) ? v : [v]) refs.push(await reference(f));
    } else if (k === "mask") data.mask = await reference(v);
    else if (k !== "model" && !["__proto__", "prototype", "constructor"].includes(k))
      data[k] = k === "n" ? Number(v) : v;
  }
  if (!refs.length) throw Error("Missing image");
  return { ...data, input_references: refs };
}
