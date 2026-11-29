import { cases, CaseSkipped, cleanupSeed } from "../test_worktree";

self.onmessage = async (event: MessageEvent<string | null | { env: NodeJS.ProcessEnv }>) => {
  if (event.data && typeof event.data === "object") {
    Object.assign(process.env, event.data.env);
    return;
  }
  if (event.data === null) {
    cleanupSeed();
    self.postMessage(null);
    self.close();
    return;
  }
  try {
    await cases[event.data]();
    self.postMessage({ passed: true, skipped: false, output: "" });
  } catch (error) {
    self.postMessage(error instanceof CaseSkipped
      ? { passed: false, skipped: true, output: String(error) }
      : { passed: false, skipped: false, output: error instanceof Error ? error.stack ?? String(error) : String(error) });
  }
};
