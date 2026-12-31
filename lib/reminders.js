/**
 * Reminders engine for @local/dsh-solar-weather.
 *
 * Supports:
 * - 'once'    (特定日提醒): exact YYYY-MM-DD
 * - 'monthly' (每月固定日): dayOfMonth 1..31 (clamped to month's last day)
 * - 'weekly'  (每周固定日): daysOfWeek [0..6] (0 = 周日, 1 = 周一 ... 6 = 周六)
 * - 'yearly'  (每年固定日): month 1..12, day 1..31 (clamped to month's last day)
 * - 'daily'   (每日提醒): every calendar day
 *
 * Pure JS, zero external dependencies, deterministic in CST (UTC+8).
 */

import { randomBytes } from 'node:crypto'
import { addDaysToKey, dayDiff, formatCstDateParts } from './solar-terms.js'

export const REMINDER_TYPES = ['once', 'monthly', 'weekly', 'yearly', 'daily']

export const TAG_COLOR_PALETTE = [
  { id: 'slate', name: '雾蓝', color: '#426b91', darkColor: '#7eb2e0' },
  { id: 'sage', name: '苔绿', color: '#457a5e', darkColor: '#79ba97' },
  { id: 'amber', name: '琥珀', color: '#b56e28', darkColor: '#e3a25b' },
  { id: 'terracotta', name: '赭红', color: '#b35454', darkColor: '#e08484' },
  { id: 'indigo', name: '暮紫', color: '#6b60a6', darkColor: '#a399de' },
  { id: 'plum', name: '藕粉', color: '#9c5480', darkColor: '#d18ab4' },
  { id: 'teal', name: '青瓷', color: '#2e7d8a', darkColor: '#6ec4d2' },
  { id: 'olive', name: '柳青', color: '#6f7d3a', darkColor: '#a9ba68' },
  { id: 'coral', name: '陶橘', color: '#b86348', darkColor: '#e5967b' },
  { id: 'grey', name: '墨灰', color: '#6c727a', darkColor: '#9ca3af' },
]

export const REMINDER_CATEGORIES = [
  { id: 'work', label: '工作', color: '#426b91', darkColor: '#7eb2e0' },
  { id: 'life', label: '生活', color: '#457a5e', darkColor: '#79ba97' },
  { id: 'finance', label: '财务', color: '#b56e28', darkColor: '#e3a25b' },
  { id: 'health', label: '健康', color: '#b35454', darkColor: '#e08484' },
  { id: 'study', label: '学习', color: '#6b60a6', darkColor: '#a399de' },
  { id: 'anniversary', label: '纪念', color: '#9c5480', darkColor: '#d18ab4' },
  { id: 'read_later', label: '稍后看', color: '#2e7d8a', darkColor: '#6ec4d2' },
  { id: 'other', label: '其他', color: '#6c727a', darkColor: '#9ca3af' },
]

const OTHER_FALLBACK = REMINDER_CATEGORIES[REMINDER_CATEGORIES.length - 1]
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

export function pickNextCategoryColor(existingCategories = []) {
  const used = new Set((Array.isArray(existingCategories) ? existingCategories : []).map(c => String(c?.color || '').toLowerCase()))
  for (const sw of TAG_COLOR_PALETTE) {
    if (sw.id === 'grey') continue
    if (!used.has(sw.color.toLowerCase())) {
      return { color: sw.color, darkColor: sw.darkColor }
    }
  }
  const nonGrey = TAG_COLOR_PALETTE.filter(s => s.id !== 'grey')
  const pick = nonGrey[(Array.isArray(existingCategories) ? existingCategories.length : 0) % nonGrey.length]
  return { color: pick.color, darkColor: pick.darkColor }
}

export function resolvePaletteDarkColor(color, fallbackDark) {
  if (typeof fallbackDark === 'string' && HEX_COLOR_RE.test(fallbackDark.trim())) return fallbackDark.trim()
  const hit = TAG_COLOR_PALETTE.find(s => s.color.toLowerCase() === String(color || '').toLowerCase())
  return hit ? hit.darkColor : '#9ca3af'
}

/**
 * Normalize & validate a user's dynamic categories list.
 * Guarantees unique IDs & labels and ensures the system fallback `other` always sits at the end.
 */
