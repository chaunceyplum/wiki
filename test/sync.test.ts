// Runs the real CLI and hooks against a stand-in wiki.
import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTurns } from "../cli/transcript.mjs";

const CLI = join(import.meta.dirname, "../cli/wiki-sync.mjs");
let server: Server, url: string, dir: string, repo: string, transcript: string;
let requests: { path: string; auth: string; body: any }[] = [];
let respond = 200;

const run = (script: string, args: string[], opts: { env?: Record<string, string>; input?: object } = {}) =>
  new Promise<string>((resolve, reject) => {
    // Start from a clean environment, because these tests may themselves run inside a Claude Code session.
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(CLAUDE|WIKI)/.test(k)));
    const child = execFile(process.execPath, [script, ...args], { cwd: repo, env: { ...env, CLAUDE_CONFIG_DIR: join(dir, "claude"), ...opts.env } as any },
      (err, out, stderr) => (err ? reject(new Error(stderr)) : resolve(out)));
    child.stdin!.end(opts.input ? JSON.stringify(opts.input) : "");
  });
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(ok(), "timed out");
};
const say = (...entries: object[]) => appendFileSync(transcript, entries.map((e) => JSON.stringify(e) + "\n").join(""));
const ask = (uuid: string, text: string) => ({ type: "user", uuid, timestamp: "2026-01-01T00:00:00Z", message: { content: text } });
const reply = (...content: object[]) => ({ type: "assistant", message: { content } });
const text = (t: string) => ({ type: "text", text: t });
const tool = { type: "tool_use", name: "Bash", input: {} };
const result = { type: "user", uuid: "r", message: { content: [{ type: "tool_result", content: "TOOL OUTPUT" }] } };
const stop = (extra = {}) => ({ hook_event_name: "Stop", session_id: "sess-1", transcript_path: transcript, cwd: repo, ...extra });

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d)).on("end", () => {
      requests.push({ path: req.url!, auth: req.headers.authorization ?? "", body: raw && JSON.parse(raw) });
      res.writeHead(respond, { "Content-Type": "application/json" }).end(JSON.stringify({ status: "created" }));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "wiki-sync-"));
  repo = join(dir, "repo");
  transcript = join(dir, "t.jsonl");
  mkdirSync(join(repo, ".git"), { recursive: true });
  requests = [];
  respond = 200;
  return () => rmSync(dir, { recursive: true, force: true });
});

test("reading a transcript: closing answers only, and only what a person typed", () => {
  const lines = [
    ask("a", "fix it<system-reminder>hidden</system-reminder>"),
    reply(text("Let me look.")), reply(tool), result,
    { type: "user", uuid: "m", isMeta: true, message: { content: "skill text" } },
    { type: "attachment", attachment: { type: "queued_command", commandMode: "prompt", prompt: "and the docs" } },
    { type: "assistant", isSidechain: true, message: { content: [text("subagent")] } },
    reply(text("Fixed.")),
    { type: "user", uuid: "n", origin: { kind: "task-notification" }, message: { content: "<task-notification>x" } },
    reply(tool), result, reply(text("Tests pass.")),
    ask("b", "<command-name>/clear</command-name><command-args></command-args>"),
    ask("c", "<command-name>/blog-draft</command-name><command-args>queues</command-args>"),
    reply(text("Drafting.")), reply(tool),
    { type: "user", uuid: "i", message: { content: [text("[Request interrupted by user]")] } },
  ];
  const turns = readTurns(lines.map((l) => JSON.stringify(l)).join("\n") + '\n{"type":"us');
  assert.deepEqual(turns.map(({ key, prompt, answer }) => [key, prompt, answer]), [
    ["a", "fix it\n\nand the docs", "Fixed.\n\nTests pass."],
    ["c", "/blog-draft queues", "Drafting."],
  ]);
});

test("local hook: conversations are opt-in, masked, sent once, and kept while the wiki is down", async () => {
  await run(CLI, ["setup"], { env: { WIKI_URL: url, WIKI_API_TOKEN: "local-token" } });
  const script = join(dir, "claude/wiki-sync/wiki-sync.mjs");
  const queue = join(dir, "claude/wiki-sync/queue.jsonl");
  await run(script, ["enable"]);
  requests = [];
  say(ask("a", "use WIKI_PASSWORD=h7Gq2pLz99"), reply(tool), result);
  const event = stop({ last_assistant_message: "Done." }); // not in the transcript yet
  await run(script, ["hook"], { input: event });
  assert.ok(!existsSync(queue), "off until asked for");

  await run(script, ["enable", "--conversations"]);
  respond = 503;
  await run(script, ["hook"], { input: event });
  await until(() => requests.length === 1 && existsSync(queue));
  assert.ok(!readFileSync(queue, "utf8").includes("h7Gq2pLz99"), "masked on disk too");

  respond = 200;
  say(reply(text("Done.")), ask("b", "next"), reply(text("Sure.")));
  await run(script, ["hook"], { input: stop({ last_assistant_message: "Sure." }) });
  await until(() => requests.length === 2);
  const { path, auth, body } = requests[1];
  assert.equal(path, "/api/conversations");
  assert.equal(auth, "Bearer local-token");
  assert.equal(body.project, "repo");
  assert.deepEqual(body.turns.map((t: any) => [t.key, t.prompt, t.answer]), [["a", "use WIKI_PASSWORD=[redacted]", "Done."], ["b", "next", "Sure."]]);

  await run(script, ["enable", "--no-conversations"]);
  await run(script, ["hook"], { input: stop() });
  assert.ok(!existsSync(queue));
});

test("cloud hook: works from the committed files alone, and only in a cloud session", async () => {
  mkdirSync(join(repo, ".claude"));
  const mine = { hooks: [{ type: "command", command: "echo mine" }] };
  writeFileSync(join(repo, ".claude/settings.json"), JSON.stringify({ model: "x", hooks: { Stop: [mine] } }));
  for (let i = 0; i < 2; i++) await run(CLI, ["cloud", "--url", url, "--name", "Proj"]);
  const settings = JSON.parse(readFileSync(join(repo, ".claude/settings.json"), "utf8"));
  assert.equal(settings.model, "x");
  assert.equal(settings.hooks.Stop.length, 2, "yours is kept, and running it twice adds ours once");
  assert.match(settings.hooks.Stop[1].hooks[0].command, /cloud-hook$/);

  const script = join(repo, ".claude/wiki-sync/wiki-sync.mjs");
  say(ask("a", "hi"), reply(text("Hello.")));
  writeFileSync(join(repo, "PLAN.md"), "# Plan\nhi");
  const wrote = { hook_event_name: "PostToolUse", session_id: "sess-1", cwd: repo, tool_input: { file_path: join(repo, "PLAN.md") } };
  await run(script, ["cloud-hook"], { input: stop() });
  assert.ok(!existsSync(join(dir, "claude")), "does nothing on your own computer");

  const env = { CLAUDE_CODE_REMOTE: "true", CLAUDE_CODE_REMOTE_SESSION_ID: "cse_01abc", CLAUDE_PROJECT_DIR: repo };
  await run(script, ["cloud-hook"], { env, input: wrote });
  await run(script, ["cloud-hook"], { env, input: stop() });
  await until(() => requests.length === 2);
  assert.deepEqual(requests.map((r) => [r.path, r.body.project]), [["/api/artifacts", "Proj"], ["/api/conversations", "Proj"]]);
  assert.equal(requests[1].body.url, "https://claude.ai/code/session_01abc");
});
