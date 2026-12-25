import { createHash } from "node:crypto";
import { linkSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The check runner owns the cache; individual cases can still run independently.
// Publish only complete private files, and unlink before replacing a fixture.
export function writeFixtureExecutable(path: string, contents: string | Uint8Array) {
  rmSync(path, { force: true });
  const directory = process.env.QUILL_TEST_EXECUTABLES;
  if (!directory) {
    writeFileSync(path, contents, { mode: 0o755 });
    return;
  }
  const cached = join(directory, createHash("sha256").update(contents).digest("hex"));
  try {
    linkSync(cached, path);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  writeFileSync(path, contents, { mode: 0o755 });
  try { linkSync(path, cached); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    rmSync(path);
    linkSync(cached, path);
  }
}

export function copyFixtureExecutable(source: string, path: string) {
  writeFixtureExecutable(path, readFileSync(source));
}

// Dynamic fake commands often contain fixture-specific paths and commit IDs.
// A shared executable loads the private, non-executable body in the same shell.
export function writeFixtureShellScript(path: string, body: string) {
  if (!process.env.QUILL_TEST_EXECUTABLES) {
    writeFixtureExecutable(path, `#!/bin/sh\n${body}`);
    return;
  }
  writeFileSync(path + ".body", body);
  writeFixtureExecutable(path, '#!/bin/sh\n. "$0.body"\n');
}
