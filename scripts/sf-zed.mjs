#!/usr/bin/env node
// sf-zed.mjs — Salesforce workflow helper for Zed tasks.
// Wraps the Salesforce CLI ("sf") to: pick/show the default org, and
// retrieve / deploy / diff the current file or a package.xml manifest.
//
// Usage (normally invoked by Zed tasks, not by hand):
//   node sf-zed.mjs set-org
//   node sf-zed.mjs show-org
//   node sf-zed.mjs retrieve <file>
//   node sf-zed.mjs deploy   <file> [--validate]
//   node sf-zed.mjs diff     <file>

import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  readdirSync,
  statSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, basename, relative, sep, resolve } from "node:path";
import { createInterface } from "node:readline";

const ROOT = process.env.ZED_WORKTREE_ROOT || process.cwd();

// ---------------------------------------------------------------------------
// Small utilities
// ---------------------------------------------------------------------------

const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
};

function info(msg) {
  console.log(`${C.cyan}${msg}${C.reset}`);
}
function ok(msg) {
  console.log(`${C.green}${msg}${C.reset}`);
}
function warn(msg) {
  console.log(`${C.yellow}${msg}${C.reset}`);
}
function fail(msg) {
  console.error(`${C.red}${msg}${C.reset}`);
}

function quote(a) {
  return `"${String(a).replace(/"/g, '\\"')}"`;
}

// Run "sf <args>" inheriting stdio (interactive / streaming).
function runSf(args, opts = {}) {
  const cmd = ["sf", ...args].map(quote).join(" ");
  return spawnSync(cmd, { shell: true, stdio: "inherit", ...opts });
}

// Run "sf <args>" capturing stdout (for --json queries).
function runSfCapture(args, opts = {}) {
  const cmd = ["sf", ...args].map(quote).join(" ");
  return spawnSync(cmd, {
    shell: true,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    ...opts,
  });
}

function ask(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) =>
    rl.question(question, (answer) => {
      rl.close();
      res(answer);
    }),
  );
}

function copyDirRecursive(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src)) {
    const s = join(src, entry);
    const d = join(dst, entry);
    if (statSync(s).isDirectory()) copyDirRecursive(s, d);
    else copyFileSync(s, d);
  }
}

// ---------------------------------------------------------------------------
// Org selection / status
// ---------------------------------------------------------------------------

function getDefaultOrg() {
  const res = runSfCapture(["config", "get", "target-org", "--json"]);
  try {
    const data = JSON.parse(res.stdout);
    const entry = (data.result || []).find((r) => r.name === "target-org");
    return entry && entry.value ? entry.value : null;
  } catch {
    return null;
  }
}

async function setOrg() {
  info("Querying authenticated orgs (sf org list)...");
  const res = runSfCapture(["org", "list", "--json"]);
  let data;
  try {
    data = JSON.parse(res.stdout);
  } catch {
    fail("Could not parse `sf org list --json` output.");
    if (res.stderr) fail(res.stderr.trim());
    process.exit(1);
  }

  const r = data.result || {};
  const buckets = [
    ...(r.nonScratchOrgs || []),
    ...(r.scratchOrgs || []),
    ...(r.devHubs || []),
    ...(r.other || []),
  ];

  // De-duplicate by username.
  const seen = new Set();
  const orgs = [];
  for (const o of buckets) {
    const key = o.username || o.alias;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    orgs.push(o);
  }

  if (orgs.length === 0) {
    warn("No authenticated orgs found.");
    info("Authenticate one first, e.g.:  sf org login web --alias myOrg");
    process.exit(1);
  }

  const current = getDefaultOrg();
  console.log(`\n${C.bold}Available orgs:${C.reset}`);
  orgs.forEach((o, i) => {
    const id = o.alias || o.username;
    const isCurrent = id === current || o.username === current;
    const mark = isCurrent ? `${C.green} (current)${C.reset}` : "";
    const alias = o.alias ? `${o.alias}  ` : "";
    console.log(
      `  ${C.cyan}${i + 1}${C.reset}) ${C.bold}${alias}${C.reset}${C.dim}${o.username || ""}${C.reset}${mark}`,
    );
  });

  const answer = (await ask(`\nSelect org number (1-${orgs.length}): `)).trim();
  const idx = Number.parseInt(answer, 10) - 1;
  if (Number.isNaN(idx) || idx < 0 || idx >= orgs.length) {
    fail("Invalid selection.");
    process.exit(1);
  }

  const chosen = orgs[idx];
  const target = chosen.alias || chosen.username;
  info(`\nSetting project default org to: ${target}`);
  const set = runSf(["config", "set", `target-org=${target}`]);
  if (set.status !== 0) process.exit(set.status || 1);
  ok(`\n✔ Default org is now: ${target}`);
  info(`${C.dim}(stored in .sf/config.json for this project — use \`sf config set target-org=${target} --global\` for all projects)${C.reset}`);
}

function showOrg() {
  const current = getDefaultOrg();
  if (!current) {
    warn("No default org set for this project.");
    info("Run the \"SF: Set Default Org\" task to choose one.");
    process.exit(0);
  }
  console.log(`${C.bold}Default org:${C.reset} ${C.green}${current}${C.reset}\n`);
  runSf(["org", "display", "--target-org", current]);
}

// ---------------------------------------------------------------------------
// Metadata helpers
// ---------------------------------------------------------------------------

function isManifest(file) {
  const name = basename(file).toLowerCase();
  if (name === "package.xml" || name.endsWith("package.xml")) return true;
  if (!name.endsWith(".xml")) return false;
  try {
    const content = readFileSync(file, "utf8");
    return /<Package[\s>]/.test(content) && content.includes("soap.sforce.com");
  } catch {
    return false;
  }
}

