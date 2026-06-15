#!/usr/bin/env node
// ╔═══════════════════════════════════════════════════════╗
// ║          SYS CORE // MATRIX  –  dashboard.js          ║
// ║   Unified backend: PTY · GH CLI · Kilo AI · Remote    ║
// ╚═══════════════════════════════════════════════════════╝

const express  = require("express");
const { exec, execSync } = require("child_process");
const fs       = require("fs");
const path     = require("path");
const http     = require("http");
const WebSocket = require("ws");
const pty      = require("node-pty");
const url      = require("url");
const os       = require("os");

const app  = express();
const PORT = parseInt(process.env.PORT) || 8085;
const HOST = process.env.HOST || "0.0.0.0";   // ← Remote enabled
const WORKSPACE_DIR = process.env.WORKSPACE_DIR || path.join(os.homedir(), "GitHub");

app.use(express.json());
app.use(express.static(path.join(__dirname)));
if (!fs.existsSync(WORKSPACE_DIR)) fs.mkdirSync(WORKSPACE_DIR, { recursive: true });

const server = http.createServer(app);

// ─────────────────────────────────────────────────────────────────────────────
//  PTY WebSocket  /api/kilo-stream
//  Bridges xterm.js ↔ tmux session via node-pty
// ─────────────────────────────────────────────────────────────────────────────
const wss = new WebSocket.Server({ server, path: "/api/kilo-stream" });

