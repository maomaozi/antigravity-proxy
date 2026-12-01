export interface ProxyConfig {
  rotation: RotationConfig;
  scoring: ScoringConfig;
  models: ModelsConfig;
  retry: RetryConfig;
  tokens: TokensConfig;
  quota: QuotaConfig;
  logging: LoggingConfig;
  features: FeaturesConfig;
  scheduling: SchedulingConfig;
  codex: CodexConfig;
  display: ModelDisplayConfig;
}

export interface ModelDisplayConfig {
  visibility: { showPatterns: string[]; hidePatterns: string[] };
  poolRules: Array<{ patterns: string[]; pools: string[]; preferDeclaredPool?: boolean }>;
  groups: Array<{ name: string; patterns: string[]; separateWhen?: 'always' | 'different-accounts' }>;
  groupOrder: string[];
}

export interface RotationConfig {
  cooldown: {
    defaultDurationMs: number;
    maxDurationMs: number;
  };
}

export interface ScoringConfig {
  healthRange: {
    min: number;
    max: number;
    initial: number;
  };
  penalties: {
    apiError: number;
    refreshError: number;
    fatalError: number;
    systemicError: number;
  };
  rewards: {
    success: number;
  };
  weights: {
    health: number;
    lru: number;
  };
}

export interface ModelsConfig {
  overrides?: Record<string, ModelMetadataOverride>;
  retiredModels?: string[];
  blacklist: string[];
  routing: {
    sandboxKeywords: string[];
    forceToSandbox: string[];
  };
  timeouts: Record<string, number>;
}

export interface ModelMetadataOverride {
  name?: string;
  quotaPool?: string;
  fallbackQuotaPool?: string;
  fallbackModelId?: string;
  thinkingLevels?: string[];
  defaultThinkingLevel?: string;
}

export interface RetryConfig {
  maxAttempts: number;
  transientRetryThresholdSeconds: number;
}

export interface TokensConfig {
  expiryBufferMs: number;
}

export interface QuotaConfig {
  refreshIntervalMs: number;
  initialDelayMs: number;
}

export interface LoggingConfig {
  maxBufferSize: number;
  enableConsoleCapture: boolean;
}

export interface FeaturesConfig {
  /** Enable Google Search grounding for Gemini models */
  googleSearchGrounding: boolean;
  /** Grounding mode: 'auto' lets the model decide, 'always' forces search on every request */
  groundingMode: 'auto' | 'always';
  /** Preserve thinking blocks across conversation turns */
  keepThinking: boolean;
  /** Sanitize MCP tool names that start with numbers or have invalid chars */
  sanitizeToolNames: boolean;
  /** Enable PID-based offset for distributing accounts across parallel agents */
  pidOffsetEnabled: boolean;
  /** Soft quota threshold percentage (0-100). Skip account when quota usage exceeds this. Set to 100 to disable. */
  softQuotaThresholdPercent: number;
  /** Enable request timing jitter to reduce detection patterns */
  jitterEnabled: boolean;
  /** Minimum jitter delay in milliseconds */
  jitterMinMs: number;
  /** Maximum jitter delay in milliseconds */
  jitterMaxMs: number;
}

export interface SchedulingConfig {
  /** Max seconds to wait for the session-bound account before failing over. */
  maxCacheFirstWaitSeconds: number;
}

export interface CodexConfig {
  enabled: boolean;
  models: string[];
  baseUrl: string;
  responsesTimeoutMs: number;
  compactTimeoutMs: number;
  maxAttempts: number;
}
