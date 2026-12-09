/**
 * ADR-068 S0b Phase 2 — strict-mode acceptance runner for OpenAI, Anthropic, and GLM.
 *
 * Bun- and Node-24-runnable CLI + shared request/archive helper reused by `glm-strict-check.ts`.
 * Reads API keys exclusively from already-set environment variables (`OPENAI_API_KEY`,
 * `ANTHROPIC_API_KEY`, `ZAI_API_KEY`), never prints keys, sends exactly one request per tool
 * per selected provider (`strict: true`, one-line prompt, `max_tokens`/`max_completion_tokens: 1`,
 * zero retries), archives redacted request/response JSON (keys and auth headers removed) under
 * `examples/desktop-bot-app/test/s0b/evidence/<provider>-<tool>.json`, and prints a one-table summary.
 */
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { projectSurfaceToolset, type ProjectedToolEntry } from './projection.ts';

export type StrictProviderId = 'openai' | 'anthropic' | 'glm';
export type CliProviderSelection = 'openai' | 'anthropic' | 'all';

export const STRICT_CHECK_PROMPT = 'Reply with OK only. Do not call any tool.';
export const STRICT_CHECK_MAX_TOKENS = 1;
export const ANTHROPIC_VERSION = '2023-06-01';

export const DEFAULT_MODELS: Readonly<Record<StrictProviderId, string>> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-haiku-4-5',
  glm: 'glm-5.3-flash',
};

export interface ProviderSpec {
  readonly id: StrictProviderId;
  readonly envVar: 'OPENAI_API_KEY' | 'ANTHROPIC_API_KEY' | 'ZAI_API_KEY';
  readonly endpoint: string;
  readonly wireFormat: 'openai-chat' | 'openai-chat-max-tokens' | 'anthropic-messages';
}

export const PROVIDER_SPECS: Readonly<Record<StrictProviderId, ProviderSpec>> = {
  openai: {
    id: 'openai',
    envVar: 'OPENAI_API_KEY',
    endpoint: 'https://api.openai.com/v1/chat/completions',
    wireFormat: 'openai-chat',
  },
  anthropic: {
    id: 'anthropic',
    envVar: 'ANTHROPIC_API_KEY',
    endpoint: 'https://api.anthropic.com/v1/messages',
    wireFormat: 'anthropic-messages',
  },
  glm: {
    id: 'glm',
    envVar: 'ZAI_API_KEY',
    endpoint: 'https://api.z.ai/api/coding/paas/v4/chat/completions',
    wireFormat: 'openai-chat-max-tokens',
  },
};

const SAFE_RESPONSE_HEADERS = new Set(['content-type', 'date', 'x-request-id', 'x-log-id', 'request-id']);
const AUTH_HEADER_NAME_RE = /auth|key|token|cookie/i;

export interface StrictToolVerdict {
  readonly provider: StrictProviderId;
  readonly model: string;
  readonly tool: string;
  readonly httpStatus: number;
  readonly accepted: boolean;
  readonly finishReason: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly requestId: string | null;
  readonly error: string | null;
  readonly evidenceFile: string;
}

export interface BuiltStrictRequest {
  readonly endpoint: string;
  readonly liveHeaders: Readonly<Record<string, string>>;
  readonly archivedHeaders: Readonly<Record<string, string>>;
  readonly body: Readonly<Record<string, unknown>>;
}

