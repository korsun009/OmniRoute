import type { RegistryEntry } from "../../shared.ts";

// The live per-connection catalog is authoritative. Keep a minimal offline seed.
export const aitunnelProvider: RegistryEntry = {
  id: "aitunnel",
  alias: "aitunnel",
  format: "openai",
  executor: "default",
  baseUrl: "https://api.aitunnel.ru/v1/chat/completions",
  authType: "apikey",
  authHeader: "bearer",
  passthroughModels: true,
  models: [{ id: "gpt-4o-mini", name: "gpt-4o-mini" }],
};
