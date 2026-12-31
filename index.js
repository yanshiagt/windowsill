/**
 * Host half of @local/dsh-solar-weather for DeepSeek Harness.
 *
 * - Computes astronomical 24 Solar Terms (UTC+8)
 * - Fetches live & forecast weather (China CMA via Tencent Weather + Open-Meteo / wttr.in fallback)
 * - Manages persistent reminders (特定日 / 每月 / 每周 / 每年 / 每日)
 * - Registers native DSH AI tool `manage_reminders` so users can edit reminders via chat
 * - Serves `/solar-weather/*` HTTP API + `/solar-weather/events` SSE live-sync stream
 */

import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  CALDAV_PROVIDERS,
  discoverCalendars,
  normalizeServerUrl,
  syncWithCalDav,
} from './lib/caldav.js'
import {
  computeReminderView,
  findCategoryInList,
  findReminder,
  formatRuleLabel,
  normalizeCategories,
  normalizeReminder,
  parseQuickReminderInput,
  pickNextCategoryColor,
  REMINDER_CATEGORIES,
  resolveCategoryMeta,
  resolvePaletteDarkColor,
  TAG_COLOR_PALETTE,
} from './lib/reminders.js'
import { buildAtmos, fetchAtmosEnrichment } from './lib/atmos.js'
import { formatCstDateParts, getSolarTermContext, SOLAR_TERMS } from './lib/solar-terms.js'
import {
  decideSceneState,
  fetchWeatherData,
  locateByIp,
  PRESET_CITIES,
  searchCities,
  WEATHER_SCENES,
} from './lib/weather.js'

export const name = 'solar-weather'
export const inject = []

const API_PREFIX = '/solar-weather'
const WEATHER_TTL_MS = 20 * 60 * 1000
const MAX_BODY_BYTES = 131072

const DEFAULT_CONFIG = {
  enabled: true,
  cityMode: 'preset',
  cityName: '北京',
  province: '北京',
  latitude: 39.9042,
  longitude: 116.4074,
  timezone: 'Asia/Shanghai',
  solarTermLeadDays: 1,
  forecastLookaheadDays: 1,
  weatherPreviewDay: 0,
  bannerHeight: 'immersive',
  canopyTheme: 'classic',
  canopyIntensity: 'balanced',
  windowFacing: 'south',
  sidebarCanopy: true,
  pillPosition: 'center',
  opacity: 0.90,
  autoRotateHighlights: false,
  reducedMotion: false,
  showSecondaryInfo: true,
  showReminders: true,
  reminderRotateSeconds: 30,
  desktopNotification: true,
}

function dshHomeDir() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function stateDir() {
  return join(dshHomeDir(), 'solar-weather')
}

function safeReadJson(filePath) {
  try {
    if (!existsSync(filePath)) return null
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return null
  }
}

function safeWriteJson(filePath, value) {
  try {
    mkdirSync(stateDir(), { recursive: true })
    writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
  } catch {
    // Non-fatal persistence failure
  }
}

export function normalizeConfig(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const lat = Number(src.latitude)
  const lon = Number(src.longitude)
  const lead = Math.round(Number(src.solarTermLeadDays))
  const lookahead = Math.round(Number(src.forecastLookaheadDays))
  const previewDay = Math.round(Number(src.weatherPreviewDay))
  const rotateSecRaw = Math.round(Number(src.reminderRotateSeconds))
  const reminderRotateSeconds = [0, 10, 15, 30, 60].includes(rotateSecRaw) ? rotateSecRaw : DEFAULT_CONFIG.reminderRotateSeconds
  const opacity = Number(src.opacity)
  const height = ['compact', 'standard', 'immersive'].includes(src.bannerHeight) ? src.bannerHeight : 'immersive'
  const canopyIntensity = src.canopyIntensity === 'subtle' || src.canopyIntensity === 'rich' ? src.canopyIntensity : 'balanced'
  const windowFacing = ['south', 'east', 'west', 'north'].includes(src.windowFacing) ? src.windowFacing : 'south'
  const pillPos = src.pillPosition === 'left' ? 'left' : 'center'
  const cityMode = src.cityMode === 'auto' || src.cityMode === 'custom' ? src.cityMode : 'preset'

  return {
    enabled: src.enabled !== false,
    cityMode,
    cityName: typeof src.cityName === 'string' && src.cityName.trim() !== '' ? src.cityName.trim() : DEFAULT_CONFIG.cityName,
    province: typeof src.province === 'string' ? src.province.trim() : '',
    latitude: Number.isFinite(lat) && lat >= -90 && lat <= 90 ? lat : DEFAULT_CONFIG.latitude,
    longitude: Number.isFinite(lon) && lon >= -180 && lon <= 180 ? lon : DEFAULT_CONFIG.longitude,
    timezone: typeof src.timezone === 'string' && src.timezone.trim() !== '' ? src.timezone.trim() : DEFAULT_CONFIG.timezone,
    solarTermLeadDays: Number.isFinite(lead) ? Math.max(0, Math.min(1, lead)) : DEFAULT_CONFIG.solarTermLeadDays,
    forecastLookaheadDays: Number.isFinite(lookahead) ? Math.max(0, Math.min(1, lookahead)) : DEFAULT_CONFIG.forecastLookaheadDays,
    weatherPreviewDay: previewDay === 1 ? 1 : 0,
    bannerHeight: height,
    canopyTheme: src.canopyTheme === 'linchuang' ? 'linchuang' : 'classic',
    canopyIntensity,
    windowFacing,
    sidebarCanopy: src.sidebarCanopy !== false,
    pillPosition: pillPos,
    opacity: Number.isFinite(opacity) ? Math.max(0.25, Math.min(1, opacity)) : DEFAULT_CONFIG.opacity,
    autoRotateHighlights: Boolean(src.autoRotateHighlights),
    reducedMotion: Boolean(src.reducedMotion),
    showSecondaryInfo: src.showSecondaryInfo !== false,
    showReminders: src.showReminders !== false,
    reminderRotateSeconds,
    desktopNotification: src.desktopNotification !== false,
  }
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY_BYTES) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8').trim()
  if (text === '') return {}
  const parsed = JSON.parse(text)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('请求体必须为 JSON 对象')
  }
  return parsed
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(body)
}

