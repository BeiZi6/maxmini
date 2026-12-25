/**
 * Pluggable pi-style SearchProviderPlugin & WebFetch contracts.
 * Architecture inspired by nicobailon/pi-web-access (MIT), tailored for Maxmini
 * Option 1 (Local Free MCP / Magpie priority + automatic 402/failure fallback).
 */

import type {
  SearchConfig,
  SearchConfigView,
  SearchPluginKind,
  SearchPluginStatusItem,
  SearchResponsePayload,
  SearchResultItem,
  WebFetchResultPayload,
} from "../../../../protocol/types.js";

export type {
  SearchConfig,
  SearchConfigView,
  SearchPluginKind,
  SearchPluginStatusItem,
  SearchResponsePayload,
  SearchResultItem,
  WebFetchResultPayload,
};

export interface SearchRequest {
  query: string;
  maxResults?: number;
  provider?: string;
  signal?: AbortSignal;
}

export interface SearchPluginExecutionContext {
  config: SearchConfig;
  env: Record<string, string | undefined>;
  fetchImpl: typeof fetch;
  timeoutMs: number;
}

export interface SearchPluginOutcome {
  answer?: string;
  results: SearchResultItem[];
  rawSource?: string;
}

export interface SearchProviderAvailability {
  available: boolean;
  reason?: string;
}

export interface SearchProviderPlugin {
  readonly id: string;
  readonly name: string;
  readonly kind: SearchPluginKind;
  readonly priority: number;
  readonly requiresApiKey: boolean;
  readonly origin?: "builtin" | "directory-plugin" | "programmatic";
  isAvailable(ctx: SearchPluginExecutionContext): SearchProviderAvailability;
  search(req: SearchRequest, ctx: SearchPluginExecutionContext): Promise<SearchPluginOutcome>;
}

export class SearchProviderError extends Error {
  readonly statusCode?: number;
  readonly retryable: boolean;
  readonly pluginId: string;

  constructor(
    pluginId: string,
    message: string,
    options?: { statusCode?: number; retryable?: boolean }
  ) {
    super(message);
    this.name = "SearchProviderError";
    this.pluginId = pluginId;
    this.statusCode = options?.statusCode;
    this.retryable = options?.retryable ?? true;
  }
}

export class SearchConfigValidationError extends Error {
  readonly statusCode = 400;
  readonly code = "SEARCH_CONFIG_INVALID";

  constructor(message: string) {
    super(message);
    this.name = "SearchConfigValidationError";
  }
}