export function normalizeCategories(rawList) {
  const src = Array.isArray(rawList) && rawList.length > 0 ? rawList : REMINDER_CATEGORIES
  const seenIds = new Set()
  const seenLabels = new Set()
  const out = []
  let otherEntry = null

  for (const item of src) {
    if (!item || typeof item !== 'object') continue
    const id = typeof item.id === 'string' && item.id.trim() !== '' ? item.id.trim().slice(0, 32) : ''
    const label = typeof item.label === 'string' ? item.label.trim().slice(0, 8) : ''
    if (!id || !label) continue
    const color = typeof item.color === 'string' && HEX_COLOR_RE.test(item.color.trim())
      ? item.color.trim()
      : (id === 'other' ? OTHER_FALLBACK.color : pickNextCategoryColor(out).color)
    const darkColor = resolvePaletteDarkColor(color, item.darkColor)
    if (id === 'other') {
      otherEntry = { id: 'other', label, color, darkColor }
      continue
    }
    if (seenIds.has(id) || seenLabels.has(label.toLowerCase())) continue
    seenIds.add(id)
    seenLabels.add(label.toLowerCase())
    out.push({ id, label, color, darkColor })
  }

  out.push(otherEntry || { ...OTHER_FALLBACK })
  return out
}

function getCategoryList(categories) {
  return Array.isArray(categories) && categories.length > 0 ? categories : REMINDER_CATEGORIES
}

export function findCategoryInList(rawKey, categories = REMINDER_CATEGORIES) {
  const list = getCategoryList(categories)
  const q = typeof rawKey === 'string' ? rawKey.trim() : ''
  if (!q) return null
  const byId = list.find(c => c.id === q)
  if (byId) return byId
  const lower = q.toLowerCase()
  return list.find(c => c.label === q || c.label.toLowerCase() === lower) || null
}

export function normalizeCategoryInput(rawCategory, rawTag, categories = REMINDER_CATEGORIES) {
  const list = getCategoryList(categories)
  const catStr = typeof rawCategory === 'string' ? rawCategory.trim() : ''
  const tagStr = typeof rawTag === 'string' ? rawTag.trim().slice(0, 8) : ''

  const hitByCat = findCategoryInList(catStr, list)
  if (hitByCat) {
    // If legacy tag matches the category's own label, clear redundant tag
    if (tagStr && tagStr === hitByCat.label) return { category: hitByCat.id, tag: '' }
    // If rawCategory is 'other' and rawTag matches an existing first-class category label, promote it cleanly
    if (hitByCat.id === 'other' && tagStr) {
      const hitByTag = findCategoryInList(tagStr, list)
      if (hitByTag && hitByTag.id !== 'other') return { category: hitByTag.id, tag: '' }
    }
    return { category: hitByCat.id, tag: tagStr }
  }
  if (tagStr) {
    const hitByTag = findCategoryInList(tagStr, list)
    if (hitByTag) return { category: hitByTag.id, tag: '' }
  }
  // If user/AI passed an unknown Chinese label directly into category, keep as custom tag (or host may auto-create)
  if (catStr && !tagStr) {
    return { category: 'other', tag: catStr.slice(0, 8) }
  }
  return { category: 'other', tag: tagStr }
}

export function resolveCategoryMeta(rem, categories = REMINDER_CATEGORIES) {
  const list = getCategoryList(categories)
  const fallback = list.find(c => c.id === 'other') || OTHER_FALLBACK
  let cat = list.find(c => c.id === rem?.category) || null
  const customTag = typeof rem?.tag === 'string' ? rem.tag.trim().slice(0, 8) : ''
  if (!cat && customTag) {
    cat = findCategoryInList(customTag, list)
  }
  if (!cat) cat = fallback
  return {
    id: cat.id,
    label: cat.label,
    tag: customTag === cat.label ? '' : customTag,
    displayTag: (customTag && customTag !== cat.label) ? customTag : cat.label,
    color: cat.color,
    darkColor: cat.darkColor,
  }
}

const WEEKDAY_NAMES = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

function pad2(n) {
  return String(n).padStart(2, '0')
}

export function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

export function dateKeyParts(dateKey) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || '').trim())
  if (!m) return null
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return null
  return { year, month, day }
}

