import type { DesktopHostExtensions } from '../src/host/launch.ts';

/**
 * Fork-owned Host extension point for custom re-entered argv roles and Host composition extensions.
 * Upstream ships an empty object; a fork replaces this file and keeps its extra modules under `extensions/`.
 */
const hostExtension: DesktopHostExtensions = {};

export default hostExtension;
