#!/usr/bin/env bash
# Story 2.1 regression verification gate.
# Run from app/ after any changes to the spike scripts or package.json:
#   bash scripts/verify-story-2-1.sh
# Exits 0 only if every check passes.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

pass() { echo "  ✅  $1"; }
fail() { echo "  ❌  $1"; FAILURES=$((FAILURES + 1)); }

FAILURES=0
echo ""
echo "=== Story 2.1 Verification Gate ==="
echo ""

# ── 1. Spike files present ────────────────────────────────────────────────────
echo "1/5  Spike script files"
[[ -f "$APP_DIR/scripts/spike-2-1/step1-start.mjs" ]] \
  && pass "step1-start.mjs exists" \
  || fail "step1-start.mjs MISSING"
[[ -f "$APP_DIR/scripts/spike-2-1/step2-resume.mjs" ]] \
  && pass "step2-resume.mjs exists" \
  || fail "step2-resume.mjs MISSING"

# ── 2. Spike files are valid ESM syntax ──────────────────────────────────────
echo ""
echo "2/5  Spike script syntax (node --check)"
node --check "$APP_DIR/scripts/spike-2-1/step1-start.mjs" \
  && pass "step1-start.mjs syntax OK" \
  || fail "step1-start.mjs syntax error"
node --check "$APP_DIR/scripts/spike-2-1/step2-resume.mjs" \
  && pass "step2-resume.mjs syntax OK" \
  || fail "step2-resume.mjs syntax error"

# ── 3. SDK in package.json dependencies ──────────────────────────────────────
echo ""
echo "3/5  @anthropic-ai/claude-agent-sdk in dependencies"
if grep -q '"@anthropic-ai/claude-agent-sdk"' "$APP_DIR/package.json"; then
  pass "@anthropic-ai/claude-agent-sdk present in package.json"
else
  fail "@anthropic-ai/claude-agent-sdk MISSING from package.json"
fi
# Verify it is in dependencies (not just devDependencies)
if node -e "
  const p = require('${APP_DIR}/package.json');
  if (!p.dependencies || !p.dependencies['@anthropic-ai/claude-agent-sdk']) {
    process.exit(1);
  }
" 2>/dev/null; then
  pass "SDK is in dependencies (production — required for Story 2.3)"
else
  fail "SDK not found under dependencies key"
fi

# ── 4. Gitignore excludes state file ─────────────────────────────────────────
echo ""
echo "4/5  .session-state.json is gitignored"
# Create a temp state file and verify git ignores it
TEMP_STATE="$APP_DIR/scripts/spike-2-1/.session-state.json"
CREATED_TEMP=false
if [[ ! -f "$TEMP_STATE" ]]; then
  echo '{"test":true}' > "$TEMP_STATE"
  CREATED_TEMP=true
  trap 'rm -f "$TEMP_STATE"' EXIT
fi
if git -C "$APP_DIR" check-ignore -q "$TEMP_STATE" 2>/dev/null; then
  pass ".session-state.json is gitignored"
else
  fail ".session-state.json is NOT gitignored — would be committed"
fi
if [[ "$CREATED_TEMP" == "true" ]]; then
  rm -f "$TEMP_STATE"
  trap - EXIT
fi

# ── 5. Full build gate ────────────────────────────────────────────────────────
echo ""
echo "5/5  Build gate (typecheck → lint → unit → e2e → build)"
cd "$APP_DIR"

echo "      typecheck..."
if pnpm run --silent typecheck 2>&1; then
  pass "typecheck"
else
  fail "typecheck failed"
fi

echo "      lint..."
if pnpm run --silent lint 2>&1; then
  pass "lint"
else
  fail "lint reported issues"
fi

echo "      unit tests..."
UNIT_OUT=$(pnpm run --silent test 2>&1)
# Jest summary line: "Tests:       94 passed, 94 total"
UNIT_PASS=$(echo "$UNIT_OUT" | grep -E '^Tests:' | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+')
if [[ "$UNIT_PASS" == "94" ]]; then
  pass "unit tests: 94/94"
else
  fail "unit tests: expected 94 passed, got '${UNIT_PASS:-0}'"
fi

echo "      e2e tests..."
E2E_OUT=$(pnpm run --silent test:e2e 2>&1)
# Jest summary line: "Tests:       14 passed, 14 total"
E2E_PASS=$(echo "$E2E_OUT" | grep -E '^Tests:' | grep -oE '[0-9]+ passed' | grep -oE '[0-9]+')
if [[ "$E2E_PASS" == "14" ]]; then
  pass "e2e tests: 14/14"
else
  fail "e2e tests: expected 14 passed, got '${E2E_PASS:-0}'"
fi

echo "      build..."
if pnpm run --silent build 2>&1 | grep -qi "error"; then
  fail "build failed"
else
  pass "build"
fi

# ── Result ────────────────────────────────────────────────────────────────────
echo ""
echo "==================================="
if [[ $FAILURES -eq 0 ]]; then
  echo "✅  ALL CHECKS PASSED — Story 2.1 gate green"
  exit 0
else
  echo "❌  $FAILURES CHECK(S) FAILED — fix before committing changes"
  exit 1
fi
