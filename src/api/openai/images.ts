import { randomInt } from "node:crypto";
import { emitAccountFlash, getAccounts, prepareAccountForRequest, suspendAccountPool, clearAccountPoolSuspension, updateAccountUsage } from "../../auth/manager";
import type { AntigravityAccount, PoolSuspension } from "../../auth/types";
import { getProxyConfig } from "../../config/manager";
import { generateFingerprint, getAntigravityNativeHeaders } from "../../utils/headers";
import { parseGoogleError } from "../../utils/errors";
import { isAccountPoolDisabled, isAccountPoolSuspended } from "../../models";
import { ANTIGRAVITY_IMAGE_URL } from "../endpoints";

const IMAGE_SIZES = new Set(["512", "1K", "2K", "4K"]);
const ASPECT_RATIOS = new Set(["1:1", "1:4", "4:1", "1:8", "8:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"]);
const SQUARE_SIZES: Record<string, string> = { "512x512": "512", "1024x1024": "1K", "2048x2048": "2K", "4096x4096": "4K" };
const MAX_REFERENCE_IMAGES = 8;
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const REFERENCE_IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);

function referenceImageParts(value: unknown): { parts: Array<{ inlineData: { mimeType: string; data: string } }>; error?: string } {
  if (value === undefined) return { parts: [] };
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_REFERENCE_IMAGES) {
    return { parts: [], error: `images must contain 1 to ${MAX_REFERENCE_IMAGES} base64 data URLs` };
  }
  const parts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
  let totalBytes = 0;
  for (const image of value) {
    if (typeof image !== "string") return { parts: [], error: "Each reference image must be a base64 data URL" };
    const match = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(image);
    if (!match || !REFERENCE_IMAGE_TYPES.has(match[1]!)) return { parts: [], error: "Reference images must be PNG, JPEG, WebP, or GIF base64 data URLs" };
    const encoded = match[2]!;
    if (encoded.length % 4 !== 0) return { parts: [], error: "Reference image has invalid base64 data" };
    totalBytes += (encoded.length / 4) * 3 - (encoded.endsWith("==") ? 2 : encoded.endsWith("=") ? 1 : 0);
    if (totalBytes > MAX_REFERENCE_BYTES) return { parts: [], error: "Reference images exceed the 10 MB total limit" };
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length === 0 || bytes.toString("base64") !== encoded) return { parts: [], error: "Reference image has invalid base64 data" };
    const mimeType = match[1]!;
    const validSignature = mimeType === "image/png" ? bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))
      : mimeType === "image/jpeg" ? bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
      : mimeType === "image/webp" ? bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
      : bytes.toString("ascii", 0, 6) === "GIF87a" || bytes.toString("ascii", 0, 6) === "GIF89a";
    if (!validSignature) return { parts: [], error: "Reference image data does not match its MIME type" };
    parts.push({ inlineData: { mimeType, data: encoded } });
  }
  return { parts };
}

export interface ImageGenerationRuntime {
  getAccounts(): AntigravityAccount[];
  prepareAccount(email: string, forceRefresh?: boolean): Promise<AntigravityAccount | null>;
  getTimeoutMs(): number;
  randomIndex(length: number): number;
  fetch(input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]): Promise<Response>;
  onSuccess(account: AntigravityAccount, model: string): Promise<void>;
  onSuspended(account: AntigravityAccount, model: string, suspension: Pick<PoolSuspension, 'reason' | 'message' | 'appealUrl'>): Promise<void>;
}

const defaultRuntime: ImageGenerationRuntime = {
  getAccounts,
  prepareAccount: prepareAccountForRequest,
  getTimeoutMs: () => getProxyConfig().models.timeouts.image || getProxyConfig().models.timeouts.stream || 900_000,
  randomIndex: randomInt,
  fetch: (...args) => fetch(...args),
  async onSuspended(account, model, suspension) {
    await suspendAccountPool(account.email, model, { ...suspension, requestType: "image_gen" });
  },
  async onSuccess(account, model) {
    await clearAccountPoolSuspension(account.email, model);
    await updateAccountUsage(account.email, true, model, "image");
    emitAccountFlash(account.email);
  },
};

