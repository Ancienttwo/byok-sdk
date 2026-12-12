import type { BridgeDomain } from '../domain.ts';
import { DRIVE_SAVE_KINDS, type DrivePending, type DriveSaved, type DriveSaveTarget, type DriveView } from './drive.ts';

export const ONEDRIVE_SAVE_KINDS = [...DRIVE_SAVE_KINDS, 'page_html'] as const;
export type OneDriveView = DriveView;
export type OneDrivePending = DrivePending;
export type OneDriveSaveTarget = DriveSaveTarget
  | { readonly kind: 'page_html'; readonly key: string; readonly rev: number; readonly title: string; readonly html: string };
export interface OneDriveSaved extends Omit<DriveSaved, 'kind'> {
  readonly kind: OneDriveSaveTarget['kind'];
}

export interface OneDriveMethods {
  'onedrive.view': { params: undefined; result: OneDriveView };
  'onedrive.save': { params: { botId: string; target: OneDriveSaveTarget }; result: OneDriveSaved };
  'onedrive.saved': { params: { botId: string }; result: OneDriveSaved[] };
  /** Reports to save by themselves when a Bot's OneDrive switch is on; empty while OneDrive is not granted. */
  'onedrive.pending': { params: undefined; result: OneDrivePending[] };
}

export const ONEDRIVE_DOMAIN = {
  renderer: ['onedrive.view', 'onedrive.save', 'onedrive.saved', 'onedrive.pending'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<OneDriveMethods>;