export function dayOfWeekForKey(dateKey) {
  const p = dateKeyParts(dateKey)
  if (!p) return 0
  return new Date(Date.UTC(p.year, p.month - 1, p.day)).getUTCDay()
}

function normalizeTime(raw) {
  const s = String(raw || '').trim()
  if (!s) return ''
  const m = /^(\d{1,2}):(\d{2})$/.exec(s)
  if (!m) return ''
  const hh = Number(m[1])
  const mm = Number(m[2])
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return ''
  return `${pad2(hh)}:${pad2(mm)}`
}

/**
 * Normalize & validate one reminder object.
 */
export function normalizeReminder(raw, todayKey = formatCstDateParts(Date.now()).dateKey, options = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const title = typeof src.title === 'string' ? src.title.trim().slice(0, 80) : ''
  if (!title) throw new Error('提醒标题不能为空')

  const type = REMINDER_TYPES.includes(src.type) ? src.type : 'once'
  const todayParts = dateKeyParts(todayKey) || { year: 2026, month: 12, day: 7 }

  let date = ''
  let dayOfMonth = null
  let daysOfWeek = []
  let month = null
  let day = null

  if (type === 'once') {
    const candidate = typeof src.date === 'string' && dateKeyParts(src.date) ? src.date.trim() : todayKey
    date = candidate
  } else if (type === 'monthly') {
    const d = Math.round(Number(src.dayOfMonth ?? src.day ?? todayParts.day))
    dayOfMonth = Number.isFinite(d) ? Math.max(1, Math.min(31, d)) : todayParts.day
  } else if (type === 'weekly') {
    const arr = Array.isArray(src.daysOfWeek) ? src.daysOfWeek : []
    const cleaned = [...new Set(arr.map(v => Math.round(Number(v))).filter(v => Number.isFinite(v) && v >= 0 && v <= 6))].sort((a, b) => a - b)
    daysOfWeek = cleaned.length > 0 ? cleaned : [dayOfWeekForKey(todayKey)]
  } else if (type === 'yearly') {
    const m = Math.round(Number(src.month ?? todayParts.month))
    const d = Math.round(Number(src.day ?? todayParts.day))
    month = Number.isFinite(m) ? Math.max(1, Math.min(12, m)) : todayParts.month
    day = Number.isFinite(d) ? Math.max(1, Math.min(31, d)) : todayParts.day
  }

  const leadRaw = Math.round(Number(src.leadDays ?? 0))
  const leadDays = Number.isFinite(leadRaw) ? Math.max(0, Math.min(14, leadRaw)) : 0
  const catOpt = Array.isArray(options) ? options : options?.categories
  const { category, tag } = normalizeCategoryInput(src.category, src.tag, catOpt)
  const completedDates = Array.isArray(src.completedDates)
    ? [...new Set(src.completedDates.filter(k => typeof k === 'string' && dateKeyParts(k)))].slice(-60)
    : []

  const now = Date.now()
  const preserveUpdatedAt = Boolean(options?.preserveUpdatedAt)
  const caldavUid = typeof src.caldavUid === 'string' && src.caldavUid.trim() !== '' ? src.caldavUid.trim() : undefined
  return {
    id: typeof src.id === 'string' && src.id.trim() !== ''
      ? src.id.trim()
      : `rem_${randomBytes(4).toString('hex')}`,
    title,
    type,
    category,
    tag,
    date,
    dayOfMonth,
    daysOfWeek,
    month,
    day,
    time: normalizeTime(src.time),
    leadDays,
    note: typeof src.note === 'string' ? src.note.trim().slice(0, 200) : '',
    enabled: src.enabled !== false,
    completedDates,
    source: src.source === 'ai' ? 'ai' : 'user',
    ...(caldavUid ? { caldavUid } : {}),
    createdAt: typeof src.createdAt === 'number' ? src.createdAt : now,
    updatedAt: preserveUpdatedAt && typeof src.updatedAt === 'number' && src.updatedAt > 0 ? src.updatedAt : now,
  }
}

