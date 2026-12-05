/**
 * The environment of a backend process. It starts empty and takes only what the platform needs to run a program,
 * so nothing of the Host's environment (provider settings, proxies, `NODE_OPTIONS`, a user's `AGENT_BROWSER_*` or
 * `AGENT_DESKTOP_*` defaults) can reach or redirect a backend. Home and temp point into the session's state dir.
 */
import path from 'node:path';

/** Read from the runner's environment when present; nothing else is copied. */
const PLATFORM_VARIABLES: Readonly<Partial<Record<NodeJS.Platform, readonly string[]>>> = {
  win32: ['SystemRoot', 'windir', 'PATHEXT', 'COMSPEC', 'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS', 'OS'],
};
const COMMON_VARIABLES = ['PATH', 'LANG', 'LC_ALL', 'TZ'] as const;
/** The desktop session agent-desktop reads the accessibility tree through on Linux (AT-SPI over D-Bus, X11 or Wayland). */
export const LINUX_DESKTOP_VARIABLES = ['DISPLAY', 'WAYLAND_DISPLAY', 'DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR', 'XDG_SESSION_TYPE'] as const;

export function backendEnvironment(options: {
  readonly stateDir: string;
  /** Further variables copied from the runner's environment when present. */
  readonly inherit?: readonly string[];
  /** Variables the runner sets. */
  readonly set?: Readonly<Record<string, string>>;
  readonly source?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
}): NodeJS.ProcessEnv {
  const source = options.source ?? process.env;
  const platform = options.platform ?? process.platform;
  const env: NodeJS.ProcessEnv = {};
  for (const name of [...COMMON_VARIABLES, ...(PLATFORM_VARIABLES[platform] ?? []), ...(options.inherit ?? [])]) {
    const value = source[name];
    if (value !== undefined) env[name] = value;
  }
  const home = path.join(options.stateDir, 'home');
  const tmp = path.join(options.stateDir, 'tmp');
  if (platform === 'win32') {
    Object.assign(env, {
      USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
      TEMP: tmp, TMP: tmp,
    });
  } else {
    Object.assign(env, { HOME: home, TMPDIR: tmp });
  }
  return { ...env, ...options.set };
}

/** The directories {@link backendEnvironment} points into. */
export function stateDirectories(stateDir: string, platform: NodeJS.Platform = process.platform): readonly string[] {
  const home = path.join(stateDir, 'home');
  return [
    home, path.join(stateDir, 'tmp'),
    ...(platform === 'win32' ? [path.join(home, 'AppData', 'Roaming'), path.join(home, 'AppData', 'Local')] : []),
  ];
}