wss.on("connection", (ws, req) => {
  const params      = url.parse(req.url, true).query;
  const sessionName = params.session || "kilo_root";
  const cols        = parseInt(params.cols) || 140;
  const rows        = parseInt(params.rows) || 40;

  const attach = () => {
    const shell = pty.spawn("tmux", ["attach-session", "-t", sessionName], {
      name: "xterm-256color",
      cols, rows,
      cwd: WORKSPACE_DIR,
      env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor" },
    });

    ws.on("message", (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === "input")  shell.write(msg.data);
        if (msg.type === "resize") shell.resize(msg.cols, msg.rows);
      } catch { shell.write(raw.toString()); }
    });

    shell.on("data", (d) => {
      if (ws.readyState === WebSocket.OPEN)
        ws.send(JSON.stringify({ type: "data", data: d }));
    });

    shell.on("exit", () => ws.close());
    ws.on("close",  () => { try { shell.kill(); } catch {} });
  };

  exec(`tmux has-session -t "${sessionName}" 2>/dev/null`, (err) => {
    if (err) exec(`tmux new-session -d -s "${sessionName}" -c "${WORKSPACE_DIR}"`, () => attach());
    else attach();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Static
// ─────────────────────────────────────────────────────────────────────────────
app.get("/", (req, res) => {
  const ua = req.headers['user-agent'] || "";
  if (/mobile/i.test(ua)) {
    res.sendFile(path.join(__dirname, "mobile.html"));
  } else {
    res.sendFile(path.join(__dirname, "index.html"));
  }
});

app.get("/mobile", (req, res) => res.sendFile(path.join(__dirname, "mobile.html")));

// ─────────────────────────────────────────────────────────────────────────────
//  System Info
// ─────────────────────────────────────────────────────────────────────────────
app.get("/api/info", (req, res) => {
  const ifaces = os.networkInterfaces();
  const ips = Object.values(ifaces).flat()
    .filter(i => i.family === "IPv4" && !i.internal)
    .map(i => i.address);

  exec("gh auth status 2>&1", (_, ghOut) => {
    res.json({
      workspace  : WORKSPACE_DIR,
      port       : PORT,
      localUrl   : `http://127.0.0.1:${PORT}`,
      remoteUrl  : `http://${ips[0] || "0.0.0.0"}:${PORT}`,
      remoteIPs  : ips,
      hostname   : os.hostname(),
      user       : os.userInfo().username,
      ghAuth     : ghOut?.includes("Logged in") ? "authenticated" : "not authenticated",
      platform   : os.platform(),
      nodeVersion: process.version,
    });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Local Repos
// ─────────────────────────────────────────────────────────────────────────────
app.get("/api/local-repos", (req, res) => {
  fs.readdir(WORKSPACE_DIR, { withFileTypes: true }, (err, entries) => {
    if (err) return res.json([]);
    const repos = entries
      .filter(e => e.isDirectory())
      .map(e => {
        const p = path.join(WORKSPACE_DIR, e.name);
        let branch = "", status = "", hasGit = false;
        try {
          hasGit = fs.existsSync(path.join(p, ".git"));
          if (hasGit) {
            branch = execSync(`git -C "${p}" branch --show-current 2>/dev/null`).toString().trim();
            const s = execSync(`git -C "${p}" status --short 2>/dev/null`).toString().trim();
            status = s ? "dirty" : "clean";
          }
        } catch {}
        return { name: e.name, branch, status, hasGit };
      });
    res.json(repos);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Tmux Session Management
// ─────────────────────────────────────────────────────────────────────────────
app.get("/api/sessions", (req, res) => {
  exec("tmux ls -F '#{session_name}|#{session_windows}|#{session_created}' 2>/dev/null", (e, o) => {
    if (e) return res.json([]);
    const sessions = o.trim().split("\n")
      .filter(s => s.startsWith("kilo_"))
      .map(s => {
        const [name, windows, created] = s.split("|");
        return { name, windows: parseInt(windows) || 1,
          created: created ? new Date(parseInt(created) * 1000).toLocaleString() : "—" };
      });
    res.json(sessions);
  });
});

app.post("/api/start-kilo", (req, res) => {
  const { repoName, file } = req.body;
  if (!repoName) return res.status(400).json({ error: "repoName required" });
  const sn       = `kilo_${repoName.replace(/[^a-zA-Z0-9]/g, "_")}`;
  const repoPath = path.join(WORKSPACE_DIR, repoName);
  const cmd      = file ? `kilo "${file}"` : "bash";   // fall back to bash if kilo not installed

  if (!fs.existsSync(repoPath))
    return res.status(404).json({ error: `Workspace not found: ${repoPath}` });

  exec(`tmux has-session -t "${sn}" 2>/dev/null`, (err) => {
    if (err) {
      exec(`tmux new-session -d -s "${sn}" -c "${repoPath}" '${cmd}'`, (e2) => {
        if (e2) return res.status(500).json({ error: e2.message });
        res.json({ success: true, session: sn, fresh: true });
      });
    } else {
      res.json({ success: true, session: sn, existing: true });
    }
  });
});

app.post("/api/kill-session", (req, res) => {
  exec(`tmux kill-session -t "${req.body.sessionName}" 2>/dev/null`, (e) =>
    res.json({ success: !e })
  );
});

// ─────────────────────────────────────────────────────────────────────────────
//  GitHub CLI Integration
// ─────────────────────────────────────────────────────────────────────────────
app.get("/api/gh/auth", (req, res) => {
  exec("gh auth status", (err, stdout, stderr) => {
    const raw = stdout || stderr || "";
    res.json({
      authenticated: !err || raw.includes("Logged in"),
      details: raw.trim(),
    });
  });
});

// List user's GitHub repos
app.get("/api/gh/repos", (req, res) => {
  const { search = "", limit = 50 } = req.query;
  const searchFlag = search.trim() ? `--search "${search.trim()}"` : "";
  exec(
    `gh repo list --limit ${limit} ${searchFlag} --json name,description,url,isPrivate,updatedAt,language,stargazerCount,forkCount`,
    { timeout: 15000 },
    (err, stdout) => {
      if (err) return res.status(500).json({ error: "gh CLI unavailable", details: err.message });
      try { res.json(JSON.parse(stdout)); }
      catch { res.status(500).json({ error: "parse error", raw: stdout?.slice(0, 200) }); }
    }
  );
});

// Clone a repo
app.post("/api/gh/clone", (req, res) => {
  const { repo } = req.body;           // "owner/repo" or full URL
  if (!repo) return res.status(400).json({ error: "repo required" });
  const repoName = repo.split("/").pop().replace(/\.git$/, "");
  const dest     = path.join(WORKSPACE_DIR, repoName);

  if (fs.existsSync(dest))
    return res.json({ success: true, alreadyExists: true, repo: repoName, path: dest });

  exec(`gh repo clone "${repo}" "${dest}"`, { timeout: 60000 }, (err, stdout, stderr) => {
    if (err) return res.status(500).json({ error: stderr?.trim() || err.message });
    res.json({ success: true, repo: repoName, path: dest });
  });
});

// Sync (pull) a local repo
app.post("/api/gh/sync", (req, res) => {
  const { repoName } = req.body;
  const p = path.join(WORKSPACE_DIR, repoName);
  exec(`git -C "${p}" pull --rebase --autostash 2>&1`, (err, stdout) => {
    if (err) return res.status(500).json({ error: stdout?.trim() || err.message });
    res.json({ success: true, output: stdout.trim() });
  });
});

// Commit + push
app.post("/api/gh/push", (req, res) => {
  const { repoName, message = "chore: update via SYS CORE dashboard" } = req.body;
  const p = path.join(WORKSPACE_DIR, repoName);
  exec(
    `git -C "${p}" add -A && git -C "${p}" commit -m "${message.replace(/"/g,'\\\"')}" && git -C "${p}" push 2>&1`,
    (err, stdout) => {
      if (err) return res.status(500).json({ error: stdout?.trim() || err.message });
      res.json({ success: true, output: stdout.trim() });
    }
  );
});

// Git status
app.get("/api/gh/status/:repo", (req, res) => {
  const p = path.join(WORKSPACE_DIR, req.params.repo);
  exec(`git -C "${p}" status -sb && echo "---" && git -C "${p}" log --oneline -8 2>&1`, (e, o) => {
    if (e) return res.status(500).json({ error: e.message });
    res.json({ status: o.trim() });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  AI Chat  (built-in intent matching; swap with real API key for full power)
// ─────────────────────────────────────────────────────────────────────────────
const INTENTS = [
  { re: /clone\s+([^\s]+)/,    fn: m => `Clone \`${m[1]}\`:\n• UI: find it in the GitHub Repos panel → Clone\n• CLI: \`kilo clone ${m[1]}\`\n\nThe repo lands in your workspace at \`~/GitHub/${m[1].split("/").pop()}\`` },
  { re: /open\s+([^\s]+)/,     fn: m => `Click **${m[1]}** in Local Repos then hit **▶ Open**. A tmux session \`kilo_${m[1].replace(/[^a-z0-9]/gi,"_")}\` launches with the Kilo AI agent loaded in that directory.` },
  { re: /sync|pull|update/,    fn: () => `Hit **↻** next to any local repo, or:\n\`\`\`\nkilo sync <repo>\n\`\`\`\nRuns \`git pull --rebase --autostash\` safely.` },
  { re: /push|commit/,         fn: () => `Use **↑ Push** in the repo card or:\n\`\`\`\nkilo push <repo> -m "your message"\n\`\`\`\nStages all → commits → pushes to remote.` },
  { re: /remote|access|lan/,   fn: () => `Remote is enabled. The server binds on **0.0.0.0:${PORT}**.\n• LAN: check /api/info for your IP\n• \`kilo remote\` prints the full URL\n• Ensure your firewall opens port ${PORT}` },
  { re: /session|tmux/,        fn: () => `Each repo gets its own tmux session (\`kilo_<name>\`). They survive browser closure — reconnect by clicking the session in the Sessions panel or:\n\`\`\`\nkilo sessions\n\`\`\`` },
  { re: /model|500|ai|agent/,  fn: () => `Kilo CLI supports 500+ models: Claude, GPT-4o, Gemini, Qwen, Mistral…\nInstall: \`npm i -g @kilo-ai/cli\`\nThen: \`kilo auth\` → \`kilo chat\`\nUse \`/remote\` inside a Kilo session to bridge to this dashboard.` },
  { re: /status/,              fn: () => `Check repo status via the **≡ Status** button or:\n\`\`\`\nkilo status <repo>\n\`\`\`\nShows short status + last 8 commits.` },
  { re: /help|what.*can/,      fn: () => `SYS CORE commands:\n• **clone** <owner/repo> · **open** <repo>\n• **sync** <repo> · **push** <repo> -m "…"\n• **sessions** · **kill** <session>\n• **status** <repo> · **remote**\n\nOr describe what you want in plain English.` },
];

app.post("/api/chat", (req, res) => {
  const { prompt = "" } = req.body;
  const lower = prompt.toLowerCase();
  let reply = null;
  for (const intent of INTENTS) {
    const m = lower.match(intent.re);
    if (m) { reply = intent.fn(m); break; }
  }
  res.json({
    reply: reply || `I'm your SYS CORE agent. Try: **clone owner/repo**, **open my-project**, **sync changes**, or ask about sessions, kilo AI, or remote access.`,
    timestamp: new Date().toISOString(),
  });
});

// ─────────────────────────────────────────────────────────────────────────────
//  Boot
// ─────────────────────────────────────────────────────────────────────────────
server.listen(PORT, HOST, () => {
  const ifaces = os.networkInterfaces();
  const ip = Object.values(ifaces).flat().find(i => i.family === "IPv4" && !i.internal)?.address || "N/A";
  console.log(`
╔══════════════════════════════════════════════╗
║         SYS CORE // MATRIX  v2.0             ║
╠══════════════════════════════════════════════╣
║  Local   →  http://127.0.0.1:${PORT}          ║
║  Remote  →  http://${ip}:${PORT}          ║
║  Space   →  ${WORKSPACE_DIR.padEnd(30)} ║
╚══════════════════════════════════════════════╝
`);
});