/** Human-readable recurrence rule label in Chinese. */
export function formatRuleLabel(rem) {
  if (!rem) return ''
  if (rem.type === 'once') return rem.date || '特定日'
  if (rem.type === 'daily') return '每日'
  if (rem.type === 'monthly') return `每月 ${rem.dayOfMonth} 日`
  if (rem.type === 'yearly') return `每年 ${rem.month} 月 ${rem.day} 日`
  if (rem.type === 'weekly') {
    const list = (rem.daysOfWeek || []).map(d => WEEKDAY_NAMES[d] || '').filter(Boolean)
    return list.length === 7 ? '每日' : `每${list.join('、').replace(/周/g, '') ? '周' + list.map(s => s.slice(1)).join('、') : '周'}`
  }
  return ''
}

/** Check whether a reminder falls on a specific YYYY-MM-DD dateKey. */
export function reminderOccursOnDate(rem, dateKey) {
  if (!rem || rem.enabled === false) return false
  const p = dateKeyParts(dateKey)
  if (!p) return false
  if (rem.type === 'once') return rem.date === dateKey
  if (rem.type === 'daily') return true
  if (rem.type === 'weekly') return Array.isArray(rem.daysOfWeek) && rem.daysOfWeek.includes(dayOfWeekForKey(dateKey))
  if (rem.type === 'monthly') {
    const maxDay = daysInMonth(p.year, p.month)
    const effective = Math.min(rem.dayOfMonth || 1, maxDay)
    return p.day === effective
  }
  if (rem.type === 'yearly') {
    if (p.month !== rem.month) return false
    const maxDay = daysInMonth(p.year, p.month)
    const effective = Math.min(rem.day || 1, maxDay)
    return p.day === effective
  }
  return false
}

/** Find the next occurrence YYYY-MM-DD on or after `fromDateKey` (up to 370 days ahead). */
export function nextOccurrenceFrom(rem, fromDateKey) {
  if (!rem || rem.enabled === false) return null
  if (rem.type === 'once') {
    if (!rem.date) return null
    return rem.date >= fromDateKey ? rem.date : null
  }
  for (let offset = 0; offset <= 370; offset++) {
    const candidate = addDaysToKey(fromDateKey, offset)
    if (reminderOccursOnDate(rem, candidate)) return candidate
  }
  return null
}

/** Sort occurrences by dateKey ascending, then time ascending (timed before all-day? or all-day then time). */
function compareOccurrences(a, b) {
  if (a.dateKey !== b.dateKey) return a.dateKey.localeCompare(b.dateKey)
  if (a.time && b.time && a.time !== b.time) return a.time.localeCompare(b.time)
  if (a.time && !b.time) return -1
  if (!a.time && b.time) return 1
  return a.title.localeCompare(b.title, 'zh-CN')
}

/**
 * Build all occurrences of enabled reminders in a given calendar month (year, month 1..12).
 */
export function buildMonthOverview(reminders, year, month, todayKey, categories = REMINDER_CATEGORIES) {
  const totalDays = daysInMonth(year, month)
  const firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const byDate = {}
  const occurrences = []

  for (let d = 1; d <= totalDays; d++) {
    const dateKey = `${year}-${pad2(month)}-${pad2(d)}`
    const dayItems = []
    for (const rem of reminders) {
      if (!reminderOccursOnDate(rem, dateKey)) continue
      const completed = Array.isArray(rem.completedDates) && rem.completedDates.includes(dateKey)
      const cat = resolveCategoryMeta(rem, categories)
      const occ = {
        id: rem.id,
        title: rem.title,
        type: rem.type,
        category: cat.id,
        tag: cat.tag,
        categoryLabel: cat.displayTag,
        categoryColor: cat.color,
        categoryDarkColor: cat.darkColor,
        ruleLabel: formatRuleLabel(rem),
        dateKey,
        day: d,
        time: rem.time || '',
        note: rem.note || '',
        leadDays: rem.leadDays || 0,
        completed,
        source: rem.source || 'user',
        daysUntil: dayDiff(todayKey, dateKey),
      }
      dayItems.push(occ)
      occurrences.push(occ)
    }
    if (dayItems.length > 0) {
      dayItems.sort(compareOccurrences)
      byDate[dateKey] = dayItems
    }
  }

  occurrences.sort(compareOccurrences)
  return {
    year,
    month,
    totalDays,
    firstDayOfWeek: firstDow,
    todayKey,
    occurrences,
    byDate,
    totalCount: occurrences.length,
    pendingCount: occurrences.filter(o => !o.completed).length,
  }
}

