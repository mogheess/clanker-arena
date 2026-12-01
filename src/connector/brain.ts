// One long-running, locked-down Claude Code session used as a champion's brain.
//
// This launches the `claude` program already installed and signed in on this machine.
// It never reads, stores or sends credentials. The session gets no tools at all:
// it can only read the report it is given and answer with text.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

export interface BrainOptions {
  systemPrompt: string;
  model: string;
  /** Battle decisions turn hidden reasoning off for speed. Design work leaves it on. */
  fast: boolean;
  effort?: string;
  /** Called with a short line when something goes wrong. */
  onProblem: (message: string) => void;
}

export class Brain {
  private child: ChildProcessWithoutNullStreams;
  private waiting: ((answer: string | null) => void) | null = null;
  /** Messages sent and replies received, so a reply that arrives after its timeout is never mistaken for the next one. */
  private sent = 0;
  private received = 0;
  private stderr = "";
  alive = true;
  /** How this session is paying for model calls. Only the presence of the variable is checked, never its value. */
  readonly auth: string;

  constructor(private options: BrainOptions) {
    const useApiKey = Boolean(process.env.ANTHROPIC_API_KEY);
    this.auth = useApiKey ? "API key" : "Claude Code login";

    // Start from a clean environment so the session behaves like `claude` in a plain terminal.
    const env: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(process.env)) {
      const inherited = key.startsWith("CLAUDE") || key.startsWith("ANTHROPIC");
      if (!inherited || key === "ANTHROPIC_API_KEY") env[key] = value;
    }
    env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
    if (options.fast) env.MAX_THINKING_TOKENS = "0"; // battle decisions must be fast; no hidden reasoning

    const flags = [
      "-p",
      "--model", options.model,
      "--input-format", "stream-json",
      "--output-format", "stream-json",
      "--verbose",
      "--no-session-persistence",
      "--disable-slash-commands",
      "--setting-sources", "",
      "--strict-mcp-config",
      "--permission-prompts", "none",
      "--system-prompt", options.systemPrompt,
      "--tools", "",
      "--disallowedTools", "mcp__*",
    ];
    if (options.effort) flags.push("--effort", options.effort);
    this.child = spawn("claude", flags, {
      cwd: mkdtempSync(join(tmpdir(), "arena-brain-")),
      env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stderr.on("data", (chunk) => (this.stderr = (this.stderr + chunk).slice(-2000)));
    this.child.on("error", (error) => {
      this.alive = false;
      options.onProblem(`could not start Claude Code: ${error.message}`);
      this.settle(null);
    });
    this.child.on("exit", (code) => {
      if (this.alive) options.onProblem(`Claude Code session ended (code ${code}). ${this.stderr.trim().slice(-300)}`);
      this.alive = false;
      this.settle(null);
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => this.onLine(line));
  }

  private settle(answer: string | null): void {
    const resolve = this.waiting;
    this.waiting = null;
    resolve?.(answer);
  }

  private onLine(line: string): void {
    let event: { type?: string; subtype?: string; is_error?: boolean; result?: string; tools?: unknown[]; mcp_servers?: unknown[] };
    try {
      event = JSON.parse(line);
    } catch {
      return;
    }
    if (event.type === "system" && event.subtype === "init") {
      // Refuse to play if the session somehow came up with tools.
      const toolCount = (event.tools?.length ?? 0) + (event.mcp_servers?.length ?? 0);
      if (toolCount > 0) {
        this.options.onProblem("session started with tools available; stopping it");
        this.stop();
      }
      return;
    }
    if (event.type !== "result") return;
    this.received += 1;
    if (this.received < this.sent) return; // a stale reply to a question that already timed out
    if (event.is_error) {
      this.options.onProblem(`Claude Code reported: ${String(event.result ?? event.subtype).slice(0, 200)}`);
      this.settle(null);
    } else {
      this.settle(String(event.result ?? ""));
    }
  }

  /** True while the session still owes a reply, including one whose caller gave up waiting. */
  get busy(): boolean {
    return this.received < this.sent;
  }

  /** Sends one message and resolves with the reply text, or null if there was no usable reply. */
  ask(text: string, timeoutMs = 20_000): Promise<string | null> {
    if (!this.alive || this.busy) return Promise.resolve(null);
    this.sent += 1;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiting === finish) this.waiting = null;
        resolve(null);
      }, timeoutMs);
      const finish = (answer: string | null) => {
        clearTimeout(timer);
        resolve(answer);
      };
      this.waiting = finish;
      this.child.stdin.write(JSON.stringify({ type: "user", message: { role: "user", content: text } }) + "\n");
    });
  }

  stop(): void {
    if (!this.alive) return;
    this.alive = false;
    this.child.stdin.end();
    this.child.kill();
    this.settle(null);
  }
}
