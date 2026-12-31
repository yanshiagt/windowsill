import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

import { apply as applyHost, normalizeConfig } from '../index.js'
import {
  beaufortToMs,
  buildAtmos,
  estimatePrecipFromLabel,
  moonPhase,
  msToBeaufort,
  normalizeOpenMeteoAtmos,
  parseCmaWindPower,
  parseCnWindDirection,
  solarPosition,
} from '../lib/atmos.js'
import {
  CALDAV_PROVIDERS,
  discoverCalendars,
  icsToReminder,
  reminderToIcs,
  syncWithCalDav,
} from '../lib/caldav.js'
import { buildMonthOverview, computeReminderView, normalizeReminder, parseQuickReminderInput, REMINDER_CATEGORIES, reminderOccursOnDate } from '../lib/reminders.js'
import { getSolarTermContext, getYearSolarTerms, SOLAR_TERMS } from '../lib/solar-terms.js'
import { classifyCmaWeather, classifyWmoCode, computeCareHints, decideSceneState } from '../lib/weather.js'

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

test('astronomical 24 solar terms produce accurate 2026 CST dates', () => {
  const terms2026 = getYearSolarTerms(2026)
  assert.equal(terms2026.length, 24)
  assert.equal(SOLAR_TERMS.length, 24)

  const byId = new Map(terms2026.map(t => [t.id, t]))
  assert.equal(byId.get('xiaohan').dateKey, '2026-01-05')
  assert.equal(byId.get('lichun').dateKey, '2026-02-04')
  assert.equal(byId.get('chunfen').dateKey, '2026-03-20')
  assert.equal(byId.get('qingming').dateKey, '2026-04-05')
  assert.equal(byId.get('xiazhi').dateKey, '2026-06-21')
  assert.equal(byId.get('qiufen').dateKey, '2026-09-23')
  assert.equal(byId.get('daxue').dateKey, '2026-12-07')
  assert.equal(byId.get('dongzhi').dateKey, '2026-12-22')
})

test('2026-12-07: background follows today live weather even on 大雪节气, while solarBanner carries the left emblem info', () => {
  const now20261207 = Date.parse('2026-12-07T08:00:00+08:00')
  const solar = getSolarTermContext(now20261207)

  assert.equal(solar.todayKey, '2026-12-07')
  assert.equal(solar.todayTerm?.id, 'daxue')
  assert.equal(solar.todayTerm?.name, '大雪')

  const mockWeather = {
    cityName: '青岛',
    yesterday: { dateKey: '2026-12-06', tempMin: 5, tempMax: 8 },
    current: { ...classifyCmaWeather('02', '阴', true), temp: 6, humidity: 89 },
    daily: [
      { dateKey: '2026-12-07', ...classifyCmaWeather('07', '小雨', true), tempMin: 2, tempMax: 6, tempRange: '2°~6°' },
      { dateKey: '2026-12-08', ...classifyCmaWeather('01', '多云', true), tempMin: 0, tempMax: 4, tempRange: '0°~4°' },
    ],
  }

  const state = decideSceneState({
    solar,
    weather: mockWeather,
    config: normalizeConfig({ solarTermLeadDays: 1, cityName: '青岛' }),
  })

  // Timeline strictly contains ONLY Today (0) and Tomorrow (1)
  assert.equal(state.timeline.length, 2)
  assert.equal(state.timeline[0].dayLabel, '今日')
  assert.equal(state.timeline[1].dayLabel, '明日')

  // Background ALWAYS follows today's live weather (阴), NOT snow!
  assert.equal(state.activeScene.kind, 'weather')
  assert.equal(state.activeScene.dayOffset, 0)
  assert.equal(state.activeScene.scene, 'weather-overcast')

  // Left-side Solar Term banner still cleanly displays 今日 · 大雪节气
  assert.equal(state.solarBanner.kind, 'solar-term')
  assert.equal(state.solarBanner.termId, 'daxue')
  assert.match(state.solarBanner.headline, /大雪节气/)

  // Today care hints: daytime rain -> umbrella, 3°C drop from yesterday -> scarf!
  assert.equal(state.timeline[0].care.needUmbrella, true)
  assert.equal(state.timeline[0].care.needScarf, true)
  assert.equal(state.timeline[0].care.dropDeg, 3)

  // Tomorrow care hints: cloudy (no umbrella), 0°C cold but only 2°C drop -> NO coat icon!
  assert.equal(state.timeline[1].care.needUmbrella, false)
  assert.equal(state.timeline[1].care.needScarf, false)
})

test('computeCareHints triggers umbrella for rain/snow (noting night-only), coat ONLY for sudden drop >= 3°C (not cold-only)', () => {
  const mild = computeCareHints({
    dayWeather: { label: '晴', scene: 'weather-clear-day', tempMin: 16, tempMax: 24 },
    liveWeather: { label: '晴', scene: 'weather-clear-day', temp: 22 },
    prevDay: { tempMin: 16, tempMax: 25 },
    dayLabel: '今日',
  })
  assert.equal(mild.needUmbrella, false)
  assert.equal(mild.needScarf, false)

  // Cold winter day without >= 3°C cooling should NOT show coat icon
  const coldNoDrop = computeCareHints({
    dayWeather: { label: '晴', scene: 'weather-clear-day', tempMin: -2, tempMax: 3 },
    liveWeather: { label: '晴', scene: 'weather-clear-day', temp: 1 },
    prevDay: { tempMin: -1, tempMax: 4 },
    dayLabel: '今日',
  })
  assert.equal(coldNoDrop.needUmbrella, false)
  assert.equal(coldNoDrop.needScarf, false)
  assert.equal(coldNoDrop.suddenDrop, false)

  const dropWarm = computeCareHints({
    dayWeather: { label: '多云', scene: 'weather-cloudy', tempMin: 10, tempMax: 16 },
    prevDay: { tempMin: 15, tempMax: 22 },
    dayLabel: '明日',
  })
  assert.equal(dropWarm.needUmbrella, false)
  assert.equal(dropWarm.needScarf, true)
  assert.equal(dropWarm.suddenDrop, true)
  assert.equal(dropWarm.dropDeg, 6)

  const rainyWarm = computeCareHints({
    dayWeather: { label: '中雨', scene: 'weather-rain', tempMin: 18, tempMax: 23 },
    prevDay: { tempMin: 18, tempMax: 24 },
    dayLabel: '明日',
  })
  assert.equal(rainyWarm.needUmbrella, true)
  assert.equal(rainyWarm.nightOnlyPrecip, false)
  assert.equal(rainyWarm.umbrellaTip, '明日有中雨，记得带伞')
  assert.equal(rainyWarm.needScarf, false)

  // Cloudy live + overcast daytime + sleet tonight -> umbrella with explicit "夜间" tooltip
  const nightSleet = computeCareHints({
    dayWeather: { label: '阴', nightLabel: '雨夹雪', scene: 'weather-overcast', tempMin: 1, tempMax: 7 },
    liveWeather: { label: '多云', scene: 'weather-cloudy', temp: 5 },
    prevDay: { tempMin: 1, tempMax: 8 },
    dayLabel: '今日',
  })
  assert.equal(nightSleet.needUmbrella, true)
  assert.equal(nightSleet.nightOnlyPrecip, true)
  assert.equal(nightSleet.umbrellaTip, '今日夜间有雨夹雪，记得带伞')
  assert.equal(nightSleet.needScarf, false)
})