/**
 * Compute top-bar reminder summary + today's & upcoming active reminders + current month overview.
 */
export function computeReminderView(reminders, nowMs = Date.now(), targetYear = null, targetMonth = null, categories = REMINDER_CATEGORIES) {
  const catList = getCategoryList(categories)
  const todayCst = formatCstDateParts(nowMs)
  const todayKey = todayCst.dateKey
  const viewYear = Number.isFinite(Number(targetYear)) && Number(targetYear) >= 1970 ? Number(targetYear) : todayCst.year
  const viewMonth = Number.isFinite(Number(targetMonth)) && Number(targetMonth) >= 1 && Number(targetMonth) <= 12
    ? Number(targetMonth)
    : todayCst.month

  const list = Array.isArray(reminders) ? reminders : []
  const enriched = list.map(rem => {
    const nextDate = nextOccurrenceFrom(rem, todayKey)
    const daysUntil = nextDate ? dayDiff(todayKey, nextDate) : null
    const nextCompleted = nextDate ? (rem.completedDates || []).includes(nextDate) : false
    const cat = resolveCategoryMeta(rem, catList)
    return {
      ...rem,
      category: cat.id,
      tag: cat.tag,
      categoryLabel: cat.displayTag,
      categoryColor: cat.color,
      categoryDarkColor: cat.darkColor,
      ruleLabel: formatRuleLabel(rem),
      nextDate,
      daysUntil,
      nextCompleted,
    }
  })

  // Active items for today, upcoming window (within leadDays or next 2 days), and recent overdue once-items (past 7 days)
  const todayItems = []
  const upcomingItems = []
  const overdueItems = []

  for (const rem of enriched) {
    if (!rem.enabled) continue
    if (rem.type === 'once' && rem.date && rem.date < todayKey) {
      const daysOverdue = dayDiff(rem.date, todayKey)
      const doneOnDate = Array.isArray(rem.completedDates) && rem.completedDates.includes(rem.date)
      if (!doneOnDate && daysOverdue >= 1 && daysOverdue <= 7) {
        overdueItems.push({
          id: rem.id,
          title: rem.title,
          type: rem.type,
          category: rem.category,
          tag: rem.tag,
          categoryLabel: rem.categoryLabel,
          categoryColor: rem.categoryColor,
          categoryDarkColor: rem.categoryDarkColor,
          ruleLabel: rem.ruleLabel,
          dateKey: rem.date,
          time: rem.time || '',
          note: rem.note || '',
          daysOverdue,
          completed: false,
          source: rem.source || 'user',
        })
      }
      continue
    }
    if (!rem.nextDate || rem.daysUntil === null) continue
    if (rem.daysUntil === 0) {
      todayItems.push({
        id: rem.id,
        title: rem.title,
        type: rem.type,
        category: rem.category,
        tag: rem.tag,
        categoryLabel: rem.categoryLabel,
        categoryColor: rem.categoryColor,
        categoryDarkColor: rem.categoryDarkColor,
        ruleLabel: rem.ruleLabel,
        dateKey: rem.nextDate,
        time: rem.time || '',
        note: rem.note || '',
        daysUntil: 0,
        completed: rem.nextCompleted,
      })
    } else {
      const windowDays = Math.max(rem.leadDays || 0, 2)
      if (rem.daysUntil > 0 && rem.daysUntil <= windowDays && !rem.nextCompleted) {
        upcomingItems.push({
          id: rem.id,
          title: rem.title,
          type: rem.type,
          category: rem.category,
          tag: rem.tag,
          categoryLabel: rem.categoryLabel,
          categoryColor: rem.categoryColor,
          categoryDarkColor: rem.categoryDarkColor,
          ruleLabel: rem.ruleLabel,
          dateKey: rem.nextDate,
          time: rem.time || '',
          note: rem.note || '',
          daysUntil: rem.daysUntil,
          completed: false,
        })
      }
    }
  }

  todayItems.sort(compareOccurrences)
  upcomingItems.sort((a, b) => (a.daysUntil - b.daysUntil) || compareOccurrences(a, b))
  overdueItems.sort((a, b) => (a.daysOverdue - b.daysOverdue) || compareOccurrences(a, b))

  const monthOverview = buildMonthOverview(list, viewYear, viewMonth, todayKey, catList)

  // Choose concise top-bar spotlight item
  const pendingToday = todayItems.filter(i => !i.completed)
  let topBar = null
  if (pendingToday.length > 0) {
    const first = pendingToday[0]
    topBar = {
      kind: 'today',
      urgent: true,
      item: first,
      prefix: first.time ? `今 ${first.time}` : '今日',
      title: first.title,
      extraCount: pendingToday.length - 1,
      monthPendingCount: monthOverview.pendingCount,
    }
  } else if (upcomingItems.length > 0) {
    const first = upcomingItems[0]
    const prefix = first.daysUntil === 1
      ? (first.time ? `明 ${first.time}` : '明日')
      : `${first.daysUntil}天后`
    topBar = {
      kind: 'upcoming',
      urgent: first.daysUntil === 1,
      item: first,
      prefix,
      title: first.title,
      extraCount: upcomingItems.length - 1,
      monthPendingCount: monthOverview.pendingCount,
    }
  } else if (monthOverview.pendingCount > 0) {
    topBar = {
      kind: 'month',
      urgent: false,
      item: null,
      prefix: '本月',
      title: `${monthOverview.pendingCount} 项提醒`,
      extraCount: 0,
      monthPendingCount: monthOverview.pendingCount,
    }
  } else {
    topBar = {
      kind: 'empty',
      urgent: false,
      item: null,
      prefix: '',
      title: '提醒',
      extraCount: 0,
      monthPendingCount: 0,
    }
  }

  return {
    todayKey,
    categories: catList,
    items: enriched,
    todayItems,
    upcomingItems,
    overdueItems,
    monthOverview,
    topBar,
  }
}

