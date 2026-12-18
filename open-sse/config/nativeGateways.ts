/** Fixed destinations. Never derive origins or callback URLs from request data. */
const services = {
  routerai: {
    name: "RouterAI",
    base: "https://routerai.ru/api/v1",
    balance: "https://routerai.ru/api/v1/credits",
  },
  polza: {
    name: "Polza.ai",
    base: "https://polza.ai/api/v1",
    balance: "https://polza.ai/api/v2/balance",
  },
  proxyapi: {
    name: "ProxyAPI",
    base: "https://api.proxyapi.ru/v1",
    balance: "https://api.proxyapi.ru/proxyapi/balance",
  },
  aitunnel: {
    name: "AITUNNEL",
    base: "https://api.aitunnel.ru/v1",
    balance: "https://api.aitunnel.ru/v1/aitunnel/balance",
  },
} as const;
export type GatewayId = keyof typeof services;
export function gateway(id: unknown) {
  return typeof id === "string" && Object.hasOwn(services, id)
    ? services[id as GatewayId]
    : undefined;
}
export function splitGateway(model: unknown) {
  if (typeof model !== "string") return;
  const slash = model.indexOf("/");
  if (slash < 1) return;
  const id = model.slice(0, slash) as GatewayId;
  const config = gateway(id);
  const name = model.slice(slash + 1);
  if (config && name) return { id, config, name };
}
type Row = Record<string, unknown>;
export function record(value: unknown): Row {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {};
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

const supplierPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:+ /-]{0,95}$/;
// Admit the base ID against the live catalog while retaining the selector
// on the execution ID. Never reinterpret versioned names or arbitrary options.
export function supplierModel(id: string, model: string) {
  if (!gateway(id) || id === "proxyapi") return model;
  const marker = model.indexOf("@");
  if (marker < 1 || !/^@provider=[^@&#?]+$/.test(model.slice(marker))) return model;
  const alias = new URLSearchParams(model.slice(marker + 1)).get("provider");
  return alias && alias === alias.trim() && supplierPattern.test(alias)
    ? model.slice(0, marker)
    : model;
}
export function supplierList(input: unknown) {
  const values = strings(input);
  if (
    !Array.isArray(input) ||
    values.length !== input.length ||
    values.length > 32 ||
    new Set(values).size !== values.length ||
    values.some((v) => !supplierPattern.test(v) || v !== v.trim())
  )
    throw new Error("Invalid or duplicate supplier");
  return values;
}
export function gatewayBalance(payload: unknown): number | undefined {
  const root = record(payload);
  const data = { ...root, ...record(root.data) };
  function amount(value: unknown) {
    if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const value = amount(data.available ?? data.balance ?? data.credits ?? data.amount);
  if (value !== undefined) return value;
  const total = amount(data.total_credits),
    usage = amount(data.total_usage);
  return total !== undefined && usage !== undefined ? amount(total - usage) : undefined;
}
export function supplierChoices(id: string, payload: unknown) {
  const root = record(payload);
  const data = record(root.data);
  if (root.preferences === false) return [];
  const choices: { id: string; name: string; price?: string }[] = [];
  const rows = data.endpoints ?? root.providers ?? root.endpoints ?? data.providers;
  if (!Array.isArray(rows)) return [];
  for (const item of rows) {
    const row = record(item);
    const key =
      id === "routerai"
        ? row.tag
        : id === "aitunnel"
          ? row.slug
          : (row.provider_name ?? row.name ?? row.provider);
    if (typeof key !== "string" || !supplierPattern.test(key) || choices.some((c) => c.id === key))
      continue;
    const cost =
      row.prompt_cost ??
      (record(row.pricing).prompt_per_million != null
        ? Number(record(row.pricing).prompt_per_million)
        : undefined) ??
      (record(row.pricing).prompt != null ? Number(record(row.pricing).prompt) * 1e6 : undefined);
    choices.push({
      id: key,
      name: String(row.provider_name ?? row.name ?? key),
      ...(Number.isFinite(cost) ? { price: String(cost) } : {}),
    });
  }
  return choices;
}

/** Restrict all retries to the approved set. Never re-submit a possibly billed request here. */
export function routeSuppliers(id: string, body: Row, rules: unknown): Row {
  const wire = String(body.model ?? "");
  const marker = wire.indexOf("@");
  const name = marker < 0 ? wire : wire.slice(0, marker);
  const params = new URLSearchParams(marker < 0 ? "" : wire.slice(marker + 1));
  const table = record(rules);
  const selected = Object.hasOwn(table, name) ? supplierList(table[name]) : [];
  const alias = params.get("provider");
  if (
    alias !== null &&
    (params.getAll("provider").length !== 1 || (selected.length && !selected.includes(alias)))
  )
    throw new Error("Supplier conflicts with the model policy");
  const list = alias !== null ? supplierList([alias]) : selected;
  if (!list.length) return body;
  if (id === "proxyapi" || !gateway(id))
    throw new Error("This gateway does not support supplier selection");
  if (params.has("allow_fallbacks") && params.get("allow_fallbacks") !== "false")
    throw new Error("Supplier fallback outside the list is disabled");
  params.delete("provider");
  params.delete("allow_fallbacks");
  if (params.size && id === "aitunnel") throw new Error("Unsupported AITUNNEL alias");
  const provider = { ...record(body.provider) };
  for (const key of ["sort", "ignore", "order", "only", "allow_fallbacks"]) delete provider[key];
  return {
    ...body,
    model: name + (params.size ? "@" + params.toString() : ""),
    provider: {
      ...provider,
      only: list,
      order: list,
      allow_fallbacks: id === "polza" && list.length > 1,
    },
  };
}

const endpointTypes: Record<string, string> = {
  text: "chat",
  chat: "chat",
  image: "images",
  video: "videos",
  audio: "audio-speech",
  speech: "audio-speech",
  transcription: "audio-transcriptions",
  embeddings: "embeddings",
  embedding: "embeddings",
  music: "music",
  "3d": "3d",
  rerank: "rerank",
  decisions: "decisions",
  moderation: "moderations",
  moderations: "moderations",
  classification: "decisions",
  stt: "audio-transcriptions",
  tts: "audio-speech",
  images: "images",
  videos: "videos",
  transcriptions: "audio-transcriptions",
};
export function gatewayModels(id: string, payload: unknown, index?: unknown) {
  const groups = new Map<string, string[]>();
  if (id === "aitunnel")
    for (const [group, rows] of Object.entries(record(index))) {
      if (!Object.hasOwn(endpointTypes, group) && group !== "chat") continue;
      for (const name of Object.keys(record(rows)))
        groups.set(name, [...(groups.get(name) ?? []), group]);
    }
  const root = record(payload);
  const data = Array.isArray(payload) ? payload : (root.data ?? root.models);
  if (!gateway(id) || !Array.isArray(data)) return [];
  return data.flatMap((value) => {
    const row = record(value);
    const name = typeof value === "string" ? value : (row.id ?? row.model);
    if (typeof name !== "string" || !name.trim()) return [];
    const architecture = record(row.architecture);
    const outputs = strings(architecture.output_modalities ?? row.output_modalities);
    const declared = strings(row.endpoints);
    const kind = String(row.type ?? row.group ?? "text");
    const indexed = groups.get(name);
    // ProxyAPI's generic listing can contain nothing except id, owned_by and timestamps.
    const leaf = name.toLowerCase().split("/").pop() || "";
    const inferred =
      id === "proxyapi" && !outputs.length && !row.type && !declared.length
        ? ([
            [/^(?:gpt-image|chatgpt-image|dall-e|imagen-|flux-|nano-banana)/, "image"],
            [/^(?:sora-|veo-|seedance-|kling-|wan-)/, "video"],
            [/embedding/, "embeddings"],
            [/whisper|transcribe/, "transcription"],
            [/(?:^|-)tts(?:-|$)/, "speech"],
            [/-decisions$/, "decisions"],
          ] as const)
        : [];
    const hint = inferred.find(([pattern]) => pattern.test(leaf))?.[1];
    const modes =
      indexed ??
      (hint ? [hint] : undefined) ??
      (declared.length && kind !== "chat" && Object.hasOwn(endpointTypes, kind)
        ? [kind]
        : outputs.length
          ? outputs
          : [kind]);
    const supported = new Set(
      modes.filter((m) => Object.hasOwn(endpointTypes, m)).map((m) => endpointTypes[m])
    );
    if (declared.some((e) => e.endsWith("/chat/completions"))) supported.add("chat");
    if (declared.some((e) => e.endsWith("/responses"))) supported.add("responses");
    if (name.includes("lyria") && id === "routerai") supported.add("music");
    if (!supported.size) supported.add("chat");
    return [
      {
        ...row,
        id: name,
        name: typeof row.name === "string" ? row.name : name,
        supportedEndpoints: [...supported],
        endpointCapabilitySource:
          indexed || outputs.length || declared.length
            ? "declared"
            : hint
              ? "inferred"
              : "defaulted",
        supportsVision:
          strings(architecture.input_modalities).includes("image") || row.supportsVision === true,
      },
    ];
  });
}
const common = ["embeddings", "images/generations", "audio/speech", "audio/transcriptions"];
const endpoints: Record<GatewayId, Record<string, string>> = {
  routerai: {
    "images/generations": "images",
    "images/edits": "images",
    "videos/generations": "videos",
    "3d/generations": "3d",
    music: "chat/completions",
    rerank: "rerank",
    decisions: "decisions",
  },
  polza: {
    "videos/generations": "media",
    "3d/generations": "media",
    music: "media",
    "audio/translations": "audio/translations",
    "images/upscale": "upscale/generations",
    systemone: "systemone",
  },
  proxyapi: {
    "videos/generations": "videos",
    "images/edits": "images/edits",
    decisions: "decisions",
  },
  aitunnel: {
    "videos/generations": "videos",
    "images/edits": "images/edits",
    moderations: "moderations",
    rerank: "rerank",
    decisions: "decisions",
  },
};
export function operation(id: GatewayId, path: string): string | undefined {
  const map = endpoints[id];
  if (map && Object.hasOwn(map, path)) return map[path];
  return gateway(id) && common.includes(path) ? path : undefined;
}