test('host plugin mounts /solar-weather routes and serves preview switching cleanly', async () => {
  const prevHome = process.env.DSH_HOME
  const tempHome = mkdtempSync(join(tmpdir(), 'dsh-sw-route-'))
  process.env.DSH_HOME = tempHome
  let registeredRoute = null
  const disposers = []
  try {
  const services = new Map()
  const mockCtx = {
    logger: { info() {}, warn() {} },
    fiber: {},
    reflect: {
      provide(k, v) { services.set(k, v); return () => services.delete(k) },
    },
    get: (k) => services.get(k),
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d); return () => {} },
    inject: (deps, fn) => {
      if (deps.includes('webServer')) {
        fn({
          ...mockCtx,
          webServer: {
            register(route) {
              registeredRoute = route
              return () => { registeredRoute = null }
            },
          },
        })
      }
    },
  }

  applyHost(mockCtx, { enabled: true, cityName: '北京', autoLocateOnColdStart: false })
  assert.ok(registeredRoute, 'webServer prefix route should be registered')
  assert.equal(registeredRoute.kind, 'prefix')
  assert.equal(registeredRoute.path, '/solar-weather')

  async function invoke(method, url, body) {
    const req = Readable.from(body ? [JSON.stringify(body)] : [])
    req.method = method
    req.url = url
    req.headers = {}
    let statusCode = 0
    let payloadText = ''
    const res = {
      headersSent: false,
      writeHead(code) { statusCode = code; this.headersSent = true },
      end(chunk) { payloadText += chunk || '' },
    }
    await new Promise((resolve) => {
      const origEnd = res.end.bind(res)
      res.end = (chunk) => { origEnd(chunk); resolve() }
      registeredRoute.handler(req, res)
    })
    return { statusCode, json: JSON.parse(payloadText) }
  }

  const rSolar = await invoke('POST', '/solar-weather/preview', {
    kind: 'solar-term',
    termId: 'daxue',
    dayOffset: 0,
  })
  assert.equal(rSolar.statusCode, 200)
  assert.equal(rSolar.json.activeScene.kind, 'solar-term')
  assert.equal(rSolar.json.activeScene.badge, '节气')
  assert.equal(rSolar.json.activeScene.headline, '今日 · 大雪节气')

  const rWeather = await invoke('POST', '/solar-weather/preview', {
    kind: 'weather',
    sceneId: 'weather-heavy-snow',
    dayOffset: 1,
    label: '大雪',
  })
  assert.equal(rWeather.statusCode, 200)
  assert.equal(rWeather.json.activeScene.kind, 'weather')
  assert.equal(rWeather.json.activeScene.badge, null)
  assert.equal(rWeather.json.activeScene.headline, '明日预报 · 大雪')
  assert.doesNotMatch(rWeather.json.activeScene.headline, /节气/)

  const rClear = await invoke('POST', '/solar-weather/preview', { clear: true })
  assert.equal(rClear.statusCode, 200)
  assert.equal(rClear.json.preview, null)

  // Verify weatherPreviewDay & desktopNotification persist cleanly via /config
  const rCfg0 = await invoke('POST', '/solar-weather/config', { weatherPreviewDay: 0, desktopNotification: false })
  assert.equal(rCfg0.statusCode, 200)
  assert.equal(rCfg0.json.config.weatherPreviewDay, 0)
  assert.equal(rCfg0.json.config.desktopNotification, false)
  const rStateAfter = await invoke('GET', '/solar-weather/state')
  assert.equal(rStateAfter.json.config.weatherPreviewDay, 0)
  assert.equal(rStateAfter.json.config.desktopNotification, false)

  // Verify overdue once-reminder detection and atomic reschedule_overdue action
  const rPast = await invoke('POST', '/solar-weather/reminders', {
    action: 'add',
    title: '逾期测试单次任务',
    type: 'once',
    date: '2026-12-10',
    category: 'work',
  })
  assert.equal(rPast.statusCode, 200)
  const pastId = rPast.json.reminder.id
  const rMoved = await invoke('POST', '/solar-weather/reminders', {
    action: 'reschedule_overdue',
    ids: [pastId],
  })
  assert.equal(rMoved.statusCode, 200)
  assert.equal(rMoved.json.action, 'reschedule_overdue')
  const rClean = await invoke('POST', '/solar-weather/reminders', { action: 'delete', id: pastId })
  assert.equal(rClean.statusCode, 200)

  // Verify Unified First-Class Dynamic Tag CRUD + #随打随建 + safe delete reassignment
  const rCatAdd = await invoke('POST', '/solar-weather/categories', {
    action: 'add',
    label: '出差',
    color: '#6f7d3a',
  })
  assert.equal(rCatAdd.statusCode, 200)
  const tripCat = rCatAdd.json.category
  assert.ok(tripCat && tripCat.id && tripCat.label === '出差')
  assert.equal(rCatAdd.json.categories[rCatAdd.json.categories.length - 1].id, 'other')
  assert.equal(rCatAdd.json.categories[rCatAdd.json.categories.length - 2].id, tripCat.id)

  const rCatUpd = await invoke('POST', '/solar-weather/categories', {
    action: 'update',
    id: tripCat.id,
    label: '差旅',
    color: '#b86348',
  })
  assert.equal(rCatUpd.statusCode, 200)
  assert.equal(rCatUpd.json.category.label, '差旅')
  assert.equal(rCatUpd.json.category.color, '#b86348')

  const rTripRem = await invoke('POST', '/solar-weather/reminders', {
    action: 'add',
    title: '订高铁票',
    type: 'once',
    date: '2026-12-18',
    category: tripCat.id,
  })
  assert.equal(rTripRem.statusCode, 200)
  assert.equal(rTripRem.json.reminder.category, tripCat.id)
  const tripRemId = rTripRem.json.reminder.id

  // Delete custom tag -> reminder is preserved and safely reassigned to `other`
  const rCatDel = await invoke('POST', '/solar-weather/categories', { action: 'delete', id: tripCat.id })
  assert.equal(rCatDel.statusCode, 200)
  assert.equal(rCatDel.json.reassignedCount, 1)
  const reassignedRem = rCatDel.json.reminders.items.find(x => x.id === tripRemId)
  assert.ok(reassignedRem)
  assert.equal(reassignedRem.category, 'other')

  // Deleting system fallback `other` must fail safely
  const rCatDelOther = await invoke('POST', '/solar-weather/categories', { action: 'delete', id: 'other' })
  assert.equal(rCatDelOther.statusCode, 500)
  assert.match(rCatDelOther.json.error, /不可删除/)

  // #随打随建 via newCategoryLabel auto-creates first-class tag on reminder add
  const rQuickNew = await invoke('POST', '/solar-weather/reminders', {
    action: 'add',
    title: '更新副业周报',
    type: 'once',
    date: '2026-12-19',
    newCategoryLabel: '副业',
  })
  assert.equal(rQuickNew.statusCode, 200)
  const sideCat = rQuickNew.json.reminders.categories.find(c => c.label === '副业')
  assert.ok(sideCat && sideCat.id !== 'other')
  assert.equal(rQuickNew.json.reminder.category, sideCat.id)
  const quickViewItem = rQuickNew.json.reminders.items.find(x => x.id === rQuickNew.json.reminder.id)
  assert.equal(quickViewItem?.categoryLabel, '副业')

  // Reset categories back to defaults -> custom tag reminder moves safely to `other`
  const rReset = await invoke('POST', '/solar-weather/categories', { action: 'reset' })
  assert.equal(rReset.statusCode, 200)
  assert.equal(rReset.json.categories.some(c => c.label === '副业'), false)
  assert.equal(rReset.json.reminders.items.find(x => x.id === rQuickNew.json.reminder.id)?.category, 'other')

  await invoke('POST', '/solar-weather/reminders', { action: 'delete', id: tripRemId })
  await invoke('POST', '/solar-weather/reminders', { action: 'delete', id: rQuickNew.json.reminder.id })

  for (const d of disposers) d()
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tempHome, { recursive: true, force: true })
  }
})