/** Find a reminder by exact id or fuzzy title match (helpful for AI chat edits). */
export function findReminder(list, { id, matchTitle }) {
  if (typeof id === 'string' && id.trim() !== '') {
    const hit = list.find(r => r.id === id.trim())
    if (hit) return hit
  }
  if (typeof matchTitle === 'string' && matchTitle.trim() !== '') {
    const q = matchTitle.trim().toLowerCase()
    const exact = list.find(r => r.title.toLowerCase() === q)
    if (exact) return exact
    const partial = list.find(r => r.title.toLowerCase().includes(q) || q.includes(r.title.toLowerCase()))
    if (partial) return partial
  }
  return null
}

const CN_DOW_CHAR = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }
const CN_NUM_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

export function parseCnOrArabicInt(raw) {
  const s = String(raw || '').trim()
  if (/^\d+$/.test(s)) return Number(s)
  if (s === '十') return 10
  if (/^十[一二三四五六七八九]$/.test(s)) return 10 + CN_NUM_DIGIT[s[1]]
  if (/^[一二三]十$/.test(s)) return CN_NUM_DIGIT[s[0]] * 10
  if (/^[一二三]十[一二三四五六七八九]$/.test(s)) return CN_NUM_DIGIT[s[0]] * 10 + CN_NUM_DIGIT[s[2]]
  if (s.length === 1 && CN_NUM_DIGIT[s] !== undefined) return CN_NUM_DIGIT[s]
  return NaN
}

function nextWeekdayDateKey(todayKey, targetDow, nextWeek = false) {
  const curDow = dayOfWeekForKey(todayKey)
  const monCur = curDow === 0 ? 7 : curDow
  const monTarget = targetDow === 0 ? 7 : targetDow
  const delta = nextWeek ? (7 - monCur + monTarget) : (monTarget - monCur)
  return addDaysToKey(todayKey, delta)
}

/**
 * Parse a quick-add text string with optional Chinese natural-language date/recurrence/time/#tag.
 * Supports Arabic & Chinese numerals (e.g. 十五号 / 下午三点半), 本周/下周X, 今天/明天/后天/大后天,
 * and allows opting out via `disableNaturalLanguage: true` when literal text conflicts with date words.
 */
