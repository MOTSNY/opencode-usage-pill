// Pure usage calculation and formatting, shared by the GUI pill and its popover.
// CommonJS for the Psychoscript plugin runtime.

const ZERO = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }

function tokensOf(session) {
  return (session && session.tokens) || ZERO
}

function totalTokens(tokens) {
  if (!tokens) return 0
  const cache = tokens.cache || {}
  return (
    (tokens.input || 0) +
    (tokens.output || 0) +
    (tokens.reasoning || 0) +
    (cache.read || 0) +
    (cache.write || 0)
  )
}

function cacheShare(tokens) {
  const total = totalTokens(tokens)
  if (total <= 0) return 0
  return ((tokens.cache && tokens.cache.read) || 0) / total * 100
}

function priceFor(model, tokens) {
  const costs = model && model.cost
  if (!costs || costs.length === 0) return undefined

  let price = costs.find((cost) => !cost.tier) || costs[0]
  const cache = (tokens && tokens.cache) || {}
  const context = (tokens.input || 0) + (cache.read || 0)
  for (const cost of costs) {
    if (cost.tier && cost.tier.type === "context" && context >= cost.tier.size) {
      price = cost
    }
  }
  return price
}

function costOf(tokens, price) {
  if (!price || !tokens) return 0
  const cache = tokens.cache || {}
  const read = price.cache ? price.cache.read || 0 : 0
  const write = price.cache ? price.cache.write || 0 : 0
  return (
    ((tokens.input || 0) * (price.input || 0) +
      ((tokens.output || 0) + (tokens.reasoning || 0)) * (price.output || 0) +
      (cache.read || 0) * read +
      (cache.write || 0) * write) /
    1000000
  )
}

function sessionBreakdown(session, findModel, messages, multiplierFor) {
  const list = Array.isArray(messages) ? messages : []
  const tokens = tokensOf(session)
  const ordered = [...list].sort((a, b) => {
    const at = a && a.time ? a.time.created || 0 : 0
    const bt = b && b.time ? b.time.created || 0 : 0
    return at - bt
  })
  const switches = ordered.filter((message) => message.type === "model-switched" && message.model)
  const used = ordered.filter(
    (message) =>
      (message.type === "assistant" || message.type === "compaction") &&
      (message.tokens !== undefined || message.tokens !== null),
  )

  const buckets = new Map()
  const add = (model, cost, tokenCount, at) => {
    const key = `${model.providerID}/${model.id}`
    const bucket = buckets.get(key) || { key, model, cost: 0, tokens: 0, first: at }
    bucket.cost += cost
    bucket.tokens += tokenCount
    bucket.first = Math.min(bucket.first, at)
    buckets.set(key, bucket)
  }

  const covered = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } }
  const cover = (messageTokens) => {
    const cache = messageTokens.cache || {}
    covered.input += messageTokens.input || 0
    covered.output += messageTokens.output || 0
    covered.reasoning += messageTokens.reasoning || 0
    covered.cache.read += cache.read || 0
    covered.cache.write += cache.write || 0
  }

  for (const message of used) {
    const messageTokens = message.tokens || ZERO
    const model = message.model || session.model
    if (!model) continue
    const price = priceFor(findModel(model.providerID, model.id), messageTokens)
    const at = (message.time && message.time.created) || (session.time && session.time.updated) || Date.now()
    if (!price) {
      add(model, message.cost || 0, totalTokens(messageTokens), at)
      cover(messageTokens)
      continue
    }
    const base = costOf(messageTokens, price)
    add(model, base * multiplierFor(model.id, at), totalTokens(messageTokens), at)
    cover(messageTokens)
  }

  const totalCount = totalTokens(tokens)
  const coveredCount = totalTokens(covered)
  if (coveredCount > 0 && coveredCount < totalCount) {
    const sessionCache = tokens.cache || {}
    const uncovered = {
      input: Math.max(0, (tokens.input || 0) - covered.input),
      output: Math.max(0, (tokens.output || 0) - covered.output),
      reasoning: Math.max(0, (tokens.reasoning || 0) - covered.reasoning),
      cache: {
        read: Math.max(0, (sessionCache.read || 0) - covered.cache.read),
        write: Math.max(0, (sessionCache.write || 0) - covered.cache.write),
      },
    }
    if (totalTokens(uncovered) > 0) {
      const firstSwitch = switches[0]
      const firstUsed = used.find((message) => message.model)
      const fallback =
        (firstSwitch && firstSwitch.previous) ||
        (firstUsed && firstUsed.model) ||
        session.model
      if (fallback) {
        const price = priceFor(findModel(fallback.providerID, fallback.id), uncovered)
        const base = price ? costOf(uncovered, price) : 0
        if (base > 0) {
          const at =
            (session.time && session.time.created) ||
            (firstSwitch && firstSwitch.time && firstSwitch.time.created) ||
            (firstUsed && firstUsed.time && firstUsed.time.created) ||
            Date.now()
          add(fallback, base * multiplierFor(fallback.id, at), 0, at)
        }
      }
    }
  } else if (coveredCount === 0 && session.model) {
    const price = priceFor(findModel(session.model.providerID, session.model.id), tokens)
    const at = (session.time && session.time.updated) || (session.time && session.time.created) || Date.now()
    const cost = price
      ? costOf(tokens, price) * multiplierFor(session.model.id, at)
      : session.cost || 0
    add(session.model, cost, totalTokens(tokens), (session.time && session.time.created) || at)
  }

  const models = [...buckets.values()].sort((a, b) => a.first - b.first)
  const timeline = []
  const push = (model) => {
    if (!model) return
    const last = timeline[timeline.length - 1]
    if (last && last.providerID === model.providerID && last.id === model.id) return
    timeline.push(model)
  }
  for (const message of ordered) {
    if (message.type === "model-switched" && message.model) {
      push(message.previous)
      push(message.model)
    } else if ((message.type === "assistant" || message.type === "compaction") && message.model) {
      push(message.model)
    }
  }
  push(session.model)
  return {
    total: models.reduce((sum, model) => sum + model.cost, 0),
    models,
    chain: models.map((model) => model.model),
    timeline,
    switchCount: Math.max(switches.length, timeline.length - 1),
  }
}

function usd(value) {
  if (!Number.isFinite(value) || value <= 0) return "$0"
  if (value < 0.01) return `$${value.toFixed(4)}`
  if (value < 1) return `$${value.toFixed(3)}`
  return `$${value.toFixed(2)}`
}

function percent(value) {
  if (!Number.isFinite(value) || value <= 0) return "0%"
  if (value < 0.001) return "<0.001%"
  if (value < 0.1) return `${value.toFixed(3)}%`
  if (value < 10) return `${value.toFixed(2)}%`
  return `${value.toFixed(1)}%`
}

function compact(value) {
  if (!Number.isFinite(value) || value <= 0) return "0"
  if (value >= 1000000) return `${(value / 1000000).toFixed(2)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return `${Math.round(value)}`
}

module.exports = {
  tokensOf,
  totalTokens,
  cacheShare,
  priceFor,
  costOf,
  sessionBreakdown,
  usd,
  percent,
  compact,
}
