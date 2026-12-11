import type { BridgeDomain } from '../domain.ts';

export const DRIVE_LINK_ORIGINS = ['https://drive.google.com', 'https://docs.google.com', 'https://www.google.com'] as const;
export const DRIVE_SAVE_KINDS = ['report_pdf', 'report_table'] as const;

export interface DriveView {
  readonly folderUrl: string | null;
  readonly saved: number;
  readonly lastSavedAt: number | null;
}

/** A report saved as its print document (PDF) or its tables (Google Sheet), at the rev the renderer read. */
export type DriveSaveTarget =
  | { readonly kind: 'report_pdf'; readonly key: string; readonly rev: number; readonly title: string; readonly html: string }
  | { readonly kind: 'report_table'; readonly key: string; readonly rev: number; readonly title: string; readonly csv: string };

/** A report that a Bot with its Google Drive switch on made or changed, not yet in Drive as a PDF at its rev. */
export interface DrivePending {
  readonly botId: string;
  readonly key: string;
}

export interface DriveSaved {
  readonly key: string;
  readonly kind: DriveSaveTarget['kind'];
  /** The artifact's rev that the Drive file holds. */
  readonly rev: number;
  readonly url: string;
  readonly savedAt: number;
}

export interface DriveMethods {
  'drive.view': { params: undefined; result: DriveView };
  'drive.save': { params: { botId: string; target: DriveSaveTarget }; result: DriveSaved };
  'drive.saved': { params: { botId: string }; result: DriveSaved[] };
  /** The reports to save by themselves (the per-Bot switch, owner 2026-12-11); none while Drive is not connected. */
  'drive.pending': { params: undefined; result: DrivePending[] };
}

export const DRIVE_DOMAIN = {
  renderer: ['drive.view', 'drive.save', 'drive.saved', 'drive.pending'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<DriveMethods>;
