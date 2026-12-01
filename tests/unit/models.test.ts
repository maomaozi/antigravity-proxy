import { describe, expect, test } from "bun:test";
import { SUPPORTED_MODELS, accountSupportsModel, getActiveModelQuotas, getAvailableModelCatalog, getUnavailableModelError } from "../../src/models";
import type { AntigravityAccount } from "../../src/auth/types";
import { getProxyConfig } from "../../src/config/manager";
import { parseQuotaResponse } from "../../src/api/quota";
import { validateCompletionRequestForGoogle } from "../../src/utils/transform";
import { getGoogleActivationTargets } from "../../src/api/window-activation";

describe("supported model catalog", () => {
  test("exposes the current Antigravity model list", () => {
    expect(SUPPORTED_MODELS.map(({ recommended, ...model }) => model)).toEqual([
      { id: "antigravity-gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite", thinkingLevels: ["low", "medium", "high"], defaultThinkingLevel: "low" },
      { id: "antigravity-gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite", thinkingLevels: ["low", "medium", "high"], defaultThinkingLevel: "low" },
      { id: "antigravity-gemini-3-flash", name: "Gemini 3 Flash", thinkingLevels: ["low", "medium", "high"], defaultThinkingLevel: "low" },
    ]);
  });
  test.each(["antigravity-gemini-3.5-flash", "gemini-3.5-flash-low", "gemini-3.5-flash-extra-low", "openai/antigravity-gemini-3.5-flash-high", "gemini-3-flash-agent"])("rejects retired model %s with a replacement", model => {
    expect(getUnavailableModelError(model)).toContain("retired");
    expect(getUnavailableModelError(model)).toContain("antigravity-gemini-4-hydrogen");
  });
  test.each(["antigravity-gemini-3.5-flash-lite", "gemini-3.5-flash-lite-high", "antigravity/gemini-3.1-flash-lite", "gemini-3-flash", "gemini-2.5-pro"])("keeps available Lite models and transient capacity failures separate from retirement: %s", model => {
    expect(getUnavailableModelError(model)).toBeUndefined();
  });

  test("excludes November 30 retirements from discovery-based routing and stale dashboard quotas", () => {
    const retired = ["gemini-3.8-flash-tiered", "gemini-4-argon-high", "claude-sonnet-4-6", "claude-opus-4-6-thinking", "gpt-oss-120b-medium"];
    const current = ["gemini-4-hydrogen-low", "gemini-4-hydrogen-xhigh", "gemini-pro-orchestrator-argon", "claude-sonnet-5-5-high", "gemini-4-hydrogen-sonar"];
    const account = {
      refreshToken: "refresh",
      availableModels: [...retired, ...current].map(id => ({id, name: id})),
      quota: [{ modelId: retired[0], modelIds: [...retired, ...current], remainingFraction: 0.5, groupName: "Gemini Models" }],
    } as AntigravityAccount;
    expect(getProxyConfig().models.retiredModels).toContain("gemini-3.8-flash");
    for (const id of retired) {
      expect(getUnavailableModelError(`openai/antigravity-${id}`)).toContain("retired");
      expect(accountSupportsModel(account, id)).toBe(false);
      expect(validateCompletionRequestForGoogle({model: id, messages: [{role: "user", content: "OK"}], stream: false})).toContain("retired");
    }
    for (const id of current) expect(accountSupportsModel(account, id)).toBe(true);
    const catalog = getAvailableModelCatalog([account]);
    expect(catalog.every(model => !getUnavailableModelError(model.id))).toBe(true);
    expect(catalog.find(model => model.id === "antigravity-gemini-4-hydrogen")).toMatchObject({
      recommended: true, thinkingLevels: ["low", "xhigh"],
    });
    expect(getActiveModelQuotas(account)[0]?.modelIds).toEqual(current);
    const parsed = parseQuotaResponse({models: Object.fromEntries([...retired, ...current].map(id => [
      id, {displayName: id, quotaInfo: {remainingFraction: 1}},
    ]))});
    expect(parsed?.flatMap(quota => quota.modelIds || []).sort()).toEqual([...current].sort());
    account.quota = [{...account.quota![0]!, remainingFraction: 1, limitName: "gemini"}];
    expect(getGoogleActivationTargets(account).flatMap(target => target.models)).toEqual(["gemini-4-hydrogen-low"]);
  });
});