test('client.js registers cleanly, yields Windows caption buttons, includes 24 emblems, and omits redundant 节气 prefix / 后天', async () => {
  const src = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(src, /html\[data-windows-titlebar\]\s+\.dsh-sw-canopy/)
  assert.match(src, /right:\s*148px/)
  assert.match(src, /-webkit-app-region:\s*no-drag/)
  assert.match(src, /function SolarTermEmblem/)
  assert.match(src, /function CareIcon/)
  assert.match(src, /function ReminderMonthPopover/)
  assert.match(src, /function MonthCalendarGrid/)
  assert.match(src, /function CategoryPill/)
  assert.match(src, /function CategoryFilterBar/)
  assert.match(src, /function TagManagerPopover/)
  assert.match(src, /async function mutateCategoryApi/)
  assert.match(src, /dsh-sw-tag-mgr/)
  assert.match(src, /归入「其他」？/)
  assert.match(src, /\+ 新标签/)
  assert.doesNotMatch(src, /placeholder:\s*'自定义标签'/)
  assert.match(src, /dsh-sw-cal-tag/)
  assert.match(src, /dsh-sw-cal-preview/)
  assert.match(src, /dsh-sw-cal-weather-ico/)
  assert.match(src, /function buildWeatherDateMap/)
  assert.match(src, /窗台/)
  assert.match(src, /看天气 留便条/)
  assert.doesNotMatch(src, /晴雨日历/)
  assert.match(src, /chuangtai-remind/)
  const zhLocale = JSON.parse(readFileSync(join(ROOT, 'locale', 'zh.json'), 'utf8'))
  assert.equal(zhLocale.name, '窗台')
  assert.equal(zhLocale.description, '看天气 留便条')
  assert.equal(zhLocale.meta?.title, '窗台')
  assert.equal(zhLocale.meta?.description, '看天气 留便条')
  const hostSrc = readFileSync(join(ROOT, 'index.js'), 'utf8')
  assert.match(hostSrc, /窗台/)
  assert.doesNotMatch(hostSrc, /晴雨日历/)
  assert.match(src, /\/提醒/)
  assert.match(src, /function CalDavSyncCard/)
  assert.match(src, /function TopBarReminderTrigger/)
  assert.match(src, /REMINDER_TICKER_INTERVAL_MS = 30000/)
  assert.match(src, /max-width:\s*min\(300px,\s*100%\)/)
  assert.match(src, /dsh-sw-bar-grid/)
  assert.match(src, /#ecc463/)
  assert.match(src, /is-leave-down/)
  assert.match(src, /is-enter-top/)
  assert.match(src, /保留原文/)
  assert.match(src, /function parseQuickInputClient/)
  assert.match(src, /function QuickCalendarIcon/)
  assert.match(src, /function QuickClockIcon/)
  assert.match(src, /function QuickRepeatIcon/)
  assert.match(src, /function QuickSubmitArrowIcon/)
  assert.match(src, /function ScheduleFlyoutMenu/)
  assert.match(src, /function MiniDatePicker/)
  assert.match(src, /function MiniTimePicker/)
  assert.match(src, /function QuickReminderComposer/)
  assert.match(src, /function ReminderDetailEditor/)
  assert.match(src, /function OverdueBanner/)
  assert.match(src, /function AgendaOccurrenceList/)
  assert.match(src, /function DueReminderToastStack/)
  assert.match(src, /dsh-sw-cal-solar/)
  assert.match(src, /dsh-sw-5day/)
  assert.match(src, /dsh-sw-rem-quick-done/)
  assert.match(src, /景象预览画廊/)
  assert.match(src, /到点系统通知/)
  assert.match(src, /全部顺延至今天/)
  assert.match(src, /推迟 15 分/)
  assert.doesNotMatch(src, /对比：大雪节气/)
  assert.doesNotMatch(src, /dsh-sw-demo-row/)
  assert.doesNotMatch(src, /dsh-sw-rem-inline-edit/)
  assert.doesNotMatch(src, /type:\s*'date'/)
  assert.doesNotMatch(src, /type:\s*'time'/)
  assert.match(src, /dsh-sw-pref-grid/)
  assert.match(src, /dsh-sw-rem-split/)
  assert.match(src, /确认删除？/)
  assert.match(src, /已自动保存/)
  assert.match(src, /今日晚些时候/)
  assert.match(src, /工作日/)
  assert.match(src, /从不重复/)
  assert.match(src, /清除已选日期/)
  assert.match(src, /钉钉日历/)
  assert.match(src, /QQ 邮箱日历/)
  assert.match(src, /飞书日历/)
  assert.match(src, /Apple iCloud/)
  assert.match(src, /function RemindersTab/)
  assert.match(src, /--dsw-alias-settings-card-stroke/)
  const cssStartIdx = src.indexOf('const CSS = `')
  const cssEndIdx = src.indexOf('`\n', cssStartIdx + 15) > 0 ? src.indexOf('`\n', cssStartIdx + 15) : src.indexOf('`\r\n', cssStartIdx + 15)
  const cssOnly = src.slice(cssStartIdx, cssEndIdx)
  assert.doesNotMatch(cssOnly, /--dsw-alias-border-l1/, 'CSS must use DSH settings card/border-l2..l4 tokens instead of faint border-l1')
  // CalDavSyncCard must start collapsed by default
  const caldavFnStart = src.indexOf('function CalDavSyncCard(')
  const caldavFnSlice = src.slice(caldavFnStart, caldavFnStart + 2500)
  assert.match(caldavFnSlice, /const \[expanded,\s*setExpanded\] = useState\(false\)/)
  // ControlPanel must show 窗台 + 看天气 留便条 and list 事项提醒 tab before 天时与天气 and default to reminders
  const panelFnStart = src.indexOf('function ControlPanel(')
  const panelFnSlice = src.slice(panelFnStart, panelFnStart + 6500)
  assert.match(panelFnSlice, /initialTab = 'reminders'/)
  assert.match(panelFnSlice, /'窗台'/)
  assert.match(panelFnSlice, /'看天气 留便条'/)
  const remTabPos = panelFnSlice.indexOf("'事项提醒'")
  const weatherTabPos = panelFnSlice.indexOf("'天时与天气'")
  assert.ok(remTabPos > 0 && weatherTabPos > 0 && remTabPos < weatherTabPos, '事项提醒 tab must come before 天时与天气')
  assert.match(src, /EventSource/)
  assert.doesNotMatch(src, /backgroundFollow/)
  assert.doesNotMatch(src, /dsh-sw-term-tag/)
  assert.doesNotMatch(src, /dayOffset:\s*2/)

  let loaded = null
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(entry) { loaded = entry },
      },
      location: { href: 'http://127.0.0.1:3000/', origin: 'http://127.0.0.1:3000' },
    },
    document: undefined,
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
  }
  vm.runInNewContext(src, sandbox, { filename: 'client.js' })
  assert.ok(loaded)
  assert.equal(loaded.id, '@local/dsh-solar-weather')

  const hookLog = []
  let activeHookStates = []
  let hookCursor = 0
  let pendingEffects = []
  const fakeReact = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    Fragment: Symbol('Fragment'),
    useState: (v) => {
      hookLog.push('useState')
      const idx = hookCursor++
      if (!(idx in activeHookStates)) activeHookStates[idx] = typeof v === 'function' ? v() : v
      const setter = (next) => {
        activeHookStates[idx] = typeof next === 'function' ? next(activeHookStates[idx]) : next
      }
      return [activeHookStates[idx], setter]
    },
    useEffect: (fn) => {
      hookLog.push('useEffect')
      pendingEffects.push(fn)
    },
    useCallback: (fn) => {
      hookLog.push('useCallback')
      return fn
    },
    useMemo: (fn) => {
      hookLog.push('useMemo')
      return fn()
    },
    useRef: (v) => {
      hookLog.push('useRef')
      const idx = hookCursor++
      if (!(idx in activeHookStates)) activeHookStates[idx] = { current: v }
      return activeHookStates[idx]
    },
  }
  const mod = loaded.factory((id) => {
    if (id === 'react') return fakeReact
    throw new Error(`Unexpected require: ${id}`)
  })
  assert.deepEqual(Array.from(mod.inject), ['slots'])

  const registeredSlots = []
  const registeredSources = []
  const capturedUrls = []
  const mockStatePayload = {
    ok: true,
    config: { enabled: true, cityName: '青岛', bannerHeight: 'standard', pillPosition: 'center', opacity: 0.9, showSecondaryInfo: true, showReminders: true, reminderRotateSeconds: 30 },
    activeScene: { kind: 'weather', scene: 'weather-clear', icon: 'sun', headline: '青岛 · 晴', weatherLabel: '晴', temp: 12, tempRange: '6°~14°', dayOffset: 0 },
    solar: { todayKey: '2026-12-13', tomorrowKey: '2026-12-14', yearTerms: [] },
    timeline: [
      { offset: 0, dayLabel: '今日', dateKey: '2026-12-13', weatherScene: { weatherLabel: '晴', icon: 'sun', temp: 12, tempRange: '6°~14°' }, care: { needUmbrella: false, needScarf: false } },
      { offset: 1, dayLabel: '明日', dateKey: '2026-12-14', weatherScene: { weatherLabel: '多云', icon: 'cloudy', temp: null, tempRange: '5°~13°' }, care: { needUmbrella: false, needScarf: false } },
    ],
    weather: { daily: [{ dateKey: '2026-12-13', label: '晴', icon: 'sun', tempRange: '6°~14°' }] },
    reminders: { todayKey: '2026-12-13', items: [], todayItems: [], overdueItems: [], topBar: { todayPendingCount: 0, upcoming: [] }, monthOverview: { year: 2026, month: 12, totalDays: 31, firstDayOfWeek: 2, byDate: {}, occurrences: [], pendingCount: 0, totalCount: 0 } },
    caldav: { enabled: false, providers: [] },
  }
  sandbox.fetch = async (url, init) => {
    const u = String(url)
    capturedUrls.push(u)
    return {
      ok: true,
      status: 200,
      async text() {
        if (/\/solar-weather\/state$/.test(u)) return JSON.stringify(mockStatePayload)
        return JSON.stringify({
          ok: true,
          kind: 'success',
          text: '✅ 已记录到窗台：[工作] 起床看书 · 2026-12-08 06:00',
        })
      },
    }
  }
  mod.apply({
    slots: {
      inject(slotName, fn) { fn() },
      register(opts, comp) {
        registeredSlots.push({ name: opts.name, id: opts.id || opts.key, comp })
        return () => {}
      },
    },
    inject(deps, fn) {
      if (Array.isArray(deps) && deps.includes('inputTriggers')) {
        fn({
          inputTriggers: {
            registerSource(src) {
              registeredSources.push(src)
              return () => {}
            },
          },
          effect(setup) { setup() },
        })
      }
    },
  })
  const names = registeredSlots.map(r => r.name)
  assert.ok(names.includes('shell.overlay'))
  assert.ok(names.includes('sidebar.panellist'))
  assert.ok(names.includes('main'))
  assert.ok(names.includes('plugins.bundle.config'))

  // Verify Chinese /提醒 slash trigger registers cleanly and handles /提醒 明天早上6点起床看书
  const remindSrc = registeredSources.find(s => s.name === 'chuangtai-remind')
  assert.ok(remindSrc, 'chuangtai-remind slash source must register via inputTriggers')
  const enterOutcome = remindSrc.matchEnter({}, '/提醒 明天早上6点起床看书')
  assert.ok(enterOutcome?.claim, 'matchEnter must claim /提醒 明天早上6点起床看书')
  assert.equal(enterOutcome.claim.token, '/提醒 ')
  const submitRes = await enterOutcome.claim.submit('明天早上6点起床看书')
  assert.equal(submitRes.kind, 'success')
  assert.match(submitRes.text, /已记录到窗台/)
  assert.ok(capturedUrls.some(u => /\/solar-weather\/remind-command$/.test(u)))
  assert.ok(capturedUrls.some(u => /\/solar-weather\/state$/.test(u)))

  // Regression test: TopBannerOverlay MUST execute identical hooks across Render 1 (data=null) & Render 2 (data loaded)
  const topBannerComp = registeredSlots.find(r => r.name === 'shell.overlay')?.comp
  assert.ok(topBannerComp, 'TopBannerOverlay must be registered on shell.overlay')
  const bannerStates = []
  const renderWithHooks = (comp, states) => {
    hookLog.length = 0
    pendingEffects = []
    activeHookStates = states
    hookCursor = 0
    const tree = comp({})
    return { hooks: [...hookLog], tree, effects: [...pendingEffects] }
  }
  // Wait a tick for the /state fetch kicked off by /提醒 submit, or explicitly test null -> loaded via fresh module load:
  let loaded2 = null
  const sb2 = { ...sandbox, window: { ...sandbox.window, __ModuleLoader__: { load(e) { loaded2 = e } } } }
  vm.runInNewContext(src, sb2, { filename: 'client.js' })
  const mod2 = loaded2.factory((id) => (id === 'react' ? fakeReact : null))
  const slots2 = []
  mod2.apply({
    slots: {
      inject(_n, fn) { fn() },
      register(opts, comp) { slots2.push({ name: opts.name, comp }); return () => {} },
    },
  })
  const BannerFresh = slots2.find(s => s.name === 'shell.overlay').comp
  const r1 = renderWithHooks(BannerFresh, bannerStates)
  assert.equal(r1.tree, null, 'Render 1 before data arrives returns null')
  const cleanups = r1.effects.map(ef => ef()).filter(fn => typeof fn === 'function')
  await new Promise(r => setTimeout(r, 20))
  const r2 = renderWithHooks(BannerFresh, bannerStates)
  assert.deepEqual(r1.hooks, r2.hooks, 'TopBannerOverlay hook order/count MUST stay identical between null and loaded renders')
  assert.ok(r2.tree !== null, 'Render 2 after data loads must render the top banner overlay')

  // Regression test: ControlPanel also keeps identical hooks across null -> loaded renders
  const PanelFresh = slots2.find(s => s.name === 'main').comp
  const panelStates = []
  const p1 = renderWithHooks(PanelFresh, panelStates)
  const p2 = renderWithHooks(PanelFresh, panelStates)
  assert.deepEqual(p1.hooks, p2.hooks, 'ControlPanel hook order/count MUST stay identical')
  assert.ok(p2.tree !== null)
  for (const fn of cleanups) fn()
})

