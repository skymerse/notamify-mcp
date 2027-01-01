#!/bin/sh
# Installs the server and its locked dependencies in e2e/.venv, the way a user would.
#
#   ./install.sh [python-version]     default: 3.13
#
# The suite runs the installed notamify-mcp command. Run this again after a change to the server.
set -eu
cd "$(dirname "$0")/.."
UV_PROJECT_ENVIRONMENT=e2e/.venv uv sync --frozen --no-dev --no-editable --reinstall-package notamify-mcp --python "${1:-3.13}"
