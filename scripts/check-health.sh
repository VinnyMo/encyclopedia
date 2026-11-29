#!/bin/bash
# Each attempt starts a new connection so a graceful Nginx reload can take effect.
set -eu
label=$1
window=$2
shift 2
deadline=$((SECONDS + window))
attempt=0
while (( SECONDS < deadline )); do
    attempt=$((attempt + 1))
    timeout=$((deadline - SECONDS))
    if (( timeout > 8 )); then timeout=8; fi
    if (( timeout < 1 )); then break; fi
    if response=$(curl --fail --silent --show-error --max-filesize 65536 --max-time "$timeout" "$@" 2>&1); then
        if /usr/bin/python3 -c '
import json, sys
try:
    body = json.load(sys.stdin)
except ValueError:
    sys.exit(1)
sys.exit(0 if isinstance(body, dict) and body.get("ok") is True else 1)
' <<< "$response"; then
            echo "$label healthy (attempt $attempt)."
            exit 0
        fi
        reason='Endpoint returned an unexpected health response.'
    else
        reason="curl exited with status $?: ${response:0:350}"
    fi
    if (( attempt == 1 )); then echo "Waiting up to ${window}s for $label. $reason" >&2; fi
    if (( SECONDS < deadline )); then sleep 1; fi
done
echo "$label did not become healthy within ${window}s. ${reason:-No response received.}" >&2
exit 1
