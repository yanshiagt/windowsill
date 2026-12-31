/**
 * Zero-dependency Universal CalDAV client & iCalendar (.ics) bidirectional sync engine
 * for @local/dsh-solar-weather.
 *
 * Compatible with:
 * - QQ 邮箱日历 (https://dav.qq.com/)
 * - 钉钉日历 (https://calendar.dingtalk.com/)
 * - 飞书日历 (https://caldav.feishu.cn/)
 * - Apple iCloud 日历 (https://caldav.icloud.com/)
 * - Any standard RFC 4791 CalDAV server (Nextcloud, Synology, Fastmail, 网易企业邮, etc.)
 *
 * Design highlights:
 * - Handles cross-host HTTPS redirects while preserving Basic Auth (critical for iCloud & Feishu).
 * - Automatic RFC 6764 / 4791 discovery: server -> well-known/root -> current-user-principal -> calendar-home-set -> calendars.
 * - Lossless round-trip of DSH reminders (recurrence, time, category, custom tag, leadDays, completedDates) via standard iCalendar + X-DSH-* properties.
 * - Safe 2-device bidirectional merge with tombstones and completedDates union so offline edits never wipe check-ins.
 */

import { formatCstDateParts } from './solar-terms.js'
import { findCategoryInList, normalizeReminder, REMINDER_CATEGORIES, resolveCategoryMeta } from './reminders.js'

export const CALDAV_PROVIDERS = [
  {
    id: 'qq',
    name: 'QQ 邮箱日历',
    serverUrl: 'https://dav.qq.com/',
    usernamePlaceholder: '例如 123456@qq.com',
    passwordLabel: '16 位授权码',
    guide: '网页版 QQ 邮箱 → 设置 → 账号与安全 → 开启「CalDAV/CardDAV 服务」获取 16 位授权码（非 QQ 密码）。',
  },
  {
    id: 'dingtalk',
    name: '钉钉日历',
    serverUrl: 'https://calendar.dingtalk.com/',
    usernamePlaceholder: '钉钉生成的 CalDAV 专属用户名',
    passwordLabel: '专属同步密码',
    guide: '钉钉客户端 → 日历 → 日历设置 →「CalDAV 同步 / 同步至其他日历」→ 生成专属用户名与同步密码。',
  },
  {
    id: 'feishu',
    name: '飞书日历',
    serverUrl: 'https://caldav.feishu.cn/',
    usernamePlaceholder: '飞书生成的 CalDAV 专用账号',
    passwordLabel: '设备专用密码',
    guide: '飞书桌面端/网页端 → 头像 → 设置 → 日历 →「CalDAV 同步配置」→ 生成专用账号与密码。',
  },
  {
    id: 'icloud',
    name: 'Apple iCloud',
    serverUrl: 'https://caldav.icloud.com/',
    usernamePlaceholder: 'Apple ID 邮箱',
    passwordLabel: 'App 专用密码',
    guide: '用户名填 Apple ID 邮箱；密码需登录 account.apple.com → 登录与安全 → 生成「App 专用密码」。',
  },
  {
    id: 'custom',
    name: '自定义 CalDAV',
    serverUrl: '',
    usernamePlaceholder: 'CalDAV 用户名 / 邮箱',
    passwordLabel: '密码 / 授权码',
    guide: '支持 Nextcloud、群晖 Calendar、网易企业邮（caldav.qiye.163.com）或任意标准 CalDAV 地址（可填根地址或具体日历 URL）。',
  },
]

const BYDAY_FROM_DOW = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA']
const DOW_FROM_BYDAY = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 }

