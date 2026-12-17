// OpenCode Go catalog fallback plus live catalog fetch (Http.FetchAsync).
// Monthly model limits and peak multipliers come from the public Go catalog; the
// fallback keeps percentages and peak pricing working when the catalog is unreachable.

const FALLBACK = {
  "deepseek-v4.1-flash": { go: 100, "go-plus": 200, "go-teams": 105 },
  "deepseek-v4-pro": { go: 15, "go-plus": 60, "go-teams": 20 },
  "glm-5.3": { go: 200, "go-plus": 400, "go-teams": 205 },
  "glm-5.3-flash": { go: 60, "go-plus": 180, "go-teams": 65 },
  "glm-5.2": { go: 60, "go-plus": 180, "go-teams": 65 },
  "kimi-k3.1-pro": { go: 60, "go-plus": 120, "go-teams": 65 },
  "kimi-k3": { go: 15, "go-plus": 60, "go-teams": 20 },
  "kimi-k2.7-code": { go: 60, "go-plus": 180, "go-teams": 65 },
  "qwen3.8-max": { go: 15, "go-plus": 60, "go-teams": 20 },
  "qwen4-max": { go: 15, "go-plus": 60, "go-teams": 20 },
  "qwen3.8-flash": { go: 30, "go-plus": 90, "go-teams": 35 },
  "qwen3.7-plus": { go: 60, "go-plus": 180, "go-teams": 65 },
  "minimax-m3.1-flash": { go: 20, "go-plus": 80, "go-teams": 25 },
  "minimax-m3": { go: 60, "go-plus": 180, "go-teams": 65 },
  "gemini-4-argon": { go: 30, "go-plus": 120, "go-teams": 35 },
  "gpt-6-luna": { go: 15, "go-plus": 60, "go-teams": 20 },
  "gpt-5.6-luna": { go: 15, "go-plus": 60, "go-teams": 20 },
  "claude-haiku-5-5": { go: 15, "go-plus": 60, "go-teams": 20 },
  "grok-4.7": { go: 15, "go-plus": 60, "go-teams": 20 },
  "step-5-preview": { go: 15, "go-plus": 60, "go-teams": 20 },
  "hy4-preview": { go: 30, "go-plus": 120, "go-teams": 35 },
  hy4: { go: 60, "go-plus": 240, "go-teams": 65 },
  hy3: { go: 60, "go-plus": 240, "go-teams": 65 },
  "mimo-v2.6-pro": { go: 15, "go-plus": 60, "go-teams": 20 },
  "mimo-v2.6-flash": { go: 60, "go-plus": 120, "go-teams": 65 },
  "muse-spark-1.3-contributor": { go: 60, "go-plus": 120, "go-teams": 65 },
  "muse-spark-1.2-contributor": { go: 60, "go-plus": 120, "go-teams": 65 },
  "longcat-2.0": { go: 60, "go-plus": 240, "go-teams": 65 },
  "longcat-2.5": { go: 60, "go-plus": 240, "go-teams": 65 },
}

const DEEPSEEK_PEAK_HOURS = {
  utc_days: { in: ["mon", "tue", "wed", "thu", "fri"] },
  any: [
    { all: [{ utc_hours: { gte: "01:00" } }, { utc_hours: { lt: "04:00" } }] },
    { all: [{ utc_hours: { gte: "06:00" } }, { utc_hours: { lt: "10:00" } }] },
  ],
}

const FALLBACK_MULTIPLIERS = {
  "deepseek-v4.1-flash": [{ when: DEEPSEEK_PEAK_HOURS, factor: 2 }],
  "deepseek-v4-pro": [{ when: DEEPSEEK_PEAK_HOURS, factor: 2 }],
}

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"]

function toMinutes(value) {
  const parts = String(value).split(":")
  const hours = Number(parts[0])
  const minutes = Number(parts[1])
  return (Number.isFinite(hours) ? hours : 0) * 60 + (Number.isFinite(minutes) ? minutes : 0)
}

function matches(when, date) {
  if (!when) return true

  if (when.utc_days && when.utc_days.in && !when.utc_days.in.includes(DAYS[date.getUTCDay()])) {
    return false
  }

  if (when.utc_hours) {
    const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
    if (when.utc_hours.gte && minutes < toMinutes(when.utc_hours.gte)) return false
    if (when.utc_hours.lt && minutes >= toMinutes(when.utc_hours.lt)) return false
  }

  if (when.date) {
    const time = date.getTime()
    if (when.date.gte && time < Date.parse(when.date.gte)) return false
    if (when.date.lt && time >= Date.parse(when.date.lt)) return false
  }

  if (when.any && when.any.length > 0 && !when.any.some((item) => matches(item, date))) return false
  if (when.all && when.all.length > 0 && !when.all.every((item) => matches(item, date))) return false
  return true
}

function parseCatalog(json) {
  const map = new Map()
  const data = json && Array.isArray(json.data) ? json.data : []
  for (const item of data) {
    if (!item || !item.id) continue
    map.set(item.id, {
      id: item.id,
      name: item.name,
      monthly: item.go && item.go.monthly_usage ? item.go.monthly_usage : undefined,
      multipliers: item.cost && item.cost.multipliers ? item.cost.multipliers : undefined,
    })
  }
  return map
}

async function fetchCatalog(Http) {
  try {
    const res = await Http.FetchAsync({
      url: "https://opencode.ai/inference/go/v1/models",
      timeout: 20,
    })
    if (!res || !res.ok) return new Map()
    let json = res.json
    if (!json && typeof res.text === "string" && res.text !== "") {
      try {
        json = JSON.parse(res.text)
      } catch {
        return new Map()
      }
    }
    return parseCatalog(json)
  } catch {
    return new Map()
  }
}

function monthlyLimit(catalog, modelID, plan) {
  if (!modelID) return undefined
  const model = catalog ? catalog.get(modelID) : undefined
  const live = model && model.monthly ? model.monthly[plan] : undefined
  if (live !== undefined) return live
  const fallback = FALLBACK[modelID]
  return fallback ? fallback[plan] : undefined
}

function multiplierFor(catalog, modelID, timestamp) {
  if (!modelID) return 1
  const model = catalog ? catalog.get(modelID) : undefined
  const list =
    model && Array.isArray(model.multipliers) && model.multipliers.length > 0
      ? model.multipliers
      : FALLBACK_MULTIPLIERS[modelID]
  if (!list || list.length === 0) return 1

  const date = new Date(timestamp)
  let factor
  for (const item of list) {
    if (!matches(item.when, date)) continue
    factor = factor === undefined ? item.factor : Math.max(factor, item.factor)
  }
  return factor === undefined ? 1 : factor
}

module.exports = {
  FALLBACK,
  FALLBACK_MULTIPLIERS,
  parseCatalog,
  fetchCatalog,
  monthlyLimit,
  multiplierFor,
  matches,
}
