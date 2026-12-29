import { execFile, spawn } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TestProject } from "vitest/node";

const run = promisify(execFile);
const serverModule = fileURLToPath(new URL("../../discologue-server", import.meta.url));

/** Never contacted: the server trusts tokens signed with its own key, whoever they say issued them. */
const issuer = "https://sign-in.invalid";
const database = "discologue-live-check";

declare module "vitest" {
  export interface ProvidedContext {
    uri: string;
    database: string;
    issuer: string;
    signingKey: string;
  }
}

/** Runs our server module on a throwaway SpacetimeDB, away from any database you use. */
export default async function setup(project: TestProject) {
  const dir = await mkdtemp(join(tmpdir(), "discologue-live-"));
  const keys = generateKeyPairSync("ec", {
    namedCurve: "P-256",
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  const publicKey = join(dir, "key.pub");
  const privateKey = join(dir, "key");
  await writeFile(publicKey, keys.publicKey);
  await writeFile(privateKey, keys.privateKey, { mode: 0o600 });

  const port = await freePort();
  const uri = `http://127.0.0.1:${port}`;
  let log = "";
  // On disk, because SpacetimeDB can't store portraits with --in-memory.
  const server = spawn("spacetime", [
    "start", "--non-interactive", "--listen-addr", `127.0.0.1:${port}`, "--data-dir", join(dir, "data"),
    "--jwt-pub-key-path", publicKey, "--jwt-priv-key-path", privateKey,
  ], { detached: true });
  server.stdout.on("data", (chunk) => (log += chunk));
  server.stderr.on("data", (chunk) => (log += chunk));

  const stop = async () => {
    // The whole group: `spacetime` starts the server as a child process.
    try { process.kill(-server.pid!, "SIGTERM"); } catch { /* Already gone. */ }
    await rm(dir, { recursive: true, force: true, maxRetries: 5 });
  };

  try {
    await until(async () => (await fetch(`${uri}/v1/ping`)).ok);
    await run("spacetime", [
      "publish", database, "--server", uri, "--anonymous", "--yes", "--module-path", serverModule,
    ], { env: { ...process.env, AUTH_ISSUER_URL: issuer } });
  } catch (error) {
    await stop();
    throw new Error(`Could not start the check's server.\n${String(error)}\n${log}`);
  }

  project.provide("uri", uri);
  project.provide("database", database);
  project.provide("issuer", issuer);
  project.provide("signingKey", keys.privateKey);
  return stop;
}

function freePort() {
  return new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

async function until(check: () => Promise<boolean>) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (await check().catch(() => false)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("SpacetimeDB didn't start within 10 seconds.");
}