const REQUEST_TIMEOUT_MS = 18000
const MAX_REDIRECTS = 6

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function normalizeServerUrl(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  if (/^https?:\/\//i.test(s)) return s
  return `https://${s}`
}

function makeAuthHeader(username, password) {
  const token = Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
  return `Basic ${token}`
}

/**
 * Perform an HTTP/WebDAV request with manual redirect handling so Authorization
 * is preserved across HTTPS subdomain redirects (e.g. caldav.icloud.com -> pXX-caldav.icloud.com).
 */
async function davFetch(url, { method = 'GET', headers = {}, body, username, password, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
  let currentUrl = normalizeServerUrl(url)
  if (!currentUrl) throw new Error('CalDAV 服务器地址不能为空')

  const authHeader = makeAuthHeader(username || '', password || '')
  const initialProto = new URL(currentUrl).protocol

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    let res
    try {
      res = await fetch(currentUrl, {
        method,
        headers: {
          'user-agent': 'DSH-Solar-Weather-CalDAV/1.0',
          authorization: authHeader,
          ...headers,
        },
        body,
        redirect: 'manual',
        signal: controller.signal,
      })
    } catch (err) {
      if (err?.name === 'AbortError') throw new Error(`连接 CalDAV 超时（${Math.round(timeoutMs / 1000)}s）：${currentUrl}`)
      throw new Error(`连接 CalDAV 失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      clearTimeout(timer)
    }

    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location')
      if (!loc) return { status: res.status, headers: res.headers, text: '', url: currentUrl }
      const nextUrl = new URL(loc, currentUrl).toString()
      const nextProto = new URL(nextUrl).protocol
      // Never downgrade HTTPS -> HTTP with Basic Auth
      if (initialProto === 'https:' && nextProto !== 'https:') {
        throw new Error('CalDAV 重定向尝试降级到非 HTTPS，已出于安全原因拒绝')
      }
      currentUrl = nextUrl
      continue
    }

    const text = await res.text()
    return { status: res.status, headers: res.headers, text, url: currentUrl }
  }

  throw new Error('CalDAV 重定向次数过多')
}

// ---------------------------------------------------------------------------
// Minimal Namespace-Agnostic WebDAV XML Parser (zero external dependencies)
// ---------------------------------------------------------------------------

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
}

function stripTags(xml) {
  return decodeXmlEntities(String(xml || '').replace(/<[^>]+>/g, '')).trim()
}

function matchTagBlocks(xml, localName) {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/(?:[A-Za-z0-9_-]+:)?${localName}>`, 'gi')
  const out = []
  let m
  while ((m = re.exec(xml)) !== null) out.push(m[1])
  return out
}

function firstTagInner(xml, localName) {
  const list = matchTagBlocks(xml, localName)
  return list.length > 0 ? list[0] : ''
}

function hasTag(xml, localName) {
  const re = new RegExp(`<(?:[A-Za-z0-9_-]+:)?${localName}(?:\\s[^>]*)?\\/?>`, 'i')
  return re.test(String(xml || ''))
}

function parseMultistatus(xml, baseUrl) {
  const blocks = matchTagBlocks(xml, 'response')
  const results = []
  for (const block of blocks) {
    const hrefRaw = stripTags(firstTagInner(block, 'href'))
    if (!hrefRaw) continue
    let url = hrefRaw
    try {
      url = new URL(hrefRaw, baseUrl).toString()
    } catch { /* keep raw */ }

    // Prefer OK propstat when multiple propstat blocks exist
    const propstats = matchTagBlocks(block, 'propstat')
    let propXml = block
    if (propstats.length > 0) {
      const okProp = propstats.find(ps => /\b200\b/.test(firstTagInner(ps, 'status')))
      propXml = okProp || propstats[0]
    }

    const resourcetypeXml = firstTagInner(propXml, 'resourcetype')
    const isCalendar = hasTag(resourcetypeXml, 'calendar')
    const isCollection = hasTag(resourcetypeXml, 'collection')
    const isScheduleBox =
      hasTag(resourcetypeXml, 'schedule-inbox') ||
      hasTag(resourcetypeXml, 'schedule-outbox') ||
      hasTag(resourcetypeXml, 'notification')

    const displayName = stripTags(firstTagInner(propXml, 'displayname'))
    const etag = stripTags(firstTagInner(propXml, 'getetag')).replace(/^W\//, '').replace(/^"|"$/g, '')
    const ctag = stripTags(firstTagInner(propXml, 'getctag')).replace(/^"|"$/g, '')

    const principalXml = firstTagInner(propXml, 'current-user-principal')
    const principalHref = stripTags(firstTagInner(principalXml, 'href'))
    const homeXml = firstTagInner(propXml, 'calendar-home-set')
    const homeHref = stripTags(firstTagInner(homeXml, 'href'))

    const compSetXml = firstTagInner(propXml, 'supported-calendar-component-set')
    const supportsVevent = !compSetXml || /name\s*=\s*["']VEVENT["']/i.test(compSetXml)

    const calendarData = decodeXmlEntities(firstTagInner(propXml, 'calendar-data'))

    results.push({
      href: hrefRaw,
      url,
      displayName,
      etag,
      ctag,
      isCalendar,
      isCollection,
      isScheduleBox,
      supportsVevent,
      principalUrl: principalHref ? new URL(principalHref, baseUrl).toString() : '',
      calendarHomeUrl: homeHref ? new URL(homeHref, baseUrl).toString() : '',
      calendarData,
    })
  }
  return results
}

function assertAuthOk(res, stepName) {
  if (res.status === 401 || res.status === 403) {
    throw new Error(`CalDAV 认证失败（HTTP ${res.status}）：请确认账号与专用授权码/密码正确，并已开启 CalDAV 服务。`)
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`CalDAV ${stepName}失败（HTTP ${res.status}）`)
  }
}

// ---------------------------------------------------------------------------
// CalDAV Auto-Discovery
// ---------------------------------------------------------------------------

const PROPFIND_DISCOVERY_XML = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <d:current-user-principal/>
    <c:calendar-home-set/>
    <c:supported-calendar-component-set/>
    <cs:getctag/>
  </d:prop>
</d:propfind>`

const PROPFIND_HOME_XML = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:cs="http://calendarserver.org/ns/">
  <d:prop>
    <d:resourcetype/>
    <d:displayname/>
    <c:supported-calendar-component-set/>
    <cs:getctag/>
  </d:prop>
</d:propfind>`

/**
 * Discover available VEVENT calendars for the given CalDAV account.
 */
export async function discoverCalendars({ serverUrl, username, password }) {
  const normalizedUrl = normalizeServerUrl(serverUrl)
  if (!normalizedUrl) throw new Error('请填写 CalDAV 服务器地址')
  if (!String(username || '').trim()) throw new Error('请填写 CalDAV 用户名')
  if (!String(password || '').trim()) throw new Error('请填写 CalDAV 密码或授权码')

  const baseOrigin = new URL(normalizedUrl).origin
  const candidates = [normalizedUrl]
  const wellKnown = `${baseOrigin}/.well-known/caldav`
  if (normalizedUrl.replace(/\/+$/, '') === baseOrigin) {
    candidates.unshift(wellKnown)
  } else {
    candidates.push(wellKnown)
  }

  let initialRes = null
  let initialItems = []
  let lastErr = null

  for (const probeUrl of candidates) {
    try {
      const res = await davFetch(probeUrl, {
        method: 'PROPFIND',
        headers: { depth: '0', 'content-type': 'application/xml; charset=utf-8' },
        body: PROPFIND_DISCOVERY_XML,
        username,
        password,
      })
      if (res.status === 401 || res.status === 403) {
        assertAuthOk(res, '登录验证')
      }
      if (res.status >= 200 && res.status < 300) {
        initialRes = res
        initialItems = parseMultistatus(res.text, res.url)
        if (initialItems.length > 0) break
      }
    } catch (err) {
      lastErr = err
      if (/认证失败/.test(String(err?.message || ''))) throw err
    }
  }

  if (!initialRes || initialItems.length === 0) {
    if (lastErr) throw lastErr
    throw new Error('未能从该地址发现 CalDAV 服务，请检查服务器地址是否正确。')
  }

  const first = initialItems[0]

  // Case 1: User directly pasted a specific calendar collection URL!
  if (first.isCalendar && !first.isScheduleBox) {
    return {
      ok: true,
      principalUrl: first.principalUrl || '',
      calendarHomeUrl: first.calendarHomeUrl || '',
      calendars: [{
        url: first.url.endsWith('/') ? first.url : `${first.url}/`,
        name: first.displayName || '默认日历',
        ctag: first.ctag || '',
      }],
    }
  }

  // Case 2: Follow current-user-principal -> calendar-home-set
  let principalUrl = first.principalUrl
  let calendarHomeUrl = first.calendarHomeUrl

  if (!calendarHomeUrl && principalUrl) {
    const pRes = await davFetch(principalUrl, {
      method: 'PROPFIND',
      headers: { depth: '0', 'content-type': 'application/xml; charset=utf-8' },
      body: PROPFIND_DISCOVERY_XML,
      username,
      password,
    })
    assertAuthOk(pRes, '读取用户信息')
    const pItems = parseMultistatus(pRes.text, pRes.url)
    calendarHomeUrl = pItems.find(x => x.calendarHomeUrl)?.calendarHomeUrl || ''
  }

  const listTarget = calendarHomeUrl || principalUrl || initialRes.url
  const hRes = await davFetch(listTarget, {
    method: 'PROPFIND',
    headers: { depth: '1', 'content-type': 'application/xml; charset=utf-8' },
    body: PROPFIND_HOME_XML,
    username,
    password,
  })
  assertAuthOk(hRes, '获取日历列表')

  const homeItems = parseMultistatus(hRes.text, hRes.url)
  const calendars = []
  const seen = new Set()
  for (const item of homeItems) {
    if (!item.isCalendar || item.isScheduleBox || !item.supportsVevent) continue
    const cleanUrl = item.url.endsWith('/') ? item.url : `${item.url}/`
    if (seen.has(cleanUrl)) continue
    seen.add(cleanUrl)
    calendars.push({
      url: cleanUrl,
      name: item.displayName || decodeURIComponent(cleanUrl.split('/').filter(Boolean).pop() || '日历'),
      ctag: item.ctag || '',
    })
  }

  if (calendars.length === 0) {
    throw new Error('已连接服务器，但未发现支持日程（VEVENT）的日历集合。请确认账号下至少有一个可用日历。')
  }

  return {
    ok: true,
    principalUrl: principalUrl || '',
    calendarHomeUrl: calendarHomeUrl || listTarget,
    calendars,
  }
}

// ---------------------------------------------------------------------------
// iCalendar (.ics / VEVENT) Codec — Lossless Round-Trip for Reminders
// ---------------------------------------------------------------------------

function escapeIcsText(str) {
  return String(str || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;')
}

function unescapeIcsText(str) {
  return String(str || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
}

function foldIcsLine(line) {
  // RFC 5545 line folding (keep <= 72 bytes UTF-8 safe)
  const buf = Buffer.from(line, 'utf8')
  if (buf.length <= 74) return line
  const parts = []
  let cur = ''
  for (const ch of line) {
    const next = cur + ch
    if (Buffer.byteLength(next, 'utf8') > 72 && cur.length > 0) {
      parts.push(cur)
      cur = ` ${ch}`
    } else {
      cur = next
    }
  }
  if (cur) parts.push(cur)
  return parts.join('\r\n')
}

function unfoldIcs(text) {
  return String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n[ \t]/g, '')
}

function formatUtcStamp(ms) {
  const d = new Date(Number.isFinite(ms) ? ms : Date.now())
  return (
    `${d.getUTCFullYear()}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}` +
    `T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`
  )
}

function parseIcsTimestampMs(val) {
  const s = String(val || '').trim()
  const mUtc = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/.exec(s)
  if (mUtc) {
    return Date.UTC(Number(mUtc[1]), Number(mUtc[2]) - 1, Number(mUtc[3]), Number(mUtc[4]), Number(mUtc[5]), Number(mUtc[6]))
  }
  const mLocal = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(s)
  if (mLocal) {
    return Date.UTC(Number(mLocal[1]), Number(mLocal[2]) - 1, Number(mLocal[3]), Number(mLocal[4]), Number(mLocal[5]), Number(mLocal[6])) - 8 * 3600 * 1000
  }
  const mDate = /^(\d{4})(\d{2})(\d{2})$/.exec(s)
  if (mDate) {
    return Date.UTC(Number(mDate[1]), Number(mDate[2]) - 1, Number(mDate[3])) - 8 * 3600 * 1000
  }
  return 0
}

function addOneDayDateKey(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey)
  if (!m) return dateKey
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1))
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`
}

function computeAnchorDateKey(rem) {
  const todayCst = formatCstDateParts(Date.now())
  if (rem.type === 'once' && rem.date) return rem.date
  if (rem.type === 'monthly') {
    const day = Math.min(rem.dayOfMonth || 1, 28)
    return `${todayCst.year}-${pad2(todayCst.month)}-${pad2(day)}`
  }
  if (rem.type === 'yearly') {
    const m = rem.month || todayCst.month
    const maxD = new Date(Date.UTC(todayCst.year, m, 0)).getUTCDate()
    const d = Math.min(rem.day || 1, maxD)
    return `${todayCst.year}-${pad2(m)}-${pad2(d)}`
  }
  return todayCst.dateKey
}

export function reminderUid(rem) {
  if (typeof rem?.caldavUid === 'string' && rem.caldavUid.trim() !== '') return rem.caldavUid.trim()
  return `dsh-sw-${rem.id}@dsh-solar-weather`
}

/**
 * Serialize a reminder object into a clean RFC 5545 VCALENDAR/VEVENT string.
 */
export function reminderToIcs(rem, categories = REMINDER_CATEGORIES) {
  const uid = reminderUid(rem)
  const cat = resolveCategoryMeta(rem, categories)
  const anchorKey = computeAnchorDateKey(rem)
  const ymd = anchorKey.replace(/-/g, '')
  const stamp = formatUtcStamp(rem.updatedAt || Date.now())
  const createdStamp = formatUtcStamp(rem.createdAt || rem.updatedAt || Date.now())

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//DSH Solar Weather//Reminders CalDAV Sync 1.0//ZH',
    'CALSCALE:GREGORIAN',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Shanghai',
    'BEGIN:STANDARD',
    'TZOFFSETFROM:+0800',
    'TZOFFSETTO:+0800',
    'TZNAME:CST',
    'DTSTART:19700101T000000',
    'END:STANDARD',
    'END:VTIMEZONE',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${stamp}`,
    `CREATED:${createdStamp}`,
    `LAST-MODIFIED:${stamp}`,
    `SUMMARY:${escapeIcsText(rem.title)}`,
  ]

  if (rem.time && /^\d{2}:\d{2}$/.test(rem.time)) {
    const [hh, mm] = rem.time.split(':').map(Number)
    const endTotal = hh * 60 + mm + 30
    const endH = Math.floor(Math.min(endTotal, 23 * 60 + 59) / 60)
    const endM = Math.min(endTotal, 23 * 60 + 59) % 60
    lines.push(`DTSTART;TZID=Asia/Shanghai:${ymd}T${pad2(hh)}${pad2(mm)}00`)
    lines.push(`DTEND;TZID=Asia/Shanghai:${ymd}T${pad2(endH)}${pad2(endM)}00`)
  } else {
    const nextYmd = addOneDayDateKey(anchorKey).replace(/-/g, '')
    lines.push(`DTSTART;VALUE=DATE:${ymd}`)
    lines.push(`DTEND;VALUE=DATE:${nextYmd}`)
  }

  // Recurrence rule
  if (rem.type === 'daily') {
    lines.push('RRULE:FREQ=DAILY')
  } else if (rem.type === 'weekly' && Array.isArray(rem.daysOfWeek) && rem.daysOfWeek.length > 0) {
    const byday = rem.daysOfWeek.map(d => BYDAY_FROM_DOW[d]).filter(Boolean).join(',')
    if (byday) lines.push(`RRULE:FREQ=WEEKLY;BYDAY=${byday}`)
  } else if (rem.type === 'monthly') {
    lines.push(`RRULE:FREQ=MONTHLY;BYMONTHDAY=${rem.dayOfMonth || 1}`)
  } else if (rem.type === 'yearly') {
    lines.push(`RRULE:FREQ=YEARLY;BYMONTH=${rem.month || 1};BYMONTHDAY=${rem.day || 1}`)
  }

  lines.push(`CATEGORIES:${escapeIcsText(cat.displayTag)}`)
  if (rem.note) lines.push(`DESCRIPTION:${escapeIcsText(rem.note)}`)
  lines.push(`STATUS:${rem.enabled === false ? 'CANCELLED' : 'CONFIRMED'}`)

  // Lossless DSH plugin metadata
  lines.push('X-DSH-REMINDER:1')
  lines.push(`X-DSH-ID:${rem.id}`)
  lines.push(`X-DSH-TYPE:${rem.type}`)
  lines.push(`X-DSH-CATEGORY:${cat.id}`)
  lines.push(`X-DSH-CATEGORY-LABEL:${escapeIcsText(cat.label)}`)
  lines.push(`X-DSH-CATEGORY-COLOR:${cat.color}|${cat.darkColor}`)
  if (cat.tag) lines.push(`X-DSH-TAG:${escapeIcsText(cat.tag)}`)
  if (rem.type === 'monthly') lines.push(`X-DSH-DAY-OF-MONTH:${rem.dayOfMonth || 1}`)
  if (rem.type === 'yearly') {
    lines.push(`X-DSH-MONTH:${rem.month || 1}`)
    lines.push(`X-DSH-DAY:${rem.day || 1}`)
  }
  if (rem.leadDays > 0) lines.push(`X-DSH-LEAD-DAYS:${rem.leadDays}`)
  lines.push(`X-DSH-ENABLED:${rem.enabled === false ? '0' : '1'}`)
  lines.push(`X-DSH-SOURCE:${rem.source === 'ai' ? 'ai' : 'user'}`)
  lines.push(`X-DSH-UPDATED-AT:${rem.updatedAt || Date.now()}`)
  if (Array.isArray(rem.completedDates) && rem.completedDates.length > 0) {
    lines.push(`X-DSH-COMPLETED:${rem.completedDates.join(',')}`)
  }

  // Native calendar alarm so phones/desktop calendar apps pop up a real notification!
  lines.push('BEGIN:VALARM')
  lines.push('ACTION:DISPLAY')
  lines.push(`DESCRIPTION:${escapeIcsText(rem.title)}`)
  if (rem.leadDays > 0) {
    lines.push(`TRIGGER:-P${rem.leadDays}D`)
  } else if (rem.time) {
    lines.push('TRIGGER:-PT15M')
  } else {
    lines.push('TRIGGER:-PT0M')
  }
  lines.push('END:VALARM')

  lines.push('END:VEVENT')
  lines.push('END:VCALENDAR')

  return lines.map(foldIcsLine).join('\r\n') + '\r\n'
}

/**
 * Parse an iCalendar (.ics) string into a DSH reminder object (or null if invalid/non-VEVENT).
 */
export function icsToReminder(icsText, {
  href = '',
  etag = '',
  todayKey = formatCstDateParts(Date.now()).dateKey,
  categories = REMINDER_CATEGORIES,
  ensureCategory = null,
} = {}) {
  const unfolded = unfoldIcs(icsText)
  const evMatch = /BEGIN:VEVENT([\s\S]*?)END:VEVENT/i.exec(unfolded)
  if (!evMatch) return null

  // Strip nested VALARM blocks so VALARM DESCRIPTION/SUMMARY doesn't overwrite VEVENT's
  const body = evMatch[1].replace(/BEGIN:VALARM[\s\S]*?END:VALARM/gi, '')
  const props = {}

  for (const rawLine of body.split('\n')) {
    const line = rawLine.trim()
    if (!line) continue
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const left = line.slice(0, colonIdx)
    const value = line.slice(colonIdx + 1)
    const semiIdx = left.indexOf(';')
    const key = (semiIdx >= 0 ? left.slice(0, semiIdx) : left).toUpperCase()
    const params = semiIdx >= 0 ? left.slice(semiIdx + 1) : ''
    if (!props[key]) props[key] = { value, params }
  }

  const title = unescapeIcsText(props.SUMMARY?.value || '').trim()
  if (!title) return null

  const uid = (props.UID?.value || '').trim()
  const isDshManaged = props['X-DSH-REMINDER']?.value === '1' || /^dsh-sw-/.test(uid)
  const dshId = (props['X-DSH-ID']?.value || '').trim() ||
    (/^dsh-sw-([^@]+)@/.exec(uid)?.[1] || `cal_${Buffer.from(uid || title).toString('hex').slice(0, 10)}`)

  // Parse DTSTART
  const dtVal = (props.DTSTART?.value || '').trim()
  let dateKey = todayKey
  let time = ''
  if (/^\d{8}T\d{6}Z$/.test(dtVal)) {
    const ms = parseIcsTimestampMs(dtVal)
    const parts = formatCstDateParts(ms)
    dateKey = parts.dateKey
    time = `${pad2(parts.hour)}:${pad2(parts.minute)}`
  } else if (/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.test(dtVal)) {
    const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})/.exec(dtVal)
    dateKey = `${m[1]}-${m[2]}-${m[3]}`
    time = `${m[4]}:${m[5]}`
  } else if (/^(\d{4})(\d{2})(\d{2})$/.test(dtVal)) {
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(dtVal)
    dateKey = `${m[1]}-${m[2]}-${m[3]}`
  }

  // Parse recurrence rule (RRULE or X-DSH-TYPE)
  let type = 'once'
  let dayOfMonth = null
  let daysOfWeek = []
  let month = null
  let day = null

  const rrule = (props.RRULE?.value || '').toUpperCase()
  const rruleParts = {}
  if (rrule) {
    for (const seg of rrule.split(';')) {
      const [k, v] = seg.split('=')
      if (k && v) rruleParts[k.trim()] = v.trim()
    }
  }

  const xType = (props['X-DSH-TYPE']?.value || '').trim().toLowerCase()
  if (rruleParts.FREQ === 'DAILY' || xType === 'daily') {
    type = 'daily'
  } else if (rruleParts.FREQ === 'WEEKLY' || xType === 'weekly') {
    type = 'weekly'
    if (rruleParts.BYDAY) {
      daysOfWeek = rruleParts.BYDAY.split(',')
        .map(tok => DOW_FROM_BYDAY[tok.replace(/^[+-]?\d+/, '')])
        .filter(v => v !== undefined)
    }
  } else if (rruleParts.FREQ === 'MONTHLY' || xType === 'monthly') {
    type = 'monthly'
    dayOfMonth = Number(props['X-DSH-DAY-OF-MONTH']?.value || rruleParts.BYMONTHDAY || dateKey.slice(8, 10))
  } else if (rruleParts.FREQ === 'YEARLY' || xType === 'yearly') {
    type = 'yearly'
    month = Number(props['X-DSH-MONTH']?.value || rruleParts.BYMONTH || dateKey.slice(5, 7))
    day = Number(props['X-DSH-DAY']?.value || rruleParts.BYMONTHDAY || dateKey.slice(8, 10))
  }

  const xCatId = (props['X-DSH-CATEGORY']?.value || '').trim()
  const xCatLabel = unescapeIcsText(props['X-DSH-CATEGORY-LABEL']?.value || '').trim()
  const icsCatFirst = unescapeIcsText(props.CATEGORIES?.value || '').split(',')[0].trim()
  const xCatColorRaw = (props['X-DSH-CATEGORY-COLOR']?.value || '').trim()
  const [xColor, xDarkColor] = xCatColorRaw.split('|')
  let category = xCatId || xCatLabel || icsCatFirst
  let tag = unescapeIcsText(props['X-DSH-TAG']?.value || '').trim()

  // Match against live dynamic categories or auto-create a synced custom category on this device
  let effectiveCategories = Array.isArray(categories) && categories.length > 0 ? categories : REMINDER_CATEGORIES
  const matchedLocal = findCategoryInList(xCatId, effectiveCategories) ||
    findCategoryInList(xCatLabel, effectiveCategories) ||
    findCategoryInList(icsCatFirst, effectiveCategories)
  if (matchedLocal) {
    category = matchedLocal.id
    if (tag === matchedLocal.label) tag = ''
  } else if (typeof ensureCategory === 'function') {
    const candidateLabel = (xCatLabel || icsCatFirst || tag || '').trim().slice(0, 8)
    if (candidateLabel && candidateLabel !== '其他') {
      const created = ensureCategory({
        id: xCatId && xCatId !== 'other' ? xCatId : undefined,
        label: candidateLabel,
        color: xColor || undefined,
        darkColor: xDarkColor || undefined,
      })
      if (created) {
        category = created.id
        if (tag === created.label) tag = ''
        if (!effectiveCategories.some(c => c.id === created.id)) {
          effectiveCategories = [...effectiveCategories, created]
        }
      }
    }
  }
  const leadDays = Number(props['X-DSH-LEAD-DAYS']?.value || 0)
  const enabled = props['X-DSH-ENABLED']?.value !== undefined
    ? props['X-DSH-ENABLED'].value !== '0'
    : (props.STATUS?.value || '').toUpperCase() !== 'CANCELLED'
  const completedDates = (props['X-DSH-COMPLETED']?.value || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
  const note = unescapeIcsText(props.DESCRIPTION?.value || '').trim()
  const source = props['X-DSH-SOURCE']?.value === 'ai' ? 'ai' : 'user'

  const xUpdated = Number(props['X-DSH-UPDATED-AT']?.value || 0)
  const lmMs = parseIcsTimestampMs(props['LAST-MODIFIED']?.value || props.DTSTAMP?.value || '')
  const createdMs = parseIcsTimestampMs(props.CREATED?.value || '') || lmMs || Date.now()
  const updatedAt = xUpdated > 0 ? xUpdated : (lmMs > 0 ? lmMs : Date.now())

  const normalized = normalizeReminder({
    id: dshId,
    title,
    category,
    tag,
    type,
    date: dateKey,
    dayOfMonth,
    daysOfWeek,
    month,
    day,
    time,
    leadDays,
    note,
    enabled,
    completedDates,
    source,
    createdAt: createdMs,
  }, todayKey, { categories: effectiveCategories })

  return {
    ...normalized,
    updatedAt,
    caldavUid: uid || reminderUid(normalized),
    caldavHref: href,
    caldavEtag: etag,
    isDshManaged,
  }
}

