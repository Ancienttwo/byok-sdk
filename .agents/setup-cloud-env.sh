#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
cd "$REPO_ROOT"

# Allow non-interactive shells that source ~/.bashrc via BASH_ENV to load PATH exports.
if [ -f "$HOME/.bashrc" ]; then
  sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true
fi

# 1. Linux system packages for desktop nsh-app (QuickJS bindgen, GTK4, GStreamer,
#    packaging tools) and Secret Service / headless test support.
if command -v apt-get >/dev/null 2>&1; then
  APT_PKGS=(
    clang
    libclang-dev
    pkg-config
    libgtk-4-dev
    libgstreamer1.0-dev
    libgstreamer-plugins-base1.0-dev
    desktop-file-utils
    file
    squashfs-tools
    dbus-x11
    gnome-keyring
    libsecret-tools
    xvfb
  )
  MISSING_PKGS=()
  for pkg in "${APT_PKGS[@]}"; do
    if ! dpkg-query -W -f='${Status}\n' "$pkg" 2>/dev/null | grep -qx 'install ok installed'; then
      MISSING_PKGS+=("$pkg")
    fi
  done
  if [ "${#MISSING_PKGS[@]}" -gt 0 ]; then
    SUDO=""
    if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
      SUDO="sudo"
    fi
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get update -qq
    $SUDO env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${MISSING_PKGS[@]}"
  fi
fi

# 2. Pinned Node.js version from .node-version.
NODE_VERSION="$(tr -d '[:space:]' < .node-version)"
if [ "$(node -v 2>/dev/null || true)" != "v${NODE_VERSION}" ]; then
  export NVM_DIR="${NVM_DIR:-/opt/nvm}"
  if [ ! -s "$NVM_DIR/nvm.sh" ] && [ -s "$HOME/.nvm/nvm.sh" ]; then
    export NVM_DIR="$HOME/.nvm"
  fi
  if [ -s "$NVM_DIR/nvm.sh" ]; then
    # shellcheck source=/dev/null
    . "$NVM_DIR/nvm.sh"
    if [ ! -d "$NVM_DIR/versions/node/v${NODE_VERSION}" ]; then
      nvm install "${NODE_VERSION}"
    fi
    nvm alias default "${NODE_VERSION}" >/dev/null
    if [ -L "$NVM_DIR/current" ] || [ -w "$NVM_DIR" ]; then
      ln -sfn "$NVM_DIR/versions/node/v${NODE_VERSION}" "$NVM_DIR/current"
    fi
    export PATH="$NVM_DIR/versions/node/v${NODE_VERSION}/bin:$PATH"
  fi
fi
if [ "$(node -v)" != "v${NODE_VERSION}" ]; then
  echo "Expected Node v${NODE_VERSION}, got $(node -v)" >&2
  exit 1
fi

# 3. Pinned Bun version from root package.json packageManager.
BUN_VERSION="$(node -p "JSON.parse(require('node:fs').readFileSync('package.json','utf8')).packageManager.replace(/^bun@/, '')")"
BUN_BIN="$HOME/.bun/bin/bun"
if [ ! -x "$BUN_BIN" ] || [ "$("$BUN_BIN" --version 2>/dev/null || true)" != "$BUN_VERSION" ]; then
  curl -fsSL https://bun.sh/install | BUN_INSTALL="$HOME/.bun" bash -s -- "bun-v${BUN_VERSION}"
fi
touch "$HOME/.bashrc"
grep -qxF 'export PATH="$HOME/.bun/bin:$PATH"' "$HOME/.bashrc" || echo 'export PATH="$HOME/.bun/bin:$PATH"' >> "$HOME/.bashrc"
grep -qxF 'export BYOK_TEST_BUN_BIN="$HOME/.bun/bin/bun"' "$HOME/.bashrc" || echo 'export BYOK_TEST_BUN_BIN="$HOME/.bun/bin/bun"' >> "$HOME/.bashrc"
export PATH="$HOME/.bun/bin:$PATH"
export BYOK_TEST_BUN_BIN="$HOME/.bun/bin/bun"
if [ "$(bun --version)" != "$BUN_VERSION" ]; then
  echo "Expected Bun ${BUN_VERSION}, got $(bun --version)" >&2
  exit 1
fi

# 4. Pinned Rust toolchain for byok-shell and byok-nsh-adapter.
RUST_CHANNEL="$(node -e "const fs=require('node:fs'); console.log(fs.readFileSync('examples/desktop-bot-app/nsh-app/ext/byok-nsh-adapter/rust-toolchain.toml','utf8').match(/channel\s*=\s*\"([^\"]+)\"/)[1])")"
if ! rustup toolchain list | grep -q "^${RUST_CHANNEL}"; then
  rustup toolchain install "${RUST_CHANNEL}" --profile minimal --no-self-update
fi

# 5. Workspace dependencies, package dist builds, and desktop Host bundle.
bun ci
bun run build
bun run --filter @byok-sdk/example-desktop-bot-app build:host

# 6. Pinned NSH CLI binary (with source-build fallback if the moving nightly tag rotated).
if ! node examples/desktop-bot-app/scripts/nsh.mjs ensure; then
  NSH_CHANNEL="$(node -e "import('./examples/desktop-bot-app/scripts/nsh.mjs').then(m => console.log(m.loadPin().channel))")"
  if [ "$NSH_CHANNEL" = "nightly" ]; then
    echo "Pinned nightly NSH archive unavailable or moved; building exact pinned commit from source (--locked)"
    CARGO_PROFILE_RELEASE_OPT_LEVEL=0 \
    CARGO_PROFILE_RELEASE_DEBUG=0 \
    CARGO_INCREMENTAL=0 \
      node examples/desktop-bot-app/scripts/nsh.mjs build-cli-from-source
  else
    exit 1
  fi
fi
