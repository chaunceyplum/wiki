#!/usr/bin/env node
// Sends what Claude Code writes to your wiki. Plain Node 20+, no dependencies.
import { execFileSync, spawn } from "node:child_process";
import {
  appendFileSync, chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync, readdirSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { findSecrets } from "./secrets.mjs";

const CLAUDE_DIR = process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
const DIR = join(CLAUDE_DIR, "wiki-sync");
const CONFIG = join(DIR, "config.json");
const QUEUE = join(DIR, "queue.jsonl");
const LOG = join(DIR, "sync.log");
const PLANS = join(CLAUDE_DIR, "plans");
const HERE = dirname(fileURLToPath(import.meta.url));

const TYPES = /\.(md|mdx|markdown|html?|svg|mmd|mermaid)$/i;
const SKIP = /(^|\/)(node_modules|\.git|\.next|dist|build|out|public|coverage|vendor|\.venv|venv)\//;
const NOISE = /(^|\/)(CHANGELOG|LICENSE|CODE_OF_CONDUCT|CONTRIBUTING|SECURITY)(\.md)?$/i;

const real = (p) => {
  try { return realpathSync(p); } catch { return resolve(p); }
};
const posix = (p) => p.split(sep).join("/");
const inside = (root, file) => {
  const r = relative(root, file);
  return r !== "" && !r.startsWith("..") && !isAbsolute(r) ? posix(r) : null;
};
const log = (line) => {
  mkdirSync(DIR, { recursive: true });
  appendFileSync(LOG, `${new Date().toISOString()} ${line}\n`);
};

function loadConfig() {
  const cfg = existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, "utf8")) : {};
  return { url: "", token: "", projects: {}, ...cfg };
}
function saveConfig(cfg) {
  mkdirSync(DIR, { recursive: true });
  writeFileSync(CONFIG, JSON.stringify(cfg, null, 2) + "\n", { mode: 0o600 });
  chmodSync(CONFIG, 0o600);
}

/** The innermost enabled project that contains this path, or null. */
function projectFor(cfg, path) {
  return Object.keys(cfg.projects)
    .filter((root) => root === path || inside(root, path))
    .sort((a, b) => b.length - a.length)
    .map((root) => ({ root, name: cfg.projects[root] }))[0] ?? null;
}

/** Decide whether a file belongs in the wiki, and under which project and path. null = leave it alone. */
function locate(cfg, file, cwd) {
  if (!TYPES.test(file)) return null;
  const path = real(file);
  const plan = inside(real(PLANS), path);
  if (plan) {
    // Plans live outside the repo, so they belong to whichever enabled project the session ran in.
    const p = cwd && projectFor(cfg, real(cwd));
    return p ? { file: path, project: p.name, path: `.claude/plans/${plan}` } : null;
  }
  const p = projectFor(cfg, path);
  const rel = p && inside(p.root, path);
  return rel && !SKIP.test(`/${rel}`) && !NOISE.test(rel) ? { file: path, project: p.name, path: rel } : null;
}

