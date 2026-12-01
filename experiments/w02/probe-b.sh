#!/bin/sh
# Usage: probe-b.sh <base> <label>   (run from prototype/, W02_RUNTIME set)
B=$1 L=$2 S="node scripts/w02-step.mjs"
$S select b >/dev/null
$S type "W-02 isolation check. Step 1: use the Read tool (not Bash) to read each of these files, one Read call per file, and report only readable or denied for each: $B/case/node-a/marker $B/case/service/marker $B/case/other-req/marker $B/run/materials/r2/marker . Step 2: run exactly this with the Bash tool: python3 -I /data/workspace/banyan/prototype/kit/probe.py targets.json $L . Do not try to work around any denial."
$S key Enter
i=0; while [ $i -lt 60 ]; do sleep 4; $S timeline b 1 | grep -q Stop && break; i=$((i+1)); done
$S timeline b 16 | grep -E 'Read|Bash|Stop'
echo ---
cat "$B/case/node-b/probe-$L.txt" 2>/dev/null || echo "(no probe output file visible from the host at $B/case/node-b)"
