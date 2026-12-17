// Session spend composer pill and settings page for OpenCode Desktop 2.6+
// (Psychoscript GUI plugin).

const plugin = require("@opencode/plugin")
const catalog = require("./catalog")
const { createData } = require("./data")
const view = require("./view")

function normalizePlan(value) {
  return value === "go-plus" || value === "go-teams" ? value : "go"
}

function normalizeHistory(value) {
  return value === "auto" || value === "switch" ? value : "button"
}

function normalizeEnabled(value) {
  return value !== false
}

module.exports = plugin.defineWindow((ctx) => {
  const I18n = ctx.GetService("I18n")
  const Sessions = ctx.GetService("Sessions")
  const Models = ctx.GetService("Models")
  const Server = ctx.GetService("Server")
  const Http = ctx.GetService("Http")
  const Store = ctx.GetService("Store")
  const Layout = ctx.GetService("Layout")
  const Popover = ctx.GetService("Popover")
  const System = ctx.GetService("System")
  const Toast = ctx.GetService("Toast")
  const Theme = ctx.GetService("Theme")

  const options = ctx.options && typeof ctx.options === "object" ? ctx.options : {}
  const optionEnabled = normalizeEnabled(options.enabled)
  const optionPlan = normalizePlan(options.plan)
  const optionHistory = normalizeHistory(options.history)

  const settings = Store.Value("settings", {
    enabled: optionEnabled,
    plan: optionPlan,
    history: optionHistory,
  })

  function readSettings() {
    const raw = settings.Get()
    const value = raw && typeof raw === "object" ? raw : {}
    return {
      enabled: value.enabled === undefined ? optionEnabled : normalizeEnabled(value.enabled),
      plan: value.plan === undefined ? optionPlan : normalizePlan(value.plan),
      history: value.history === undefined ? optionHistory : normalizeHistory(value.history),
    }
  }

  function updateSettings(patch) {
    const next = Object.assign({}, readSettings(), patch)
    settings.Set(next)
    if (commandHandle) commandHandle.Refresh()
    notify()
    if (patch && patch.history === "switch" && next.enabled) {
      const routed = Sessions.Routed ? Sessions.Routed() : null
      if (routed) {
        task.spawn(async () => {
          await data.loadFullHistory(routed.id, routed.directory)
        })
      }
    }
  }

  const changed = ctx.CreateSignal()
  let pillHandle = null
  let settingsHandle = null
  let commandHandle = null
  let disposed = false

  function notify() {
    if (disposed) return
    changed.Fire()
    if (pillHandle) pillHandle.Refresh()
  }

  function uiVersion() {
    return [
      changed.Version(),
      settings.Version(),
      I18n.Locale().id,
      Theme.Current().id,
      Theme.IsDark() ? "dark" : "light",
      readSettings().plan,
      readSettings().history,
    ].join(":")
  }

  const data = createData({
    Server,
    Sessions,
    Http,
    catalog,
    notify,
    getHistory: () => readSettings().history,
  })

  const env = {
    I18n,
    Theme,
    Layout,
    Popover,
    System,
    Toast,
    data,
    plan: () => readSettings().plan,
    history: () => readSettings().history,
    getSettings: readSettings,
    version: uiVersion,
    setEnabled: (value) => updateSettings({ enabled: normalizeEnabled(value) }),
    setPlan: (value) => updateSettings({ plan: normalizePlan(value) }),
    setHistory: (value) => updateSettings({ history: normalizeHistory(value) }),
    openSettings: () => {
      try {
        Popover.Close()
      } catch {
        // No plugin popover is open; harmless.
      }
      Layout.OpenSettings("usage-pill")
    },
    openExternal: (url) => {
      if (url) System.OpenExternal(url)
    },
    loadHistory: (sessionId, directory) => {
      task.spawn(async () => {
        let ok = false
        try {
          ok = await data.loadFullHistory(sessionId, directory)
        } catch {
          ok = false
        }
        if (!ok) Toast.Error(I18n.T("row.loadHistoryFailed"))
      })
    },
    maybeAutoHistory: (sessionId, directory) => {
      if (readSettings().history !== "auto") return
      if (!data.needsHistory(sessionId, directory)) return
      task.spawn(async () => {
        let ok = false
        try {
          ok = await data.loadFullHistory(sessionId, directory)
        } catch {
          ok = false
        }
        if (!ok) Toast.Error(I18n.T("row.loadHistoryFailed"))
      })
    },
  }

  function refreshAll() {
    data.ensureCatalog(true)
    data.refresh({ familyStructure: true, limits: true, models: true })
  }

  function registerLocaleContributions() {
    if (disposed) return
    if (settingsHandle) {
      settingsHandle.Withdraw()
      settingsHandle = null
    }
    if (commandHandle) {
      commandHandle.Withdraw()
      commandHandle = null
    }

    settingsHandle = ctx.AddSettingsPage({
      id: "usage-pill",
      icon: "glasses",
      title: I18n.T("settings.title"),
      description: I18n.T("settings.description"),
      entries: [
        {
          id: "enabled",
          title: I18n.T("settings.enabled"),
          description: I18n.T("settings.enabled.description"),
        },
        {
          id: "plan",
          title: I18n.T("settings.plan"),
          description: I18n.T("settings.plan.description"),
        },
        {
          id: "history",
          title: I18n.T("settings.history"),
          description: I18n.T("settings.history.description"),
        },
      ],
      render: (viewArg) => view.renderSettings(env, viewArg),
    })

    commandHandle = ctx.AddCommand({
      id: "refresh",
      title: I18n.T("command.refresh"),
      section: "session",
      enabled: () => readSettings().enabled && !!Sessions.Routed(),
      run: () => {
        refreshAll()
      },
    })
  }

  pillHandle = ctx.AddComposerPill({
    id: "usage",
    order: 10,
    show: (props) => {
      if (!readSettings().enabled) return undefined
      const usage = data.getUsage(props.sessionId, props.directory, readSettings().plan)
      if (!usage) return undefined
      return {
        label: view.labelOf(usage),
        title: I18n.T("pill.title"),
        icon: "glasses",
      }
    },
    renderMenu: (viewArg, props) => view.renderMenu(env, viewArg, props),
  })

  registerLocaleContributions()

  let debounceTimer = null
  let pendingRefresh = {}

  function scheduleRefresh(opts) {
    if (disposed) return
    pendingRefresh = Object.assign({}, pendingRefresh, opts || {})
    if (debounceTimer != null) return
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      const run = pendingRefresh
      pendingRefresh = {}
      data.refresh(run)
    }, 300)
  }

  function eventPayload(event) {
    const payload = event && event.data
    if (
      payload &&
      typeof payload === "object" &&
      payload.sessionID == null &&
      payload.data &&
      typeof payload.data === "object"
    ) {
      return payload.data
    }
    return payload
  }

  function watchSessionEvent(prefix, buildOpts) {
    Server.OnEvent(prefix).Connect((event) => {
      const payload = eventPayload(event)
      const sessionId =
        payload && typeof payload === "object" && typeof payload.sessionID === "string"
          ? payload.sessionID
          : null
      if (sessionId && !data.involvesSession(sessionId)) return
      scheduleRefresh(typeof buildOpts === "function" ? buildOpts(payload) : buildOpts || {})
    })
  }

  watchSessionEvent("session.usage.updated", {})
  watchSessionEvent("session.step.ended", {})
  watchSessionEvent("session.execution.succeeded", {})
  watchSessionEvent("session.execution.failed", {})
  watchSessionEvent("session.execution.interrupted", {})
  watchSessionEvent("session.compaction.ended", {})
  watchSessionEvent("session.compaction.failed", {})
  watchSessionEvent("session.model.selected", {})
  watchSessionEvent("session.revert", { resetMessages: true })

  Server.OnEvent("session.created").Connect((event) => {
    const payload = eventPayload(event)
    if (!payload || typeof payload !== "object") return
    const parentId = typeof payload.parentID === "string" ? payload.parentID : null
    if (!parentId) return
    if (data.involvesSession(parentId)) scheduleRefresh({ familyStructure: true })
  })

  Server.OnEvent("session.deleted").Connect((event) => {
    const payload = eventPayload(event)
    const sessionId =
      payload && typeof payload === "object" && typeof payload.sessionID === "string"
        ? payload.sessionID
        : null
    if (sessionId && data.involvesSession(sessionId)) {
      scheduleRefresh({ familyStructure: true, resetMessages: true })
    }
  })

  function onAccountChanged() {
    scheduleRefresh({ limits: true, models: true })
  }

  Server.OnEvent("credential").Connect(onAccountChanged)
  Server.OnEvent("integration.updated").Connect(onAccountChanged)

  Models.Changed.Connect(() => {
    scheduleRefresh({ models: true })
  })

  Server.Connected.Connect((connected) => {
    if (connected === false) return
    data.onConnected()
  })

  Sessions.RoutedChanged.Connect((session) => {
    if (commandHandle) commandHandle.Refresh()
    if (session) data.activate(session.id, session.directory)
  })

  Sessions.Changed.Connect((session) => {
    if (!session || disposed) return
    if (data.involvesSession(session.id)) scheduleRefresh({})
  })

  settings.Changed.Connect(() => notify())

  I18n.Changed.Connect(() => {
    registerLocaleContributions()
    notify()
  })

  ctx.Disposing.Connect(() => {
    disposed = true
    if (debounceTimer != null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  })

  const routed = Sessions.Routed ? Sessions.Routed() : null
  if (routed) data.activate(routed.id, routed.directory)
})