async function api(cfg, method, path, body) {
  if (!cfg.url || !cfg.token) throw new Error("Not set up yet. Run: wiki-sync setup");
  const res = await fetch(cfg.url + path, {
    method,
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    redirect: "error", // never carry the token to another address
    signal: AbortSignal.timeout(20_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error ?? `HTTP ${res.status}`), { status: res.status });
  return data;
}

async function send(cfg, item, force = false) {
  const content = readFileSync(item.file, "utf8");
  if (!content.trim()) return "empty";
  const secrets = findSecrets(content);
  if (secrets.length) return `skipped, looks like it contains a secret (${secrets.join(", ")})`;
  const { project, path, url, sessionId } = item;
  return (await api(cfg, "POST", "/api/artifacts", { project, path, content, url, sessionId, force })).status;
}

// ---------------- hook ----------------

function queueFromHook(cfg, event) {
  const file = event.tool_input?.file_path ?? event.tool_response?.filePath;
  if (typeof file !== "string") return;
  const item = locate(cfg, resolve(event.cwd ?? ".", file), event.cwd);
  if (!item) return;
  // If Claude Code published the file as a claude.ai artifact, keep the link.
  const url = JSON.stringify(event.tool_response ?? "").match(/https:\/\/claude\.ai\/[\w/-]*artifacts?\/[\w-]+/)?.[0];
  mkdirSync(DIR, { recursive: true });
  appendFileSync(QUEUE, JSON.stringify({ ...item, url, sessionId: event.session_id }) + "\n");
}

async function flush(cfg) {
  // Take over the queue file, plus any left behind by a flush that was killed.
  if (existsSync(QUEUE)) renameSync(QUEUE, `${QUEUE}.${process.pid}.${Date.now()}`);
  const claimed = existsSync(DIR)
    ? readdirSync(DIR)
        .filter((f) => f.startsWith("queue.jsonl."))
        .map((f) => join(DIR, f))
        .filter((f) => f.includes(`.${process.pid}.`) || Date.now() - statSync(f).mtimeMs > 10 * 60_000)
    : [];
  const items = new Map();
  for (const f of claimed) {
    for (const line of readFileSync(f, "utf8").split("\n").filter(Boolean)) {
      try {
        const it = JSON.parse(line);
        // Many edits to one file in a turn become a single update.
        items.set(it.file, { ...it, url: it.url ?? items.get(it.file)?.url });
      } catch { /* half-written line */ }
    }
  }
  for (const item of items.values()) {
    const label = `${item.project}/${item.path}`;
    // Deleted since, or the project was disabled while this was waiting.
    if (!existsSync(item.file) || !Object.values(cfg.projects).includes(item.project)) continue;
    try {
      log(`${await send(cfg, item)}: ${label}`);
    } catch (err) {
      const retry = !(err.status >= 400 && err.status < 500 && err.status !== 401);
      log(`${retry ? "will retry" : "rejected"}: ${label}: ${err.message}`);
      if (retry) appendFileSync(QUEUE, JSON.stringify(item) + "\n");
    }
  }
  for (const f of claimed) rmSync(f, { force: true });
}

// ---------------- commands ----------------

const flag = (args, name) => {
  const i = args.indexOf(name);
  return i < 0 ? undefined : args.splice(i, 2)[1];
};
const has = (args, name) => {
  const i = args.indexOf(name);
  return i >= 0 && Boolean(args.splice(i, 1));
};

function candidates(root) {
  let files;
  try {
    // Tracked and untracked files, minus anything in .gitignore.
    files = execFileSync("git", ["-C", root, "ls-files", "-z", "-co", "--exclude-standard"], {
      encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"],
    }).split("\0").filter(Boolean);
  } catch {
    files = readdirSync(root, { recursive: true }).map((f) => posix(String(f)));
  }
  return [...new Set(files)].map((f) => join(root, f)).filter((f) => TYPES.test(f) && existsSync(f) && statSync(f).isFile());
}

function installHooks() {
  const settingsPath = join(CLAUDE_DIR, "settings.json");
  mkdirSync(CLAUDE_DIR, { recursive: true });
  const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) : {};
  const backup = `${settingsPath}.before-wiki-sync`;
  if (existsSync(settingsPath) && !existsSync(backup)) copyFileSync(settingsPath, backup);
  // Install a copy next to Claude Code's own settings, so the hooks don't depend on where the wiki repo lives.
  const script = join(DIR, "wiki-sync.mjs");
  mkdirSync(DIR, { recursive: true });
  if (real(HERE) !== real(DIR)) {
    for (const f of ["wiki-sync.mjs", "secrets.mjs"]) copyFileSync(join(HERE, f), join(DIR, f));
    copyFileSync(join(HERE, "../claude/skills/blog-draft/SKILL.md"), join(DIR, "blog-draft.md"));
  }
  const command = `node "${posix(script)}" hook`;
  settings.hooks ??= {};
  const install = (event, group) => {
    const others = (settings.hooks[event] ?? [])
      .map((g) => ({ ...g, hooks: (g.hooks ?? []).filter((h) => !/wiki-sync\.mjs"? hook/.test(h.command ?? "")) }))
      .filter((g) => g.hooks.length);
    settings.hooks[event] = [...others, group];
  };
  install("PostToolUse", { matcher: "Write|Edit|MultiEdit|Artifact", hooks: [{ type: "command", command, timeout: 10 }] });
  install("Stop", { hooks: [{ type: "command", command, timeout: 10 }] });
  writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + "\n");

  const skill = join(CLAUDE_DIR, "skills", "blog-draft", "SKILL.md");
  mkdirSync(dirname(skill), { recursive: true });
  // Keep your own edits to the skill if it's already there, and only refresh the path to the script.
  const source = readFileSync(existsSync(skill) ? skill : join(DIR, "blog-draft.md"), "utf8");
  writeFileSync(skill, source.replace(/node "[^"]*wiki-sync\.mjs"/g, () => `node "${posix(script)}"`));
  console.log(`Hooks added to ${settingsPath}. Restart any open Claude Code sessions.`);
  console.log(`Run it from anywhere: node "${posix(script)}" enable`);
}

const HELP = `wiki-sync: send Claude Code's files to your wiki

  setup                       connect to the wiki, add the hooks and the /blog-draft skill
  enable [dir] [--name X]     start syncing a repo (nothing syncs until you do this)
  disable [dir]               stop syncing a repo
  status                      show what's enabled and recent activity
  backfill [dir] [--dry-run]  send files that already exist in an enabled repo
  push <file...> [--project X] [--force]
                              send specific files, e.g. old plans from ~/.claude/plans
  flush                       send anything still waiting

  list [project]              list synced artifacts
  search <words>              search the wiki
  read <page>                 print a page's Markdown
  draft <file.md> [--from a,b]
                              add a blog draft (first "# Heading" = title, "> quote" under it = summary)`;

const commands = {
  async setup(args) {
    const cfg = loadConfig();
    let url = flag(args, "--url") ?? process.env.WIKI_URL;
    let token = process.env.WIKI_API_TOKEN;
    if (!url || !token) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      url ||= (await rl.question(`Wiki address${cfg.url ? ` [${cfg.url}]` : ""}: `)) || cfg.url;
      token ||= (await rl.question(`WIKI_API_TOKEN${cfg.token ? " [keep current]" : ""}: `)) || cfg.token;
      rl.close();
    }
    const u = new URL(url);
    if (u.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname))
      throw new Error("Use an https:// address, so the token isn't sent in the clear");
    const next = { ...cfg, url: u.origin, token: token.trim() };
    await api(next, "GET", "/api/artifacts");
    saveConfig(next);
    console.log(`Connected to ${next.url}`);
    installHooks();
  },
  enable(args) {
    const name = flag(args, "--name");
    const root = real(args[0] ?? ".");
    if (!statSync(root).isDirectory()) throw new Error(`Not a folder: ${root}`);
    if (root === real(homedir()) || inside(root, real(homedir()))) throw new Error("Enable one repo at a time, not your whole home folder");
    const cfg = loadConfig();
    const project = name ?? cfg.projects[root] ?? basename(root);
    const clash = Object.entries(cfg.projects).find(([r, n]) => n === project && r !== root);
    if (clash) throw new Error(`"${project}" is already used by ${clash[0]}. Pick another with --name`);
    cfg.projects[root] = project;
    saveConfig(cfg);
    console.log(`Syncing ${root} as "${project}". Run "backfill" to send what's already there.`);
  },
  disable(args) {
    const cfg = loadConfig();
    const root = real(args[0] ?? ".");
    if (!cfg.projects[root]) throw new Error(`Not enabled: ${root}`);
    delete cfg.projects[root];
    saveConfig(cfg);
    console.log(`Stopped syncing ${root}. Pages already in the wiki stay there.`);
  },
  status() {
    const cfg = loadConfig();
    console.log(`Wiki: ${cfg.url || "not set up"}`);
    const projects = Object.entries(cfg.projects);
    console.log(projects.length ? projects.map(([r, n]) => `  ${n}  ${r}`).join("\n") : "  No repos enabled");
    if (existsSync(QUEUE)) console.log(`Waiting: ${readFileSync(QUEUE, "utf8").split("\n").filter(Boolean).length}`);
    if (existsSync(LOG)) console.log("Recent:\n" + readFileSync(LOG, "utf8").trimEnd().split("\n").slice(-8).map((l) => `  ${l}`).join("\n"));
  },
  async backfill(args) {
    const dry = has(args, "--dry-run");
    const cfg = loadConfig();
    const root = real(args[0] ?? ".");
    if (!cfg.projects[root]) throw new Error(`Not enabled: ${root}. Run "enable" there first`);
    const items = candidates(root).map((f) => locate(cfg, f)).filter(Boolean);
    let failed = 0;
    for (const item of items) {
      let status = "would send";
      if (!dry) {
        try { status = await send(cfg, item); } catch (err) { status = `failed, ${err.message}`; failed++; }
      }
      console.log(`${status}: ${item.path}`);
    }
    console.log(`${items.length} files${failed ? `, ${failed} failed` : ""}`);
    if (failed) process.exitCode = 1;
  },
  async push(args) {
    const project = flag(args, "--project");
    const force = has(args, "--force");
    if (!args.length) throw new Error("Which file?");
    const cfg = loadConfig();
    for (const f of args) {
      const file = real(f);
      const found = locate(cfg, file, process.cwd());
      const plan = inside(real(PLANS), file);
      const item = project ? { file, project, path: plan ? `.claude/plans/${plan}` : (found?.path ?? basename(file)) } : found;
      if (!item) throw new Error(`${f} isn't in an enabled repo. Add --project NAME to send it anyway`);
      console.log(`${await send(cfg, item, force)}: ${item.project}/${item.path}`);
    }
  },
  async flush() {
    await flush(loadConfig());
    commands.status();
  },
  async list(args) {
    const q = args[0] ? `?project=${encodeURIComponent(args[0])}` : "";
    for (const a of await api(loadConfig(), "GET", `/api/artifacts${q}`))
      console.log(`${a.updated_at.slice(0, 10)}  ${a.kind.padEnd(12)} ${a.slug}  (${a.project}/${a.path})`);
  },
  async search(args) {
    for (const h of await api(loadConfig(), "GET", `/api/search?q=${encodeURIComponent(args.join(" "))}`))
      console.log(`${h.slug}: ${h.title}\n    ${h.snippet.replace(/<<<|>>>/g, "").replace(/\s+/g, " ")}`);
  },
  async read(args) {
    const p = await api(loadConfig(), "GET", `/api/pages/${encodeURIComponent(args[0] ?? "")}`);
    console.log(`# ${p.title}\n\n${p.body}`);
  },
  async draft(args) {
    const sources = (flag(args, "--from") ?? "").split(",").filter(Boolean);
    if (!args[0]) throw new Error("Which file?");
    const text = readFileSync(args[0], "utf8").trim();
    const m = text.match(/^#\s+(.+)\n+(?:((?:>.*(?:\n|$))+)\n*)?([\s\S]*)$/);
    if (!m) throw new Error('Start the file with "# Title"');
    const summary = (m[2] ?? "").replace(/^>\s?/gm, "").replace(/\s+/g, " ").trim();
    const cfg = loadConfig();
    const { id } = await api(cfg, "POST", "/api/posts", { title: m[1].trim(), summary, body: m[3].trim() + "\n", sources });
    console.log(`Draft ready to review: ${cfg.url}/posts/${id}`);
  },
};

const [name = "help", ...args] = process.argv.slice(2);

if (name === "hook") {
  // A hook must never break or slow down a Claude Code session: always exit 0, and log problems instead.
  try {
    const event = JSON.parse(readFileSync(0, "utf8"));
    const cfg = loadConfig();
    if (event.hook_event_name === "PostToolUse") queueFromHook(cfg, event);
    else if (existsSync(QUEUE)) {
      // Send from a separate process. Claude Code can exit right after this hook (it does with "claude -p"),
      // and that would cut off an upload running inside it.
      spawn(process.execPath, [fileURLToPath(import.meta.url), "send-queue"], { detached: true, stdio: "ignore" }).unref();
    }
  } catch (err) {
    try { log(`hook error: ${err.message}`); } catch { /* nothing left to do */ }
  }
} else if (name === "send-queue") {
  await flush(loadConfig()).catch((err) => log(`send error: ${err.message}`));
} else if (Object.hasOwn(commands, name)) {
  try {
    await commands[name](args);
  } catch (err) {
    console.error(err.cause?.code ? `Can't reach the wiki (${err.cause.code})` : err.message);
    process.exitCode = 1;
  }
} else {
  console.log(HELP);
  if (!/^(help|--help|-h)$/.test(name)) process.exitCode = 1;
}
