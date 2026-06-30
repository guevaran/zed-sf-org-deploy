# Salesforce Org Deploy — Zed workflow kit

Pick a default Salesforce org with the `sf` CLI and **retrieve / deploy / diff**
Apex, LWC, Aura and `package.xml` manifests against it — from inside Zed.

---

## ⚠️ Important: how this works in Zed (read this first)

Zed's extension API is intentionally small. Extensions can only provide
**languages, themes, debuggers, snippets, language servers and MCP/context
servers**. There is **no API for a status‑bar widget or for adding right‑click
context‑menu buttons**. That is a hard limit of Zed today — no extension (in any
language) can add a "Deploy" entry to the editor's right‑click menu or paint a
persistent "current org" badge in the status bar.

So this kit delivers the same capabilities using the mechanism Zed *does*
provide for running actions on the current file: **Tasks** (+ keybindings). The
task picker is the closest equivalent to a context menu, and every action can
also be bound to a hotkey.

| You asked for…                          | Delivered as…                                              |
| --------------------------------------- | ---------------------------------------------------------- |
| Select a default org                    | `SF: Set Default Org` task (interactive picker)            |
| Show current default org "at the bottom"| `SF: Show Default Org` task — prints into the bottom panel |
| Right‑click retrieve / deploy / diff    | Tasks + hotkeys acting on the current file                 |
| Same on a `package.xml` manifest        | Same tasks — they auto‑detect manifests                    |

---

## Requirements

- [Zed](https://zed.dev)
- [Salesforce CLI](https://developer.salesforce.com/tools/salesforcecli) (`sf`)
- [Node.js](https://nodejs.org) (ships with `sf`; used to run the helper)
- An open SFDX project (a folder containing `sfdx-project.json`)
- At least one authenticated org: `sf org login web --alias myOrg`

## Install

Copy these into the **root of your SFDX project**:

```
your-sfdx-project/
├── .zed/
│   ├── tasks.json      # the Salesforce tasks
│   └── keymap.json     # suggested keybindings (optional)
└── scripts/
    └── sf-zed.mjs      # CLI helper invoked by the tasks
```

The tasks call `node "$ZED_WORKTREE_ROOT/scripts/sf-zed.mjs"`, so `scripts/`
must live at the project root next to `.zed/`.

To use the suggested hotkeys, open `zed: open keymap` and paste the bindings
from `.zed/keymap.json` (or merge that file into your project keymap).

> This repo also contains an `extension.toml` so it can optionally be loaded via
> **`zed: install dev extension`**, but the working functionality is the tasks
> and helper script above — those are what you copy into your project.

## Usage

Open the **task picker** with `task: spawn` (default `cmd-shift-r` /
`ctrl-shift-r`, or run the `task: spawn` action) and choose an action — or use
the hotkeys below.

| Task                                  | Default hotkey       | What it does                                              |
| ------------------------------------- | -------------------- | -------------------------------------------------------- |
| `SF: Set Default Org`                 | `ctrl-alt-o`         | Lists authenticated orgs, you pick one, sets project default |
| `SF: Show Default Org`                | `ctrl-alt-i`         | Prints the current default org + connection details      |
| `SF: Retrieve This File`              | `ctrl-alt-r`         | Retrieves the current file/bundle from the org           |
| `SF: Deploy This File`                | `ctrl-alt-d`         | Deploys the current file/bundle to the org               |
| `SF: Deploy This File (validate only)`| `ctrl-alt-v`         | Validation deploy (`--dry-run`), no changes committed    |
| `SF: Diff This File vs Org`           | `ctrl-alt-shift-d`   | Shows a diff between the org version and your local file  |

### Files supported by Retrieve / Deploy / Diff

- **Apex** classes/triggers/pages (`.cls`, `.trigger`, `.page`, …) — by file
- **LWC** / **Aura** — the whole component bundle is resolved automatically
  (you can run the task with any file inside the bundle open)
- Any other source‑format metadata file (uses `sf project ... --source-dir`)
- **`package.xml` manifests** — Retrieve/Deploy auto‑detect a manifest and use
  `--manifest` instead of `--source-dir`. Just open your `package.xml` and run
  `SF: Retrieve This File` or `SF: Deploy This File`.

### How "Diff vs Org" works

It is **non‑destructive**: the helper copies your file (and its `-meta.xml` /
bundle) into a temporary throw‑away project, retrieves the org's version *there*,
then runs `git diff --no-index` between the org copy and your local file. Your
working files are never overwritten.

## Showing the current org "in the bottom"

Zed has no extension‑accessible status bar, so a permanent badge isn't possible.
The `SF: Show Default Org` task prints the active org into Zed's bottom terminal
panel on demand, which is the closest available equivalent.

## Setting the org globally instead of per‑project

`SF: Set Default Org` sets the org for the current project (`.sf/config.json`).
To make an org the default for every project, run once in a terminal:

```
sf config set target-org=<alias> --global
```

## Troubleshooting

- **"No default org set"** — run `SF: Set Default Org` first.
- **"sfdx-project.json not found"** — open the kit from your SFDX project root.
- **`node` not found** — ensure Node.js is on your `PATH` (it is bundled with
  the `sf` installer; restart Zed after installing).
- See verbose CLI logs by running the same `sf` command shown in the task output
  directly in a terminal.

## License

MIT — see [LICENSE](./LICENSE).