export function buildStrictRequest(
  spec: ProviderSpec,
  model: string,
  tool: ProjectedToolEntry,
  apiKey: string,
): BuiltStrictRequest {
  if (spec.wireFormat === 'anthropic-messages') {
    return {
      endpoint: spec.endpoint,
      liveHeaders: {
        'content-type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
        'x-api-key': apiKey,
      },
      archivedHeaders: {
        'content-type': 'application/json',
        'anthropic-version': ANTHROPIC_VERSION,
      },
      body: {
        model,
        max_tokens: STRICT_CHECK_MAX_TOKENS,
        messages: [{ role: 'user', content: STRICT_CHECK_PROMPT }],
        tools: [
          {
            name: tool.name,
            description: tool.description,
            strict: true,
            input_schema: tool.inputSchema,
          },
        ],
        tool_choice: { type: 'auto' },
      },
    };
  }

  const limitField = spec.wireFormat === 'openai-chat' ? 'max_completion_tokens' : 'max_tokens';
  return {
    endpoint: spec.endpoint,
    liveHeaders: {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`,
    },
    archivedHeaders: {
      'content-type': 'application/json',
    },
    body: {
      model,
      messages: [{ role: 'user', content: STRICT_CHECK_PROMPT }],
      tools: [
        {
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            strict: true,
            parameters: tool.inputSchema,
          },
        },
      ],
      tool_choice: 'auto',
      [limitField]: STRICT_CHECK_MAX_TOKENS,
    },
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function parseProviderResponse(
  spec: ProviderSpec,
  responseBody: unknown,
  safeHeaders: Readonly<Record<string, string>>,
): {
  readonly finishReason: string | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly requestId: string | null;
} {
  const body = asRecord(responseBody);
  const usage = asRecord(body.usage);
  const requestId =
    (typeof body.id === 'string' && body.id) ||
    safeHeaders['request-id'] ||
    safeHeaders['x-request-id'] ||
    null;

  if (spec.wireFormat === 'anthropic-messages') {
    return {
      finishReason: typeof body.stop_reason === 'string' ? body.stop_reason : null,
      inputTokens: typeof usage.input_tokens === 'number' ? usage.input_tokens : null,
      outputTokens: typeof usage.output_tokens === 'number' ? usage.output_tokens : null,
      requestId,
    };
  }

  const choices = Array.isArray(body.choices) ? body.choices.map(asRecord) : [];
  return {
    finishReason: typeof choices[0]?.finish_reason === 'string' ? (choices[0].finish_reason as string) : null,
    inputTokens: typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : null,
    outputTokens: typeof usage.completion_tokens === 'number' ? usage.completion_tokens : null,
    requestId,
  };
}

export type StrictFetch = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface RunStrictProviderChecksOptions {
  readonly providers: readonly StrictProviderId[];
  readonly models?: Partial<Readonly<Record<StrictProviderId, string>>>;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchImpl?: StrictFetch;
  readonly evidenceDir?: string;
  readonly tools?: readonly ProjectedToolEntry[];
  readonly timeoutMs?: number;
}

/**
 * Validates required env vars up front (fail closed before any network call),
 * sends exactly one strict request per tool per provider with zero retries,
 * and archives redacted request/response JSON under `evidenceDir`.
 */
export async function runStrictProviderChecks(
  options: RunStrictProviderChecksOptions,
): Promise<readonly StrictToolVerdict[]> {
  const env = options.env ?? process.env;
  const fetchImpl = options.fetchImpl ?? fetch;
  const tools = options.tools ?? projectSurfaceToolset();
  const evidenceDir = options.evidenceDir ?? fileURLToPath(new URL('./evidence/', import.meta.url));
  const timeoutMs = options.timeoutMs ?? 45_000;

  if (tools.length !== 4) {
    throw new Error(`Expected 4 projected tools, got ${tools.length}`);
  }

  // Fail closed before sending any request if any required key is missing.
  const keys = new Map<StrictProviderId, string>();
  const missing: string[] = [];
  for (const providerId of options.providers) {
    const spec = PROVIDER_SPECS[providerId];
    const value = env[spec.envVar];
    if (!value || value.trim().length === 0) {
      missing.push(`${spec.envVar} (for --provider ${providerId})`);
    } else {
      keys.set(providerId, value);
    }
  }
  if (missing.length > 0) {
    throw new Error(`Missing required environment variable(s): ${missing.join(', ')}`);
  }

  mkdirSync(evidenceDir, { recursive: true });

  const verdicts: StrictToolVerdict[] = [];

  for (const providerId of options.providers) {
    const spec = PROVIDER_SPECS[providerId];
    const model = options.models?.[providerId] ?? DEFAULT_MODELS[providerId];
    const apiKey = keys.get(providerId)!;

    for (const tool of tools) {
      const req = buildStrictRequest(spec, model, tool, apiKey);
      const startedAt = new Date().toISOString();
      let httpStatus = 0;
      const safeHeaders: Record<string, string> = {};
      let responseBody: unknown = null;
      let fetchError: string | null = null;

      try {
        const res = await fetchImpl(req.endpoint, {
          method: 'POST',
          headers: req.liveHeaders,
          body: JSON.stringify(req.body),
          signal: AbortSignal.timeout(timeoutMs),
        });
        httpStatus = res.status;
        for (const [k, v] of res.headers.entries()) {
          const lower = k.toLowerCase();
          if (SAFE_RESPONSE_HEADERS.has(lower)) safeHeaders[lower] = v;
        }
        const rawText = await res.text();
        try {
          responseBody = JSON.parse(rawText);
        } catch {
          responseBody = { rawText };
        }
      } catch (err) {
        fetchError = err instanceof Error ? err.message : String(err);
      }

      const accepted = fetchError === null && httpStatus >= 200 && httpStatus < 300;
      const parsed = parseProviderResponse(spec, responseBody, safeHeaders);
      const bodyObj = asRecord(responseBody);
      const errorText = fetchError ?? (accepted ? null : JSON.stringify(bodyObj.error ?? bodyObj));

      for (const headerName of Object.keys(req.archivedHeaders)) {
        if (AUTH_HEADER_NAME_RE.test(headerName)) {
          throw new Error(`Refusing to archive auth header "${headerName}"`);
        }
      }

      const archive = {
        provider: providerId,
        endpoint: req.endpoint,
        model,
        toolName: tool.name,
        timestamp: startedAt,
        request: {
          method: 'POST',
          url: req.endpoint,
          headers: req.archivedHeaders,
          body: req.body,
        },
        response: {
          httpStatus,
          headers: safeHeaders,
          body: responseBody,
          ...(fetchError ? { fetchError } : {}),
        },
        verdict: {
          accepted,
          finishReason: parsed.finishReason,
          error: errorText,
        },
      };

      const serialized = `${JSON.stringify(archive, null, 2)}\n`;
      if (serialized.includes(apiKey)) {
        throw new Error('Refusing to write archive: secret leak guard triggered');
      }

      const fileName = `${providerId}-${tool.name}.json`;
      const fullPath = path.join(evidenceDir, fileName);
      writeFileSync(fullPath, serialized, 'utf8');

      verdicts.push({
        provider: providerId,
        model,
        tool: tool.name,
        httpStatus,
        accepted,
        finishReason: parsed.finishReason,
        inputTokens: parsed.inputTokens,
        outputTokens: parsed.outputTokens,
        requestId: parsed.requestId,
        error: errorText,
        evidenceFile: `examples/desktop-bot-app/test/s0b/evidence/${fileName}`,
      });
    }
  }

  return verdicts;
}

export function formatVerdictTable(verdicts: readonly StrictToolVerdict[]): string {
  const lines = [
    '| Provider | Model | Tool | HTTP | Verdict | Finish | Tokens (in/out) | Error | Archive |',
    '| --- | --- | --- | ---: | --- | --- | --- | --- | --- |',
  ];
  for (const v of verdicts) {
    const tokens = v.inputTokens !== null || v.outputTokens !== null
      ? `${v.inputTokens ?? '-'} / ${v.outputTokens ?? '-'}`
      : '-';
    const err = v.error ? v.error.replaceAll('|', '\\|').replaceAll('\n', ' ') : 'none';
    lines.push(
      `| ${v.provider} | \`${v.model}\` | \`${v.tool}\` | ${v.httpStatus} | ${v.accepted ? 'accepted' : 'rejected'} | ${v.finishReason ?? '-'} | ${tokens} | ${err} | \`${v.evidenceFile}\` |`,
    );
  }
  return lines.join('\n');
}

