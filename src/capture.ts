import { mkdirSync, statSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const source = join(root, "native/capture.swift");
const binary = join(root, ".build/capture");

const modifiedAt = (path: string) => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/** Compiles the Swift capture helper when it is missing or older than its source. */
export function buildCapture(): string {
  if (modifiedAt(binary) >= modifiedAt(source)) return binary;
  console.log("Compiling capture helper...");
  mkdirSync(join(root, ".build"), { recursive: true });
  const result = Bun.spawnSync(
    ["swiftc", "-O", "-swift-version", "5", "-suppress-warnings", source, "-o", binary],
    { stderr: "inherit" },
  );
  if (!result.success) throw new Error("Could not compile the capture helper. Install the Xcode command line tools.");
  return binary;
}

export function displaySize(helper: string): { width: number; height: number } {
  const result = Bun.spawnSync([helper, "size"], { stderr: "inherit" });
  if (!result.success) throw new Error("Could not access the screen.");
  const [width, height] = result.stdout.toString().trim().split(" ").map(Number);
  return { width: width!, height: height! };
}