// ---------------------------------------------------------------------------
// Remote Fetch / Upload / Delete Operations
// ---------------------------------------------------------------------------

const REPORT_VEVENTS_XML = `<?xml version="1.0" encoding="utf-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">
  <d:prop>
    <d:getetag/>
    <c:calendar-data/>
  </d:prop>
  <c:filter>
    <c:comp-filter name="VCALENDAR">
      <c:comp-filter name="VEVENT"/>
    </c:comp-filter>
  </c:filter>
</c:calendar-query>`

const PROPFIND_EVENTS_XML = `<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:getetag/>
    <d:resourcetype/>
  </d:prop>
</d:propfind>`

async function fetchRemoteEvents({ calendarUrl, username, password }) {
  const colUrl = calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`

  // Try RFC 4791 REPORT calendar-query first (single round-trip!)
  const rep = await davFetch(colUrl, {
    method: 'REPORT',
    headers: { depth: '1', 'content-type': 'application/xml; charset=utf-8' },
    body: REPORT_VEVENTS_XML,
    username,
    password,
  })
  if (rep.status === 401 || rep.status === 403) assertAuthOk(rep, '读取日历日程')

  let rows = []
  if (rep.status >= 200 && rep.status < 300) {
    rows = parseMultistatus(rep.text, rep.url).filter(r => !r.isCollection && r.url !== colUrl)
  } else {
    // Fallback: PROPFIND Depth: 1 + GET .ics files
    const pf = await davFetch(colUrl, {
      method: 'PROPFIND',
      headers: { depth: '1', 'content-type': 'application/xml; charset=utf-8' },
      body: PROPFIND_EVENTS_XML,
      username,
      password,
    })
    assertAuthOk(pf, '列出日历日程')
    rows = parseMultistatus(pf.text, pf.url).filter(r => !r.isCollection && r.url !== colUrl)
  }

  // If any row didn't include inline calendar-data, GET it directly
  const out = []
  for (const row of rows) {
    let ics = row.calendarData
    let etag = row.etag
    if (!ics && /\.ics(\?|$)/i.test(row.url)) {
      const g = await davFetch(row.url, { method: 'GET', username, password })
      if (g.status >= 200 && g.status < 300) {
        ics = g.text
        etag = (g.headers.get('etag') || etag || '').replace(/^W\//, '').replace(/^"|"$/g, '')
      }
    }
    if (!ics || !/BEGIN:VEVENT/i.test(ics)) continue
    out.push({ url: row.url, etag, ics })
  }
  return out
}

async function putRemoteEvent({ calendarUrl, href, uid, ics, username, password }) {
  const colUrl = calendarUrl.endsWith('/') ? calendarUrl : `${calendarUrl}/`
  const safeFile = `${encodeURIComponent(uid.replace(/[^A-Za-z0-9._@-]/g, '_'))}.ics`
  const targetUrl = href || new URL(safeFile, colUrl).toString()

  const res = await davFetch(targetUrl, {
    method: 'PUT',
    headers: { 'content-type': 'text/calendar; charset=utf-8' },
    body: ics,
    username,
    password,
  })
  assertAuthOk(res, '上传日程')
  const etag = (res.headers.get('etag') || '').replace(/^W\//, '').replace(/^"|"$/g, '')
  return { href: res.url || targetUrl, etag }
}

async function deleteRemoteEvent({ href, username, password }) {
  if (!href) return
  const res = await davFetch(href, { method: 'DELETE', username, password })
  if (res.status === 404 || res.status === 410) return
  assertAuthOk(res, '删除云端日程')
}

// ---------------------------------------------------------------------------
// Two-Device Bidirectional Sync Engine
// ---------------------------------------------------------------------------

function unionDates(a, b) {
  return [...new Set([...(Array.isArray(a) ? a : []), ...(Array.isArray(b) ? b : [])])].sort().slice(-60)
}

/**
 * Perform a full bidirectional sync between local reminders and the configured CalDAV calendar.
 *
 * @param {object} params
 * @param {object} params.caldavConfig  { serverUrl, calendarUrl, username, password, syncScope }
 * @param {Array}  params.localReminders current local reminders array
 * @param {object} params.syncState     { lastSyncAt, syncedMap: { [id]: { uid, href, etag } }, deletedIds: { [id]: ts } }
 */
export async function syncWithCalDav({ caldavConfig, localReminders, syncState, categories = REMINDER_CATEGORIES, ensureCategory = null }) {
  const { serverUrl, username, password } = caldavConfig
  let calendarUrl = String(caldavConfig.calendarUrl || '').trim()
  let calendarName = String(caldavConfig.calendarName || '').trim()

  if (!calendarUrl) {
    const disc = await discoverCalendars({ serverUrl, username, password })
    calendarUrl = disc.calendars[0].url
    calendarName = disc.calendars[0].name
  }

  const syncScope = caldavConfig.syncScope === 'all' ? 'all' : 'dsh-only'
  const prevState = syncState && typeof syncState === 'object' ? syncState : {}
  const lastSyncAt = Number(prevState.lastSyncAt || 0)
  const prevSynced = prevState.syncedMap && typeof prevState.syncedMap === 'object' ? { ...prevState.syncedMap } : {}
  const deletedIds = prevState.deletedIds && typeof prevState.deletedIds === 'object' ? { ...prevState.deletedIds } : {}

  // Prune old tombstones (> 90 days)
  const now = Date.now()
  for (const [id, ts] of Object.entries(deletedIds)) {
    if (now - Number(ts) > 90 * 24 * 3600 * 1000) delete deletedIds[id]
  }

  const todayKey = formatCstDateParts(now).dateKey
  const remoteRaw = await fetchRemoteEvents({ calendarUrl, username, password })
  const liveCategories = Array.isArray(categories) && categories.length > 0 ? [...categories] : [...REMINDER_CATEGORIES]
  const wrappedEnsureCategory = typeof ensureCategory === 'function'
    ? (spec) => {
      const created = ensureCategory(spec)
      if (created && !liveCategories.some(c => c.id === created.id)) {
        const otherIdx = liveCategories.findIndex(c => c.id === 'other')
        if (otherIdx >= 0) liveCategories.splice(otherIdx, 0, created)
        else liveCategories.push(created)
      }
      return created
    }
    : null

  const remoteById = new Map()
  for (const row of remoteRaw) {
    const parsed = icsToReminder(row.ics, {
      href: row.url,
      etag: row.etag,
      todayKey,
      categories: liveCategories,
      ensureCategory: wrappedEnsureCategory,
    })
    if (!parsed) continue
    if (syncScope === 'dsh-only' && !parsed.isDshManaged) continue
    remoteById.set(parsed.id, parsed)
  }

  const localById = new Map()
  for (const r of localReminders) localById.set(r.id, r)

  const nextReminders = []
  const nextSynced = {}
  const stats = { pushed: 0, pulled: 0, deletedRemote: 0, deletedLocal: 0, merged: 0 }

  // 1) Handle local deletions (tombstones) -> delete remotely if still there and not newer remotely
  for (const [delId, delTs] of Object.entries({ ...deletedIds })) {
    if (localById.has(delId)) {
      delete deletedIds[delId]
      continue
    }
    const remote = remoteById.get(delId)
    if (remote) {
      if (Number(delTs) >= Number(remote.updatedAt || 0)) {
        await deleteRemoteEvent({ href: remote.caldavHref, username, password })
        remoteById.delete(delId)
        stats.deletedRemote += 1
      } else {
        // Recreated/modified more recently on another device -> keep remote!
        delete deletedIds[delId]
      }
    }
  }

  // 2) Reconcile all local reminders against remote
  for (const local of localReminders) {
    const remote = remoteById.get(local.id)
    const known = prevSynced[local.id]
    const knownUpdatedAt = Number(known?.syncedUpdatedAt ?? lastSyncAt)

    if (!remote) {
      // Previously synced, disappeared remotely, and NOT modified locally since last sync -> deleted on other PC!
      if (known && Number(local.updatedAt || 0) <= knownUpdatedAt) {
        stats.deletedLocal += 1
        continue
      }
      // Brand new locally (or modified after remote deletion) -> push to CalDAV
      const uid = reminderUid(local)
      const ics = reminderToIcs(local, liveCategories)
      const uploaded = await putRemoteEvent({
        calendarUrl,
        href: known?.href || '',
        uid,
        ics,
        username,
        password,
      })
      const saved = { ...local, caldavUid: uid }
      nextReminders.push(saved)
      nextSynced[local.id] = { uid, href: uploaded.href, etag: uploaded.etag, syncedUpdatedAt: Number(saved.updatedAt || now) }
      stats.pushed += 1
      continue
    }

    // Exists on BOTH local and remote
    remoteById.delete(local.id)
    const remoteChanged = !known || (remote.caldavEtag && remote.caldavEtag !== known.etag) || Number(remote.updatedAt || 0) > knownUpdatedAt
    const localChanged = !known || Number(local.updatedAt || 0) > knownUpdatedAt

    if (localChanged && !remoteChanged) {
      const uid = remote.caldavUid || reminderUid(local)
      const toPush = { ...local, caldavUid: uid }
      const uploaded = await putRemoteEvent({
        calendarUrl,
        href: remote.caldavHref || known?.href || '',
        uid,
        ics: reminderToIcs(toPush, liveCategories),
        username,
        password,
      })
      nextReminders.push(toPush)
      nextSynced[local.id] = { uid, href: uploaded.href, etag: uploaded.etag, syncedUpdatedAt: Number(toPush.updatedAt || now) }
      stats.pushed += 1
    } else if (remoteChanged && !localChanged) {
      const mergedDates = unionDates(local.completedDates, remote.completedDates)
      const pulled = stripInternalFields({ ...remote, completedDates: mergedDates })
      nextReminders.push(pulled)
      nextSynced[local.id] = { uid: remote.caldavUid, href: remote.caldavHref, etag: remote.caldavEtag, syncedUpdatedAt: Number(pulled.updatedAt || now) }
      stats.pulled += 1
    } else if (localChanged && remoteChanged) {
      // Both modified offline -> Last-Write-Wins + union completedDates so check-ins are never lost!
      const mergedDates = unionDates(local.completedDates, remote.completedDates)
      const winner = Number(local.updatedAt || 0) >= Number(remote.updatedAt || 0) ? local : remote
      const uid = remote.caldavUid || reminderUid(local)
      const merged = stripInternalFields({
        ...winner,
        caldavUid: uid,
        completedDates: mergedDates,
        updatedAt: Math.max(Number(local.updatedAt || 0), Number(remote.updatedAt || 0)),
      })
      const uploaded = await putRemoteEvent({
        calendarUrl,
        href: remote.caldavHref || known?.href || '',
        uid,
        ics: reminderToIcs(merged, liveCategories),
        username,
        password,
      })
      nextReminders.push(merged)
      nextSynced[local.id] = { uid, href: uploaded.href, etag: uploaded.etag, syncedUpdatedAt: Number(merged.updatedAt || now) }
      stats.merged += 1
    } else {
      // Unchanged on both sides
      nextReminders.push(local)
      nextSynced[local.id] = {
        uid: remote.caldavUid || known?.uid || reminderUid(local),
        href: remote.caldavHref || known?.href || '',
        etag: remote.caldavEtag || known?.etag || '',
        syncedUpdatedAt: Number(local.updatedAt || knownUpdatedAt),
      }
    }
  }

  // 3) Remaining remote events -> pull new items created on the other PC or phone!
  for (const remote of remoteById.values()) {
    const clean = stripInternalFields(remote)
    nextReminders.push(clean)
    nextSynced[remote.id] = {
      uid: remote.caldavUid,
      href: remote.caldavHref,
      etag: remote.caldavEtag,
      syncedUpdatedAt: Number(clean.updatedAt || now),
    }
    stats.pulled += 1
  }

  return {
    ok: true,
    calendarUrl,
    calendarName,
    reminders: nextReminders,
    syncState: {
      lastSyncAt: Date.now(),
      syncedMap: nextSynced,
      deletedIds,
    },
    stats,
  }
}

function stripInternalFields(rem) {
  const { caldavHref, caldavEtag, isDshManaged, ...rest } = rem
  return rest
}
