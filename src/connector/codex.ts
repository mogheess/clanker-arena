// A champion's brain that runs on the player's own Codex instead of Claude Code.
//
// It starts the `codex` program already installed and signed in on this machine, as one
// long-running session. It never reads, stores or sends credentials.
//
// Codex has no single "no tools" switch, so this is locked down in layers:
//   1. every tool feature that can be switched off is switched off;
//   2. the sandbox is read-only and nothing is ever approved;
//   3. the moment the session starts anything other than a plain reply, it is killed,
//      so nothing a tool found can ever reach the model or leave this computer.
// A champion whose brain was stopped this way simply stops receiving orders.

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";

export interface CodexOptions {
  systemPrompt: string;
  /** Empty to use the model set in the player's Codex. */
  model: string;
  effort: string;
  /** Called with a short line when something goes wrong. */
  onProblem: (message: string) => void;
}

const SWITCHED_OFF = [
  "shell_tool", "unified_exec", "unified_exec_tty", "code_mode_host", "multi_agent", "plugins", "apps", "browser_use",
  "computer_use", "image_generation", "tool_suggest", "sleep_tool", "skill_search", "memories", "hooks", "goals",
  "workspace_dependencies",
];
/** The only things a locked-down session may produce. */
const PLAIN_ITEMS = ["userMessage", "agentMessage", "reasoning"];

export class CodexBrain {
  private child!: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private calls = new Map<number, (result: any) => void>();
  private threadId: Promise<string>;
  private waiting: ((answer: string | null) => void) | null = null;
  private reply = "";
  /** Turns started and finished, so a reply that arrives after its timeout is never mistaken for the next one. */
  private sent = 0;
  private received = 0;
  private stderr = "";
  alive = true;
  readonly auth = "Codex login";

  constructor(private options: CodexOptions) {
    const cwd = mkdtempSync(join(tmpdir(), "arena-brain-"));
    this.child = spawn("codex", ["app-server", ...SWITCHED_OFF.flatMap((feature) => ["--disable", feature])], { cwd, stdio: ["pipe", "pipe", "pipe"] });
    this.child.stderr.on("data", (chunk) => (this.stderr = (this.stderr + chunk).slice(-2000)));
    this.child.on("error", (error) => this.fail(`could not start Codex: ${error.message}`));
    this.child.on("exit", (code) => {
      if (this.alive) this.fail(`Codex session ended (code ${code}). ${this.stderr.trim().slice(-300)}`);
    });
    createInterface({ input: this.child.stdout }).on("line", (line) => this.onLine(line));

    this.threadId = (async () => {
      await this.call("initialize", { clientInfo: { name: "champion-arena", title: "Clanker Arena", version: "1.0.0" } });
      this.child.stdin.write(JSON.stringify({ method: "initialized" }) + "\n");
      const started = await this.call("thread/start", {
        ...(options.model ? { model: options.model } : {}),
        ephemeral: true,
        baseInstructions: options.systemPrompt,
        developerInstructions: "",
        sandbox: "read-only",
        approvalPolicy: "untrusted",
        cwd,
      });
      return String(started?.thread?.id ?? "");
    })();
    this.threadId.catch(() => {});
  }

  private call(method: string, params: unknown): Promise<any> {
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.calls.set(id, resolve);
      this.child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  private fail(message: string): void {
    if (!this.alive) return;
    this.options.onProblem(message);
    this.stop();
  }

  private onLine(line: string): void {
    let message: { id?: number; method?: string; params?: any; result?: any; error?: any };
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (message.method === undefined) {
      const resolve = message.id !== undefined ? this.calls.get(message.id) : undefined;
      if (message.id !== undefined) this.calls.delete(message.id);
      if (message.error) return this.fail(`Codex reported: ${JSON.stringify(message.error).slice(0, 200)}`);
      return resolve?.(message.result);
    }
    // The session asking us for anything (an approval, a tool result) means it tried to use a tool.
    if (message.id !== undefined) return this.fail(`Codex tried to use a tool (${message.method}); session stopped`);
    const item = message.params?.item;
    if ((message.method === "item/started" || message.method === "item/completed") && item && !PLAIN_ITEMS.includes(item.type)) {
      return this.fail(`Codex tried to use a tool (${item.type}); session stopped`);
    }
    if (message.method === "item/completed" && item?.type === "agentMessage") this.reply = String(item.text ?? "");
    if (message.method === "turn/completed") {
      this.received += 1;
      if (this.received < this.sent) return; // a stale reply to a question that already timed out
      const resolve = this.waiting;
      this.waiting = null;
      resolve?.(message.params?.turn?.status === "completed" ? this.reply : null);
    }
  }

  /** True while the session still owes a reply, including one whose caller gave up waiting. */
  get busy(): boolean {
    return this.received < this.sent;
  }

  /** Sends one message and resolves with the reply text, or null if there was no usable reply. */
  async ask(text: string, timeoutMs = 20_000): Promise<string | null> {
    if (!this.alive || this.busy) return null;
    this.sent += 1;
    this.reply = "";
    const answer = new Promise<string | null>((resolve) => {
      const timer = setTimeout(() => {
        if (this.waiting === finish) this.waiting = null;
        resolve(null);
      }, timeoutMs);
      const finish = (value: string | null) => {
        clearTimeout(timer);
        resolve(value);
      };
      this.waiting = finish;
    });
    const threadId = await this.threadId.catch(() => "");
    if (!threadId || !this.alive) return null;
    void this.call("turn/start", { threadId, input: [{ type: "text", text }], effort: this.options.effort });
    return answer;
  }

  stop(): void {
    if (!this.alive) return;
    this.alive = false;
    this.child.kill();
    const resolve = this.waiting;
    this.waiting = null;
    resolve?.(null);
  }
}