test('desktop profile resolves package and activates in real DSH Cordis runtime', async () => {
  const desktopPkg = join(homedir(), '.dsh', 'profiles', 'desktop', 'package.json')
  if (!existsSync(desktopPkg)) return
  const req = createRequire(desktopPkg)
  let resolvedPkg
  try { resolvedPkg = req.resolve('@local/dsh-solar-weather/package.json') } catch { return }
  const pkg = JSON.parse(readFileSync(resolvedPkg, 'utf8'))
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.equal(pkg.dsh?.client?.immediately, true)
  assert.ok(existsSync(join(dirname(resolvedPkg), pkg.exports['./client'])))

  const dshBase = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules')
  const cordisPath = join(dshBase, '@deepseek-ai', 'cordis', 'lib', 'index.js')
  if (!existsSync(cordisPath)) return
  const { Context } = await import('file:///' + cordisPath.replace(/\\/g, '/').replace(/ /g, '%20'))
  const ctx = new Context()
  let mountedPath = null
  ctx.provide('webServer', {
    register(r) { mountedPath = r.path; return () => {} },
  })
  const fiber = ctx.plugin({ name: 'solar-weather', inject: [], apply: applyHost }, { enabled: true })
  await new Promise(r => setTimeout(r, 80))
  assert.equal(fiber.state, 2, 'Host fiber must reach ACTIVE state (2) in real DSH Cordis')
  assert.equal(mountedPath, '/solar-weather')
  assert.equal(typeof ctx.get('solarWeather')?.getState, 'function')
})

test('reminders engine supports once, monthly (with month-end clamping), weekly, yearly, daily, category tags, and month overview', () => {
  const today = '2026-12-07'
  const rOnce = normalizeReminder({ title: '体检', category: 'health', type: 'once', date: '2026-12-07', time: '09:00' }, today)
  const rMonthly = normalizeReminder({ title: '还信用卡', category: '财务', tag: '房贷卡', type: 'monthly', dayOfMonth: 31 }, today)
  const rWeekly = normalizeReminder({ title: '周会', category: 'work', type: 'weekly', daysOfWeek: [1, 5], time: '10:30' }, today)
  const rYearly = normalizeReminder({ title: '纪念日', category: 'anniversary', type: 'yearly', month: 12, day: 10, leadDays: 3 }, today)
  const rDaily = normalizeReminder({ title: '喝水', type: 'daily' }, today)

  assert.equal(rOnce.category, 'health')
  assert.equal(rMonthly.category, 'finance')
  assert.equal(rMonthly.tag, '房贷卡')
  assert.equal(reminderOccursOnDate(rOnce, '2026-12-07'), true)
  assert.equal(reminderOccursOnDate(rMonthly, '2026-12-31'), true)
  assert.equal(reminderOccursOnDate(rMonthly, '2026-02-28'), true) // Clamps 31 -> 28 in Feb!
  assert.equal(reminderOccursOnDate(rWeekly, '2026-12-07'), true) // 2026-12-07 is Monday (1)
  assert.equal(reminderOccursOnDate(rYearly, '2026-12-10'), true)
  assert.equal(reminderOccursOnDate(rDaily, '2026-12-15'), true)

  const dec = buildMonthOverview([rOnce, rMonthly, rWeekly, rYearly], 2026, 12, today)
  assert.equal(dec.year, 2026)
  assert.equal(dec.month, 12)
  assert.ok(dec.byDate['2026-12-07'].some(o => o.title === '体检' && o.categoryLabel === '健康'))
  assert.ok(dec.byDate['2026-12-31'].some(o => o.title === '还信用卡' && o.categoryLabel === '房贷卡' && o.category === 'finance'))

  const rOverdueRecent = normalizeReminder({ title: '交水电费', category: 'finance', type: 'once', date: '2026-12-05' }, today)
  const rOverdueDone = normalizeReminder({ title: '已处理旧事', type: 'once', date: '2026-12-06', completedDates: ['2026-12-06'] }, today)
  const rOverdueTooOld = normalizeReminder({ title: '很久以前的旧事', type: 'once', date: '2026-11-20' }, today)

  const rReadLater = normalizeReminder({ title: '看这篇论文', category: '稍后看', type: 'once', date: '2026-12-08' }, today)
  assert.equal(rReadLater.category, 'read_later')
  assert.equal(rReadLater.tag, '')

  const view = computeReminderView(
    [rOnce, rMonthly, rWeekly, rYearly, rReadLater, rOverdueRecent, rOverdueDone, rOverdueTooOld],
    Date.parse('2026-12-07T08:00:00+08:00'),
  )
  assert.ok(Array.isArray(view.categories) && view.categories.length === 8)
  const rlIdx = view.categories.findIndex(c => c.id === 'read_later' && c.label === '稍后看')
  const otherIdx = view.categories.findIndex(c => c.id === 'other' && c.label === '其他')
  assert.equal(rlIdx, otherIdx - 1, '稍后看 must sit immediately before 其他')
  assert.equal(view.topBar.kind, 'today')
  assert.equal(view.topBar.title, '体检')
  assert.equal(view.topBar.prefix, '今 09:00')
  assert.equal(view.topBar.item.categoryLabel, '健康')
  assert.ok(view.upcomingItems.some(u => u.title === '纪念日' && u.daysUntil === 3))
  assert.equal(view.overdueItems.length, 1)
  assert.equal(view.overdueItems[0].title, '交水电费')
  assert.equal(view.overdueItems[0].daysOverdue, 2)
})

