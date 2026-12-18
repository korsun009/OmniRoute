import type { RegistryEntry } from "../../shared.ts";

// The live per-connection catalog is authoritative. Keep a minimal offline seed.
export const proxyapiProvider: RegistryEntry = {
  id: "proxyapi",
  alias: "proxyapi",
  format: "openai",
  executor: "default",
  baseUrl: "https://api.proxyapi.ru/v1/chat/completions",
  authType: "apikey",
  authHeader: "bearer",
  passthroughModels: true,
  models: [{ id: "openai/gpt-5-mini", name: "gpt-5-mini" }],
};
