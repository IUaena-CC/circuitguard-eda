#!/usr/bin/env bash
set -euo pipefail

TARGET="${CIRCUITGUARD_SKILL_TARGET:-claude}"
REPO_URL="https://github.com/IUaena-CC/circuitguard-eda.git"

case "$TARGET" in
  claude) BASE_DIR="${HOME}/.claude/skills" ;;
  codex)  BASE_DIR="${HOME}/.codex/skills" ;;
  agents) BASE_DIR="${HOME}/.agents/skills" ;;
  local)  BASE_DIR="$(pwd)/.agents/skills" ;;
  *)
    echo "Unsupported CIRCUITGUARD_SKILL_TARGET='$TARGET' (use claude|codex|agents|local)" >&2
    exit 1
    ;;
esac

DEST_DIR="${BASE_DIR}/circuitguard"
TMP_DIR="$(mktemp -d)"
cleanup() { rm -rf "$TMP_DIR"; }
trap cleanup EXIT

echo "[CircuitGuard Skill] Installing progressive SKILL.md + references/ -> ${DEST_DIR}"
mkdir -p "${BASE_DIR}" "${DEST_DIR}"

git clone --depth 1 --quiet "${REPO_URL}" "${TMP_DIR}/repo"
cp "${TMP_DIR}/repo/SKILL.md" "${DEST_DIR}/SKILL.md"
if [ -d "${TMP_DIR}/repo/references" ]; then
  rm -rf "${DEST_DIR}/references"
  cp -R "${TMP_DIR}/repo/references" "${DEST_DIR}/references"
fi

echo "[CircuitGuard Skill] Installed cleanly at: ${DEST_DIR}"