test('manage_reminders AI tool registers cleanly into real DSH @deepseek-ai/dsh-tools and supports full CRUD', async () => {
  const dshBase = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Programs', 'DeepSeek Harness', 'resources', 'app', 'dsh', 'node_modules')
  const cordisPath = join(dshBase, '@deepseek-ai', 'cordis', 'lib', 'index.js')
  const toolsPath = join(dshBase, '@deepseek-ai', 'dsh-tools', 'lib', 'index.js')
  if (!existsSync(cordisPath) || !existsSync(toolsPath)) return

  const prevHome = process.env.DSH_HOME
  const tempHome = mkdtempSync(join(tmpdir(), 'dsh-sw-test-'))
  process.env.DSH_HOME = tempHome
  try {
    const { Context } = await import('file:///' + cordisPath.replace(/\\/g, '/').replace(/ /g, '%20'))
    const toolsMod = await import('file:///' + toolsPath.replace(/\\/g, '/').replace(/ /g, '%20'))
    const ctx = new Context()
    const registeredSections = []
    const registeredCommands = []
    ctx.provide('systemPrompt', {
      tools() { return () => {} },
      section(sec) {
        registeredSections.push(sec)
        return () => {}
      },
    })
    ctx.provide('commands', {
      register(cmd) {
        registeredCommands.push(cmd)
        return () => {}
      },
    })
    ctx.plugin(toolsMod.ToolsService, {})
    ctx.provide('webServer', { register() { return () => {} } })

    const fiber = ctx.plugin({ name: 'solar-weather', inject: [], apply: applyHost }, { enabled: true, autoLocateOnColdStart: false })
    await new Promise(r => setTimeout(r, 80))
    assert.equal(fiber.state, 2)

    const toolsSvc = ctx.get('tools')
    assert.ok(toolsSvc, 'real dsh-tools service must be mounted')
    const def = toolsSvc.get('manage_reminders')
    assert.ok(def, 'manage_reminders tool must be registered into real dsh-tools')

    // Verify native /remind slash command works locally with zero LLM tokens
    const remindCmd = registeredCommands.find(c => c.name === 'remind')
    assert.ok(remindCmd, '/remind slash command must be registered')
    const cmdAdd = await remindCmd.handler({ rawInput: '明天早上7点发推特 #工作' })
    assert.equal(cmdAdd.kind, 'success')
    assert.match(cmdAdd.text, /已记录到窗台/)
    assert.match(cmdAdd.text, /发推特/)
    assert.match(cmdAdd.text, /07:00/)
    const cmdList = await remindCmd.handler({ rawInput: '列表' })
    assert.equal(cmdList.kind, 'success')
    assert.match(cmdList.text, /窗台/)
    assert.match(cmdList.text, /发推特/)
    const cmdDone = await remindCmd.handler({ rawInput: '完成 发推特' })
    assert.equal(cmdDone.kind, 'success')
    const cmdDel = await remindCmd.handler({ rawInput: '删除 发推特' })
    assert.equal(cmdDel.kind, 'success')

    // Verify zero-config global SystemPrompt section is automatically registered for all open-source users
    const promptSec = registeredSections.find(s => s.name === 'tool:chuangtai-reminders')
    assert.ok(promptSec, 'systemPrompt section for 窗台 must be registered')
    const renderedPrompt = typeof promptSec.text === 'function' ? promptSec.text({}) : promptSec.text
    assert.match(renderedPrompt, /窗台/)
    assert.match(renderedPrompt, /manage_reminders/)
    assert.match(renderedPrompt, /已记录到窗台/)

    // AI adds a monthly reminder with category tag
    const added = await def.execute({ action: 'add', title: '还房贷', category: '财务', type: 'monthly', dayOfMonth: 15, time: '09:00' })
    assert.equal(added.ok, true)
    assert.match(added.summary, /\[财务\]/)
    assert.match(added.summary, /还房贷/)

    // AI updates it by fuzzy matchTitle (without needing ID!) including custom tag
    const updated = await def.execute({ action: 'update', matchTitle: '房贷', tag: '月供', dayOfMonth: 20, time: '10:00' })
    assert.equal(updated.ok, true)
    assert.match(updated.summary, /\[月供\]/)
    assert.match(updated.summary, /每月 20 日/)

    // AI lists reminders
    const listed = await def.execute({ action: 'list' })
    assert.equal(listed.ok, true)
    assert.match(listed.dataJson, /还房贷/)

    // AI completes & deletes
    const completed = await def.execute({ action: 'complete', matchTitle: '房贷', targetDate: '2026-12-20' })
    assert.equal(completed.ok, true)
    const deleted = await def.execute({ action: 'delete', matchTitle: '房贷' })
    assert.equal(deleted.ok, true)
    assert.match(deleted.summary, /已删除/)
  } finally {
    if (prevHome === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = prevHome
    rmSync(tempHome, { recursive: true, force: true })
  }
})

test('CalDAV ICS codec round-trips reminders losslessly with categories, tags, recurrence, and check-ins', () => {
  assert.ok(CALDAV_PROVIDERS.some(p => p.id === 'qq'))
  assert.ok(CALDAV_PROVIDERS.some(p => p.id === 'dingtalk'))
  assert.ok(CALDAV_PROVIDERS.some(p => p.id === 'feishu'))
  assert.ok(CALDAV_PROVIDERS.some(p => p.id === 'icloud'))

  const orig = normalizeReminder({
    id: 'rem_test01',
    title: '还信用卡',
    category: 'finance',
    tag: '招行卡',
    type: 'monthly',
    dayOfMonth: 15,
    time: '09:30',
    leadDays: 2,
    note: '记得检查账单金额',
    completedDates: ['2026-11-15', '2026-12-15'],
    source: 'ai',
  }, '2026-12-07')

  const ics = reminderToIcs(orig)
  assert.match(ics, /BEGIN:VCALENDAR/)
  assert.match(ics, /RRULE:FREQ=MONTHLY;BYMONTHDAY=15/)
  assert.match(ics, /BEGIN:VALARM/)
  assert.match(ics, /X-DSH-REMINDER:1/)

  const parsed = icsToReminder(ics, { href: 'http://127.0.0.1/cal/rem_test01.ics', etag: 'e1', todayKey: '2026-12-07' })
  assert.equal(parsed.id, orig.id)
  assert.equal(parsed.title, orig.title)
  assert.equal(parsed.category, 'finance')
  assert.equal(parsed.tag, '招行卡')
  assert.equal(parsed.type, 'monthly')
  assert.equal(parsed.dayOfMonth, 15)
  assert.equal(parsed.time, '09:30')
  assert.equal(parsed.leadDays, 2)
  assert.equal(parsed.note, orig.note)
  assert.deepEqual(parsed.completedDates, ['2026-11-15', '2026-12-15'])
  assert.equal(parsed.source, 'ai')
  assert.equal(parsed.isDshManaged, true)
})

test('CalDAV auto-discovery and two-device bidirectional sync (push, pull, merge check-ins, delete tombstones) work against real HTTP CalDAV server', async () => {
  // Spin up a realistic in-memory RFC 4791 CalDAV HTTP server
  const events = new Map() // path -> { ics, etag }
  let etagCounter = 1
  const expectedAuth = `Basic ${Buffer.from('alice@qq.com:secret-auth-code', 'utf8').toString('base64')}`

  // Seed one unrelated non-DSH meeting event to verify dsh-only vs all scope
  events.set('/calendars/alice/default/external-meeting.ics', {
    etag: '"ext-1"',
    ics: [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:ext-meeting-999@dingtalk.com',
      'DTSTART;TZID=Asia/Shanghai:20261208T140000',
      'DTEND;TZID=Asia/Shanghai:20261208T150000',
      'SUMMARY:公司季度复盘会',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'),
  })

  const server = http.createServer(async (req, res) => {
    if (req.headers.authorization !== expectedAuth) {
      res.writeHead(401, { 'www-authenticate': 'Basic realm="CalDAV"' })
      res.end('Unauthorized')
      return
    }

    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks).toString('utf8')
    const urlPath = new URL(req.url, 'http://127.0.0.1').pathname

    if (urlPath === '/.well-known/caldav') {
      res.writeHead(301, { location: '/dav/' })
      res.end()
      return
    }

    if (req.method === 'PROPFIND' && urlPath === '/dav/') {
      res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:">
        <d:response><d:href>/dav/</d:href><d:propstat><d:prop>
          <d:current-user-principal><d:href>/principals/alice/</d:href></d:current-user-principal>
        </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
      </d:multistatus>`)
      return
    }

    if (req.method === 'PROPFIND' && urlPath === '/principals/alice/') {
      res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response><d:href>/principals/alice/</d:href><d:propstat><d:prop>
          <c:calendar-home-set><d:href>/calendars/alice/</d:href></c:calendar-home-set>
        </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
      </d:multistatus>`)
      return
    }

    if (req.method === 'PROPFIND' && urlPath === '/calendars/alice/') {
      res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
        <d:response><d:href>/calendars/alice/default/</d:href><d:propstat><d:prop>
          <d:resourcetype><d:collection/><c:calendar/></d:resourcetype>
          <d:displayname>我的主日历</d:displayname>
          <c:supported-calendar-component-set><c:comp name="VEVENT"/></c:supported-calendar-component-set>
        </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>
      </d:multistatus>`)
      return
    }

    if (req.method === 'REPORT' && urlPath === '/calendars/alice/default/') {
      const itemsXml = [...events.entries()].map(([p, ev]) => `
        <d:response>
          <d:href>${p}</d:href>
          <d:propstat>
            <d:prop>
              <d:getetag>${ev.etag}</d:getetag>
              <c:calendar-data><![CDATA[${ev.ics}]]></c:calendar-data>
            </d:prop>
            <d:status>HTTP/1.1 200 OK</d:status>
          </d:propstat>
        </d:response>`).join('')
      res.writeHead(207, { 'content-type': 'application/xml; charset=utf-8' })
      res.end(`<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${itemsXml}</d:multistatus>`)
      return
    }

    if (req.method === 'PUT' && urlPath.startsWith('/calendars/alice/default/')) {
      const etag = `"v-${etagCounter++}"`
      events.set(urlPath, { ics: body, etag })
      res.writeHead(201, { etag })
      res.end()
      return
    }

    if (req.method === 'DELETE' && urlPath.startsWith('/calendars/alice/default/')) {
      events.delete(urlPath)
      res.writeHead(204)
      res.end()
      return
    }

    res.writeHead(404)
    res.end('Not found')
  })

  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  const baseUrl = `http://127.0.0.1:${port}/`

  try {
    // 1) Wrong password must return clear auth error
    await assert.rejects(
      () => discoverCalendars({ serverUrl: baseUrl, username: 'alice@qq.com', password: 'wrong' }),
      /认证失败/,
    )

    // 2) Auto-discovery finds 我的主日历 through .well-known -> principal -> home-set
    const disc = await discoverCalendars({ serverUrl: baseUrl, username: 'alice@qq.com', password: 'secret-auth-code' })
    assert.equal(disc.calendars.length, 1)
    assert.equal(disc.calendars[0].name, '我的主日历')

    const cfg = {
      serverUrl: baseUrl,
      calendarUrl: disc.calendars[0].url,
      username: 'alice@qq.com',
      password: 'secret-auth-code',
      syncScope: 'dsh-only',
    }

    // 3) PC A creates a reminder and pushes to CalDAV
    const remA = normalizeReminder({
      id: 'rem_sync01',
      title: '每周站会',
      category: 'work',
      type: 'weekly',
      daysOfWeek: [1, 3],
      time: '10:00',
      completedDates: ['2026-12-07'],
    }, '2026-12-07')
    const syncA1 = await syncWithCalDav({ caldavConfig: cfg, localReminders: [remA], syncState: {} })
    assert.equal(syncA1.stats.pushed, 1)
    assert.equal(syncA1.reminders.length, 1) // external meeting ignored in dsh-only mode!

    // 4) PC B (brand new device) syncs and receives PC A's reminder with full metadata
    const syncB1 = await syncWithCalDav({ caldavConfig: cfg, localReminders: [], syncState: {} })
    assert.equal(syncB1.stats.pulled, 1)
    assert.equal(syncB1.reminders.length, 1)
    assert.equal(syncB1.reminders[0].title, '每周站会')
    assert.equal(syncB1.reminders[0].category, 'work')
    assert.deepEqual(syncB1.reminders[0].completedDates, ['2026-12-07'])

    // 5) Offline conflict: PC A checks off 2026-12-09; PC B edits title & checks off 2026-12-14 later
    const remAOffline = { ...syncA1.reminders[0], completedDates: ['2026-12-07', '2026-12-09'], updatedAt: Date.now() + 100 }
    const remBOffline = { ...syncB1.reminders[0], title: '每周产品站会', completedDates: ['2026-12-07', '2026-12-14'], updatedAt: Date.now() + 500 }

    const syncA2 = await syncWithCalDav({ caldavConfig: cfg, localReminders: [remAOffline], syncState: syncA1.syncState })
    const syncB2 = await syncWithCalDav({ caldavConfig: cfg, localReminders: [remBOffline], syncState: syncB1.syncState })
    assert.equal(syncB2.reminders[0].title, '每周产品站会')
    assert.deepEqual(syncB2.reminders[0].completedDates, ['2026-12-07', '2026-12-09', '2026-12-14'])

    // 6) PC A deletes reminder via tombstone -> remote deleted -> PC B deletes locally on next sync!
    const syncA3 = await syncWithCalDav({
      caldavConfig: cfg,
      localReminders: [],
      syncState: {
        ...syncA2.syncState,
        deletedIds: { rem_sync01: Date.now() + 2000 },
      },
    })
    assert.equal(syncA3.stats.deletedRemote, 1)

    const syncB3 = await syncWithCalDav({
      caldavConfig: cfg,
      localReminders: syncB2.reminders,
      syncState: syncB2.syncState,
    })
    assert.equal(syncB3.stats.deletedLocal, 1)
    assert.equal(syncB3.reminders.length, 0)

    // 7) Switching syncScope to 'all' imports the external DingTalk meeting event too!
    const syncAll = await syncWithCalDav({
      caldavConfig: { ...cfg, syncScope: 'all' },
      localReminders: [],
      syncState: {},
    })
    assert.ok(syncAll.reminders.some(r => r.title === '公司季度复盘会'))

    // 8) Custom first-class tag with color syncs across devices and auto-creates on PC B
    const catsA = [
      ...REMINDER_CATEGORIES.slice(0, -1),
      { id: 'cat_trip01', label: '出差', color: '#6f7d3a', darkColor: '#a9ba68' },
      REMINDER_CATEGORIES[REMINDER_CATEGORIES.length - 1],
    ]
    const remTripA = normalizeReminder({
      id: 'rem_trip01',
      title: '核对差旅报销',
      category: 'cat_trip01',
      type: 'once',
      date: '2026-12-20',
    }, '2026-12-07', catsA)
    await syncWithCalDav({
      caldavConfig: cfg,
      localReminders: [remTripA],
      syncState: {},
      categories: catsA,
    })

    const catsB = [...REMINDER_CATEGORIES]
    const syncTripB = await syncWithCalDav({
      caldavConfig: cfg,
      localReminders: [],
      syncState: {},
      categories: catsB,
      ensureCategory: ({ id, label, color, darkColor }) => {
        const hit = catsB.find(c => c.id === id || c.label === label)
        if (hit) return hit
        const created = { id: id || 'cat_auto', label, color: color || '#6f7d3a', darkColor: darkColor || '#a9ba68' }
        catsB.splice(catsB.length - 1, 0, created)
        return created
      },
    })
    const syncedTripCat = catsB.find(c => c.label === '出差')
    assert.ok(syncedTripCat)
    assert.equal(syncedTripCat.color, '#6f7d3a')
    assert.equal(syncTripB.reminders[0].category, syncedTripCat.id)
  } finally {
    server.close()
  }
})

test('parseQuickReminderInput matches selected anchor date for all 5 repeat modes and parses Chinese natural language', () => {
  // Anchor: 2026-12-30 (Wednesday = 3)
  const monthlyFromAnchor = parseQuickReminderInput('交房租', {
    anchorDateKey: '2026-12-30',
    todayKey: '2026-12-07',
    fallbackType: 'monthly',
    fallbackCategory: 'finance',
  })
  assert.equal(monthlyFromAnchor.type, 'monthly')
  assert.equal(monthlyFromAnchor.dayOfMonth, 30)
  assert.equal(monthlyFromAnchor.title, '交房租')
  assert.equal(monthlyFromAnchor.category, 'finance')

  const weeklyFromAnchor = parseQuickReminderInput('周例会', {
    anchorDateKey: '2026-12-30',
    todayKey: '2026-12-07',
    fallbackType: 'weekly',
    fallbackCategory: 'work',
  })
  assert.equal(weeklyFromAnchor.type, 'weekly')
  assert.deepEqual(weeklyFromAnchor.daysOfWeek, [3]) // Wednesday

  const yearlyFromAnchor = parseQuickReminderInput('年度总结', {
    anchorDateKey: '2026-12-30',
    todayKey: '2026-12-07',
    fallbackType: 'yearly',
    fallbackCategory: 'anniversary',
  })
  assert.equal(yearlyFromAnchor.type, 'yearly')
  assert.equal(yearlyFromAnchor.month, 12)
  assert.equal(yearlyFromAnchor.day, 30)

  // Natural language overrides anchor cleanly
  const nlMonthly = parseQuickReminderInput('每月15号 9:00 还信用卡 #财务', {
    anchorDateKey: '2026-12-30',
    todayKey: '2026-12-07',
    fallbackType: 'once',
    fallbackCategory: 'work',
  })
  assert.equal(nlMonthly.type, 'monthly')
  assert.equal(nlMonthly.dayOfMonth, 15)
  assert.equal(nlMonthly.time, '09:00')
  assert.equal(nlMonthly.category, 'finance')
  assert.equal(nlMonthly.title, '还信用卡')

  const nlWeekly = parseQuickReminderInput('每周一五 下午3点半 产品站会', {
    anchorDateKey: '2026-12-30',
    todayKey: '2026-12-07',
    fallbackType: 'once',
    fallbackCategory: 'work',
  })
  assert.equal(nlWeekly.type, 'weekly')
  assert.deepEqual(nlWeekly.daysOfWeek, [1, 5])
  assert.equal(nlWeekly.time, '15:30')
  assert.equal(nlWeekly.title, '产品站会')

  const nlTomorrow = parseQuickReminderInput('明天 14:00 体检 #健康', {
    anchorDateKey: '2026-12-30',
    todayKey: '2026-12-07',
    fallbackType: 'once',
    fallbackCategory: 'work',
  })
  assert.equal(nlTomorrow.type, 'once')
  assert.equal(nlTomorrow.date, '2026-12-08')
  assert.equal(nlTomorrow.time, '14:00')
  assert.equal(nlTomorrow.category, 'health')
  assert.equal(nlTomorrow.title, '体检')

  // Chinese numerals + 下周X + 后天要去游泳 (parsed vs literal opt-out!)
  const nlCnNum = parseQuickReminderInput('每月十五号 下午三点半 交水电费 ＃生活', {
    anchorDateKey: '2026-12-07',
    todayKey: '2026-12-07',
  })
  assert.equal(nlCnNum.type, 'monthly')
  assert.equal(nlCnNum.dayOfMonth, 15)
  assert.equal(nlCnNum.time, '15:30')
  assert.equal(nlCnNum.category, 'life')
  assert.equal(nlCnNum.title, '交水电费')

  const nlNextWed = parseQuickReminderInput('下周三评审', {
    anchorDateKey: '2026-12-07',
    todayKey: '2026-12-07', // 2026-12-07 is Monday -> next Wednesday is 2026-12-16
  })
  assert.equal(nlNextWed.type, 'once')
  assert.equal(nlNextWed.date, '2026-12-16')
  assert.equal(nlNextWed.title, '评审')

  const swimParsed = parseQuickReminderInput('后天要去游泳', {
    anchorDateKey: '2026-12-07',
    todayKey: '2026-12-07',
  })
  assert.equal(swimParsed.parsed, true)
  assert.equal(swimParsed.date, '2026-12-09')
  assert.equal(swimParsed.title, '要去游泳')

  const swimLiteral = parseQuickReminderInput('后天要去游泳', {
    anchorDateKey: '2026-12-07',
    todayKey: '2026-12-07',
    disableNaturalLanguage: true,
  })
  assert.equal(swimLiteral.parsed, false)
  assert.equal(swimLiteral.date, '2026-12-07')
  assert.equal(swimLiteral.title, '后天要去游泳')

  // #随打随建: unknown #tag flags newCategoryLabel for automatic first-class tag creation
  const nlNewTag = parseQuickReminderInput('明天9点拜访客户 #出差', {
    anchorDateKey: '2026-12-07',
    todayKey: '2026-12-07',
  })
  assert.equal(nlNewTag.newCategoryLabel, '出差')
  assert.equal(nlNewTag.title, '拜访客户')
  assert.equal(nlNewTag.date, '2026-12-08')
  assert.equal(nlNewTag.time, '09:00')
})

test('sidebar canopy defaults enabled, persists toggle, and guards drawer/fullscreen chat clearance', () => {
  assert.equal(normalizeConfig({}).sidebarCanopy, true)
  assert.equal(normalizeConfig({ sidebarCanopy: false }).sidebarCanopy, false)
  assert.equal(normalizeConfig({ sidebarCanopy: true }).sidebarCanopy, true)

  const src = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(src, /\.dsh-sw-canopy-side\b/)
  assert.match(src, /data-sidebar-drawer/)
  assert.match(src, /data-rightbar-fullscreen/)
  assert.match(src, /天幕延伸至左侧边栏/)
  assert.match(src, /clipPath/)
})

test('weather scene preview preserves real city temperature instead of fabricating hardcoded 22°C', () => {
  const now20261231 = Date.parse('2026-12-31T18:45:00+08:00')
  const solar = getSolarTermContext(now20261231)
  const mockWeather = {
    cityName: '青岛',
    yesterday: { dateKey: '2026-12-30', tempMin: 3, tempMax: 8 },
    current: { ...classifyCmaWeather('00', '晴', false), temp: -2, humidity: 48 },
    daily: [
      { dateKey: '2026-12-31', ...classifyCmaWeather('01', '多云', true), nightLabel: '小雪', tempMin: -5, tempMax: 4, tempRange: '-5°~4°' },
      { dateKey: '2027-01-01', ...classifyCmaWeather('00', '晴', true), tempMin: -5, tempMax: 0, tempRange: '-5°~0°' },
    ],
  }

  // Previewing overcast on today must keep Qingdao's real -2°C, never fabricate 22°C
  const prevToday = decideSceneState({
    solar,
    weather: mockWeather,
    config: normalizeConfig({ cityName: '青岛' }),
    preview: { kind: 'weather', sceneId: 'weather-overcast', dayOffset: 0, label: '阴' },
  })
  assert.equal(prevToday.activeScene.isPreview, true)
  assert.equal(prevToday.activeScene.scene, 'weather-overcast')
  assert.equal(prevToday.activeScene.temp, -2)
  assert.equal(prevToday.activeScene.subtitle, '-2°C')
  assert.equal(prevToday.activeScene.tempRange, '-5°~4°')
  assert.equal(prevToday.activeScene.humidity, 48)

  // Previewing heavy rain on tomorrow must keep tomorrow's real -5°~0° range
  const prevTomorrow = decideSceneState({
    solar,
    weather: mockWeather,
    config: normalizeConfig({ cityName: '青岛' }),
    preview: { kind: 'weather', sceneId: 'weather-heavy-rain', dayOffset: 1, label: '大雨' },
  })
  assert.equal(prevTomorrow.activeScene.isPreview, true)
  assert.equal(prevTomorrow.activeScene.temp, null)
  assert.equal(prevTomorrow.activeScene.tempRange, '-5°~0°')
  assert.equal(prevTomorrow.activeScene.subtitle, '-5°~0°')

  // When real weather hasn't loaded yet, preview must not fabricate 22°C / 16°~25°
  const prevOffline = decideSceneState({
    solar,
    weather: null,
    config: normalizeConfig({ cityName: '青岛' }),
    preview: { kind: 'weather', sceneId: 'weather-overcast', dayOffset: 0, label: '阴' },
  })
  assert.equal(prevOffline.activeScene.temp, null)
  assert.equal(prevOffline.activeScene.tempRange, '')
  assert.equal(prevOffline.activeScene.subtitle, '')

  const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(clientSrc, /预览中 · 天气/)
  assert.doesNotMatch(clientSrc, /reason:\s*`\$\{weatherDayOffset === 0 \? '今日实况' : '明日预报'\}天气景象`/)
})

test('align-left overrides Windows titlebar padding specificity and dynamically clears [data-windows-menu]', () => {
  const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(clientSrc, /html\[data-windows-titlebar\]\s+\.dsh-sw-bar-anchor\.align-left/)
  assert.match(clientSrc, /html\[data-windows-titlebar\]\s+\.dsh-sw-pop-wrap\.align-left/)
  assert.match(clientSrc, /--dsh-sw-left-clearance/)
  assert.match(clientSrc, /function measureLeftTitlebarClearance/)
  assert.match(clientSrc, /\[data-windows-menu\]/)
  assert.match(clientSrc, /data-windows-sidebar-collapsed/)
})

test('atmos physical layer computes Beaufort wind, solar/lunar ephemeris, Open-Meteo enrichment, and label fallbacks', () => {
  // Wind conversions
  assert.equal(parseCmaWindPower('7-8'), 7.5)
  assert.equal(parseCmaWindPower('<3'), 2)
  assert.equal(parseCmaWindPower('微风'), 1.5)
  assert.equal(parseCnWindDirection('东北风'), 45)
  assert.equal(parseCnWindDirection('西风'), 270)
  const v5 = beaufortToMs(5)
  assert.ok(v5 > 9 && v5 < 10)
  assert.ok(Math.abs(msToBeaufort(v5) - 5) < 0.01)

  // Solar ephemeris in Qingdao (36.07°N, 120.38°E) on spring equinox 2026-03-20
  const morning = solarPosition(Date.parse('2026-03-20T01:00:00Z'), 36.07, 120.38) // 09:00 CST
  const noon = solarPosition(Date.parse('2026-03-20T04:00:00Z'), 36.07, 120.38) // 12:00 CST
  const afternoon = solarPosition(Date.parse('2026-03-20T07:00:00Z'), 36.07, 120.38) // 15:00 CST
  const midnight = solarPosition(Date.parse('2026-03-20T16:00:00Z'), 36.07, 120.38) // 00:00 CST
  assert.ok(morning.altitude > 20 && morning.azimuth > 95 && morning.azimuth < 145)
  assert.ok(noon.altitude > 45 && Math.abs(noon.azimuth - 180) < 12)
  assert.ok(afternoon.altitude > 20 && afternoon.azimuth > 215 && afternoon.azimuth < 265)
  assert.ok(midnight.altitude < -35)

  const mp = moonPhase(Date.parse('2026-03-20T04:00:00Z'))
  assert.ok(mp.phase >= 0 && mp.phase < 1)
  assert.ok(mp.illumination >= 0 && mp.illumination <= 1)

  // Precipitation estimation
  assert.equal(estimatePrecipFromLabel('毛毛雨', 'weather-drizzle').rain, 0.4)
  assert.equal(estimatePrecipFromLabel('大雨', 'weather-heavy-rain').rain, 12)
  assert.equal(estimatePrecipFromLabel('暴雨', 'weather-heavy-rain').rain, 28)

  // Open-Meteo 15-min interval normalization -> mm/h
  const nowMs = Date.parse('2026-06-15T06:00:00Z')
  const enrich = normalizeOpenMeteoAtmos({
    current: {
      interval: 900,
      rain: 1.5,
      showers: 0,
      precipitation: 1.5,
      snowfall: 0,
      wind_speed_10m: 9.2,
      wind_gusts_10m: 14.4,
      wind_direction_10m: 95,
      cloud_cover: 96,
      visibility: 4200,
      temperature_2m: 22.1,
      relative_humidity_2m: 91,
      is_day: 1,
    },
  }, nowMs)
  assert.equal(enrich.rainRate, 6)
  assert.equal(enrich.windSpeed, 9.2)

  // Live scene uses CMA label gate + Open-Meteo magnitude enrichment
  const liveAtmos = buildAtmos({
    scene: { kind: 'weather', scene: 'weather-rain', weatherLabel: '中雨', dayOffset: 0, isPreview: false },
    live: { temp: 21, humidity: 90, windPower: '5', windDirName: '东风' },
    enrich,
    nowMs,
    latitude: 36.07,
    longitude: 120.38,
  })
  assert.equal(liveAtmos.precip, 'rain')
  assert.equal(liveAtmos.rainRate, 6)
  assert.equal(liveAtmos.windSpeed, 9.2)
  assert.equal(liveAtmos.sources.precip, 'open-meteo')
  assert.equal(liveAtmos.sources.wind, 'open-meteo')

  // Offline fallback (no Open-Meteo): falls back cleanly to CMA Beaufort wind & label rain estimate
  const fallbackAtmos = buildAtmos({
    scene: { kind: 'weather', scene: 'weather-heavy-rain', weatherLabel: '大雨', dayOffset: 0, isPreview: false },
    live: { temp: 18, humidity: 94, windPower: '7-8', windDirName: '东北风' },
    enrich: null,
    nowMs,
    latitude: 36.07,
    longitude: 120.38,
  })
  assert.equal(fallbackAtmos.rainRate, 12)
  assert.ok(fallbackAtmos.windSpeed > 15)
  assert.equal(fallbackAtmos.windDir, 45)
  assert.equal(fallbackAtmos.sources.wind, 'cma')

  // Nighttime preview of Clear Day synthesizes daytime sun altitude so preview stays luminous
  const nightMs = Date.parse('2026-12-31T11:30:00Z') // 19:30 CST
  const previewSun = buildAtmos({
    scene: { kind: 'weather', scene: 'weather-clear-day', weatherLabel: '晴', dayOffset: 0, isPreview: true },
    live: { temp: -2, humidity: 48 },
    enrich: null,
    nowMs: nightMs,
    latitude: 36.07,
    longitude: 120.38,
  })
  assert.ok(previewSun.sun.altitude >= 14)
})

test('Linchuang theme config, intensity tiers, window facing, WebGL2 engine, and Weather Lab are wired cleanly', () => {
  const def = normalizeConfig({})
  assert.equal(def.canopyTheme, 'classic')
  assert.equal(def.canopyIntensity, 'balanced')
  assert.equal(def.windowFacing, 'south')

  const custom = normalizeConfig({ canopyTheme: 'linchuang', canopyIntensity: 'rich', windowFacing: 'west' })
  assert.equal(custom.canopyTheme, 'linchuang')
  assert.equal(custom.canopyIntensity, 'rich')
  assert.equal(custom.windowFacing, 'west')

  const invalid = normalizeConfig({ canopyTheme: 'unknown', canopyIntensity: 'max', windowFacing: 'up' })
  assert.equal(invalid.canopyTheme, 'classic')
  assert.equal(invalid.canopyIntensity, 'balanced')
  assert.equal(invalid.windowFacing, 'south')

  const clientSrc = readFileSync(join(ROOT, 'client.js'), 'utf8')
  assert.match(clientSrc, /function LinchuangSkyCanvas/)
  assert.match(clientSrc, /function CanopyRenderer/)
  assert.match(clientSrc, /function WeatherLabPanel/)
  assert.match(clientSrc, /天幕主题/)
  assert.match(clientSrc, /氛围强度/)
  assert.match(clientSrc, /窗户朝向/)
  assert.match(clientSrc, /天气实验室/)
  assert.match(clientSrc, /atlasTerminalVelocity/)
  assert.match(clientSrc, /sampleDropDiameter/)
})

test('banner range defaults to immersive (舒展) and package version is 1.1.4', () => {
  assert.equal(normalizeConfig({}).bannerHeight, 'immersive')
  assert.equal(normalizeConfig({ bannerHeight: 'bogus' }).bannerHeight, 'immersive')
  assert.equal(normalizeConfig({ bannerHeight: 'compact' }).bannerHeight, 'compact')
  assert.equal(normalizeConfig({ bannerHeight: 'standard' }).bannerHeight, 'standard')
  const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.version, '1.1.4')
})
