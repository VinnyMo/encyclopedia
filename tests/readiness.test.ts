import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

function check(script: string, seconds: number) {
  const dir = mkdtempSync(join(tmpdir(), "encyclopedia-readiness-"));
  try {
    writeFileSync(join(dir, "curl"), "#!/bin/bash\n" + script, { mode: 0o700 });
    return spawnSync(
      "bash",
      [
        "scripts/check-health.sh",
        "Origin HTTPS",
        String(seconds),
        "--resolve",
        "site.test:443:127.0.0.1",
        "https://site.test/api/health",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: dir + ":" + process.env.PATH,
          PROBE_STATE: join(dir, "count"),
        },
        timeout: 15000,
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a stale certificate and an unready response can recover after reload", () => {
  const result = check(
    `count=$(cat "$PROBE_STATE" 2>/dev/null || echo 0)
echo "$((count+1))" > "$PROBE_STATE"
case "$count" in
0) echo 'certificate hostname mismatch' >&2; exit 60 ;;
1) echo '<html>reloading</html>' ;;
*) echo '{"ok":true}' ;;
esac`,
    8,
  );
  assert.equal(result.status, 0);
  assert.match(result.stdout, /attempt 3/);
  assert.doesNotMatch(result.stderr, /Traceback/);
});

test("a persistent TLS failure reaches the deadline and fails closed", () => {
  const result = check("echo 'hostname mismatch' >&2; exit 60", 2);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /within 2s.*status 60.*hostname mismatch/);
});
