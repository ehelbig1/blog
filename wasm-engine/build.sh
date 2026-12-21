#!/usr/bin/env bash
# Builds the demo engine and puts the two files the site serves in static/wasm/.
# Needs Rust with the wasm32-unknown-unknown target, and wasm-pack.
# The built files are committed: the deploy workflow does not build Rust.
set -euo pipefail

cd "$(dirname "$0")"
cargo test --quiet
wasm-pack build --target web --release --out-dir pkg --no-typescript
install -m 0644 pkg/blog_wasm_engine.js pkg/blog_wasm_engine_bg.wasm ../static/wasm/
rm -rf pkg
ls -l ../static/wasm/
