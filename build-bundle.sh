#!/usr/bin/env bash
# Builds the gateway and assembles everything needed to run it on another PC
# (host mode, no container, ambient ~/.claude auth) into ./deploy-bundle/.
#
# node_modules is deliberately NOT included — pnpm's symlink-heavy layout
# breaks when copied across machines/filesystems (OneDrive sync, WSL /mnt/c,
# etc.). deploy.sh installs dependencies fresh on the target machine instead
# (needs internet access there once).
#
# Run:  bash build-bundle.sh
# Then: tar czf deploy-bundle.tar.gz deploy-bundle/   (and copy to the other PC)
#
# On the other PC: fill deploy-bundle/.env.sample → deploy-bundle/.env, then:
#   cd deploy-bundle && ./deploy.sh up
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$ROOT_DIR/app"
BUNDLE_DIR="$ROOT_DIR/deploy-bundle"

(cd "$APP_DIR" && pnpm install --frozen-lockfile && pnpm run build)

[ -f "$BUNDLE_DIR/.env" ] && cp "$BUNDLE_DIR/.env" "/tmp/deploy-bundle.env.bak"
rm -rf "$BUNDLE_DIR"
mkdir -p "$BUNDLE_DIR"
[ -f "/tmp/deploy-bundle.env.bak" ] && mv "/tmp/deploy-bundle.env.bak" "$BUNDLE_DIR/.env"
cp -R "$APP_DIR/dist" "$BUNDLE_DIR/dist"
cp "$APP_DIR/package.json" "$BUNDLE_DIR/package.json"
cp "$APP_DIR/.env.sample" "$BUNDLE_DIR/.env.sample"
cp "$APP_DIR/deploy/docker-compose.dev.yml" "$BUNDLE_DIR/docker-compose.dev.yml"
cp "$APP_DIR/deploy/bundle-deploy.sh" "$BUNDLE_DIR/deploy.sh"
chmod +x "$BUNDLE_DIR/deploy.sh"

echo "[build-bundle] ready: $BUNDLE_DIR"
echo "[build-bundle] next: tar czf deploy-bundle.tar.gz deploy-bundle/  (then copy to the target PC)"
echo "[build-bundle] on the target PC: cp .env.sample .env, fill it in, then ./deploy.sh up"
