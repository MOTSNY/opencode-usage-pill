// Session usage data for the Psychoscript GUI plugin.
//
// Reads session metadata, transcripts, model pricing and Go usage limits from the
// local OpenCode server through Server.RequestAsync (read-only GET requests). Keeps
// caches per session/location and refreshes them on route changes and server events.

const usage = require("./usage")

function createData(env) {
  const Server = env.Server
  const Sessions = env.Sessions
  const Http = env.Http
  const catalogModule = env.catalog
  const notify = env.notify
  const getHistory = env.getHistory

  let catalogMap = new Map()
  let catalogLoading = false
  let catalogAttempted = false

  const families = new Map()
  const rootBySession = new Map()
  const msgStates = new Map()
  const modelStates = new Map()
  const limitStates = new Map()

  let active = null
  let activeGen = 0

  function enc(value) {
    const text = String(value == null ? "" : value)
    try {
      return Server.EncodeUri ? Server.EncodeUri(text) : encodeURIComponent(text)
    } catch {
      return encodeURIComponent(text)
    }
  }

  function skey(server, id) {
    return `${server || "@active"}\n${id}`
  }

  function lkey(server, directory) {
    return `${server || "@active"}\n${directory || ""}`
  }

  function sessionBasic(sessionId) {
    try {
      return Sessions.Get ? Sessions.Get(sessionId) : null
    } catch {
      return null
    }
  }

  async function requestJson(server, path) {
    try {
      const options = { timeout: 30 }
      if (server) options.server = server
      const res = await Server.RequestAsync("GET", path, null, options)
      if (!res || !res.ok) {
        return { ok: false, status: res ? res.status : 0, error: res ? res.error : "request failed" }
      }
      let json = res.json
      if (json === undefined && typeof res.text === "string" && res.text !== "") {
        try {
          json = JSON.parse(res.text)
        } catch {
          json = undefined
        }
      }
      return { ok: true, status: res.status, json }
    } catch (error) {
      return { ok: false, status: 0, error: String(error) }
    }
  }

  async function getSessionInfo(server, id) {
    const res = await requestJson(server, `/api/session/${enc(id)}`)
    if (res.ok && res.json && res.json.data) return res.json.data
    return null
  }

  async function fetchChildren(server, parentId) {
    const items = []
    let cursor = null
    let pages = 0
    const seenCursors = new Set()
    while (pages < 40) {
      let path = `/api/session?parentID=${enc(parentId)}`
      if (cursor) path += `&cursor=${enc(cursor)}`
      const res = await requestJson(server, path)
      if (!res.ok || !res.json || !Array.isArray(res.json.data)) break
      for (const child of res.json.data) items.push(child)
      pages++
      const next = res.json.cursor && res.json.cursor.next ? res.json.cursor.next : null
      if (!next || seenCursors.has(next)) break
      seenCursors.add(next)
      cursor = next
    }
    return items
  }

  async function loadFamily(server, sessionId) {
    const first = await getSessionInfo(server, sessionId)
    if (!first || !first.id) return null

    let root = first
    const seenUp = new Set([root.id])
    let up = 0
    while (root.parentID && up < 100 && !seenUp.has(root.parentID)) {
      const parent = await getSessionInfo(server, root.parentID)
      if (!parent || !parent.id) break
      seenUp.add(parent.id)
      root = parent
      up++
    }

    const sessions = new Map()
    sessions.set(root.id, root)
    const queue = [root.id]
    const visited = new Set([root.id])
    let guard = 0
    while (queue.length > 0 && guard < 500) {
      const parentId = queue.shift()
      const children = await fetchChildren(server, parentId)
      for (const child of children) {
        if (!child || !child.id || visited.has(child.id)) continue
        visited.add(child.id)
        sessions.set(child.id, child)
        queue.push(child.id)
        guard++
      }
    }

    const family = { rootId: root.id, sessions }
    families.set(skey(server, root.id), family)
    for (const id of sessions.keys()) {
      rootBySession.set(skey(server, id), root.id)
    }
    return family
  }

  async function refreshKnownFamily(server, family) {
    const ids = [...family.sessions.keys()]
    const fresh = await Promise.all(ids.map((id) => getSessionInfo(server, id)))
    for (let index = 0; index < ids.length; index++) {
      if (fresh[index] && fresh[index].id) family.sessions.set(ids[index], fresh[index])
    }
    return family
  }

  function getMsgState(server, id) {
    const key = skey(server, id)
    let state = msgStates.get(key)
    if (!state) {
      state = {
        messages: [],
        partial: false,
        loaded: false,
        full: false,
        newestLoading: false,
        fullLoading: false,
        dirty: false,
        error: false,
        fingerprint: null,
      }
      msgStates.set(key, state)
    }
    return state
  }

  function messageKey(message, index) {
    if (message && typeof message.id === "string" && message.id !== "") return message.id
    if (message && typeof message.type === "string") {
      const created = message.time && message.time.created ? message.time.created : 0
      return `${message.type}:${created}:${index}`
    }
    return `msg:${index}`
  }

  function dedupeMessages(list) {
    const map = new Map()
    for (let index = 0; index < list.length; index++) {
      const message = list[index]
      if (!message) continue
      map.set(messageKey(message, index), message)
    }
    return [...map.values()]
  }

  function mergeMessages(existing, incoming) {
    const map = new Map()
    for (let index = 0; index < existing.length; index++) {
      const message = existing[index]
      if (!message) continue
      map.set(messageKey(message, index), message)
    }
    for (let index = 0; index < incoming.length; index++) {
      const message = incoming[index]
      if (!message) continue
      map.set(messageKey(message, index), message)
    }
    return [...map.values()]
  }

  async function refreshNewest(server, id) {
    const state = getMsgState(server, id)
    if (state.fullLoading) {
      state.dirty = true
      return false
    }
    if (state.newestLoading) {
      state.dirty = true
      return false
    }
    state.newestLoading = true
    let applied = false
    try {
      do {
        state.dirty = false
        const res = await requestJson(server, `/api/session/${enc(id)}/message`)
        if (res.ok && res.json && Array.isArray(res.json.data)) {
          const data = res.json.data
          const partial = !!(res.json.cursor && res.json.cursor.next)
          if (state.full) {
            state.messages = mergeMessages(state.messages, data)
            state.partial = false
          } else {
            state.messages = dedupeMessages(data)
            state.partial = partial
            state.full = !partial
          }
          state.loaded = true
          state.error = false
          applied = true
        } else {
          state.error = true
        }
      } while (state.dirty && !state.fullLoading)
    } finally {
      state.newestLoading = false
    }
    if (applied) notify()
    return applied
  }

  async function loadFull(server, id) {
    const state = getMsgState(server, id)
    if (state.fullLoading) return false
    state.fullLoading = true
    state.dirty = false
    notify()

    let ok = true
    let finished = false
    let all = []
    let cursor = null
    let first = true
    let pages = 0
    const seenCursors = new Set()

    while (pages < 200) {
      let path = `/api/session/${enc(id)}/message`
      if (!first && cursor) path += `?cursor=${enc(cursor)}`
      const res = await requestJson(server, path)
      if (!res.ok || !res.json || !Array.isArray(res.json.data)) {
        ok = false
        break
      }
      all = all.concat(res.json.data)
      pages++
      const next = res.json.cursor && res.json.cursor.next ? res.json.cursor.next : null
      if (!next) {
        finished = true
        break
      }
      if (seenCursors.has(next)) break
      seenCursors.add(next)
      cursor = next
      first = false
    }

    state.fullLoading = false
    if (ok) {
      state.messages = dedupeMessages(all)
      state.loaded = true
      state.full = finished
      state.partial = !finished
      state.error = false
    } else {
      state.error = true
    }
    notify()
    return ok
  }

  function fingerprintOf(session) {
    if (!session) return ""
    const tokens = session.tokens || {}
    const cache = tokens.cache || {}
    const updated = session.time && session.time.updated ? session.time.updated : ""
    return [
      updated,
      session.cost == null ? "" : session.cost,
      tokens.input || 0,
      tokens.output || 0,
      tokens.reasoning || 0,
      cache.read || 0,
      cache.write || 0,
    ].join("|")
  }

  async function refreshChildren(server, family, onlyChanged) {
    const ids = [...family.sessions.keys()].filter((id) => id !== family.rootId)
    await Promise.all(
      ids.map(async (id) => {
        const info = family.sessions.get(id)
        const state = getMsgState(server, id)
        const fingerprint = fingerprintOf(info)
        if (onlyChanged && state.loaded && state.fingerprint === fingerprint) return
        const applied = await refreshNewest(server, id)
        if (applied) state.fingerprint = fingerprint
      }),
    )
  }

  function getModelState(server, directory) {
    const key = lkey(server, directory)
    let state = modelStates.get(key)
    if (!state) {
      state = { items: [], loaded: false, loading: false, error: false }
      modelStates.set(key, state)
    }
    return state
  }

  function ensureModels(server, directory, force) {
    const state = getModelState(server, directory)
    if (state.loading) return
    if (state.loaded && !force) return
    state.loading = true
    state.error = false
    task.spawn(async () => {
      const res = await requestJson(server, `/api/model?location%5Bdirectory%5D=${enc(directory)}`)
      state.loading = false
      if (res.ok && res.json && Array.isArray(res.json.data)) {
        state.items = res.json.data
        state.loaded = true
        state.error = false
      } else {
        state.loaded = true
        state.error = true
      }
      notify()
    })
  }

  function getLimitState(server, directory) {
    const key = lkey(server, directory)
    let state = limitStates.get(key)
    if (!state) {
      state = { value: undefined, loaded: false, loading: false }
      limitStates.set(key, state)
    }
    return state
  }

  function parseMeter(meter) {
    if (!meter || typeof meter !== "object") return null
    if (
      typeof meter.percent !== "number" ||
      typeof meter.limited !== "boolean" ||
      typeof meter.resetsAt !== "number"
    ) {
      return null
    }
    return {
      percent: meter.percent,
      limited: meter.limited,
      resetsAt: Math.floor(meter.resetsAt),
    }
  }

  function parseLimits(json) {
    const raw =
      json && typeof json === "object" && json.workspace === undefined && json.data !== undefined
        ? json.data
        : json
    if (!raw || typeof raw !== "object" || !raw.workspace || typeof raw.workspace !== "object") {
      return null
    }
    const workspace = {
      name: typeof raw.workspace.name === "string" ? raw.workspace.name : "",
      usageURL: typeof raw.workspace.usageURL === "string" ? raw.workspace.usageURL : "",
    }
    let go
    if (raw.go && typeof raw.go === "object") {
      const rolling = parseMeter(raw.go.rolling)
      const weekly = parseMeter(raw.go.weekly)
      const monthly = parseMeter(raw.go.monthly)
      if (rolling && weekly && monthly) go = { rolling, weekly, monthly }
    }
    return { workspace, go }
  }

  function ensureLimits(server, directory, force) {
    const state = getLimitState(server, directory)
    if (state.loading) return
    if (state.loaded && !force) return
    state.loading = true
    task.spawn(async () => {
      const res = await requestJson(server, `/api/experimental/usage/limits?location%5Bdirectory%5D=${enc(directory)}`)
      state.loading = false
      if (res.ok) {
        state.value = parseLimits(res.json)
        state.loaded = true
      } else if (!state.loaded) {
        state.value = undefined
        state.loaded = true
      }
      notify()
    })
  }

  function ensureCatalog(force) {
    if (catalogLoading) return
    if (catalogAttempted && !force) return
    catalogAttempted = true
    catalogLoading = true
    task.spawn(async () => {
      const map = await catalogModule.fetchCatalog(Http)
      catalogLoading = false
      if (map && map.size > 0) catalogMap = map
      notify()
    })
  }

  function contextFor(sessionId, directory) {
    if (active && active.sessionId === sessionId) {
      return {
        sessionId,
        directory: directory || active.directory || "",
        server: active.server,
        rootId: active.rootId,
      }
    }
    const basic = sessionBasic(sessionId)
    const server = basic && basic.serverId ? basic.serverId : undefined
    const dir = directory || (basic && basic.directory) || ""
    let rootId = rootBySession.get(skey(server, sessionId))
    if (!rootId) rootId = rootBySession.get(skey(undefined, sessionId))
    return { sessionId, directory: dir, server, rootId }
  }

  function activate(sessionId, directory) {
    if (!sessionId) return
    const basic = sessionBasic(sessionId)
    const server = basic && basic.serverId ? basic.serverId : undefined
    const dir = directory || (basic && basic.directory) || ""
    const generation = ++activeGen
    active = { sessionId, directory: dir, server, rootId: null, generation }
    const knownRoot = rootBySession.get(skey(server, sessionId))
    if (knownRoot) active.rootId = knownRoot

    ensureCatalog(false)
    ensureModels(server, dir, false)
    ensureLimits(server, dir, true)

    task.spawn(async () => {
      const family = await loadFamily(server, sessionId)
      if (!family) return
      if (active && active.generation === generation) {
        active.rootId = family.rootId
        active.server = server
        active.directory = dir
      }
      notify()
      await refreshNewest(server, family.rootId)
      await refreshChildren(server, family, false)

      if (active && active.generation === generation && getHistory() === "switch") {
        const state = getMsgState(server, family.rootId)
        if (!state.full && !state.fullLoading) {
          await loadFull(server, family.rootId)
        }
      }
    })
  }

  function refresh(opts) {
    if (!active) return
    const config = opts || {}
    const snap = active
    const generation = snap.generation

    if (config.forceCatalog) ensureCatalog(true)
    ensureModels(snap.server, snap.directory, !!config.models)
    if (config.limits) ensureLimits(snap.server, snap.directory, true)

    if (config.resetMessages && snap.rootId) {
      const family = families.get(skey(snap.server, snap.rootId))
      if (family) {
        for (const id of family.sessions.keys()) {
          const state = getMsgState(snap.server, id)
          if (!state.fullLoading && !state.newestLoading) {
            state.messages = []
            state.loaded = false
            state.full = false
            state.partial = false
            state.fingerprint = null
          }
        }
      }
    }

    task.spawn(async () => {
      let family
      if (config.familyStructure || !snap.rootId) {
        family = await loadFamily(snap.server, snap.sessionId)
      } else {
        const existing = families.get(skey(snap.server, snap.rootId))
        if (existing) {
          await refreshKnownFamily(snap.server, existing)
          family = existing
        } else {
          family = await loadFamily(snap.server, snap.sessionId)
        }
      }
      if (!family) return
      if (active && active.generation === generation) active.rootId = family.rootId
      notify()

      await refreshNewest(snap.server, family.rootId)
      await refreshChildren(snap.server, family, true)

      if (config.historyModeSwitch && active && active.generation === generation && getHistory() === "switch") {
        const state = getMsgState(snap.server, family.rootId)
        if (!state.full && !state.fullLoading) await loadFull(snap.server, family.rootId)
      }
    })
  }

  function involvesSession(sessionId) {
    if (!active || !sessionId) return false
    if (active.sessionId === sessionId) return true
    if (!active.rootId) return false
    const family = families.get(skey(active.server, active.rootId))
    return !!(family && family.sessions.has(sessionId))
  }

  function needsHistory(sessionId, directory) {
    const ctx = contextFor(sessionId, directory)
    if (!ctx.rootId) return false
    const state = msgStates.get(skey(ctx.server, ctx.rootId))
    return !!(
      state &&
      state.loaded &&
      !state.full &&
      !state.fullLoading &&
      !state.newestLoading &&
      state.partial
    )
  }

  async function loadFullHistory(sessionId, directory) {
    const ctx = contextFor(sessionId, directory)
    const server = ctx.server
    let rootId = ctx.rootId
    if (!rootId) {
      const family = await loadFamily(server, sessionId)
      if (!family) return false
      rootId = family.rootId
      if (active && active.sessionId === sessionId) active.rootId = rootId
      notify()
    }
    const state = getMsgState(server, rootId)
    if (state.full) return true
    if (state.fullLoading) return false
    return loadFull(server, rootId)
  }

  function getHistoryLoading(sessionId, directory) {
    const ctx = contextFor(sessionId, directory)
    if (!ctx.rootId) return false
    const state = msgStates.get(skey(ctx.server, ctx.rootId))
    return !!(state && (state.fullLoading || state.newestLoading))
  }

  function getUsage(sessionId, directory, plan) {
    const ctx = contextFor(sessionId, directory)
    if (!ctx.rootId) return undefined
    const family = families.get(skey(ctx.server, ctx.rootId))
    if (!family) return undefined
    const modelsState = modelStates.get(lkey(ctx.server, ctx.directory))
    const models = modelsState ? modelsState.items : []
    const findModel = (providerID, id) => {
      for (const model of models) {
        if (model && model.providerID === providerID && (model.modelID === id || model.id === id)) {
          return model
        }
      }
      return undefined
    }
    const multiplier = (modelID, timestamp) =>
      catalogModule.multiplierFor(catalogMap, modelID, timestamp)
    const limitState = limitStates.get(lkey(ctx.server, ctx.directory))
    const limitsValue = limitState ? limitState.value : undefined
    const rootState = msgStates.get(skey(ctx.server, family.rootId))

    let main = 0
    let subs = 0
    let subCount = 0
    let tokens = 0
    let cacheRead = 0
    let pctSum = 0
    let pctKnown = false
    let pctPartial = false
    let rootBreakdown
    const byModel = new Map()

    for (const id of family.sessions.keys()) {
      const info = family.sessions.get(id)
      if (!info) continue
      const state = msgStates.get(skey(ctx.server, id))
      const messages = state ? state.messages : []
      const breakdown = usage.sessionBreakdown(info, findModel, messages, multiplier)
      const sessionTokens = usage.tokensOf(info)
      tokens += usage.totalTokens(sessionTokens)
      cacheRead += (sessionTokens.cache && sessionTokens.cache.read) || 0

      if (id === family.rootId) {
        main += breakdown.total
        rootBreakdown = breakdown
      } else {
        subs += breakdown.total
        subCount++
      }

      for (const bucket of breakdown.models) {
        const found = findModel(bucket.model.providerID, bucket.model.id)
        const entry = byModel.get(bucket.key) || {
          key: bucket.key,
          name: (found && found.name) || bucket.model.id,
          cost: 0,
          tokens: 0,
          sessions: 0,
          pct: undefined,
          limit: undefined,
        }
        entry.cost += bucket.cost
        entry.tokens += bucket.tokens
        entry.sessions++
        if (bucket.model.providerID === "opencode-go") {
          const limit = catalogModule.monthlyLimit(catalogMap, bucket.model.id, plan)
          if (limit && limit > 0) {
            const share = (bucket.cost / limit) * 100
            entry.pct = (entry.pct || 0) + share
            entry.limit = limit
            pctSum += share
            pctKnown = true
          } else if (bucket.cost > 0) {
            pctPartial = true
          }
        } else if (bucket.cost > 0) {
          pctPartial = true
        }
        byModel.set(bucket.key, entry)
      }
    }

    if (!rootBreakdown) return undefined
    const total = main + subs
    if (tokens === 0 && total === 0) return undefined

    const modelList = [...byModel.values()].sort((a, b) => b.cost - a.cost)
    const switchTimeline = rootBreakdown.timeline.map((model) => {
      const found = findModel(model.providerID, model.id)
      return (found && found.name) || model.id
    })
    return {
      total,
      main,
      subs,
      subCount,
      tokens,
      cachePct: tokens > 0 ? (cacheRead / tokens) * 100 : 0,
      pct: pctKnown ? pctSum : undefined,
      pctPartial,
      account: limitsValue && limitsValue.go ? limitsValue.go : undefined,
      usageURL: limitsValue && limitsValue.workspace ? limitsValue.workspace.usageURL : undefined,
      consoleConnected: !!(limitsValue && limitsValue.workspace),
      models: modelList,
      switchTimeline,
      switchCount: rootBreakdown.switchCount,
      partial: rootState ? rootState.partial || rootState.newestLoading || rootState.fullLoading : false,
      historyLoading: rootState ? rootState.fullLoading || rootState.newestLoading : false,
    }
  }

  function onConnected() {
    for (const state of modelStates.values()) {
      state.loaded = false
      state.error = false
    }
    if (!active) return
    ensureCatalog(true)
    ensureModels(active.server, active.directory, true)
    ensureLimits(active.server, active.directory, true)
    refresh({ familyStructure: true })
  }

  return {
    activate,
    refresh,
    onConnected,
    ensureCatalog,
    loadFullHistory,
    needsHistory,
    getHistoryLoading,
    getUsage,
    involvesSession,
    getCatalog: () => catalogMap,
    ensureLimits: (server, directory, force) => ensureLimits(server, directory, force),
    getServerForSession: (sessionId) => {
      const basic = sessionBasic(sessionId)
      return basic && basic.serverId ? basic.serverId : undefined
    },
    getDirectoryForSession: (sessionId) => {
      const basic = sessionBasic(sessionId)
      return basic && basic.directory ? basic.directory : ""
    },
  }
}

module.exports = { createData }
