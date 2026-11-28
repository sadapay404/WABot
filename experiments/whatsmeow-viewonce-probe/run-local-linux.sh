#!/usr/bin/env bash
# Build and run the isolated whatsmeow probe on Linux.
# This never reads or writes Nexus-WA files.
set -euo pipefail

if [ -x "$HOME/.local/nexus-go-1.27.1/go/bin/go" ]; then
  export PATH="$HOME/.local/nexus-go-1.27.1/go/bin:$PATH"
fi

command -v go >/dev/null 2>&1 || {
  echo "Go 1.26+ is required. Install Go first, then rerun this script."
  exit 1
}
command -v gcc >/dev/null 2>&1 || {
  echo "gcc is required for the isolated SQLite store. Install gcc, then rerun this script."
  exit 1
}

go version
go mod tidy
CGO_ENABLED=1 go build -trimpath -o nexus-whatsmeow-once-probe .
exec ./nexus-whatsmeow-once-probe
