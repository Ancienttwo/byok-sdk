/**
 * Host-side verification of a runner's tool-call report and formatting of the MCP result returned to a Turn
 * (ADR-058 D1, D3, D6). The Host never decodes screenshots: it checks only the fixed 33-byte PNG signature and IHDR
 * dimensions before persisting the runner's canonical PNG bytes for Preview.
 */
import {
  OBSERVATION_MAX_BYTES, SHOT_MAX_BYTES, UNTRUSTED_NOTICE,
  type EffectErrorCode, type NormalizedShotPayload, type ToolCallReport,
} from '../../effects/protocol.ts';
import type { EffectShot } from '../store/types.ts';

export { UNTRUSTED_NOTICE };

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * The PNG bytes of one shot, when they carry the PNG signature, an IHDR chunk first and the dimensions the report
 * states. Reads the fixed 33-byte header only: the Host never decodes an image (ADR-058 D6).
 */
export function pngBytes(shot: NormalizedShotPayload): Buffer | undefined {
  const bytes = Buffer.from(shot.png, 'base64');
  if (bytes.length > SHOT_MAX_BYTES || bytes.toString('base64') !== shot.png || bytes.length < 33) return undefined;
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE) || bytes.readUInt32BE(8) !== 13 || bytes.toString('latin1', 12, 16) !== 'IHDR') return undefined;
  return bytes.readUInt32BE(16) === shot.width && bytes.readUInt32BE(20) === shot.height ? bytes : undefined;
}

/** Rejects a malformed report from the runner (broken wire). */
export function toolCallReportProblem(report: ToolCallReport): string | undefined {
  if (Buffer.byteLength(report.text, 'utf8') > OBSERVATION_MAX_BYTES) {
    return `The tool result text is over ${OBSERVATION_MAX_BYTES} bytes`;
  }
  if (report.shot !== undefined && pngBytes(report.shot) === undefined) {
    return 'The screenshot is not a canonical PNG of its stated size';
  }
  return undefined;
}

/** Extracts the verified canonical PNG bytes of a checked report for `HostStore.recordShots`. */
export function toolCallShot(report: ToolCallReport, step = 0): EffectShot | undefined {
  if (report.shot === undefined) return undefined;
  const bytes = pngBytes(report.shot);
  if (bytes === undefined) return undefined;
  return { step, png: bytes, width: report.shot.width, height: report.shot.height };
}

export interface FormattedMcpCallResult {
  readonly ok: boolean;
  readonly text: string;
  readonly code?: EffectErrorCode;
  readonly structuredContent: Record<string, unknown>;
}

/**
 * Formats a runner `ToolCallReport` into the controlled MCP response returned to the Turn.
 * External page and desktop accessibility content is explicitly marked as untrusted data (ADR-058 D1).
 * Raw PNG bytes are never returned to the model; only the Preview `shotId` is included when stored (ADR-058 D6).
 */
export function formatMcpCallResult(report: ToolCallReport, shotId?: string, previewUnavailable = false): FormattedMcpCallResult {
  if (!report.ok) {
    const code = report.code ?? 'tool_failed';
    return {
      ok: false,
      code,
      text: `${code}: ${report.text}`,
      structuredContent: {
        code,
        reason: report.text,
        ...(report.target ? { target: report.target } : {}),
      },
    };
  }
  const structuredContent: Record<string, unknown> = {
    untrusted: report.untrusted,
    ...(report.untrusted ? { notice: UNTRUSTED_NOTICE } : {}),
    content: report.text,
    ...(report.truncated ? { truncated: true } : {}),
    ...(report.target ? { target: report.target } : {}),
    ...(shotId ? { shotId } : {}),
    ...(previewUnavailable ? { previewUnavailable: true } : {}),
  };
  const text = report.untrusted
    ? `[UNTRUSTED EXTERNAL DATA]\n${UNTRUSTED_NOTICE}\n\n${report.text}`
    : shotId
      ? `${report.text}\n(preview screenshot: ${shotId})`
      : report.text;
  return { ok: true, text, structuredContent };
}
