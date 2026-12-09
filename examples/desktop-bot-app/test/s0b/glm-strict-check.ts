/**
 * ADR-068 S0b Phase 2 — GLM strict-mode acceptance check (at most 4 requests, zero retries).
 *
 * Uses `process.env.ZAI_API_KEY` only against `https://api.z.ai/api/coding/paas/v4/chat/completions`
 * with model `glm-5.3-flash`, sending one request per projected O1 (a) tool (`strict: true`,
 * one-line prompt, `max_tokens: 1`). Archives sanitized request/response JSON (keys and auth
 * headers removed) under `examples/desktop-bot-app/test/s0b/evidence/`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { projectSurfaceToolset } from './projection.ts';

const ENDPOINT = 'https://api.z.ai/api/coding/paas/v4/chat/completions';
const MODEL = 'glm-5.3-flash';
const PROMPT = 'Reply with OK only. Do not call any tool.';
const MAX_TOKENS = 1;
const SAFE_RESPONSE_HEADERS = new Set(['content-type', 'date', 'x-request-id', 'x-log-id', 'request-id']);

async function main(): Promise<void> {
  const apiKey = process.env.ZAI_API_KEY;
  if (!apiKey) {
    console.error('BLOCKED: ZAI_API_KEY is not set in process.env');
    process.exit(2);
  }

  const tools = projectSurfaceToolset();
  if (tools.length !== 4) {
    throw new Error(`Expected 4 projected tools, got ${tools.length}`);
  }

  const evidenceDir = fileURLToPath(new URL('./evidence/', import.meta.url));
  mkdirSync(evidenceDir, { recursive: true });

  const verdicts: Array<{
    readonly tool: string;
    readonly httpStatus: number;
    readonly accepted: boolean;
    readonly error: string | null;
    readonly finishReason: string | null;
    readonly evidenceFile: string;
  }> = [];

  for (const tool of tools) {
    const requestBody = {
      model: MODEL,
      messages: [{ role: 'user', content: PROMPT }],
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
      max_tokens: MAX_TOKENS,
    };

    const startedAt = new Date().toISOString();
    let httpStatus = 0;
    let safeHeaders: Record<string, string> = {};
    let responseBody: unknown = null;
    let fetchError: string | null = null;

    try {
      const res = await fetch(ENDPOINT, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(requestBody),
        signal: AbortSignal.timeout(45_000),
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
    const bodyObj = (typeof responseBody === 'object' && responseBody !== null ? responseBody : {}) as Record<string, unknown>;
    const choices = Array.isArray(bodyObj.choices) ? (bodyObj.choices as Record<string, unknown>[]) : [];
    const finishReason = typeof choices[0]?.finish_reason === 'string' ? (choices[0].finish_reason as string) : null;
    const errorText = fetchError
      ?? (accepted
        ? null
        : JSON.stringify(bodyObj.error ?? bodyObj));

    const archive = {
      provider: 'glm',
      endpoint: ENDPOINT,
      model: MODEL,
      toolName: tool.name,
      timestamp: startedAt,
      request: {
        method: 'POST',
        url: ENDPOINT,
        headers: { 'content-type': 'application/json' },
        body: requestBody,
      },
      response: {
        httpStatus,
        headers: safeHeaders,
        body: responseBody,
        ...(fetchError ? { fetchError } : {}),
      },
      verdict: {
        accepted,
        finishReason,
        error: errorText,
      },
    };

    const serialized = JSON.stringify(archive, null, 2) + '\n';
    if (serialized.includes(apiKey)) {
      throw new Error('Refusing to write archive: secret leak guard triggered');
    }
    const fileName = `glm-${tool.name}.json`;
    writeFileSync(path.join(evidenceDir, fileName), serialized, 'utf8');

    verdicts.push({
      tool: tool.name,
      httpStatus,
      accepted,
      error: errorText,
      finishReason,
      evidenceFile: `examples/desktop-bot-app/test/s0b/evidence/${fileName}`,
    });
  }

  console.log(JSON.stringify({ provider: 'glm', endpoint: ENDPOINT, model: MODEL, requestsSent: verdicts.length, verdicts }, null, 2));
}

await main();