export interface ParsedCliArgs {
  readonly provider: CliProviderSelection;
  readonly openaiModel: string;
  readonly anthropicModel: string;
}

const USAGE =
  'Usage: bun examples/desktop-bot-app/test/s0b/strict-check.ts [--provider openai|anthropic|all] [--openai-model <id>] [--anthropic-model <id>]';

export function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let provider: CliProviderSelection = 'all';
  let openaiModel = DEFAULT_MODELS.openai;
  let anthropicModel = DEFAULT_MODELS.anthropic;

  const takeValue = (flag: string, inline: string | undefined, next: string | undefined, idx: number): { value: string; advance: number } => {
    const value = inline !== undefined ? inline : next;
    if (!value || value.startsWith('--')) {
      throw new Error(`Missing value for ${flag}\n${USAGE}`);
    }
    return { value, advance: inline !== undefined ? idx : idx + 1 };
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    const eq = arg.indexOf('=');
    const flag = eq >= 0 ? arg.slice(0, eq) : arg;
    const inline = eq >= 0 ? arg.slice(eq + 1) : undefined;

    if (flag === '--provider') {
      const taken = takeValue(flag, inline, argv[i + 1], i);
      if (taken.value !== 'openai' && taken.value !== 'anthropic' && taken.value !== 'all') {
        throw new Error(`Invalid --provider "${taken.value}" (expected openai|anthropic|all)\n${USAGE}`);
      }
      provider = taken.value;
      i = taken.advance;
    } else if (flag === '--openai-model') {
      const taken = takeValue(flag, inline, argv[i + 1], i);
      openaiModel = taken.value;
      i = taken.advance;
    } else if (flag === '--anthropic-model') {
      const taken = takeValue(flag, inline, argv[i + 1], i);
      anthropicModel = taken.value;
      i = taken.advance;
    } else {
      throw new Error(`Unknown argument "${arg}"\n${USAGE}`);
    }
  }

  return { provider, openaiModel, anthropicModel };
}

function isMainModule(metaUrl: string): boolean {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  try {
    return realpathSync(path.resolve(entry)) === realpathSync(fileURLToPath(metaUrl));
  } catch {
    return path.resolve(entry) === path.resolve(fileURLToPath(metaUrl));
  }
}

if (isMainModule(import.meta.url)) {
  try {
    const parsed = parseCliArgs(process.argv.slice(2));
    const providers: StrictProviderId[] = parsed.provider === 'all' ? ['openai', 'anthropic'] : [parsed.provider];
    const verdicts = await runStrictProviderChecks({
      providers,
      models: {
        openai: parsed.openaiModel,
        anthropic: parsed.anthropicModel,
      },
    });
    console.log(formatVerdictTable(verdicts));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
