import {
  gateway,
  operation,
  record,
  splitGateway,
} from "@omniroute/open-sse/config/nativeGateways.ts";
import { issueJob, readJob, safeJobId, upstreamBody, type Job } from "@/lib/providers/gatewayJobs";
import { readRouteJsonBody } from "@/shared/middleware/bodySizeGuard";
import { getApiKeyRequestScope } from "@/app/api/v1/_helpers/apiKeyScope";
import { getProviderCredentialsWithQuotaPreflight } from "@/sse/services/auth";
import { enforceClientApiRouteAuth } from "@/shared/utils/clientApiRouteAuth";
import { enforceApiKeyPolicy } from "@/shared/utils/apiKeyPolicy";
import {
  resolveKeyConnectionScope,
  isKeyScopeBlockedCredentials,
} from "@/sse/services/keyConnectionScope";
import { isAllRateLimitedCredentials } from "./rateLimit";
import {
  recordSpecialtyCallLog,
  recordSpecialtyRequestUsage,
} from "@/lib/usage/specialtyRequestAccounting";
import { recordUnpricedBudgetUsage } from "@/domain/costRules";

function fail(message: string, status = 400) {
  return Response.json(
    { error: { message } },
    { status, headers: { "Cache-Control": "no-store" } }
  );
}
const secret = () => process.env.JWT_SECRET || process.env.API_KEY_SECRET || "";
const jobPaths = new Set(["videos", "3d", "media"]);

async function getAccount(
  request: Request,
  model: string,
  operationName: string,
  connection?: string
) {
  const rejection = await enforceClientApiRouteAuth(request);
  if (rejection) return rejection;
  const policy = await enforceApiKeyPolicy(request, model, {
    directModelDispatch: true,
    existingGatewayOperation: connection ? operationName : undefined,
  });
  if (policy.rejection) return policy.rejection;
  const scope = await resolveKeyConnectionScope(policy.apiKeyInfo);
  if (scope.rejection) return scope.rejection;
  const target = splitGateway(model);
  if (!target || target.name.includes("@"))
    return fail("Use a gateway/model identifier without a chat supplier alias");
  const path = operation(target.id, operationName);
  if (!path) return fail("This gateway does not support this operation", 422);
  if (connection && scope.allowedConnections && !scope.allowedConnections.includes(connection))
    return fail("Job unavailable", 404);
  const credentials = await getProviderCredentialsWithQuotaPreflight(
    target.id,
    null,
    connection ? [connection] : scope.allowedConnections,
    target.name,
    connection ? { forcedConnectionId: connection } : {}
  );
  if (!credentials || isKeyScopeBlockedCredentials(credentials))
    return fail("No eligible connection", 403);
  if (isAllRateLimitedCredentials(credentials)) return fail("Gateway unavailable", 429);
  const account = record(credentials);
  if (
    !account.apiKey ||
    !account.connectionId ||
    (connection && connection !== account.connectionId)
  )
    return fail("Connection unavailable", 503);
  return {
    target,
    path,
    connection: String(account.connectionId),
    key: String(policy.apiKeyInfo?.id || ""),
    authorization: "Bearer " + String(account.apiKey),
  };
}

function output(response: Response, download = false) {
  const type = (response.headers.get("content-type") || "application/octet-stream")
    .split(";")[0]
    .trim();
  const headers = new Headers({
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Type":
      /^(application\/json|audio\/[a-z0-9.+-]+|video\/[a-z0-9.+-]+|image\/(png|jpeg|webp|gif)|model\/gltf-binary)$/i.test(
        type
      )
        ? type
        : "application/octet-stream",
  });
  if (download) headers.set("Content-Disposition", "attachment");
  return new Response(response.body, { status: response.status, headers });
}