function json(body: unknown, status = 200, attempts = 0) {
  return Response.json(body, { status, headers: {
    "Access-Control-Allow-Origin": "*",
    "X-Antigravity-Attempts": String(attempts),
  } });
}

function error(message: string, status: number, code: string, attempts = 0, param?: string) {
  return json({ error: { message, type: status >= 500 ? "api_error" : "invalid_request_error", code, ...(param ? { param } : {}) } }, status, attempts);
}

/** Try random Google accounts without replacement on the official endpoint. */
export async function handleImageGeneration(req: Request, runtime: ImageGenerationRuntime = defaultRuntime): Promise<Response> {
  let body: any;
  try { body = await req.json(); } catch { return error("Invalid JSON in request body", 400, "invalid_json"); }
  if (!body || typeof body !== "object" || Array.isArray(body)) return error("Request body must be an object", 400, "invalid_request");
  for (const field of ["model", "prompt"]) {
    if (typeof body[field] !== "string" || !body[field].trim()) return error(`${field} must be a non-empty string`, 400, "invalid_request", 0, field);
  }
  if (body.n !== undefined && body.n !== 1) return error("Only n=1 is supported", 400, "invalid_request", 0, "n");
  if (body.response_format !== undefined && body.response_format !== "b64_json") return error("Only response_format=b64_json is supported", 400, "invalid_request", 0, "response_format");
  if (body.stream !== undefined && body.stream !== false) return error("Image generation does not support streaming", 400, "invalid_request", 0, "stream");

  const squareSize = typeof body.size === "string" ? SQUARE_SIZES[body.size] : undefined;
  const sizeAlias = squareSize || body.size;
  if (body.image_size !== undefined && sizeAlias !== undefined && body.image_size !== sizeAlias) return error("image_size and size disagree", 400, "invalid_request", 0, "size");
  const imageSize = body.image_size ?? sizeAlias ?? "1K";
  if (!IMAGE_SIZES.has(imageSize)) return error("image_size/size must be 512, 1K, 2K, or 4K (size also accepts square pixel dimensions)", 400, "invalid_request", 0, "image_size");
  const aspectRatio = body.aspect_ratio ?? "1:1";
  if (!ASPECT_RATIOS.has(aspectRatio)) return error("Unsupported aspect_ratio", 400, "invalid_request", 0, "aspect_ratio");
  if (squareSize && aspectRatio !== "1:1") return error("Square pixel size requires aspect_ratio=1:1; use image_size for other ratios", 400, "invalid_request", 0, "aspect_ratio");
  if (body.thinking_level !== undefined && !["minimal", "low", "medium", "high"].includes(body.thinking_level)) return error("thinking_level must be minimal, low, medium, or high", 400, "invalid_request", 0, "thinking_level");
  const references = referenceImageParts(body.images);
  if (references.error) return error(references.error, 400, "invalid_request", 0, "images");

  let attempts = 0;
  const signal = AbortSignal.any([req.signal, AbortSignal.timeout(runtime.getTimeoutMs())]);
  try {
    signal.throwIfAborted();
    const allAccounts = runtime.getAccounts();
    const activeAccounts = allAccounts.filter(a => a.refreshToken && !a.disabled && !a.challenge);
    const enabled = activeAccounts.filter(a => !isAccountPoolDisabled(a, body.model, allAccounts));
    if (activeAccounts.length && !enabled.length) return error("All accounts supporting this image model pool are disabled.", 503, "accounts_disabled");
    const candidates = enabled.filter(a => !isAccountPoolSuspended(a, body.model));
    if (enabled.length && !candidates.length) return error("Access to this image model pool is suspended. Other pools remain available.", 403, "pool_suspended");
    const requestId = `img-${crypto.randomUUID()}`;
    let lastError = error("No ready Google OAuth accounts with a project ID", 503, "no_accounts");
    while (candidates.length) {
      signal.throwIfAborted();
      const selected = candidates.splice(runtime.randomIndex(candidates.length), 1)[0]!;
      let account = await runtime.prepareAccount(selected.email);
      if (!account?.accessToken || !account.projectId || isAccountPoolSuspended(account, body.model)) continue;
      account.fingerprint ||= generateFingerprint(account.email);
      const upstreamBody = {
        project: account.projectId,
        // Arbitrary upstream IDs are passed verbatim, with no chat-model aliasing.
        model: body.model,
        userAgent: "antigravity",
        requestType: "image_gen",
        requestId,
        request: {
          contents: [{ role: "user", parts: [{ text: body.prompt }, ...references.parts] }],
          generationConfig: {
            responseModalities: ["TEXT", "IMAGE"],
            imageConfig: { aspectRatio, imageSize },
            ...(body.thinking_level ? { thinkingConfig: { thinkingLevel: body.thinking_level, includeThoughts: false } } : {}),
          },
        },
      };
      console.log(`[Images] ${requestId} | Model: ${body.model} | Account: ${account.email} | Size: ${imageSize} | Ratio: ${aspectRatio}`);
      let refreshed = false;
      while (true) {
        signal.throwIfAborted();
        let response: Response;
        let text: string;
        try {
          attempts++;
          response = await runtime.fetch(ANTIGRAVITY_IMAGE_URL, {
            method: "POST",
            headers: getAntigravityNativeHeaders(account.accessToken!),
            body: JSON.stringify(upstreamBody),
            signal,
          });
          text = await response.text();
        } catch (failure) {
          if (signal.aborted) throw failure;
          lastError = error("Unable to reach Antigravity upstream", 502, "upstream_unavailable", attempts);
          break;
        }
        if (response.status === 401 && !refreshed) {
          refreshed = true;
          const ready = await runtime.prepareAccount(account.email, true);
          if (!ready?.accessToken || !ready.projectId) {
            lastError = error("Google OAuth refresh failed", 401, "oauth_refresh_failed", attempts);
            break;
          }
          account = ready;
          upstreamBody.project = ready.projectId;
          continue;
        }
        let data: any;
        try { data = JSON.parse(text); } catch { data = null; }
        if (!response.ok) {
          const parsed = parseGoogleError(text);
          if (response.status === 403 && parsed.isServiceSuspended) {
            await runtime.onSuspended(account, body.model, {
              reason: parsed.reason, message: parsed.message, appealUrl: parsed.appealUrl,
            });
            lastError = error("Access to this image model pool is suspended; retry with another account or pool.", 403, "pool_suspended", attempts);
            break;
          }
          let message = typeof data?.error?.message === "string" ? data.error.message : `Antigravity returned HTTP ${response.status}`;
          for (const secret of [account.accessToken, account.refreshToken]) if (secret) message = message.replaceAll(secret, "[REDACTED]");
          lastError = error(message.slice(0, 1600), response.status, typeof data?.error?.status === "string" ? data.error.status : "upstream_error", attempts);
          // Account/service failures use another account on the same endpoint.
          if (![401, 403, 404, 429, 500, 502, 503, 504].includes(response.status)) return lastError;
          break;
        }
        if (!data) return error("Antigravity returned invalid JSON", 502, "invalid_upstream_response", attempts);
        const result = data.response || data;
        const images: Array<{ b64_json: string; mime_type: string }> = [];
        for (const candidate of result.candidates || []) {
          for (const part of candidate.content?.parts || []) {
            const inline = part.inlineData || part.inline_data;
            const mime = inline?.mimeType || inline?.mime_type;
            if (!part.thought && typeof mime === "string" && mime.startsWith("image/") && typeof inline?.data === "string" && inline.data.length) {
              images.push({ b64_json: inline.data, mime_type: mime });
            }
          }
        }
        if (!images.length) return error("Antigravity returned no generated image", 502, "no_image", attempts);
        try { await runtime.onSuccess(account, body.model); } catch { console.warn("[Images] Could not persist account usage"); }
        return json({ created: Math.floor(Date.now() / 1000), model: body.model, ...(result.modelVersion ? { model_version: result.modelVersion } : {}), data: images.slice(0, 1) }, 200, attempts);
      }
    }
    return lastError;
  } catch {
    if (req.signal.aborted) return error("Request was aborted by the client", 499, "request_aborted", attempts);
    if (signal.aborted) return error("Image generation timed out", 504, "timeout", attempts);
    return error("Image generation failed", 502, "upstream_error", attempts);
  }
}
