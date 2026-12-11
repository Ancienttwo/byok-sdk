import hostExtension from '../../extensions/host.ts';
import { runDesktopHost } from './launch.ts';

// No top-level await: the Host also runs as a CommonJS bundle and inside a SEA (scripts/package/bundle-host.mjs).
if (import.meta.main) {
  // Exit only after stdout has flushed the last bridge line: pipes are asynchronous on macOS.
  const exit = (code: number) => process.stdout.write('', () => process.exit(code));
  runDesktopHost(exit, hostExtension).catch((error: Error) => {
    console.error(`Host stopped: ${error.stack ?? error.message}`);
    exit(1);
  });
}
