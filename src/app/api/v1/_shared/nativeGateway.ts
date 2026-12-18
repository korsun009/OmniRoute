import {
  routerEdit,
  gatewayUsage,
  localizeJob,
  operationBody,
  readBoundedJson,
  downloadSuffix,
} from "@omniroute/open-sse/config/gatewayContracts.ts";
import { gatewayFetch } from "@/lib/providers/gatewayTransport";
import { claimGatewayReceipt } from "@/lib/db/gatewayReceipts";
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
import { isAllRateLimitedCredentials, rateLimitedProviderResponse } from "./rateLimit";
import {
  recordSpecialtyCallLog,
  recordSpecialtyRequestUsage,
} from "@/lib/usage/specialtyRequestAccounting";
import { recordCost, recordUnpricedBudgetUsage } from "@/domain/costRules";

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
  const paidChild = connection && request.method === "POST";
  const policyRequest = paidChild
    ? new Request(new URL("/v1/" + operationName, request.url), {
        method: "POST",
        headers: request.headers,
      })
    : request;
  const policy = await enforceApiKeyPolicy(policyRequest, model, {
    directModelDispatch: true,
    existingGatewayOperation: connection && !paidChild ? operationName : undefined,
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
  if (isAllRateLimitedCredentials(credentials))
    return rateLimitedProviderResponse(target.id, credentials);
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
    supplierRules: record(record(account.providerSpecificData).gatewaySuppliers),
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

function upstreamError(response: Response) {
  void response.body?.cancel().catch(() => undefined);
  const failure = fail(
    "Gateway returned HTTP " + response.status,
    response.status >= 400 ? response.status : 502
  );
  const retry = response.headers.get("retry-after");
  if (retry && /^\d{1,8}$/.test(retry)) failure.headers.set("Retry-After", retry);
  return failure;
}

async function nativeResponse(
  response: Response,
  identity: Omit<Job, "id">,
  path: string,
  startTime: number,
  existing?: { token: string; id: string }
) {
  if (!response.ok) return upstreamError(response);
  const source = splitGateway(identity.model)!;
  const expectedJob = jobPaths.has(path);
  const json = expectedJob || response.headers.get("content-type")?.includes("application/json");
  const payload = json
    ? await readBoundedJson(response, expectedJob ? 8 * 1024 * 1024 : 64 * 1024 * 1024)
    : {};
  const id = payload.taskId ?? payload.task_id ?? payload.id ?? existing?.id;
  const asyncJob =
    expectedJob ||
    !!existing ||
    (source.id === "polza" &&
      ((path === "images/generations" && !!(payload.taskId || payload.task_id)) ||
        (path === "audio/transcriptions" && !!id && !!payload.status)));
  if (asyncJob && (!identity.key || !secret())) return fail("Job credentials required", 403);
  if (asyncJob && (!safeJobId(id) || (existing && id !== existing.id)))
    return fail("Unexpected gateway job ID", 502);
  const usage = gatewayUsage(source.id, payload.usage);
  if (payload.usage) payload.usage = usage;
  if (identity.key) {
    const info = {
      apiKeyId: identity.key,
      connectionId: identity.connection,
      provider: source.id,
      model: source.name,
      endpoint: "/v1/" + identity.operation,
      startTime,
    };
    const usd =
      typeof usage.cost_usd === "number" && Number.isFinite(usage.cost_usd) && usage.cost_usd >= 0
        ? usage.cost_usd
        : null;
    try {
      const priced =
        usd !== null &&
        (!asyncJob ||
          !payload.status ||
          ["completed", "succeeded", "success", "done"].includes(
            String(payload.status).toLowerCase()
          ));
      if (priced && (!asyncJob || claimGatewayReceipt({ ...identity, id: String(id) }))) {
        recordCost(identity.key, usd, { ...info, tokens: usage, success: true });
        await recordSpecialtyRequestUsage({ ...info, tokens: usage, calculatedCostUsd: usd });
      } else if (!existing && !priced) {
        recordUnpricedBudgetUsage(identity.key, info);
        await recordSpecialtyRequestUsage({ ...info, tokens: usage });
      }
    } catch {
      console.warn("Gateway budget accounting unavailable");
    }
    if (!existing) await recordSpecialtyCallLog(info).catch(() => undefined);
  }
  if (!json) return output(response);
  const result = asyncJob
    ? localizeJob(
        payload,
        source.config.base + "/" + path,
        String(id),
        existing?.token ?? issueJob({ ...identity, id: String(id) }, secret())
      )
    : payload;
  return Response.json(result, {
    status: response.status,
    headers: { "Cache-Control": "no-store" },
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
  if (
    jobPaths.has(path) &&
    ["callback_url", "webhook_url", "webhook", "callbackUrl", "webhookUrl"].some(
      (k) => form?.has(k) || k in body
    )
  )
    return fail("Use the job polling URL instead of external callbacks");
  if (target.id === "routerai" && operationName === "images/edits") {
    try {
      body = await routerEdit(form ?? body, model);
      form = undefined;
    } catch {
      return fail("Expected an image or input_references for RouterAI");
    }
  }
  if (form) form.set("model", target.name);
  try {
    const response = await gatewayFetch(
      target.id,
      connection,
      (target.id === "polza" && path === "images/generations"
        ? target.config.base.replace(/v1$/, "v2")
        : target.config.base) +
        "/" +
        path,
      {
        method: "POST",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(600000)]),
        headers: {
          Authorization: authorization,
          ...(form ? {} : { "Content-Type": "application/json" }),
        },
        body: form ?? JSON.stringify(upstreamBody(target.id, path, body)),
      },
      key
    );
    return await nativeResponse(
      response,
      { key, model, operation: operationName, connection, expires: Date.now() + 7 * 86400000 },
      path,
      startTime
    );
  } catch {
    return fail("Gateway request failed. Check the upstream job before retrying.", 502);
  }
}

export async function followGatewayJob(
  request: Request,
  token: string,
  download: boolean | "operations" | "analysis" = false
) {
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
  const { target, authorization } = account;
  if (new URL(request.url).pathname.includes("/videos/") && job.operation !== "videos/generations")
    return fail("Job unavailable", 404);
  const path =
    target.id === "polza" && account.path === "images/generations" ? "media" : account.path;
  const transcription = target.id === "polza" && path === "audio/transcriptions";
  if (!gateway(target.id) || (!jobPaths.has(path) && !transcription) || account.key !== job.key)
    return fail("Job unavailable", 404);
  const operations = download === "operations";
  if (operations && (path !== "media" || target.id !== "polza"))
    return fail("No follow-up operations for this gateway", 422);
  let suffix = "/" + encodeURIComponent(job.id);
  let body: string | undefined;
  let analysisModel = "";
  if (download === "analysis") {
    if (!transcription || request.method !== "POST")
      return fail("Analysis requires a Polza transcription", 422);
    const raw = await readRouteJsonBody(request, (large) =>
      fail(large ? "Request too large" : "Invalid JSON", large ? 413 : 400)
    );
    if (raw instanceof Response) return raw;
    const data = record(raw);
    const analysis = splitGateway(data.model);
    if (
      !analysis ||
      analysis.id !== "polza" ||
      !analysis.name ||
      analysis.name.includes("@") ||
      !Array.isArray(data.messages) ||
      !data.messages.length
    )
      return fail("Specify a polza/model and messages");
    if (Object.hasOwn(account.supplierRules, analysis.name))
      return fail("This analysis method cannot enforce a supplier pin", 422);
    // Both the transcription and the new chat model must be allowed on the same connection.
    analysisModel = String(data.model);
    const chatRequest = new Request(new URL("/v1/chat/completions", request.url), {
      method: "POST",
      headers: request.headers,
    });
    const chat = await enforceApiKeyPolicy(chatRequest, analysisModel, {
      directModelDispatch: true,
    });
    if (chat.rejection) return chat.rejection;
    const scope = await resolveKeyConnectionScope(chat.apiKeyInfo);
    if (scope.rejection) return scope.rejection;
    if (
      chat.apiKeyInfo?.id !== job.key ||
      (scope.allowedConnections && !scope.allowedConnections.includes(job.connection))
    )
      return fail("Job unavailable", 404);
    body = JSON.stringify({
      model: analysis.name,
      messages: data.messages,
      temperature: data.temperature,
      max_tokens: data.max_tokens,
    });
    suffix += "/analysis";
  } else if (operations) {
    suffix += "/operations";
    if (request.method === "POST") {
      const raw = await readRouteJsonBody(request, (large) =>
        fail(large ? "Request too large" : "Invalid JSON", large ? 413 : 400)
      );
      if (raw instanceof Response) return raw;
      try {
        body = JSON.stringify(operationBody(raw));
      } catch {
        return fail("Invalid operation parameters");
      }
    }
  } else if (download) {
    try {
      suffix += downloadSuffix(path, new URL(request.url).searchParams);
    } catch {
      return fail("Invalid content selector");
    }
  }
  const startTime = Date.now();
  try {
    const response = await gatewayFetch(
      target.id,
      job.connection,
      target.config.base + "/" + path + suffix,
      {
        method: body ? "POST" : "GET",
        body,
        headers: {
          Authorization: authorization,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(body ? 600000 : 120000)]),
      },
      job.key
    );
    if (!response.ok) return upstreamError(response);
    if (analysisModel)
      return await nativeResponse(
        response,
        { ...job, model: analysisModel, operation: "chat/completions" },
        "audio/transcriptions/analysis",
        startTime
      );
    if (download === true) return output(response, true);
    if (operations && !body)
      return Response.json(await readBoundedJson(response), {
        headers: { "Cache-Control": "no-store" },
      });
    return await nativeResponse(
      response,
      body ? { ...job, expires: Date.now() + 7 * 86400000 } : job,
      path,
      startTime,
      body ? undefined : { token, id: job.id }
    );
  } catch {
    return fail("Gateway result unavailable", 502);
  }
}
