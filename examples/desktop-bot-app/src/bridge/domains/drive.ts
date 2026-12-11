import type { BridgeDomain } from '../domain.ts';

export const DRIVE_LINK_ORIGINS = ['https://drive.google.com', 'https://docs.google.com', 'https://www.google.com'] as const;
export const DRIVE_SAVE_KINDS = ['report_pdf', 'report_table'] as const;

export interface DriveView {
  readonly folderUrl: string | null;
  readonly saved: number;
  readonly lastSavedAt: number | null;
}

export type DriveSaveTarget =
  | { readonly kind: 'report_pdf'; readonly key: string; readonly title: string; readonly html: string }
  | { readonly kind: 'report_table'; readonly key: string; readonly title: string; readonly csv: string };

export interface DriveSaved {
  readonly key: string;
  readonly kind: DriveSaveTarget['kind'];
  readonly url: string;
  readonly savedAt: number;
}

export interface DriveMethods {
  'drive.view': { params: undefined; result: DriveView };
  'drive.save': { params: { botId: string; target: DriveSaveTarget }; result: DriveSaved };
  'drive.saved': { params: { botId: string }; result: DriveSaved[] };
}

export const DRIVE_DOMAIN = {
  renderer: ['drive.view', 'drive.save', 'drive.saved'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<DriveMethods>;
