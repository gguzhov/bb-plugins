import { execFile, spawn, type ChildProcess } from "node:child_process";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { APP_LABEL, APP_NAME } from "./app.ts";

const exec = promisify(execFile);
const STARTUP_MS = 15_000;
const CHECK_MS = 500;

type NativeOptions = {
  root: string;
  directory: string;
  version: string;
  enabled: () => boolean;
  lastPollAt: () => number | null;
  pidChanged: (pid: number | null) => void;
};

async function prepareBinary(options: NativeOptions, signal: AbortSignal): Promise<string> {
  const directory = join(options.directory, "native");
  const file = join(directory, `bb-notch-bar-${options.version}-${process.arch}`);
  const ready = await stat(file).catch(() => null);
  if (ready?.isFile()) return file;

  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temp = `${file}.building-${process.pid}`;
  try {
    await exec("/bin/bash", [join(options.root, "native", "build.sh"), "--helper", temp], {
      signal, timeout: 8 * 60_000, maxBuffer: 2 * 1024 * 1024,
    });
    await exec(temp, ["--selftest"], { signal, timeout: 10_000 });
    await rename(temp, file);
  } finally {
    await rm(temp, { force: true });
  }
  return file;
}

async function stopLegacy(domain: string) {
  const path = join(homedir(), "Applications", `${APP_NAME}.app`, "Contents", "MacOS", APP_NAME);
  const target = `${domain}/${APP_LABEL}`;
  const running = await exec("/bin/launchctl", ["print", target]).catch(() => null);
  if (!running?.stdout.split("\n").some((line) => line.trim() === `program = ${path}`)) return false;
  await exec("/bin/launchctl", ["bootout", target]);
  return true;
}

async function restoreLegacy(domain: string) {
  const plist = join(homedir(), "Library", "LaunchAgents", `${APP_LABEL}.plist`);
  await exec("/bin/launchctl", ["bootstrap", domain, plist]);
}

function stop(process: ChildProcess) {
  if (process.exitCode !== null || process.signalCode !== null) return;
  process.kill("SIGTERM");
}

export async function runNativeBar(options: NativeOptions, signal: AbortSignal): Promise<void> {
  if (process.platform !== "darwin") return;
  const domain = `gui/${process.getuid!()}`;

  while (!signal.aborted) {
    if (!options.enabled()) {
      await delay(800, undefined, { signal }).catch(() => {});
      continue;
    }
    const console = await stat("/dev/console");
    if (console.uid !== process.getuid!()) {
      await delay(5000, undefined, { signal }).catch(() => {});
      continue;
    }
    let file: string;
    try {
      file = await prepareBinary(options, signal);
    } catch (error) {
      if (signal.aborted) return;
      throw error;
    }
    if (signal.aborted || !options.enabled()) continue;

    const migrated = await stopLegacy(domain);
    const started = Date.now();
    const child = spawn(file, [], {
      stdio: "ignore",
      env: { ...process.env, BB_NOTCH_BAR_MANAGED: "1", BB_NOTCH_BAR_MASCOT: join(options.root, "native", "Assets", "mascot") },
    });
    const ended = new Promise((resolve) => {
      child.once("error", resolve);
      child.once("exit", resolve);
    });
    const terminate = () => stop(child);
    signal.addEventListener("abort", terminate, { once: true });
    if (signal.aborted) terminate();

    options.pidChanged(child.pid ?? null);
    let responsive = false;
    let exited = false;
    try {
      while (!signal.aborted && options.enabled() && !exited) {
        const outcome = await Promise.race([ended.then(() => "exit"), delay(CHECK_MS).then(() => "check")]);
        exited = outcome === "exit";
        responsive ||= (options.lastPollAt() ?? 0) >= started;
        if (!responsive && Date.now() - started > STARTUP_MS) throw new Error("Notch Bar did not connect to BB.");
      }
      if (exited && !signal.aborted && options.enabled()) throw new Error("Notch Bar stopped unexpectedly.");
    } catch (error) {
      stop(child);
      if (migrated && !responsive && !signal.aborted) await restoreLegacy(domain).catch(() => {});
      throw error;
    } finally {
      signal.removeEventListener("abort", terminate);
      stop(child);
      await Promise.race([ended, delay(1200)]);
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      options.pidChanged(null);
    }
  }
}