// For LWC / Aura, return the bundle directory; otherwise return the file path.
function resolveSourcePath(file) {
  const rel = relative(ROOT, file);
  const parts = rel.split(/[\\/]/);
  for (const folder of ["lwc", "aura"]) {
    const idx = parts.indexOf(folder);
    if (idx !== -1 && idx + 1 < parts.length) {
      return resolve(ROOT, ...parts.slice(0, idx + 2));
    }
  }
  return file;
}

// ---------------------------------------------------------------------------
// Retrieve / Deploy
// ---------------------------------------------------------------------------

function retrieve(file) {
  if (!file) {
    fail("No file provided.");
    process.exit(1);
  }
  const flagPair = isManifest(file)
    ? ["--manifest", file]
    : ["--source-dir", resolveSourcePath(file)];
  info(`Retrieving from org: ${flagPair[1]}`);
  const res = runSf(["project", "retrieve", "start", ...flagPair]);
  process.exit(res.status || 0);
}

function deploy(file, { validate } = {}) {
  if (!file) {
    fail("No file provided.");
    process.exit(1);
  }
  const flagPair = isManifest(file)
    ? ["--manifest", file]
    : ["--source-dir", resolveSourcePath(file)];
  const extra = validate ? ["--dry-run"] : [];
  info(
    `${validate ? "Validating (dry-run) " : "Deploying "}to org: ${flagPair[1]}`,
  );
  const res = runSf(["project", "deploy", "start", ...flagPair, ...extra]);
  process.exit(res.status || 0);
}

// ---------------------------------------------------------------------------
// Diff current file vs org (non-destructive: retrieves into a temp project)
// ---------------------------------------------------------------------------

function diff(file) {
  if (!file) {
    fail("No file provided.");
    process.exit(1);
  }
  const org = getDefaultOrg();
  if (!org) {
    fail("No default org set. Run \"SF: Set Default Org\" first.");
    process.exit(1);
  }

  const projectJson = join(ROOT, "sfdx-project.json");
  if (!existsSync(projectJson)) {
    fail("sfdx-project.json not found at project root — cannot diff.");
    process.exit(1);
  }

  if (isManifest(file)) {
    fail("Diff is intended for source files, not manifests.");
    process.exit(1);
  }

  const tmp = mkdtempSync(join(tmpdir(), "sf-zed-diff-"));
  copyFileSync(projectJson, join(tmp, "sfdx-project.json"));

  const sourcePath = resolveSourcePath(file);
  const relSource = relative(ROOT, sourcePath);
  const tmpSource = join(tmp, relSource);

  // Stage the local copy in the temp project so retrieve knows what to fetch.
  if (statSync(sourcePath).isDirectory()) {
    copyDirRecursive(sourcePath, tmpSource);
  } else {
    mkdirSync(dirname(tmpSource), { recursive: true });
    copyFileSync(sourcePath, tmpSource);
    // Bring the matching -meta.xml sibling along if present.
    const meta = sourcePath.endsWith("-meta.xml")
      ? sourcePath.replace(/-meta\.xml$/, "")
      : `${sourcePath}-meta.xml`;
    if (existsSync(meta)) {
      copyFileSync(meta, join(tmp, relative(ROOT, meta)));
    }
  }

  info(`Retrieving org version of ${basename(file)} from "${org}"...`);
  const ret = runSfCapture(
    [
      "project",
      "retrieve",
      "start",
      "--source-dir",
      relSource,
      "--target-org",
      org,
      "--json",
    ],
    { cwd: tmp },
  );

  let retrieved = [];
  try {
    const data = JSON.parse(ret.stdout);
    retrieved = (data.result && data.result.files) || [];
  } catch {
    fail("Retrieve failed — cannot produce diff.");
    if (ret.stderr) fail(ret.stderr.trim());
    process.exit(ret.status || 1);
  }

  const relFile = relative(ROOT, file);
  const orgFile = join(tmp, relFile);
  const target = basename(file);

  // Did the org actually return our file? (retrieve leaves the staged local
  // copy untouched when the metadata does not exist in the org, so the temp
  // file existing is not enough — we must confirm it was in the response.)
  const wasRetrieved = retrieved.some(
    (f) => f.filePath && basename(f.filePath) === target,
  );

  if (!wasRetrieved || !existsSync(orgFile)) {
    warn(`\n"${target}" was not found in org "${org}" — nothing to diff.`);
    process.exit(0);
  }

  console.log(
    `\n${C.bold}Diff: ${C.red}org (${org})${C.reset}${C.bold} → ${C.green}local${C.reset}\n`,
  );
  // git diff --no-index returns 1 when files differ; that is expected.
  const d = spawnSync(
    "git",
    ["--no-pager", "diff", "--no-index", "--", orgFile, file],
    { stdio: "inherit" },
  );
  if (d.status === 0) ok("\n✔ Local file matches the org.");
  process.exit(0);
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const file = rest.find((a) => !a.startsWith("--"));
  const validate = rest.includes("--validate");

  switch (cmd) {
    case "set-org":
      await setOrg();
      break;
    case "show-org":
      showOrg();
      break;
    case "retrieve":
      retrieve(file);
      break;
    case "deploy":
      deploy(file, { validate });
      break;
    case "diff":
      diff(file);
      break;
    default:
      fail(`Unknown command: ${cmd || "(none)"}`);
      info("Commands: set-org | show-org | retrieve <file> | deploy <file> [--validate] | diff <file>");
      process.exit(1);
  }
}

main().catch((e) => {
  fail(e && e.stack ? e.stack : String(e));
  process.exit(1);
});
