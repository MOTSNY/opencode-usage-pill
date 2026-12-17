// Declarative UI for the composer pill popover and the Settings page.

const ui = require("@opencode/ui")
const { usd, percent, compact } = require("./usage")

const PLAN_OPTIONS = [
  { value: "go", label: "Go" },
  { value: "go-plus", label: "Go Plus" },
  { value: "go-teams", label: "Go Teams" },
]

function planLabel(plan) {
  return plan === "go-plus" ? "Go Plus" : plan === "go-teams" ? "Go Teams" : "Go"
}

function switchText(timeline, count) {
  if (timeline.length <= 1) return ""
  const shown =
    timeline.length <= 5
      ? timeline.join(" → ")
      : `${timeline[0]} → … → ${timeline[timeline.length - 1]}`
  return `${shown} (${count})`
}

function labelOf(usage) {
  return usage.pct !== undefined ? `${usd(usage.total)} · ≈${percent(usage.pct)}` : usd(usage.total)
}

function historyOptions(env) {
  return [
    { value: "button", label: env.I18n.T("settings.history.button") },
    { value: "auto", label: env.I18n.T("settings.history.auto") },
    { value: "switch", label: env.I18n.T("settings.history.switch") },
  ]
}

function renderMenu(env, view, props) {
  env.maybeAutoHistory(props.sessionId, props.directory)
  const version = `${env.version()}:${props.sessionId}:${props.directory}`
  return view.Memo("usage-menu", version, () => {
    const T = (key, args) => env.I18n.T(key, args)
    const usage = env.data.getUsage(props.sessionId, props.directory, env.plan())
    if (!usage) {
      return ui.col({ key: "usage-empty", w: "full", minW: 280, pad: 8 }, [
        ui.text(T("menu.empty"), { size: 12, lineHeight: 17, color: "text-muted", wrap: true }),
      ])
    }

    const children = []

    children.push(
      ui.row(
        { key: "usage-header", w: "full", gap: 10, justify: "between", align: "center" },
        [
          ui.text(`≈${usd(usage.total)}`, {
            size: 15,
            weight: "semibold",
            lineHeight: 20,
            color: "text-chrome",
            tabular: true,
            noWrap: true,
          }),
          ui.row(
            {
              key: "usage-plan",
              role: "button",
              label: T("row.plan"),
              h: 20,
              px: 6,
              radius: 4,
              border: "border-base",
              borderWidth: 1,
              align: "center",
              hover: "surface-hover",
              press: "surface-press",
              onPress: () => env.openSettings(),
            },
            [
              ui.text(`${planLabel(env.plan())} ▸`, {
                size: 11,
                lineHeight: 16,
                color: "text-muted",
                noWrap: true,
              }),
            ],
          ),
        ],
      ),
    )

    const meta = `${compact(usage.tokens)} · ${T("row.cache", {
      pct: Math.round(usage.cachePct),
    })}${usage.partial ? ` · ${T("row.partial")}` : ""}`
    children.push(
      ui.text(meta, {
        key: "usage-meta",
        size: 11,
        lineHeight: 16,
        color: "text-muted",
        wrap: true,
      }),
    )

    children.push(ui.divider({ key: "usage-divider-1", color: "border-weak" }))

    const mainRow = ui.row({ key: "usage-main", gap: 6, align: "center" }, [
      ui.text(T("row.main"), { size: 12, lineHeight: 17, color: "text-muted" }),
      ui.text(usd(usage.main), {
        size: 12,
        lineHeight: 17,
        color: "text-chrome",
        tabular: true,
      }),
    ])
    const mainChildren = [mainRow]
    if (usage.subCount > 0) {
      mainChildren.push(
        ui.row({ key: "usage-subs", gap: 6, align: "center" }, [
          ui.text(T("row.subagents", { count: usage.subCount }), {
            size: 12,
            lineHeight: 17,
            color: "text-muted",
          }),
          ui.text(usd(usage.subs), {
            size: 12,
            lineHeight: 17,
            color: "text-chrome",
            tabular: true,
          }),
        ]),
      )
    }
    children.push(
      ui.row(
        {
          key: "usage-main-sub",
          w: "full",
          gap: 10,
          wrap: true,
          justify: "between",
          align: "center",
        },
        mainChildren,
      ),
    )

    if (usage.switchCount > 0 && usage.switchTimeline.length > 1) {
      children.push(
        ui.text(`${T("row.switched")}: ${switchText(usage.switchTimeline, usage.switchCount)}`, {
          key: "usage-switched",
          size: 11,
          lineHeight: 16,
          color: "text-muted",
          wrap: true,
          help: T("row.switchedHint", { count: usage.switchCount }),
        }),
      )
    }

    children.push(ui.divider({ key: "usage-divider-2", color: "border-weak" }))
    children.push(
      ui.text(T("row.models"), {
        key: "usage-models-label",
        size: 11,
        lineHeight: 16,
        weight: "medium",
        color: "text-muted",
      }),
    )

    for (const model of usage.models) {
      const limitText = model.limit ? ` · ${usd(model.limit)}${T("unit.month")}` : ""
      const value =
        usd(model.cost) + (model.pct !== undefined ? ` · ≈${percent(model.pct)}` : "")
      children.push(
        ui.row(
          {
            key: `usage-model-${model.key}`,
            w: "full",
            gap: 10,
            justify: "between",
            align: "start",
            help: `${model.name}${limitText}`,
          },
          [
            ui.text(
              `${model.name}${model.sessions > 1 ? ` (${model.sessions})` : ""}`,
              {
                size: 12,
                lineHeight: 16,
                color: "text-chrome",
                wrap: true,
                grow: 1,
                shrink: true,
                minW: 0,
              },
            ),
            ui.text(value, {
              size: 12,
              lineHeight: 16,
              color: "text-chrome",
              tabular: true,
              noWrap: true,
              textAlign: "end",
            }),
          ],
        ),
      )
    }

    children.push(ui.divider({ key: "usage-divider-3", color: "border-weak" }))
    const sum = `${T("row.sumLimits")} ${
      usage.pct !== undefined ? `≈${percent(usage.pct)}` : "—"
    }${usage.pctPartial ? ` ${T("row.sumPartial")}` : ""} ${T("row.sumNote")}`
    children.push(
      ui.text(sum, {
        key: "usage-sum",
        size: 11,
        lineHeight: 16,
        color: "text-muted",
        wrap: true,
        help: T("row.sumHint"),
      }),
    )

    if (usage.partial) {
      const loading =
        usage.historyLoading || env.data.getHistoryLoading(props.sessionId, props.directory)
      children.push(
        ui.row({ key: "usage-history-row", w: "full", align: "start" }, [
          ui.button({
            key: "usage-history",
            text: loading ? T("row.loadingHistory") : T("row.loadHistory"),
            variant: "ghost-muted",
            size: "small",
            disabled: loading,
            onPress: () => env.loadHistory(props.sessionId, props.directory),
          }),
        ]),
      )
    }

    if (usage.account) {
      children.push(
        ui.row(
          { key: "usage-account", w: "full", gap: 8, wrap: true, align: "center" },
          [
            ui.text(T("row.accountOfficial"), {
              size: 11,
              lineHeight: 16,
              color: "text-muted",
            }),
            ui.text(
              `${T("row.account5hShort")} ${usage.account.rolling.percent}% · ${T(
                "row.weekShort",
              )} ${usage.account.weekly.percent}% · ${T("row.monthShort")} ${
                usage.account.monthly.percent
              }%`,
              {
                size: 11,
                lineHeight: 16,
                color: "text-chrome",
                tabular: true,
              },
            ),
          ],
        ),
      )
    }

    if (!usage.account && !usage.consoleConnected) {
      children.push(
        ui.text(T("row.noConsole"), {
          key: "usage-no-console",
          size: 11,
          lineHeight: 16,
          color: "text-muted",
          wrap: true,
          help: T("row.noConsoleHint"),
        }),
      )
    }

    if (usage.usageURL) {
      children.push(
        ui.row({ key: "usage-console-row", w: "full", justify: "end" }, [
          ui.row(
            {
              key: "usage-console",
              role: "button",
              label: T("row.console"),
              h: 20,
              px: 4,
              radius: 4,
              align: "center",
              hover: "surface-hover",
              press: "surface-press",
              onPress: () => env.openExternal(usage.usageURL),
            },
            [
              ui.text(`${T("row.console")} ↗`, {
                size: 11,
                lineHeight: 16,
                color: "text-muted",
                noWrap: true,
              }),
            ],
          ),
        ]),
      )
    }

    return ui.col({ key: "usage-menu", w: "full", minW: 280, gap: 4, py: 2 }, children)
  })
}

