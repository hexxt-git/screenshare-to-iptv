import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const dir = join(import.meta.dir, "../logs");
mkdirSync(dir, { recursive: true });

/** Path of today's log file, which receives every line, quiet ones included. */
export const logFile = () => join(dir, `${new Date().toISOString().slice(0, 10)}.log`);

function write(line: string, quiet: boolean) {
  const stamped = `${new Date().toISOString().slice(11, 23)} ${line}`;
  appendFileSync(logFile(), stamped + "\n");
  if (!quiet) console.log(stamped);
}

/** Logs to the console and the log file. */
export const log = (line: string) => write(line, false);

/** Logs only to the file, for frequent lines such as HLS segment requests. */
export const logQuiet = (line: string) => write(line, true);

/** Forwards a child process's output, line by line, to the log. */
export async function logStream(prefix: string, stream: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let pending = "";
  for await (const chunk of stream) {
    pending += decoder.decode(chunk, { stream: true });
    const lines = pending.split(/\r?\n|\r/);
    pending = lines.pop()!;
    for (const line of lines) if (line.trim()) log(`${prefix} ${line}`);
  }
  if (pending.trim()) log(`${prefix} ${pending}`);
}
