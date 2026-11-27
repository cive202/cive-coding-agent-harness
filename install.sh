#!/usr/bin/env bash
set -euo pipefail
KIT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
command -v node >/dev/null || { echo "cive requires Node.js 18+." >&2; exit 1; }
node -e 'process.exit(Number(process.versions.node.split(".")[0] < 18))' \
  || { echo "cive requires Node.js 18+." >&2; exit 1; }

for AGENT_DIR in "$HOME/.codex/skills" "$HOME/.claude/skills"; do
  mkdir -p "$AGENT_DIR/cive"
  cp "$KIT_DIR/skills/cive/SKILL.md" "$AGENT_DIR/cive/SKILL.md"
done

BIN_DIR="${CIVE_BIN_DIR:-$HOME/.local/bin}"
BIN="$BIN_DIR/cive"
TARGET="$KIT_DIR/tools/cive.mjs"
mkdir -p "$BIN_DIR"
if [[ -e "$BIN" || -L "$BIN" ]] && [[ "$(readlink "$BIN" 2>/dev/null || true)" != "$TARGET" ]]; then
  echo "Refusing to replace existing file: $BIN" >&2; exit 1
fi
ln -sfn "$TARGET" "$BIN"
echo "cive installed."
echo "  CLI: $BIN"
echo "  Skill: Codex and Claude Code"
[[ ":$PATH:" == *":$BIN_DIR:"* ]] || echo "  Add $BIN_DIR to PATH, or run $BIN directly."
