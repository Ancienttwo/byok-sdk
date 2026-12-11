import type { BridgeDomain } from '../domain.ts';
import { DRIVE_SAVE_KINDS, type DriveSaved, type DriveSaveTarget, type DriveView } from './drive.ts';

export const ONEDRIVE_SAVE_KINDS = [...DRIVE_SAVE_KINDS, 'page_html'] as const;
export type OneDriveView = DriveView;
export type OneDriveSaveTarget = DriveSaveTarget
  | { readonly kind: 'page_html'; readonly key: string; readonly rev: number; readonly title: string; readonly html: string };
export interface OneDriveSaved extends Omit<DriveSaved, 'kind'> {
  readonly kind: OneDriveSaveTarget['kind'];
}

export interface OneDriveMethods {
  'onedrive.view': { params: undefined; result: OneDriveView };
  'onedrive.save': { params: { botId: string; target: OneDriveSaveTarget }; result: OneDriveSaved };
  'onedrive.saved': { params: { botId: string }; result: OneDriveSaved[] };
}

export const ONEDRIVE_DOMAIN = {
  renderer: ['onedrive.view', 'onedrive.save', 'onedrive.saved'],
  main: [],
  shellToHost: [],
} as const satisfies BridgeDomain<OneDriveMethods>;
