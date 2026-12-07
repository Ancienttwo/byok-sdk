import type { RuntimeAdapter } from '@byok-sdk/client';
import type { TerminalInferenceUsage } from '@byok-sdk/protocol';

type RuntimeAccountUsage = Awaited<ReturnType<NonNullable<RuntimeAdapter['accountUsage']>>>;

export interface RuntimeQuotaView {
  readonly runtimeId: string;
  readonly label: string;
  readonly usage: RuntimeAccountUsage;
  readonly fetchedAt: string;
}

export interface ProductMeterRow {
  readonly label: string;
  readonly used: number;
  readonly pending: number;
  readonly limit: number | null;
  readonly unit: string;
  readonly reset: string | null;
}

export type ProductMeterView =
  | { readonly status: 'available'; readonly title?: string; readonly planLabel?: string;
      readonly rows: readonly ProductMeterRow[]; readonly fetchedAt: string }
  | { readonly status: 'disconnected' }
  | { readonly status: 'unavailable'; readonly reasonCode: string; readonly message: string; readonly fetchedAt: string };

export interface ProductMeterProvider {
  readonly managePlanUrl?: string;
  read(signal: AbortSignal): Promise<ProductMeterView>;
}

// Slice 1 owns these additions to the SDK's TerminalInferenceUsage schema.
type HostTerminalInferenceUsage = TerminalInferenceUsage & {
  readonly cachedPromptTokens?: number;
  readonly reasoningTokens?: number;
  readonly stepGranularity?: 'step' | 'turn_aggregate';
  readonly steps?: readonly {
    readonly scope: 'root' | 'subagent';
    readonly model?: string;
    readonly inputTokens?: number;
    readonly cachedInputTokens?: number;
    readonly cacheWriteInputTokens?: number;
    readonly outputTokens?: number;
    readonly reasoningTokens?: number;
    readonly totalTokens?: number;
  }[];
  readonly stepsTruncated?: true;
};

export interface TurnUsageReport {
  readonly botId: string;
  readonly threadId: string | null;
  readonly turnId: string;
  readonly taskId: string;
  readonly origin: 'local' | 'cloud';
  readonly terminalState: 'complete' | 'failed' | 'cancelled';
  readonly usage: HostTerminalInferenceUsage | null;
}

export interface TurnUsageSink {
  /** The projection outbox may retry a report. Deduplicate by taskId. */
  recordTurnUsage(report: TurnUsageReport): void | Promise<void>;
}

export interface UsageOptions {
  readonly productMeter?: ProductMeterProvider;
  readonly turnUsageSink?: TurnUsageSink;
}

export interface UsageView {
  readonly runtimes: readonly RuntimeQuotaView[];
  readonly productMeter: ProductMeterView | null;
  readonly billingUrl: string | null;
}
