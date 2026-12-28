import { spawn } from "node:child_process";
import { mkdirSync, openSync } from "node:fs";
import { dirname } from "node:path";
import type { VisualMetadata } from "./config.ts";
import { identityHeader, serverEnvironment, stopPath } from "./vite.ts";

type Probe =
  | { state: "none" }
  | { state: "visual" }
  | { state: "other"; name: string | null };

async function probe(visual: VisualMetadata): Promise<Probe> {
  try {
    const response = await fetch(`${visual.url}/ui`, {
      signal: AbortSignal.timeout(2000),
    });
    await response.body?.cancel();
    const name = response.headers.get(identityHeader);
    return name === visual.name
      ? { state: "visual" }
      : { state: "other", name };
  } catch {
    return { state: "none" };
  }
}

function otherServer(visual: VisualMetadata, name: string | null): Error {
  return new Error(
    name
      ? `${visual.url} is the visual server of "${name}", not "${visual.name}". Stop it or change the visual port.`
      : `${visual.url} is used by another server. Stop it or change the visual port.`,
  );
}

/** Reuses the shared visual server, or starts it in the background. Returns true when started. */
export async function ensureServer(
  visual: VisualMetadata,
  root: string,
): Promise<boolean> {
  const current = await probe(visual);
  if (current.state === "visual") return false;
  if (current.state === "other") throw otherServer(visual, current.name);

  mkdirSync(dirname(visual.log), { recursive: true });
  const log = openSync(visual.log, "w");
  const child = spawn(visual.command, {
    cwd: root,
    shell: true,
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, [serverEnvironment]: visual.name },
  });
  child.unref();
  let exited = false;
  child.once("exit", () => (exited = true));
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline && !exited) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const started = await probe(visual);
    if (started.state === "visual") return true;
    if (started.state === "other") throw otherServer(visual, started.name);
  }
  throw new Error(`The visual server did not start. See ${visual.log}.`);
}

/** Stops the shared visual server. Returns false when none is running. */
export async function stopServer(visual: VisualMetadata): Promise<boolean> {
  const current = await probe(visual);
  if (current.state === "none") return false;
  if (current.state === "other") throw otherServer(visual, current.name);
  await fetch(`${visual.url}${stopPath}`, { method: "POST" });
  return true;
}
