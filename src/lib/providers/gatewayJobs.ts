import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { splitGateway, type GatewayId } from "../../../open-sse/config/nativeGateways.ts";

export type Job = {
  connection: string;
  key: string;
  model: string;
  operation: string;
  id: string;
  expires: number;
};
export function safeJobId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(id);
}
function jobKey(secret: string) {
  if (!secret) throw Error("No ticket encryption key");
  return createHash("sha256").update("omniroute/gateway-job/v1\0").update(secret).digest();
}
// Opaque, stateless owner binding. No vendor key or user-specified URL in a ticket.
export function issueJob(job: Job, secret: string) {
  if (!safeJobId(job.id) || !job.key || !job.connection) throw Error("Invalid job identity");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", jobKey(secret), iv);
  return Buffer.concat([
    iv,
    cipher.update(JSON.stringify(job)),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}
export function readJob(token: string, secret: string, key: string) {
  if (!/^[a-zA-Z0-9_-]{40,3000}$/.test(token)) throw Error("Invalid ticket");
  const bytes = Buffer.from(token, "base64url");
  if (bytes.toString("base64url") !== token) throw Error("Invalid encoding");
  const decipher = createDecipheriv("aes-256-gcm", jobKey(secret), bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(-16));
  const job: Job = JSON.parse(
    Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString()
  );
  if (!key || job.key !== key || !safeJobId(job.id) || job.expires <= Date.now())
    throw Error("Invalid job");
  return job;
}
export function upstreamBody(
  id: GatewayId,
  path: string,
  body: Record<string, unknown>
): Record<string, unknown> {
  const target = splitGateway(body.model);
  if (!target || target.id !== id) throw Error("Invalid model");
  const { model, ...rest } = body;
  void model;
  if (id === "polza" && path === "media") {
    const { input, async = true, user, provider, ...options } = rest;
    return {
      model: target.name,
      input: input ?? options,
      async,
      ...(provider ? { provider } : {}),
      ...(user ? { user } : {}),
    };
  }
  if (id === "routerai" && path === "chat/completions" && !rest.messages) {
    const { prompt, ...options } = rest;
    return {
      model: target.name,
      modalities: ["text", "audio"],
      messages: [{ role: "user", content: prompt }],
      ...options,
    };
  }
  return { ...rest, model: target.name };
}
