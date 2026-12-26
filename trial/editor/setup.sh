#!/bin/sh
# Brings the trial from a clean checkout to a built page. Nothing outside this folder and ui/node_modules is written.
set -e
cd "$(dirname "$0")"
npm ci && (cd workbench && npm ci) && (cd ../../ui && npm ci)
mkdir -p .tools
ln -sf "$HOME/.vscode/extensions/hypermarkdown.hmd-0.9.1-darwin-arm64/toolchain/bin/hmd-lsp" .tools/hmd-lsp
if [ ! -x .tools/rust-analyzer ]; then
  curl -sSL -o .tools/ra.gz https://github.com/rust-lang/rust-analyzer/releases/download/2026-12-21/rust-analyzer-aarch64-apple-darwin.gz
  echo "eb71f5344cb3ab3c91ebd392390388d829c82fe2629a421871cc7247534aad7d  .tools/ra.gz" | shasum -a 256 -c -
  gunzip -c .tools/ra.gz > .tools/rust-analyzer && chmod +x .tools/rust-analyzer
fi
npm run build
