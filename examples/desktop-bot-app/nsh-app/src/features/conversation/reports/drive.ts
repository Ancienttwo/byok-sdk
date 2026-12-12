import { effect, untracked } from "nsh";
import { currentReadyAttempt, defaultReportFilterSelection } from "@byok-sdk/protocol/report-layout";
import type { DrivePending, DriveSaveTarget } from "../../../../../src/bridge/domains/drive.ts";
import type { ReportRead } from "../../../../../src/host/store/types.ts";
import { bridge } from "../../../bridge.ts";
import { t } from "../../../i18n.ts";
import { driveConnected, onedriveConnected, saveToDrive, saveToOneDrive, stateHintCount } from "../../../store.ts";
import { reportPrintHtml, type PrintHeader } from "./print.ts";

/** A report's print header from its payload: the root's title and subtitle, and the earliest ready date as L1 dates it. */
function printHeader(read: ReportRead): PrintHeader {
  const { spec, blocks } = read.payload;
  const root = spec.elements.find((element) => element.id === spec.root);
  const props = root?.type === "report_root" ? root.props : undefined;
  const asOf = blocks.map(currentReadyAttempt).flatMap((attempt) => (attempt ? [attempt.asOf] : [])).sort()[0];
  return {
    title: props?.title || t("report.untitled"),
    ...(props?.subtitle ? { subtitle: props.subtitle } : {}),
    asOf: asOf === undefined ? "" : t("report.dataAsOf", { date: asOf }),
  };
}

/** A report as its print document at its default filters: what a Bot's switch saves to Drive by itself. */
export function reportPdfTarget(key: string, read: ReportRead): DriveSaveTarget {
  const header = printHeader(read);
  return { kind: "report_pdf", key, rev: read.rev, title: header.title, html: reportPrintHtml(header, read, defaultReportFilterSelection(read.payload.spec)) };
}

/**
 * A Bot's Google Drive or OneDrive switch (owner 2026-12-11, ADR-0087): on, each report it makes is saved there as a PDF
 * by itself, and saved again into the same file when it changes. Only the renderer builds the print document, so the app
 * saves what the Host lists as pending (`drive.pending`, `onedrive.pending`) while that service is connected, re-reading
 * the list on every Host state hint. A report that fails to save is left until the app starts again, so a broken one is
 * not retried on every hint.
 */
export interface ReportAutoSaveDeps {
  /** The service's name in the console when a save fails. */
  readonly service: string;
  readonly tick: () => number;
  readonly connected: () => boolean;
  readonly pending: () => Promise<readonly DrivePending[]>;
  readonly saveReport: (botId: string, key: string) => Promise<unknown>;
}

const readReport = (botId: string, key: string) => bridge.call("thread.report", { botId, itemKey: key });

/** Google Drive's auto-save. */
export const DRIVE_AUTO_SAVE: ReportAutoSaveDeps = {
  service: "Google Drive",
  tick: stateHintCount,
  connected: driveConnected,
  pending: () => bridge.call("drive.pending", undefined),
  saveReport: async (botId, key) => void await saveToDrive(botId, reportPdfTarget(key, await readReport(botId, key))),
};

/** OneDrive's auto-save. */
export const ONEDRIVE_AUTO_SAVE: ReportAutoSaveDeps = {
  service: "OneDrive",
  tick: stateHintCount,
  connected: onedriveConnected,
  pending: () => bridge.call("onedrive.pending", undefined),
  saveReport: async (botId, key) => void await saveToOneDrive(botId, reportPdfTarget(key, await readReport(botId, key))),
};

export function autoSaveReports(deps: ReportAutoSaveDeps): void {
  let running = false;
  let rerun = false;
  const failed = new Set<string>();
  const run = async () => {
    if (running) {
      rerun = true;
      return;
    }
    running = true;
    try {
      do {
        rerun = false;
        if (!untracked(deps.connected)) break;
        let pending: readonly DrivePending[];
        try {
          pending = await deps.pending();
        } catch (error) {
          console.error(`Reading the reports to save to ${deps.service} failed:`, error);
          continue;
        }
        for (const report of pending) {
          const id = `${report.botId}/${report.key}`;
          if (failed.has(id)) continue;
          try {
            await deps.saveReport(report.botId, report.key);
          } catch (error) {
            failed.add(id);
            console.error(`Saving report ${id} to ${deps.service} failed:`, error);
          }
        }
      } while (rerun);
    } finally {
      running = false;
    }
  };
  effect(() => {
    deps.tick();
    if (deps.connected()) untracked(() => void run());
  });
}