function renderSettings(env, view) {
  return view.Memo("usage-settings", env.version(), () => {
    const T = (key, args) => env.I18n.T(key, args)
    const settings = env.getSettings()
    return ui.settingsList(
      { key: "usage-settings-list", w: "full", title: T("settings.section") },
      [
        ui.settingsRow(
          {
            key: "usage-settings-enabled",
            id: "enabled",
            title: T("settings.enabled"),
            description: T("settings.enabled.description"),
          },
          ui.switch({
            key: "usage-settings-enabled-switch",
            label: T("settings.enabled"),
            checked: settings.enabled,
            onChange: (event) => env.setEnabled(event.checked === true),
          }),
        ),
        ui.settingsRow(
          {
            key: "usage-settings-plan",
            id: "plan",
            title: T("settings.plan"),
            description: T("settings.plan.description"),
          },
          ui.select({
            key: "usage-settings-plan-select",
            label: T("settings.plan"),
            value: settings.plan,
            options: PLAN_OPTIONS,
            onChange: (event) => env.setPlan(event.value),
          }),
        ),
        ui.settingsRow(
          {
            key: "usage-settings-history",
            id: "history",
            title: T("settings.history"),
            description: T("settings.history.description"),
          },
          ui.select({
            key: "usage-settings-history-select",
            label: T("settings.history"),
            value: settings.history,
            options: historyOptions(env),
            onChange: (event) => env.setHistory(event.value),
          }),
        ),
      ],
    )
  })
}

module.exports = { labelOf, planLabel, renderMenu, renderSettings }
