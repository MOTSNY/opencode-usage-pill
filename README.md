# opencode-usage-pill

Unofficial **OpenCode Desktop** workaround for the hidden session cost on
[OpenCode Go](https://opencode.ai/docs/console/go) sessions.

Since 2.2.0 OpenCode records the provider-reported cost, and Go usage inside
the plan reports `$0`. The built-in Context cost line is therefore hidden for
Go sessions. This plugin adds a separate `ComposerPill` above the prompt with a
clearly labelled **estimate** of the list cost and the share of the published
Go monthly limits.

> This is not official billing. It does not restore the built-in Context cost
> line. It is a Desktop-only stopgap; the upstream optional estimate is tracked
> in [#59861](https://github.com/anomalyco/opencode/issues/59861) and the TUI
> implementation in [#59864](https://github.com/anomalyco/opencode/pull/59864).

## What it shows

![Usage pill popover](docs/usage-pill.png)

- Estimated `list_cost`: `tokens × catalog price`, including Go peak
  multipliers.
- Per-model split: separate rows for models used by the same chat, including
  subagents and mid-session model switches. A trailing `(2)` means the model was
  used in two sessions of the family, for example the main chat and a subagent.
- Official account `5h / week / month` percentages are displayed separately
  from the estimate.
- `Σ by model limits` is the sum of each model's `cost / published monthly
  limit`. It is an estimate, not the official monthly percentage.
- Composer pill, Settings page, plan selector, history loading, and an on/off
  switch.

## Requirements

- OpenCode Desktop **2.6.0** or newer. Desktop 2.6 moved GUI plugins from the
  legacy Electron/SolidJS SDK (`@opencode/plugin/gui`, prebuilt `.cjs`) to
  zero-build Psychoscript GUI plugins (`plugin.toml` + CommonJS `.js`). The old
  `gui-experimental.cjs` bundle is ignored by 2.6 and logs a migration warning.
- The official account percentages and the `Console Activity` link require an
  OpenCode Console sign-in. The estimate itself works without it.
- Tested on Windows 11. macOS and Linux are not tested.
- The estimate is designed for `opencode-go` models. Other providers can show a
  dollar estimate, but no percentage without a Go limit.

## Install

The GUI part is plain JavaScript and needs no build step, and the server part
has no runtime dependencies. There is no `npm install` step for normal use.

1. Clone this repository somewhere stable, **outside**
   `~/.config/opencode/plugins/`. That folder is auto-loaded, so a clone inside
   it plus a config entry would register the plugin twice.
2. Add a local plugin entry to your global `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    {
      "package": "/absolute/path/to/opencode-usage-pill",
      "options": {
        "enabled": true,
        "plan": "go",
        "history": "switch"
      }
    }
  ]
}
```

On Windows use forward slashes, for example:

```jsonc
"package": "D:/plugins/opencode-usage-pill"
```

3. Reload the server: run `opencode reload` in a terminal, or restart the
   OpenCode background service. Then press `Ctrl+R` in the desktop window.
4. On the first run, Desktop asks to enable the plugin and lists its declared
   `network` capability (used only to fetch the public Go catalog). Approve it
   once; the answer is remembered for the plugin's current files.

The plugin id is `usage-pill`, so settings survive if you move the directory.

> Do not keep a second copy of the plugin in `~/.config/opencode/plugins/`:
> local plugin folders there are loaded automatically, and two copies with the
> same id fail with `Duplicate plugin ID`.

## Update

For an existing checkout, including upgrading from **0.1.x** (the legacy
Electron/Solid GUI bundle that Desktop 2.6 ignores):

1. Pull the latest commit in the plugin directory:

   ```bash
   git pull --ff-only
   ```

   No `npm install` or build is needed for normal use; Desktop 2.6 loads the
   `gui/` folder directly.
2. Reload the server with `opencode reload`, then press `Ctrl+R` in the desktop
   window.
3. Approve the one-time enable prompt for the updated plugin files (it lists the
   `network` capability used for the public Go catalog).
4. Your existing `opencode.jsonc` entry and options (`enabled`, `plan`,
   `history`) keep working. Settings changed in the old Electron UI are not
   migrated; the plugin starts from the options in `opencode.jsonc` and defaults.

If the pill is still missing, check **Settings → Extensions → Plugins** for
`usage-pill` and press **Reload**. A log line about
`legacy Electron .cjs GUI bundle` means the server is still using the old
checkout or has not reloaded yet.

## Options

| Option    | Values                              | Default    | Meaning |
| --------- | ----------------------------------- | ---------- | ------- |
| `enabled` | `true`, `false`                     | `true`     | Show the pill. |
| `plan`    | `go`, `go-plus`, `go-teams`         | `go`       | Monthly Go limits used for percentages. |
| `history` | `button`, `auto`, `switch`          | `button`   | Load full transcript by button, when the popover opens, or when switching to a chat. |

All options can also be changed in **Settings → Session spend**.

### Settings

- **Show counter** — hides the pill and the refresh command; the Settings page
  stays available.
- **Plan** — Go / Go Plus / Go Teams; affects the monthly limit and the
  percentage.
- **History** — `By button` / `On popover open` / `On chat switch`.

`On chat switch` loads the full transcript of the chat you switch to in the
background. Only the active chat is loaded; other chats are not touched. It is
local history reading, not model requests, so it does not spend Go tokens.

## How the estimate works

For every assistant and compaction message:

```
cost = input × P_in + (output + reasoning) × P_out
     + cache_read × P_cache_read + cache_write × P_cache_write
```

Prices come from the public Go catalog
(`https://opencode.ai/inference/go/v1/models`) and the local model catalog
(`GET /api/model`), with the catalog's peak multipliers applied by the
message's UTC timestamp. The plugin groups messages by the model that actually
produced them; `model-switched` events are used to attribute history that is
not loaded yet.

The official account percentages come from
`/api/experimental/usage/limits`; they are account-wide and are not the same as
the session's estimated share of model limits.

## Development

```bash
npm install
npm run typecheck
```

There is no build step: `gui/init.js` and its local CommonJS modules are loaded
directly by OpenCode Desktop. The GUI manifest is `gui/plugin.toml`; the local
package exposes it as `./gui-experimental` from `package.json`, which is the
entry Desktop resolves for GUI plugins.

The server part is `src/index.js`; it is intentionally empty and has no runtime
dependencies. The GUI part is in `gui/`: `init.js` wires contributions and
services, `data.js` reads session/message/model/limit data from the local
server, `usage.js` and `catalog.js` contain the shared calculation, `view.js`
builds the popover and Settings UI with `@opencode/ui`, and `locales/` holds the
English and Russian catalogs.

## Privacy

- Reads local session/message data through the local OpenCode server.
- Fetches the public Go catalog from `opencode.ai` using the declared
  `network` capability.
- Does not send API keys, prompts, or session contents to the plugin author.
- The Go catalog request is public and unauthenticated.

## License

MIT. Not affiliated with OpenCode or Anomaly Innovations.