export function apply(ctx, rawConfig = {}) {
  const fallbackConfigPath = join(stateDir(), 'config.json')
  const cachePath = join(stateDir(), 'weather-cache.json')
  const remindersPath = join(stateDir(), 'reminders.json')
  const categoriesPath = join(stateDir(), 'categories.json')
  const caldavConfigPath = join(stateDir(), 'caldav-config.json')
  const caldavStatePath = join(stateDir(), 'caldav-sync-state.json')

  const diskFallback = safeReadJson(fallbackConfigPath)
  let config = normalizeConfig({ ...diskFallback, ...rawConfig })
  let preview = null
  let weatherCache = null
  let weatherError = ''
  let inFlightWeather = null

  // Hydrate dynamic first-class categories from disk (all built-in & custom tags are equal)
  const hadCategoriesFile = existsSync(categoriesPath)
  const rawCategories = safeReadJson(categoriesPath)
  let categories = normalizeCategories(rawCategories)

  // Hydrate reminders from disk (preserving original updatedAt for accurate CalDAV conflict resolution)
  let reminders = []
  let reminderVersion = 1
  const rawReminders = safeReadJson(remindersPath)
  if (Array.isArray(rawReminders)) {
    const todayKey = formatCstDateParts(Date.now()).dateKey
    let migratedLegacyTags = false
    for (const item of rawReminders) {
      try {
        const norm = normalizeReminder(item, todayKey, { preserveUpdatedAt: true, categories })
        // One-time seamless promotion: legacy reminders created via #customTag under `other` become first-class tags!
        if (!hadCategoriesFile && norm.category === 'other' && norm.tag) {
          const existing = findCategoryInList(norm.tag, categories)
          let catId = existing?.id
          if (!catId) {
            const swatch = pickNextCategoryColor(categories)
            const promoted = {
              id: `cat_${randomBytes(3).toString('hex')}`,
              label: norm.tag.slice(0, 8),
              color: swatch.color,
              darkColor: swatch.darkColor,
            }
            const otherIdx = categories.findIndex(c => c.id === 'other')
            categories = otherIdx >= 0
              ? [...categories.slice(0, otherIdx), promoted, ...categories.slice(otherIdx)]
              : [...categories, promoted]
            catId = promoted.id
          }
          reminders.push({ ...norm, category: catId, tag: '' })
          migratedLegacyTags = true
        } else {
          reminders.push(norm)
        }
      } catch { /* skip corrupt row */ }
    }
    if (migratedLegacyTags) {
      safeWriteJson(categoriesPath, categories)
      safeWriteJson(remindersPath, reminders)
    }
  }

  function saveCategories() {
    safeWriteJson(categoriesPath, categories)
    broadcastEvent('reminders')
  }

  function ensureCategory({ id, label, color, darkColor } = {}) {
    const cleanLabel = typeof label === 'string' ? label.trim().slice(0, 8) : ''
    if (!cleanLabel) return null
    const existing = findCategoryInList(id || cleanLabel, categories) || findCategoryInList(cleanLabel, categories)
    if (existing) return existing
    const swatch = pickNextCategoryColor(categories)
    const chosenColor = typeof color === 'string' && /^#[0-9a-fA-F]{6}$/.test(color.trim()) ? color.trim() : swatch.color
    const chosenDark = resolvePaletteDarkColor(chosenColor, darkColor)
    const cleanId = (typeof id === 'string' && /^[a-zA-Z0-9_-]{2,32}$/.test(id.trim()) && !categories.some(c => c.id === id.trim()))
      ? id.trim()
      : `cat_${randomBytes(3).toString('hex')}`
    const created = { id: cleanId, label: cleanLabel, color: chosenColor, darkColor: chosenDark }
    const otherIdx = categories.findIndex(c => c.id === 'other')
    categories = otherIdx >= 0
      ? [...categories.slice(0, otherIdx), created, ...categories.slice(otherIdx)]
      : [...categories, created]
    safeWriteJson(categoriesPath, categories)
    return created
  }

  // Hydrate CalDAV config & sync state (credentials stay local in ~/.dsh/solar-weather/caldav-config.json)
  function normalizeCalDavConfig(raw, prev = {}) {
    const src = raw && typeof raw === 'object' ? raw : {}
    const provider = CALDAV_PROVIDERS.some(p => p.id === src.provider) ? src.provider : (prev.provider || 'qq')
    const preset = CALDAV_PROVIDERS.find(p => p.id === provider)
    const serverUrlRaw = src.serverUrl !== undefined ? String(src.serverUrl).trim() : (prev.serverUrl || preset?.serverUrl || '')
    const username = src.username !== undefined ? String(src.username).trim() : (prev.username || '')
    let password = prev.password || ''
    if (src.clearPassword) password = ''
    else if (typeof src.password === 'string' && src.password.trim() !== '') password = src.password.trim()
    const calendarUrl = src.calendarUrl !== undefined ? String(src.calendarUrl).trim() : (prev.calendarUrl || '')
    const calendarName = src.calendarName !== undefined ? String(src.calendarName).trim() : (prev.calendarName || '')
    const syncScope = src.syncScope === 'all' ? 'all' : (src.syncScope === 'dsh-only' ? 'dsh-only' : (prev.syncScope === 'all' ? 'all' : 'dsh-only'))
    const autoMinRaw = src.autoSyncMinutes !== undefined ? Number(src.autoSyncMinutes) : Number(prev.autoSyncMinutes ?? 5)
    const autoSyncMinutes = [0, 5, 15, 30, 60].includes(autoMinRaw) ? autoMinRaw : 5
    return {
      enabled: src.enabled !== undefined ? Boolean(src.enabled) : Boolean(prev.enabled),
      provider,
      serverUrl: serverUrlRaw ? normalizeServerUrl(serverUrlRaw) : '',
      username,
      password,
      calendarUrl,
      calendarName,
      syncScope,
      autoSyncMinutes,
    }
  }

  let caldavConfig = normalizeCalDavConfig(safeReadJson(caldavConfigPath) || {})
  let caldavSyncState = safeReadJson(caldavStatePath) || { lastSyncAt: 0, syncedMap: {}, deletedIds: {} }
  if (!caldavSyncState.syncedMap || typeof caldavSyncState.syncedMap !== 'object') caldavSyncState.syncedMap = {}
  if (!caldavSyncState.deletedIds || typeof caldavSyncState.deletedIds !== 'object') caldavSyncState.deletedIds = {}
  let discoveredCalendars = caldavConfig.calendarUrl
    ? [{ url: caldavConfig.calendarUrl, name: caldavConfig.calendarName || '已选日历' }]
    : []
  let inFlightCalDavSync = null
  let caldavSyncError = ''
  let lastSyncStats = null
  let caldavDebounceTimer = null
  let caldavPollTimer = null

  function getPublicCalDavState() {
    return {
      enabled: caldavConfig.enabled,
      provider: caldavConfig.provider,
      serverUrl: caldavConfig.serverUrl,
      username: caldavConfig.username,
      hasPassword: Boolean(caldavConfig.password),
      calendarUrl: caldavConfig.calendarUrl,
      calendarName: caldavConfig.calendarName,
      syncScope: caldavConfig.syncScope,
      autoSyncMinutes: caldavConfig.autoSyncMinutes,
      providers: CALDAV_PROVIDERS,
      discoveredCalendars,
      syncing: Boolean(inFlightCalDavSync),
      lastSyncAt: Number(caldavSyncState.lastSyncAt || 0),
      lastSyncError: caldavSyncError,
      lastSyncStats,
    }
  }

  function saveCalDavConfig() {
    safeWriteJson(caldavConfigPath, caldavConfig)
  }

  function saveCalDavState() {
    safeWriteJson(caldavStatePath, caldavSyncState)
  }

  async function runCalDavSync({ reason = 'manual' } = {}) {
    if (!caldavConfig.serverUrl || !caldavConfig.username || !caldavConfig.password) {
      throw new Error('请先填写完整的 CalDAV 服务器地址、用户名和专用密码/授权码')
    }
    if (inFlightCalDavSync) return inFlightCalDavSync

    inFlightCalDavSync = (async () => {
      caldavSyncError = ''
      broadcastEvent('caldav')
      try {
        const result = await syncWithCalDav({
          caldavConfig,
          localReminders: reminders,
          syncState: caldavSyncState,
          categories,
          ensureCategory,
        })
        if (result.calendarUrl && result.calendarUrl !== caldavConfig.calendarUrl) {
          caldavConfig = {
            ...caldavConfig,
            calendarUrl: result.calendarUrl,
            calendarName: result.calendarName || caldavConfig.calendarName,
          }
          saveCalDavConfig()
        }
        reminders = result.reminders
        caldavSyncState = result.syncState
        lastSyncStats = result.stats
        safeWriteJson(remindersPath, reminders)
        saveCalDavState()
        broadcastEvent('reminders', { syncReason: reason })
        return { ok: true, stats: result.stats, caldav: getPublicCalDavState() }
      } catch (err) {
        caldavSyncError = err instanceof Error ? err.message : String(err)
        ctx.logger?.warn?.(`solar-weather: CalDAV 同步失败（${reason}）：${caldavSyncError}`)
        broadcastEvent('caldav')
        throw err
      } finally {
        inFlightCalDavSync = null
        broadcastEvent('caldav')
      }
    })()

    return inFlightCalDavSync
  }

  function scheduleDebouncedCalDavSync() {
    if (!caldavConfig.enabled || !caldavConfig.serverUrl || !caldavConfig.username || !caldavConfig.password) return
    if (caldavDebounceTimer) clearTimeout(caldavDebounceTimer)
    caldavDebounceTimer = setTimeout(() => {
      caldavDebounceTimer = null
      void runCalDavSync({ reason: 'mutation' }).catch(() => {})
    }, 1500)
    caldavDebounceTimer.unref?.()
  }

  function resetCalDavPollTimer() {
    if (caldavPollTimer) {
      clearInterval(caldavPollTimer)
      caldavPollTimer = null
    }
    if (
      caldavConfig.enabled &&
      caldavConfig.autoSyncMinutes > 0 &&
      caldavConfig.serverUrl &&
      caldavConfig.username &&
      caldavConfig.password
    ) {
      caldavPollTimer = setInterval(() => {
        void runCalDavSync({ reason: 'interval' }).catch(() => {})
      }, caldavConfig.autoSyncMinutes * 60 * 1000)
      caldavPollTimer.unref?.()
    }
  }

  // Live SSE subscribers (pushed immediately when AI or another window updates reminders/config)
  const sseClients = new Set()
  function broadcastEvent(type, extra = {}) {
    reminderVersion += 1
    const frame = `data: ${JSON.stringify({ type, version: reminderVersion, ...extra })}\n\n`
    for (const clientRes of [...sseClients]) {
      try {
        clientRes.write(frame)
      } catch {
        sseClients.delete(clientRes)
      }
    }
  }

  function saveReminders({ skipRemoteSync = false } = {}) {
    safeWriteJson(remindersPath, reminders)
    broadcastEvent('reminders')
    if (!skipRemoteSync) scheduleDebouncedCalDavSync()
  }

  // Hydrate cached weather if it matches current city, has sourceLabel, and isn't an obsolete CN Open-Meteo cache
  const diskCache = safeReadJson(cachePath)
  const isChineseCity = /[\u4e00-\u9fff]/.test(config.cityName)
  if (
    diskCache &&
    typeof diskCache.fetchedAt === 'number' &&
    typeof diskCache.sourceLabel === 'string' &&
    !(isChineseCity && diskCache.source === 'open-meteo') &&
    Date.now() - diskCache.fetchedAt < 6 * 3600 * 1000 &&
    Math.abs(Number(diskCache.latitude) - config.latitude) < 0.2 &&
    Math.abs(Number(diskCache.longitude) - config.longitude) < 0.2
  ) {
    weatherCache = { ...diskCache, cityName: config.cityName }
  }

  function cacheMatchesCurrentCity() {
    if (!weatherCache) return false
    return (
      Math.abs(Number(weatherCache.latitude) - config.latitude) < 0.15 &&
      Math.abs(Number(weatherCache.longitude) - config.longitude) < 0.15 &&
      weatherCache.cityName === config.cityName
    )
  }

  async function ensureWeather(force = false) {
    const fresh = cacheMatchesCurrentCity() && (Date.now() - (weatherCache?.fetchedAt || 0) < WEATHER_TTL_MS)
    if (!force && fresh) return weatherCache
    if (inFlightWeather) return inFlightWeather

    inFlightWeather = (async () => {
      try {
        const prevEnrich = cacheMatchesCurrentCity() ? weatherCache?.atmosEnrich || null : null
        const [fetched, enrich] = await Promise.all([
          fetchWeatherData({
            latitude: config.latitude,
            longitude: config.longitude,
            timezone: config.timezone,
            cityName: config.cityName,
            province: config.province,
          }),
          // Physical magnitudes for the 「临窗」 canopy (wind / gusts / rain rate / cloud); never throws
          fetchAtmosEnrichment({ latitude: config.latitude, longitude: config.longitude }),
        ])
        fetched.atmosEnrich = enrich || prevEnrich
        weatherCache = fetched
        weatherError = ''
        safeWriteJson(cachePath, fetched)
        return fetched
      } catch (err) {
        weatherError = err instanceof Error ? err.message : String(err)
        ctx.logger?.warn?.(`solar-weather: 天气拉取失败：${weatherError}`)
        return weatherCache
      } finally {
        inFlightWeather = null
      }
    })()

    return inFlightWeather
  }

  async function persistConfig(patch) {
    const next = normalizeConfig({ ...config, ...patch })
    const coordsChanged =
      Math.abs(next.latitude - config.latitude) > 0.05 ||
      Math.abs(next.longitude - config.longitude) > 0.05 ||
      next.cityName !== config.cityName

    config = next
    safeWriteJson(fallbackConfigPath, config)

    const entry = ctx.fiber?.entry
    const editor = ctx.get?.('configEditor')
    if (entry !== undefined && editor !== undefined) {
      try {
        await editor.edit(entry, current => ({ ...current, ...config }))
      } catch (err) {
        ctx.logger?.warn?.(`solar-weather: 写入 cordis.patch.yml 失败，已回退本地保存：${err instanceof Error ? err.message : String(err)}`)
      }
    }

    if (coordsChanged) {
      weatherCache = null
      void ensureWeather(true)
    }
    broadcastEvent('config')
    return config
  }

  /**
   * Unified first-class tag/category CRUD handler (`POST /solar-weather/categories`).
   */
  function mutateCategory(payload, nowMs = Date.now()) {
    const action = String(payload?.action || 'list').trim()
    const viewYear = payload?.year ? Number(payload.year) : null
    const viewMonth = payload?.month ? Number(payload.month) : null

    if (action === 'list') {
      return {
        ok: true,
        action: 'list',
        categories,
        reminders: computeReminderView(reminders, nowMs, viewYear, viewMonth, categories),
      }
    }

    if (action === 'add') {
      const label = typeof payload?.label === 'string' ? payload.label.trim().slice(0, 8) : ''
      if (!label) throw new Error('标签名称不能为空')
      if (findCategoryInList(label, categories)) throw new Error(`标签「${label}」已存在`)
      const created = ensureCategory({
        label,
        color: payload?.color,
        darkColor: payload?.darkColor,
      })
      broadcastEvent('reminders')
      return {
        ok: true,
        action: 'add',
        category: created,
        categories,
        summary: `已新建标签「${created.label}」。`,
        reminders: computeReminderView(reminders, nowMs, viewYear, viewMonth, categories),
      }
    }

    if (action === 'update') {
      const id = String(payload?.id || '').trim()
      const target = categories.find(c => c.id === id)
      if (!target) throw new Error('未找到要修改的标签')
      const nextLabel = payload?.label !== undefined ? String(payload.label).trim().slice(0, 8) : target.label
      if (!nextLabel) throw new Error('标签名称不能为空')
      const dup = categories.find(c => c.id !== id && c.label.toLowerCase() === nextLabel.toLowerCase())
      if (dup) throw new Error(`已存在同名标签「${nextLabel}」`)
      const nextColor = typeof payload?.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(payload.color.trim())
        ? payload.color.trim()
        : target.color
      const nextDark = payload?.color !== undefined || payload?.darkColor !== undefined
        ? resolvePaletteDarkColor(nextColor, payload?.darkColor)
        : target.darkColor
      const updated = { ...target, label: nextLabel, color: nextColor, darkColor: nextDark }
      categories = categories.map(c => (c.id === id ? updated : c))
      saveCategories()
      return {
        ok: true,
        action: 'update',
        category: updated,
        categories,
        summary: `已更新标签「${updated.label}」。`,
        reminders: computeReminderView(reminders, nowMs, viewYear, viewMonth, categories),
      }
    }

    if (action === 'delete') {
      const id = String(payload?.id || '').trim()
      if (id === 'other') throw new Error('「其他」为系统兜底标签，不可删除')
      const target = categories.find(c => c.id === id)
      if (!target) throw new Error('未找到要删除的标签')
      categories = categories.filter(c => c.id !== id)
      let reassignedCount = 0
      const now = Date.now()
      reminders = reminders.map(r => {
        if (r.category !== id) return r
        reassignedCount += 1
        return { ...r, category: 'other', updatedAt: now }
      })
      safeWriteJson(categoriesPath, categories)
      if (reassignedCount > 0) {
        safeWriteJson(remindersPath, reminders)
        scheduleDebouncedCalDavSync()
      }
      broadcastEvent('reminders')
      return {
        ok: true,
        action: 'delete',
        deletedId: id,
        reassignedCount,
        categories,
        summary: reassignedCount > 0
          ? `已删除标签「${target.label}」，原属 ${reassignedCount} 条提醒已归入「其他」。`
          : `已删除标签「${target.label}」。`,
        reminders: computeReminderView(reminders, nowMs, viewYear, viewMonth, categories),
      }
    }

    if (action === 'reset') {
      categories = normalizeCategories(REMINDER_CATEGORIES)
      const validIds = new Set(categories.map(c => c.id))
      let reassignedCount = 0
      const now = Date.now()
      reminders = reminders.map(r => {
        if (validIds.has(r.category)) return r
        reassignedCount += 1
        return { ...r, category: 'other', updatedAt: now }
      })
      safeWriteJson(categoriesPath, categories)
      if (reassignedCount > 0) {
        safeWriteJson(remindersPath, reminders)
        scheduleDebouncedCalDavSync()
      }
      broadcastEvent('reminders')
      return {
        ok: true,
        action: 'reset',
        reassignedCount,
        categories,
        summary: '已恢复默认标签。',
        reminders: computeReminderView(reminders, nowMs, viewYear, viewMonth, categories),
      }
    }

    throw new Error(`不支持的标签操作：${action}`)
  }

  /**
   * Unified reminder mutation handler shared by HTTP API and AI Agent tool.
   */
  function mutateReminder(payload, source = 'user', nowMs = Date.now()) {
    const action = String(payload?.action || 'list').trim()
    const todayKey = formatCstDateParts(nowMs).dateKey
    const viewYear = payload?.year ? Number(payload.year) : null
    const viewMonth = payload?.month ? Number(payload.month) : null

    if (action === 'list') {
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      return {
        ok: true,
        action: 'list',
        summary: `当前共有 ${view.items.length} 条提醒，本月（${view.monthOverview.year}年${view.monthOverview.month}月）待处理 ${view.monthOverview.pendingCount} 项。`,
        reminders: view,
      }
    }

    // Auto-create first-class tag when user/AI passes `#newTag` (`newCategoryLabel`) or an unknown category name
    const resolvePayloadCategory = (rawPayload) => {
      const next = { ...rawPayload }
      if (typeof next.newCategoryLabel === 'string' && next.newCategoryLabel.trim() !== '') {
        const createdCat = ensureCategory({ label: next.newCategoryLabel.trim() })
        if (createdCat) {
          next.category = createdCat.id
          next.tag = ''
        }
      } else if (
        typeof next.category === 'string' &&
        next.category.trim() !== '' &&
        !findCategoryInList(next.category, categories) &&
        (!next.tag || String(next.tag).trim() === '')
      ) {
        const createdCat = ensureCategory({ label: next.category.trim() })
        if (createdCat) {
          next.category = createdCat.id
          next.tag = ''
        }
      }
      return next
    }

    if (action === 'add') {
      const resolvedPayload = resolvePayloadCategory(payload)
      const created = normalizeReminder({
        ...resolvedPayload,
        id: undefined,
        source,
      }, todayKey, { categories })
      reminders = [created, ...reminders]
      saveReminders()
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      const cat = resolveCategoryMeta(created, categories)
      return {
        ok: true,
        action: 'add',
        reminder: created,
        summary: `已新增[${cat.displayTag}]提醒「${created.title}」（${formatRuleLabel(created)}${created.time ? ` ${created.time}` : ''}，ID: ${created.id}）。`,
        reminders: view,
      }
    }

    if (action === 'update') {
      const target = findReminder(reminders, { id: payload.id, matchTitle: payload.matchTitle })
      if (!target) throw new Error('未找到对应的提醒事项')
      const resolvedPayload = resolvePayloadCategory(payload)
      const merged = normalizeReminder({
        ...target,
        ...resolvedPayload,
        id: target.id,
        title: resolvedPayload.title !== undefined ? resolvedPayload.title : target.title,
        type: resolvedPayload.type !== undefined ? resolvedPayload.type : target.type,
        category: resolvedPayload.category !== undefined ? resolvedPayload.category : target.category,
        tag: resolvedPayload.tag !== undefined ? resolvedPayload.tag : target.tag,
        createdAt: target.createdAt,
        source: target.source,
      }, todayKey, { categories })
      reminders = reminders.map(r => (r.id === target.id ? merged : r))
      saveReminders()
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      const cat = resolveCategoryMeta(merged, categories)
      return {
        ok: true,
        action: 'update',
        reminder: merged,
        summary: `已更新[${cat.displayTag}]提醒「${merged.title}」（${formatRuleLabel(merged)}${merged.time ? ` ${merged.time}` : ''}）。`,
        reminders: view,
      }
    }

    if (action === 'delete') {
      const target = findReminder(reminders, { id: payload.id, matchTitle: payload.matchTitle || payload.title })
      if (!target) throw new Error('未找到要删除的提醒事项')
      reminders = reminders.filter(r => r.id !== target.id)
      caldavSyncState.deletedIds[target.id] = Date.now()
      saveCalDavState()
      saveReminders()
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      return {
        ok: true,
        action: 'delete',
        deletedId: target.id,
        summary: `已删除提醒「${target.title}」。`,
        reminders: view,
      }
    }

    if (action === 'toggle') {
      const target = findReminder(reminders, { id: payload.id, matchTitle: payload.matchTitle || payload.title })
      if (!target) throw new Error('未找到对应的提醒事项')
      const enabled = typeof payload.enabled === 'boolean' ? payload.enabled : !target.enabled
      const updated = { ...target, enabled, updatedAt: Date.now() }
      reminders = reminders.map(r => (r.id === target.id ? updated : r))
      saveReminders()
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      return {
        ok: true,
        action: 'toggle',
        reminder: updated,
        summary: `已${enabled ? '启用' : '暂停'}提醒「${updated.title}」。`,
        reminders: view,
      }
    }

    if (action === 'complete') {
      const target = findReminder(reminders, { id: payload.id, matchTitle: payload.matchTitle || payload.title })
      if (!target) throw new Error('未找到对应的提醒事项')
      const dateKey = typeof payload.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.targetDate)
        ? payload.targetDate
        : todayKey
      const set = new Set(target.completedDates || [])
      const shouldComplete = typeof payload.completed === 'boolean' ? payload.completed : !set.has(dateKey)
      if (shouldComplete) set.add(dateKey)
      else set.delete(dateKey)
      const updated = { ...target, completedDates: [...set].slice(-60), updatedAt: Date.now() }
      reminders = reminders.map(r => (r.id === target.id ? updated : r))
      saveReminders()
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      return {
        ok: true,
        action: 'complete',
        reminder: updated,
        summary: `已将「${updated.title}」(${dateKey}) 标记为${shouldComplete ? '已完成' : '待处理'}。`,
        reminders: view,
      }
    }

    if (action === 'reschedule_overdue') {
      const targetDate = typeof payload.targetDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(payload.targetDate)
        ? payload.targetDate
        : todayKey
      const idFilter = Array.isArray(payload.ids) && payload.ids.length > 0 ? new Set(payload.ids) : null
      const beforeView = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      const targetIds = new Set(
        (beforeView.overdueItems || [])
          .filter(o => !idFilter || idFilter.has(o.id))
          .map(o => o.id),
      )
      let moved = 0
      if (targetIds.size > 0) {
        reminders = reminders.map(r => {
          if (!targetIds.has(r.id)) return r
          moved += 1
          return normalizeReminder({
            ...r,
            date: targetDate,
            createdAt: r.createdAt,
            source: r.source,
          }, todayKey, { categories })
        })
        saveReminders()
      }
      const view = computeReminderView(reminders, nowMs, viewYear, viewMonth, categories)
      return {
        ok: true,
        action: 'reschedule_overdue',
        movedCount: moved,
        summary: moved > 0 ? `已将 ${moved} 项逾期提醒顺延至 ${targetDate}。` : '当前没有需要顺延的逾期提醒。',
        reminders: view,
      }
    }

    throw new Error(`不支持的提醒操作：${action}`)
  }

  async function buildStatePayload({ forceWeather = false, nowMs = Date.now(), year = null, month = null } = {}) {
    const weather = await ensureWeather(forceWeather)
    const solar = getSolarTermContext(nowMs)
    const decision = decideSceneState({ solar, weather, config, preview })
    const reminderView = computeReminderView(reminders, nowMs, year, month, categories)

    return {
      ok: true,
      nowMs,
      version: reminderVersion,
      config,
      preview,
      solar: {
        todayKey: solar.todayKey,
        tomorrowKey: solar.tomorrowKey,
        todayTerm: solar.todayTerm,
        tomorrowTerm: solar.tomorrowTerm,
        currentPeriod: solar.currentPeriod,
        nextTerm: solar.nextTerm,
        yearTerms: solar.yearTerms,
      },
      weather,
      weatherError,
      activeScene: decision.activeScene,
      atmos: buildAtmos({
        scene: decision.activeScene,
        live: weather?.current || null,
        enrich: weather?.atmosEnrich || null,
        nowMs,
        latitude: config.latitude,
        longitude: config.longitude,
      }),
      autoScene: decision.autoScene,
      solarBanner: decision.solarBanner,
      highlights: decision.highlights,
      timeline: decision.timeline,
      secondaryWeather: decision.secondaryWeather,
      reminders: reminderView,
      tagColorPalette: TAG_COLOR_PALETTE,
      caldav: getPublicCalDavState(),
      allSolarTerms: SOLAR_TERMS,
      allWeatherScenes: WEATHER_SCENES,
      presetCities: PRESET_CITIES,
      canSave: true,
    }
  }

  // Expose service for programmatic access
  const service = {
    getState: buildStatePayload,
    refresh: () => ensureWeather(true),
    updateConfig: persistConfig,
    setPreview: (p) => { preview = p || null },
    mutateReminder,
    syncCalDav: runCalDavSync,
  }
  ctx.effect(() => {
    if (ctx.reflect && typeof ctx.reflect.provide === 'function') {
      return ctx.reflect.provide('solarWeather', service)
    }
    if (typeof ctx.provide === 'function') {
      ctx.provide('solarWeather', service)
      return () => {}
    }
    return () => {}
  }, 'solar-weather: service')

  // Clean up SSE streams & CalDAV timers on plugin dispose
  ctx.effect(() => () => {
    if (caldavDebounceTimer) clearTimeout(caldavDebounceTimer)
    if (caldavPollTimer) clearInterval(caldavPollTimer)
    for (const res of [...sseClients]) {
      try { res.end() } catch { /* ignore */ }
    }
    sseClients.clear()
  }, 'solar-weather: sse and timer cleanup')

  // Warm weather fetch & background CalDAV sync without delaying boot
  if (config.enabled) {
    const timer = setTimeout(() => { void ensureWeather(false) }, 600)
    timer.unref?.()
    ctx.effect(() => () => clearTimeout(timer), 'solar-weather: initial fetch')
  }
  if (caldavConfig.enabled && caldavConfig.serverUrl && caldavConfig.username && caldavConfig.password) {
    const syncBootTimer = setTimeout(() => {
      void runCalDavSync({ reason: 'boot' }).catch(() => {})
    }, 2200)
    syncBootTimer.unref?.()
    ctx.effect(() => () => clearTimeout(syncBootTimer), 'solar-weather: initial caldav sync')
    resetCalDavPollTimer()
  }

  // ---------------------------------------------------------------------------
  // Native DSH AI Agent Tool (`manage_reminders`) — lets AI edit reminders via chat!
  // ---------------------------------------------------------------------------
  ctx.inject(['tools'], (toolCtx) => {
    toolCtx.effect(() => toolCtx.tools.register({
      name: 'manage_reminders',
      description: [
        '查看、新增、修改、打卡完成、启停或删除 DeepSeek Harness「窗台」（看天气 留便条）窗口顶部的用户事项提醒（变更会立即实时同步到顶部栏与当月提醒总览）。',
        '支持 5 种提醒规则：',
        '- once（特定日提醒）：传 date (YYYY-MM-DD)',
        '- monthly（每月固定日）：传 dayOfMonth (1-31)',
        '- weekly（每周固定日）：传 daysOfWeek (数组，0=周日, 1=周一..6=周六)',
        '- yearly（每年固定日）：传 month (1-12) 与 day (1-31)',
        '- daily（每日提醒）',
        '可选字段：category (分类标签：work工作/life生活/finance财务/health健康/study学习/anniversary纪念/read_later稍后看/other其他，也可直接传中文)、tag (可选自定义短标签，最多8字)、time (HH:MM)、leadDays (提前提醒天数 0-14)、note (备注)。修改/删除/打卡时可传 id 或 matchTitle。',
      ].join('\n'),
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['action'],
        properties: {
          action: {
            type: 'string',
            enum: ['list', 'add', 'update', 'delete', 'toggle', 'complete'],
            description: '要执行的操作：list(查看全部与当月总览) | add(新增) | update(修改) | delete(删除) | toggle(启用/暂停) | complete(标记完成/取消完成)',
          },
          id: { type: 'string', description: '提醒事项 ID（update/delete/toggle/complete 时可选，也可传 matchTitle）' },
          matchTitle: { type: 'string', description: '按标题关键词查找已有提醒（update/delete/toggle/complete 时可用）' },
          title: { type: 'string', description: '提醒标题（如：还信用卡、每周站会、体检）' },
          category: {
            type: 'string',
            description: '分类标签：work(工作) | life(生活) | finance(财务) | health(健康) | study(学习) | anniversary(纪念) | read_later(稍后看) | other(其他)，也可直接传中文分类名',
          },
          tag: {
            type: 'string',
            description: '可选自定义短标签文字（最多 8 字，如：房贷、差旅、宠物；不传则显示对应分类名）',
          },
          type: {
            type: 'string',
            enum: ['once', 'monthly', 'weekly', 'yearly', 'daily'],
            description: '提醒规则类型：once(特定日) | monthly(每月固定日) | weekly(每周固定日) | yearly(每年固定日) | daily(每日)',
          },
          date: { type: 'string', description: '特定日日期 YYYY-MM-DD（type=once 时使用）' },
          dayOfMonth: { type: 'integer', description: '每月几号 1-31（type=monthly 时使用）' },
          daysOfWeek: {
            type: 'array',
            items: { type: 'integer' },
            description: '每周星期几数组，0=周日, 1=周一..6=周六（type=weekly 时使用）',
          },
          month: { type: 'integer', description: '每年月份 1-12（type=yearly 时使用）' },
          day: { type: 'integer', description: '每年日期 1-31（type=yearly 时使用）' },
          time: { type: 'string', description: '可选提醒时间 HH:MM（24小时制，如 09:30 或 15:00）' },
          leadDays: { type: 'integer', description: '可选提前提醒天数 0-14（默认 0 当天）' },
          note: { type: 'string', description: '可选备注说明' },
          enabled: { type: 'boolean', description: '启用或暂停状态（toggle/update 可用）' },
          completed: { type: 'boolean', description: '是否已完成（complete 时可选，不传则切换状态）' },
          targetDate: { type: 'string', description: '打卡日期 YYYY-MM-DD（complete 时可选，默认今日）' },
          year: { type: 'integer', description: '查询指定年份总览（list 时可选）' },
          monthQuery: { type: 'integer', description: '查询指定月份 1-12 总览（list 时可选）' },
        },
      },
      output: {
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['ok', 'summary', 'dataJson'],
          properties: {
            ok: { type: 'boolean' },
            summary: { type: 'string' },
            dataJson: { type: 'string' },
          },
        },
        render(_args, value) {
          return [{ type: 'text', text: `${value.summary}\n${value.dataJson}` }]
        },
      },
      async execute(args) {
        const res = mutateReminder({
          ...args,
          month: args.action === 'list' && args.monthQuery !== undefined ? args.monthQuery : args.month,
        }, 'ai')
        const compact = {
          todayKey: res.reminders.todayKey,
          topBar: res.reminders.topBar,
          monthOverview: {
            year: res.reminders.monthOverview.year,
            month: res.reminders.monthOverview.month,
            totalCount: res.reminders.monthOverview.totalCount,
            pendingCount: res.reminders.monthOverview.pendingCount,
            occurrences: res.reminders.monthOverview.occurrences.map(o => ({
              id: o.id,
              dateKey: o.dateKey,
              time: o.time,
              title: o.title,
              category: o.category,
              categoryLabel: o.categoryLabel,
              ruleLabel: o.ruleLabel,
              completed: o.completed,
            })),
          },
          allReminders: res.reminders.items.map(r => ({
            id: r.id,
            title: r.title,
            category: r.category,
            categoryLabel: r.categoryLabel,
            type: r.type,
            ruleLabel: r.ruleLabel,
            time: r.time,
            leadDays: r.leadDays,
            enabled: r.enabled,
            nextDate: r.nextDate,
            note: r.note,
          })),
        }
        return {
          ok: true,
          summary: res.summary,
          dataJson: JSON.stringify(compact, null, 2),
        }
      },
    }), 'solar-weather: manage_reminders tool')
  })

  // Auto-inject lightweight behavioral guidance into DSH's global SystemPrompt
  // so ANY user who installs this open-source plugin gets natural conversational
  // reminder capture out-of-the-box — zero manual memory or custom prompt setup!
  const renderChuangtaiReminderPrompt = () => {
    const catSummary = categories.map(c => `${c.id}(${c.label})`).join('/')
    return [
      '## 窗台 · 个人事项与便条提醒工具（manage_reminders）',
      '当用户在对话中表达个人提醒、便条备忘、日程安排、纪念日、账单还款、固定周期事项或带明确时间的个人待办意图时（例如：「提醒我明天下午3点去体检」「每月15号别忘了还信用卡」「帮我记一下下周三开会」「把今天的提醒标成已完成」「看看本月还有什么提醒」），请直接调用 `manage_reminders` 工具写入或管理「窗台」，无需用户说出插件名或特殊口令：',
      '- 优先路由规则（避免与 DSH 定时任务冲突）：凡是「某时间提醒我做某事 / 别忘了做某事 / 记一下日程」（例如「明天早上7点提醒我写推特」「后天下午3点去游泳」「每月15号还信用卡」），**一律优先调用 `manage_reminders` 写入窗台**，不要调用 `schedule_create`；仅当用户明确要求 **AI 到点自动执行后台操作/抓取总结/运行命令**，或明确要求「建一个定时任务到点在对话里发消息」时，才调用 `schedule_create`；`todo` 仅用于当前编程任务拆解。',
      `- 调用前请结合当前日期准确换算具体日期（YYYY-MM-DD）、时间（HH:MM）、重复规则（once/daily/weekly/monthly/yearly），并自动匹配最合适的分类标签（当前可用：${catSummary}；若用户指定了新标签名，直接传中文到 category 即可自动建为正式标签）。`,
      '- 操作成功后，在回复中明确告知用户「已记录到窗台」并简述时间、重复规则与分类。',
      '- 克制原则：仅在用户明确想记录、提醒或管理个人事项时调用；若只是闲聊、举例、讨论历史日期或代码逻辑中提到时间，请勿误写入日历。',
    ].join('\n')
  }

  ctx.inject(['tools', 'systemPrompt'], (spCtx) => {
    if (typeof spCtx.systemPrompt?.section !== 'function') return
    spCtx.effect(() => spCtx.systemPrompt.section({
      name: 'tool:chuangtai-reminders',
      order: 2550,
      interpolate: false,
      text: ({ scope } = {}) => {
        if (spCtx.tools.get('manage_reminders', scope) === undefined) return ''
        return renderChuangtaiReminderPrompt()
      },
    }), 'solar-weather: reminder system prompt')
  })

  // ---------------------------------------------------------------------------
  // Native DSH Slash Command (`/remind`, paired with client Chinese trigger `/提醒`)
  // Works 100% locally with zero LLM tokens under ANY model or proxy!
  // ---------------------------------------------------------------------------
  function executeRemindSlashCommand(rawInput) {
    const text = String(rawInput || '').trim()
    const todayKey = formatCstDateParts(Date.now()).dateKey
    const usage = '用法：/提醒 <内容>（如：/提醒 明天早上7点发推特 #工作）｜ /提醒 列表 ｜ /提醒 完成 <关键词> ｜ /提醒 删除 <关键词>'

    if (!text || /^(list|ls|列表|查看)$/i.test(text)) {
      const view = computeReminderView(reminders, Date.now(), null, null, categories)
      const lines = [`📅 窗台 · ${view.monthOverview.year}年${view.monthOverview.month}月（待办 ${view.monthOverview.pendingCount}/${view.monthOverview.totalCount} 项）`]
      const overdue = view.overdueItems || []
      if (overdue.length > 0) {
        lines.push('', `逾期未完成（${overdue.length} 项）：`)
        for (const item of overdue) {
          lines.push(`- [${item.categoryLabel}] ${item.title}（原定 ${item.dateKey.slice(5)}，逾期 ${item.daysOverdue} 天）`)
        }
      }
      const pendingToday = view.todayItems.filter(i => !i.completed)
      if (pendingToday.length > 0) {
        lines.push('', '今日待办：')
        for (const item of pendingToday) {
          lines.push(`- [${item.categoryLabel}] ${item.time ? `${item.time} ` : ''}${item.title}`)
        }
      }
      const upcoming = view.monthOverview.occurrences.filter(o => !o.completed && o.dateKey > todayKey).slice(0, 8)
      if (upcoming.length > 0) {
        lines.push('', '本月后续待办：')
        for (const item of upcoming) {
          lines.push(`- ${item.dateKey.slice(5)}${item.time ? ` ${item.time}` : ''} [${item.categoryLabel}] ${item.title}（${item.ruleLabel}）`)
        }
      }
      if (pendingToday.length === 0 && upcoming.length === 0) {
        lines.push('', '当前暂无待办提醒。')
      }
      lines.push('', usage)
      return { kind: 'success', text: lines.join('\n') }
    }

    const doneMatch = /^(?:done|complete|完成|打卡)\s+(.+)$/i.exec(text)
    if (doneMatch) {
      try {
        const res = mutateReminder({ action: 'complete', matchTitle: doneMatch[1].trim(), completed: true }, 'user')
        return { kind: 'success', text: `✅ ${res.summary}` }
      } catch (err) {
        return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    }

    const delMatch = /^(?:del|delete|rm|删除|移除)\s+(.+)$/i.exec(text)
    if (delMatch) {
      try {
        const res = mutateReminder({ action: 'delete', matchTitle: delMatch[1].trim() }, 'user')
        return { kind: 'success', text: `🗑️ ${res.summary}` }
      } catch (err) {
        return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
      }
    }

    // Default: parse natural-language Chinese reminder and add directly to 窗台
    const cleaned = text.replace(/^(?:请|帮我)?(?:提醒我|记一下|记录|添加|新增)\s*/, '').trim() || text
    const plan = parseQuickReminderInput(cleaned, {
      anchorDateKey: todayKey,
      todayKey,
      fallbackType: 'once',
      fallbackCategory: 'work',
      categories,
    })
    try {
      const res = mutateReminder({
        action: 'add',
        title: plan.title,
        category: plan.category,
        tag: plan.tag || undefined,
        newCategoryLabel: plan.newCategoryLabel || undefined,
        type: plan.type,
        date: plan.type === 'once' ? plan.date : undefined,
        dayOfMonth: plan.type === 'monthly' ? plan.dayOfMonth : undefined,
        daysOfWeek: plan.type === 'weekly' ? plan.daysOfWeek : undefined,
        month: plan.type === 'yearly' ? plan.month : undefined,
        day: plan.type === 'yearly' ? plan.day : undefined,
        time: plan.time || undefined,
      }, 'user')
      const cat = resolveCategoryMeta(res.reminder, categories)
      const detail = `${formatRuleLabel(res.reminder)}${res.reminder.time ? ` ${res.reminder.time}` : ''}`
      return {
        kind: 'success',
        text: `✅ 已记录到窗台：[${cat.displayTag}] ${res.reminder.title} · ${detail}`,
      }
    } catch (err) {
      return { kind: 'error', text: err instanceof Error ? err.message : String(err) }
    }
  }

  ctx.inject(['commands'], (cmdCtx) => {
    if (typeof cmdCtx.commands?.register !== 'function') return
    cmdCtx.effect(() => cmdCtx.commands.register({
      definitionId: '@local/dsh-solar-weather:remind',
      name: 'remind',
      description: '窗台（看天气 留便条）· 快速添加/查看/完成/删除提醒（支持自然语言，也可用 /提醒）',
      input: {
        hint: '如：明天早上7点发推特 #工作 | 列表 | 完成 关键词 | 删除 关键词',
        attachments: false,
      },
      handler: (invocation) => executeRemindSlashCommand(invocation?.rawInput),
    }), 'solar-weather: remind slash command')
  })

  // ---------------------------------------------------------------------------
  // HTTP API + SSE Live Sync (`/solar-weather/*`)
  // ---------------------------------------------------------------------------
  async function handle(req, res) {
    const connection = ctx.get?.('connection')
    if (connection !== undefined && typeof connection.authorizeIndex === 'function') {
      if (!connection.authorizeIndex(req, res)) return
    }

    const url = new URL(req.url ?? '/', 'http://dsh.invalid')
    const path = url.pathname.replace(/\/+$/, '')
    const method = req.method ?? 'GET'

    if (path === `${API_PREFIX}/events` && method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-cache, no-transform',
        connection: 'keep-alive',
      })
      res.write(`data: ${JSON.stringify({ type: 'hello', version: reminderVersion })}\n\n`)
      sseClients.add(res)
      const hb = setInterval(() => {
        try { res.write(': ping\n\n') } catch { clearInterval(hb); sseClients.delete(res) }
      }, 25000)
      hb.unref?.()
      req.on('close', () => {
        clearInterval(hb)
        sseClients.delete(res)
      })
      return
    }

    if (path === `${API_PREFIX}/state` && (method === 'GET' || method === 'HEAD')) {
      const y = url.searchParams.get('year')
      const m = url.searchParams.get('month')
      const state = await buildStatePayload({
        forceWeather: false,
        year: y ? Number(y) : null,
        month: m ? Number(m) : null,
      })
      sendJson(res, 200, state)
      return
    }

    if (path === `${API_PREFIX}/reminders` && method === 'GET') {
      const y = url.searchParams.get('year')
      const m = url.searchParams.get('month')
      const view = computeReminderView(reminders, Date.now(), y ? Number(y) : null, m ? Number(m) : null, categories)
      sendJson(res, 200, { ok: true, reminders: view })
      return
    }

    if (path === `${API_PREFIX}/reminders` && method === 'POST') {
      const body = await readJson(req)
      const resPayload = mutateReminder(body, 'user')
      sendJson(res, 200, resPayload)
      return
    }

    if (path === `${API_PREFIX}/categories` && method === 'GET') {
      sendJson(res, 200, { ok: true, categories, tagColorPalette: TAG_COLOR_PALETTE })
      return
    }

    if (path === `${API_PREFIX}/categories` && method === 'POST') {
      const body = await readJson(req)
      const resPayload = mutateCategory(body)
      sendJson(res, 200, resPayload)
      return
    }

    if (path === `${API_PREFIX}/remind-command` && method === 'POST') {
      const body = await readJson(req)
      const result = executeRemindSlashCommand(body.rawInput ?? body.text ?? '')
      sendJson(res, 200, { ok: result.kind !== 'error', ...result })
      return
    }

    if (path === `${API_PREFIX}/caldav/discover` && method === 'POST') {
      const body = await readJson(req)
      const serverUrl = normalizeServerUrl(body.serverUrl || caldavConfig.serverUrl)
      const username = typeof body.username === 'string' && body.username.trim() !== '' ? body.username.trim() : caldavConfig.username
      const password = typeof body.password === 'string' && body.password.trim() !== '' ? body.password.trim() : caldavConfig.password
      const result = await discoverCalendars({ serverUrl, username, password })
      discoveredCalendars = result.calendars
      sendJson(res, 200, {
        ok: true,
        calendars: result.calendars,
        principalUrl: result.principalUrl,
        calendarHomeUrl: result.calendarHomeUrl,
      })
      return
    }

    if (path === `${API_PREFIX}/caldav/config` && method === 'POST') {
      const body = await readJson(req)
      const prevCalUrl = caldavConfig.calendarUrl
      caldavConfig = normalizeCalDavConfig(body, caldavConfig)
      if (caldavConfig.calendarUrl && caldavConfig.calendarUrl !== prevCalUrl) {
        // Switching to a different calendar resets the per-calendar etag/href cache cleanly
        caldavSyncState = { lastSyncAt: 0, syncedMap: {}, deletedIds: {} }
        saveCalDavState()
      }
      saveCalDavConfig()
      resetCalDavPollTimer()
      broadcastEvent('caldav')
      if (body.syncNow && caldavConfig.enabled) {
        try {
          await runCalDavSync({ reason: 'config-save' })
        } catch (err) {
          sendJson(res, 200, {
            ok: true,
            caldav: getPublicCalDavState(),
            syncError: err instanceof Error ? err.message : String(err),
          })
          return
        }
      }
      const state = await buildStatePayload({ forceWeather: false })
      sendJson(res, 200, state)
      return
    }

    if (path === `${API_PREFIX}/caldav/sync` && method === 'POST') {
      const syncRes = await runCalDavSync({ reason: 'manual' })
      const state = await buildStatePayload({ forceWeather: false })
      sendJson(res, 200, { ...state, syncStats: syncRes.stats })
      return
    }

    if (path === `${API_PREFIX}/refresh` && method === 'POST') {
      const state = await buildStatePayload({ forceWeather: true })
      sendJson(res, 200, state)
      return
    }

    if (path === `${API_PREFIX}/config` && method === 'POST') {
      const body = await readJson(req)
      await persistConfig(body)
      const state = await buildStatePayload({ forceWeather: false })
      sendJson(res, 200, state)
      return
    }

    if (path === `${API_PREFIX}/preview` && method === 'POST') {
      const body = await readJson(req)
      if (body.clear) {
        preview = null
      } else if (body.kind === 'solar-term' || body.kind === 'weather' || body.kind === 'day') {
        preview = {
          kind: body.kind,
          termId: typeof body.termId === 'string' ? body.termId : undefined,
          sceneId: typeof body.sceneId === 'string' ? body.sceneId : undefined,
          dayOffset: body.dayOffset === null || body.dayOffset === undefined ? null : Number(body.dayOffset),
          prefer: typeof body.prefer === 'string' ? body.prefer : undefined,
          label: typeof body.label === 'string' ? body.label : undefined,
          temp: typeof body.temp === 'number' && Number.isFinite(body.temp) ? body.temp : undefined,
          tempRange: typeof body.tempRange === 'string' ? body.tempRange : undefined,
          reason: typeof body.reason === 'string' ? body.reason : undefined,
        }
      } else {
        sendJson(res, 400, { ok: false, error: '无效的预览参数' })
        return
      }
      const state = await buildStatePayload({ forceWeather: false })
      sendJson(res, 200, state)
      return
    }

    if (path === `${API_PREFIX}/cities` && method === 'GET') {
      const q = url.searchParams.get('q') ?? ''
      const cities = await searchCities(q)
      sendJson(res, 200, { ok: true, cities })
      return
    }

    if (path === `${API_PREFIX}/locate` && method === 'POST') {
      const loc = await locateByIp()
      await persistConfig({
        cityMode: 'auto',
        cityName: loc.name,
        province: loc.province || '',
        latitude: loc.latitude,
        longitude: loc.longitude,
        timezone: loc.timezone || 'auto',
      })
      const state = await buildStatePayload({ forceWeather: true })
      sendJson(res, 200, { ...state, located: loc })
      return
    }

    sendJson(res, 404, { ok: false, error: '没有这个接口' })
  }

  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'prefix',
      path: API_PREFIX,
      handler: (req, res) => {
        void handle(req, res).catch((err) => {
          const message = err instanceof Error ? err.message : String(err)
          ctx.logger?.warn?.(`solar-weather: API 错误：${message}`)
          if (!res.headersSent) sendJson(res, 500, { ok: false, error: message })
          else res.end()
        })
      },
    }), 'solar-weather: browser api')
  })

  // Cold-start silent IP auto-locate on fresh install (when no local config.json exists yet)
  if (
    !diskFallback &&
    config.cityMode === 'preset' &&
    config.cityName === DEFAULT_CONFIG.cityName &&
    rawConfig?.autoLocateOnColdStart !== false &&
    process.env.DSH_SOLAR_WEATHER_NO_AUTOLOCATE !== '1'
  ) {
    let disposed = false
    ctx.effect?.(() => () => { disposed = true })
    const coldTimer = setTimeout(() => {
      if (disposed || existsSync(fallbackConfigPath)) return
      void locateByIp().then(async (loc) => {
        if (disposed || !loc?.name || existsSync(fallbackConfigPath)) return
        await persistConfig({
          cityMode: 'auto',
          cityName: loc.name,
          province: loc.province || '',
          latitude: loc.latitude,
          longitude: loc.longitude,
          timezone: loc.timezone || 'auto',
        })
        ctx.logger?.info?.(`solar-weather: 首次启动已自动定位至 ${loc.name}`)
      }).catch(() => { /* offline or rate-limited: silently keep fallback city */ })
    }, 1200)
    coldTimer.unref?.()
  }

  ctx.logger?.info?.(`solar-weather: 已启用，当前城市 ${config.cityName}，已加载提醒 ${reminders.length} 条`)
}
