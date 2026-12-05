// The packaged Host's environment for the CI smoke scripts: this process's own,
// without the variables that would point the Host's Node or Pi somewhere other
// than the shipped resources/host/. byok-shell strips the same list when it
// starts the Host (native/byok-shell/src/env.rs FOREIGN_RUNTIME_VARIABLES).
const FOREIGN_RUNTIME_VARIABLES = ['NODE_OPTIONS', 'NODE_PATH', 'PI_PACKAGE_DIR', 'BYOK_PI_BIN', 'ELECTRON_RUN_AS_NODE'];

/** @param {NodeJS.ProcessEnv} [source] */
export function hostEnvironment(source = process.env) {
  const blocked = new Set(FOREIGN_RUNTIME_VARIABLES);
  return Object.fromEntries(Object.entries(source).filter(([name]) => !blocked.has(name.toUpperCase())));
}