async function nativeResponse(
  response: Response,
  identity: Omit<Job, "id">,
  path: string,
  ticket?: string
) {
  if (!response.ok) {
    await response.body?.cancel();
    return fail(
      "Gateway returned HTTP " + response.status,
      response.status >= 400 ? response.status : 502
    );
  }
  if (!jobPaths.has(path)) return output(response);
  const payload = record(await response.json());
  const id = payload.id ?? payload.task_id;
  if (!ticket && !safeJobId(id)) return fail("No valid job ID in gateway response", 502);
  const token = ticket ?? issueJob({ ...identity, id: String(id) }, secret());
  const local = "/v1/gateway-jobs/" + token;
  // Never expose the vendor's polling endpoint as an authenticated client URL.
  delete payload.polling_url;
  delete payload.task_id;
  const source = splitGateway(identity.model)!;
  const prefix =
    source.config.base + "/" + path + "/" + encodeURIComponent(String(id)) + "/content";
  const result = JSON.stringify({ ...payload, id: token, polling_url: local }, (_key, value) => {
    if (typeof value === "string" && (value === prefix || value.startsWith(prefix + "?asset=")))
      return local + "/content" + value.slice(prefix.length);
    return value;
  });
  return new Response(result, {
    status: response.status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function tryGateway(
  request: Request,
  operationName: string,
  parsed?: unknown
): Promise<Response | null> {
  const type = request.headers.get("content-type") || "";
  const multipart = type.includes("multipart/form-data");
  if (parsed === undefined && !multipart && !type.includes("application/json")) return null;
  let form: FormData | undefined;
  let body: Record<string, unknown> = {};
  // The existing handler still owns the original body for all other providers.
  try {
    if (parsed instanceof FormData) form = parsed;
    else if (parsed !== undefined) body = record(parsed);
    else if (multipart) form = await request.clone().formData();
    else {
      const data = await readRouteJsonBody(request.clone(), (tooLarge) =>
        fail(tooLarge ? "Request too large" : "Invalid JSON", tooLarge ? 413 : 400)
      );
      if (data instanceof Response) return data;
      body = record(data);
    }
  } catch {
    return null;
  }
  const model = form?.get("model") ?? body.model;
  if (typeof model !== "string" || !splitGateway(model)) return null;
  const startTime = Date.now();
  const account = await getAccount(request, model, operationName);
  if (account instanceof Response) return account;
  const { target, path, connection, key, authorization } = account;
  if (jobPaths.has(path) && (!key || !secret()))
    return fail(
      "Async jobs require an authenticated client key and configured job encryption",
      403
    );
  if (form) form.set("model", target.name);
  try {
    const response = await fetch(target.config.base + "/" + path, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(600000)]),
      headers: {
        Authorization: authorization,
        ...(form ? {} : { "Content-Type": "application/json" }),
      },
      body: form ?? JSON.stringify(upstreamBody(target.id, path, body)),
    });
    if (response.ok && key) {
      const info = {
        apiKeyId: key,
        connectionId: connection,
        provider: target.id,
        model: target.name,
        endpoint: "/v1/" + operationName,
        startTime,
      };
      // Never treat upstream RUB amounts as USD. Keep unpriced requests in budget accounting.
      try {
        recordUnpricedBudgetUsage(key, info);
      } catch {
        console.warn("Gateway budget accounting unavailable");
      }
      await Promise.allSettled([recordSpecialtyRequestUsage(info), recordSpecialtyCallLog(info)]);
    }
    return await nativeResponse(
      response,
      { key, model, operation: operationName, connection, expires: Date.now() + 7 * 86400000 },
      path
    );
  } catch {
    return fail("Gateway request failed. Check the upstream job before retrying.", 502);
  }
}

export async function followGatewayJob(request: Request, token: string, download = false) {
  const auth = await getApiKeyRequestScope(request);
  if (auth.rejection) return auth.rejection;
  let job: Job;
  try {
    job = readJob(token, secret(), auth.apiKeyId || "");
  } catch {
    return fail("Job unavailable", 404);
  }
  const account = await getAccount(request, job.model, job.operation, job.connection);
  if (account instanceof Response) return account;
  const { target, path, authorization } = account;
  if (!gateway(target.id) || !jobPaths.has(path) || account.key !== job.key)
    return fail("Job unavailable", 404);
  let suffix = "/" + encodeURIComponent(job.id);
  if (download) {
    if (path === "media") return fail("Use the result URLs from the completed media job");
    const asset = new URL(request.url).searchParams.get("asset");
    if (asset && !safeJobId(asset)) return fail("Invalid asset");
    suffix += "/content" + (asset ? "?asset=" + encodeURIComponent(asset) : "");
  }
  try {
    const response = await fetch(target.config.base + "/" + path + suffix, {
      redirect: "error",
      cache: "no-store",
      headers: { Authorization: authorization },
      signal: AbortSignal.any([request.signal, AbortSignal.timeout(120000)]),
    });
    if (download && response.ok) return output(response, true);
    return await nativeResponse(response, job, path, token);
  } catch {
    return fail("Gateway result unavailable", 502);
  }
}