export function parseQuickReminderInput(rawText, {
  anchorDateKey,
  todayKey = formatCstDateParts(Date.now()).dateKey,
  fallbackType = 'once',
  fallbackCategory = 'work',
  categories = REMINDER_CATEGORIES,
  disableNaturalLanguage = false,
} = {}) {
  const original = String(rawText || '').trim()
  const anchor = dateKeyParts(anchorDateKey) ? anchorDateKey : todayKey
  const anchorParts = dateKeyParts(anchor) || { year: 2026, month: 12, day: 7 }
  const anchorDow = dayOfWeekForKey(anchor)

  let text = original
  let parsed = false
  const detectedTokens = []

  // Base fallback strictly follows selected anchor date + dropdown repeat mode
  let category = fallbackCategory || 'other'
  let tag = ''
  let newCategoryLabel = ''
  let type = REMINDER_TYPES.includes(fallbackType) ? fallbackType : 'once'
  let date = type === 'once' ? anchor : undefined
  let dayOfMonth = type === 'monthly' ? anchorParts.day : undefined
  let daysOfWeek = type === 'weekly' ? [anchorDow] : undefined
  let month = type === 'yearly' ? anchorParts.month : undefined
  let day = type === 'yearly' ? anchorParts.day : undefined
  let time = ''

  if (disableNaturalLanguage) {
    return {
      title: original,
      type,
      category,
      tag,
      date,
      dayOfMonth,
      daysOfWeek,
      month,
      day,
      time,
      parsed: false,
      detectedTokens: [],
    }
  }

  const consume = (m, label) => {
    text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.trim()
    parsed = true
    if (label) detectedTokens.push(label)
  }

  // 1) Optional #category or ＃customTag (auto-resolves against live dynamic categories)
  const hashMatch = /[#＃]([^\s#＃]{1,8})/.exec(text)
  if (hashMatch) {
    const rawHash = hashMatch[1].trim()
    const matched = findCategoryInList(rawHash, categories)
    if (matched) {
      category = matched.id
      tag = ''
    } else {
      category = 'other'
      tag = rawHash.slice(0, 8)
      newCategoryLabel = rawHash.slice(0, 8)
    }
    consume(hashMatch, `#${hashMatch[1]}`)
  }

  // 2) Optional natural-language recurrence or date (Arabic or Chinese numerals)
  const NUM = '(?:\\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])'
  const mYearly = new RegExp(`每年\\s*(${NUM})\\s*月\\s*(${NUM})\\s*[号日]?`).exec(text)
  const mMonthly = !mYearly && new RegExp(`每月\\s*(${NUM})\\s*[号日]?`).exec(text)
  const mWeekly = !mYearly && !mMonthly && /每(?:周|星期|礼拜)\s*([一二三四五六日天](?:[\s、,，和与]*[一二三四五六日天])*)/.exec(text)
  const mDaily = !mYearly && !mMonthly && !mWeekly && /每[天日]/.exec(text)
  const mFullDate = !mYearly && !mMonthly && !mWeekly && !mDaily && /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[号日]?/.exec(text)
  const mMonthDay = !mYearly && !mMonthly && !mWeekly && !mDaily && !mFullDate && new RegExp(`(${NUM})月(${NUM})[号日]`).exec(text)
  const mWeekRel = !mYearly && !mMonthly && !mWeekly && !mDaily && !mFullDate && !mMonthDay && /(下|本|这)(?:周|星期|礼拜)([一二三四五六日天])/.exec(text)
  const mRelDay = !mYearly && !mMonthly && !mWeekly && !mDaily && !mFullDate && !mMonthDay && !mWeekRel && /(大后天|今天|今日|明天|明日|后天)/.exec(text)

  if (mYearly) {
    const mm = parseCnOrArabicInt(mYearly[1])
    const dd = parseCnOrArabicInt(mYearly[2])
    if (Number.isFinite(mm) && Number.isFinite(dd) && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      type = 'yearly'
      month = mm
      day = dd
      date = undefined; dayOfMonth = undefined; daysOfWeek = undefined
      consume(mYearly, mYearly[0])
    }
  } else if (mMonthly) {
    const dd = parseCnOrArabicInt(mMonthly[1])
    if (Number.isFinite(dd) && dd >= 1 && dd <= 31) {
      type = 'monthly'
      dayOfMonth = dd
      date = undefined; daysOfWeek = undefined; month = undefined; day = undefined
      consume(mMonthly, mMonthly[0])
    }
  } else if (mWeekly) {
    const dows = [...new Set([...mWeekly[1]].map(ch => CN_DOW_CHAR[ch]).filter(v => v !== undefined))].sort((a, b) => a - b)
    if (dows.length > 0) {
      type = 'weekly'
      daysOfWeek = dows
      date = undefined; dayOfMonth = undefined; month = undefined; day = undefined
      consume(mWeekly, mWeekly[0])
    }
  } else if (mDaily) {
    type = 'daily'
    date = undefined; dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
    consume(mDaily, mDaily[0])
  } else if (mFullDate) {
    const cand = `${mFullDate[1]}-${pad2(Number(mFullDate[2]))}-${pad2(Number(mFullDate[3]))}`
    if (dateKeyParts(cand)) {
      type = 'once'
      date = cand
      dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
      consume(mFullDate, mFullDate[0])
    }
  } else if (mMonthDay) {
    const mm = parseCnOrArabicInt(mMonthDay[1])
    const dd = parseCnOrArabicInt(mMonthDay[2])
    if (Number.isFinite(mm) && Number.isFinite(dd)) {
      const cand = `${anchorParts.year}-${pad2(mm)}-${pad2(dd)}`
      if (dateKeyParts(cand)) {
        type = 'once'
        date = cand
        dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
        consume(mMonthDay, mMonthDay[0])
      }
    }
  } else if (mWeekRel) {
    const targetDow = CN_DOW_CHAR[mWeekRel[2]]
    if (targetDow !== undefined) {
      type = 'once'
      date = nextWeekdayDateKey(todayKey, targetDow, mWeekRel[1] === '下')
      dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
      consume(mWeekRel, mWeekRel[0])
    }
  } else if (mRelDay) {
    const offset = mRelDay[1] === '大后天' ? 3 : (mRelDay[1] === '后天' ? 2 : (/^明/.test(mRelDay[1]) ? 1 : 0))
    type = 'once'
    date = addDaysToKey(todayKey, offset)
    dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
    consume(mRelDay, mRelDay[0])
  }

  // 3) Optional time (Arabic or Chinese numerals: 9:00, 15:30, 下午三点半, 上午9点15, 晚上8点)
  const adjustHour = (hh, meridiem) => {
    let h = hh
    if ((meridiem === '下午' || meridiem === '晚上' || meridiem === '晚') && h >= 1 && h <= 11) h += 12
    if (meridiem === '中午' && h >= 1 && h <= 5) h += 12
    return h
  }
  const mColon = /(上午|早上|中午|下午|晚上|晚)?\s*(\d{1,2})[:：](\d{2})/.exec(text)
  const mDian = !mColon && new RegExp(`(上午|早上|中午|下午|晚上|晚)?\\s*(${NUM})点(?:(半)|(${NUM})分?)?`).exec(text)
  if (mColon) {
    const hh = adjustHour(Number(mColon[2]), mColon[1] || '')
    const mm = Number(mColon[3])
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      time = `${pad2(hh)}:${pad2(mm)}`
      consume(mColon, mColon[0])
    }
  } else if (mDian) {
    const rawH = parseCnOrArabicInt(mDian[2])
    const rawM = mDian[3] === '半' ? 30 : (mDian[4] ? parseCnOrArabicInt(mDian[4]) : 0)
    if (Number.isFinite(rawH) && Number.isFinite(rawM)) {
      const hh = adjustHour(rawH, mDian[1] || '')
      if (hh >= 0 && hh <= 23 && rawM >= 0 && rawM <= 59) {
        time = `${pad2(hh)}:${pad2(rawM)}`
        consume(mDian, mDian[0])
      }
    }
  }

  const title = text.replace(/^[\s,，、·:：-]+|[\s,，、·:：-]+$/g, '').replace(/\s{2,}/g, ' ') || original
  return {
    title,
    type,
    category,
    tag,
    newCategoryLabel,
    date,
    dayOfMonth,
    daysOfWeek,
    month,
    day,
    time,
    parsed,
    detectedTokens,
  }
}
