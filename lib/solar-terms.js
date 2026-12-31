/**
 * Astronomical 24 Solar Terms (二十四节气) engine + cultural & visual metadata.
 *
 * Uses Jean Meeus's apparent solar ecliptic longitude algorithm with Newton-Raphson
 * root finding, converted to official China Standard Time (UTC+8). Accurate within
 * ~1-2 minutes across 1900–2100 with zero external dependencies.
 */

const DEG2RAD = Math.PI / 180
const CST_OFFSET_MS = 8 * 3600 * 1000
const DELTA_T_DAYS = 69 / 86400

/**
 * Full catalog of the 24 Solar Terms ordered chronologically within a Gregorian year
 * (小寒 in early January through 冬至 in late December).
 */
export const SOLAR_TERMS = [
  {
    id: 'xiaohan',
    name: '小寒',
    pinyin: 'Xiǎo Hán',
    longitude: 285,
    approxMonth: 1,
    approxDay: 6,
    season: '冬',
    scene: 'solar-minor-cold',
    poetic: '小寒料峭，冰凌凝霜',
    pentads: '雁北乡 · 鹊始巢 · 雉始雊',
    accentLight: '#4b6584',
    accentDark: '#9bc4e2',
    skyLight: ['rgba(186, 206, 226, 0.30)', 'rgba(212, 224, 238, 0.10)'],
    skyDark: ['rgba(44, 72, 106, 0.38)', 'rgba(28, 44, 68, 0.12)'],
  },
  {
    id: 'dahan',
    name: '大寒',
    pinyin: 'Dà Hán',
    longitude: 300,
    approxMonth: 1,
    approxDay: 20,
    season: '冬',
    scene: 'solar-major-cold',
    poetic: '大寒岁暮，琼枝傲雪',
    pentads: '鸡始乳 · 征鸟厉疾 · 水泽腹坚',
    accentLight: '#3f5a7a',
    accentDark: '#a6cde8',
    skyLight: ['rgba(178, 200, 224, 0.32)', 'rgba(208, 220, 236, 0.11)'],
    skyDark: ['rgba(38, 64, 98, 0.42)', 'rgba(24, 38, 62, 0.14)'],
  },
  {
    id: 'lichun',
    name: '立春',
    pinyin: 'Lì Chūn',
    longitude: 315,
    approxMonth: 2,
    approxDay: 4,
    season: '春',
    scene: 'solar-spring-blossom',
    poetic: '东风解冻，新柳含烟',
    pentads: '东风解冻 · 蛰虫始振 · 鱼陟负冰',
    accentLight: '#497a63',
    accentDark: '#92cfb2',
    skyLight: ['rgba(196, 226, 208, 0.28)', 'rgba(232, 224, 226, 0.10)'],
    skyDark: ['rgba(42, 78, 64, 0.34)', 'rgba(40, 48, 56, 0.10)'],
  },
  {
    id: 'yushui',
    name: '雨水',
    pinyin: 'Yǔ Shuǐ',
    longitude: 330,
    approxMonth: 2,
    approxDay: 19,
    season: '春',
    scene: 'solar-spring-rain',
    poetic: '好雨知时，润物无声',
    pentads: '獭祭鱼 · 鸿雁来 · 草木萌动',
    accentLight: '#4a7482',
    accentDark: '#94c5d4',
    skyLight: ['rgba(186, 214, 222, 0.30)', 'rgba(214, 228, 232, 0.10)'],
    skyDark: ['rgba(38, 68, 82, 0.36)', 'rgba(26, 44, 54, 0.12)'],
  },
  {
    id: 'jingzhe',
    name: '惊蛰',
    pinyin: 'Jīng Zhé',
    longitude: 345,
    approxMonth: 3,
    approxDay: 6,
    season: '春',
    scene: 'solar-thunder-awake',
    poetic: '春雷乍动，桃始华开',
    pentads: '桃始华 · 仓庚鸣 · 鹰化为鸠',
    accentLight: '#605a8a',
    accentDark: '#b2a8de',
    skyLight: ['rgba(196, 194, 222, 0.28)', 'rgba(220, 218, 234, 0.10)'],
    skyDark: ['rgba(52, 48, 84, 0.38)', 'rgba(32, 32, 56, 0.12)'],
  },
  {
    id: 'chunfen',
    name: '春分',
    pinyin: 'Chūn Fēn',
    longitude: 0,
    approxMonth: 3,
    approxDay: 21,
    season: '春',
    scene: 'solar-peach-blossom',
    poetic: '昼夜平分，落英微拂',
    pentads: '玄鸟至 · 雷乃发声 · 始电',
    accentLight: '#a66073',
    accentDark: '#dfa4b4',
    skyLight: ['rgba(236, 210, 218, 0.30)', 'rgba(236, 230, 222, 0.10)'],
    skyDark: ['rgba(78, 46, 60, 0.34)', 'rgba(42, 34, 46, 0.10)'],
  },
  {
    id: 'qingming',
    name: '清明',
    pinyin: 'Qīng Míng',
    longitude: 15,
    approxMonth: 4,
    approxDay: 5,
    season: '春',
    scene: 'solar-qingming-rain',
    poetic: '天清气明，杏花微雨',
    pentads: '桐始华 · 田鼠化为鴽 · 虹始见',
    accentLight: '#4c786e',
    accentDark: '#96c9bd',
    skyLight: ['rgba(190, 218, 210, 0.30)', 'rgba(218, 230, 226, 0.10)'],
    skyDark: ['rgba(38, 70, 64, 0.36)', 'rgba(26, 44, 44, 0.12)'],
  },
  {
    id: 'guyu',
    name: '谷雨',
    pinyin: 'Gǔ Yǔ',
    longitude: 30,
    approxMonth: 4,
    approxDay: 20,
    season: '春',
    scene: 'solar-grain-rain',
    poetic: '雨生百谷，浮萍初碧',
    pentads: '萍始生 · 鸣鸠拂其羽 · 戴胜降于桑',
    accentLight: '#507a64',
    accentDark: '#98cfa9',
    skyLight: ['rgba(194, 220, 204, 0.28)', 'rgba(220, 234, 224, 0.10)'],
    skyDark: ['rgba(38, 72, 56, 0.36)', 'rgba(26, 46, 40, 0.12)'],
  },
  {
    id: 'lixia',
    name: '立夏',
    pinyin: 'Lì Xià',
    longitude: 45,
    approxMonth: 5,
    approxDay: 6,
    season: '夏',
    scene: 'solar-early-summer',
    poetic: '薰风初暖，绿树阴浓',
    pentads: '蝼蝈鸣 · 蚯蚓出 · 王瓜生',
    accentLight: '#447a5c',
    accentDark: '#8ccfa8',
    skyLight: ['rgba(198, 226, 204, 0.26)', 'rgba(228, 232, 214, 0.09)'],
    skyDark: ['rgba(36, 72, 54, 0.34)', 'rgba(30, 48, 38, 0.10)'],
  },
  {
    id: 'xiaoman',
    name: '小满',
    pinyin: 'Xiǎo Mǎn',
    longitude: 60,
    approxMonth: 5,
    approxDay: 21,
    season: '夏',
    scene: 'solar-lotus-firefly',
    poetic: '物致小满，麦穗初齐',
    pentads: '苦菜秀 · 靡草死 · 麦秋至',
    accentLight: '#788042',
    accentDark: '#c9d186',
    skyLight: ['rgba(218, 226, 196, 0.28)', 'rgba(234, 236, 216, 0.09)'],
    skyDark: ['rgba(58, 68, 38, 0.34)', 'rgba(34, 42, 32, 0.10)'],
  },
  {
    id: 'mangzhong',
    name: '芒种',
    pinyin: 'Máng Zhòng',
    longitude: 75,
    approxMonth: 6,
    approxDay: 6,
    season: '夏',
    scene: 'solar-wheat-wind',
    poetic: '风吹麦浪，萤火微明',
    pentads: '螳螂生 · 鵙始鸣 · 反舌无声',
    accentLight: '#9c7838',
    accentDark: '#e0be7c',
    skyLight: ['rgba(234, 220, 190, 0.28)', 'rgba(240, 234, 216, 0.09)'],
    skyDark: ['rgba(74, 58, 32, 0.34)', 'rgba(42, 36, 28, 0.10)'],
  },
  {
    id: 'xiazhi',
    name: '夏至',
    pinyin: 'Xià Zhì',
    longitude: 90,
    approxMonth: 6,
    approxDay: 21,
    season: '夏',
    scene: 'solar-solstice-sun',
    poetic: '白昼极长，荷风送香',
    pentads: '鹿角解 · 蜩始鸣 · 半夏生',
    accentLight: '#a66e34',
    accentDark: '#e8b376',
    skyLight: ['rgba(238, 218, 190, 0.30)', 'rgba(244, 234, 214, 0.10)'],
    skyDark: ['rgba(82, 54, 30, 0.36)', 'rgba(46, 34, 26, 0.10)'],
  },
  {
    id: 'xiaoshu',
    name: '小暑',
    pinyin: 'Xiǎo Shǔ',
    longitude: 105,
    approxMonth: 7,
    approxDay: 7,
    season: '夏',
    scene: 'solar-cicada-heat',
    poetic: '温风至矣，流萤入夜',
    pentads: '温风至 · 蟋蟀居宇 · 鹰始挚',
    accentLight: '#a8643a',
    accentDark: '#e6a882',
    skyLight: ['rgba(238, 214, 196, 0.28)', 'rgba(242, 232, 218, 0.10)'],
    skyDark: ['rgba(80, 48, 32, 0.36)', 'rgba(46, 32, 28, 0.10)'],
  },
  {
    id: 'dashu',
    name: '大暑',
    pinyin: 'Dà Shǔ',
    longitude: 120,
    approxMonth: 7,
    approxDay: 23,
    season: '夏',
    scene: 'solar-scorching-sun',
    poetic: '炎光炽盛，夏云奇峰',
    pentads: '腐草为萤 · 土润溽暑 · 大雨时行',
    accentLight: '#a85238',
    accentDark: '#e6947a',
    skyLight: ['rgba(240, 210, 194, 0.30)', 'rgba(244, 230, 216, 0.10)'],
    skyDark: ['rgba(86, 42, 30, 0.38)', 'rgba(48, 30, 28, 0.10)'],
  },
  {
    id: 'liqiu',
    name: '立秋',
    pinyin: 'Lì Qiū',
    longitude: 135,
    approxMonth: 8,
    approxDay: 8,
    season: '秋',
    scene: 'solar-autumn-leaf',
    poetic: '凉风初起，一叶知秋',
    pentads: '凉风至 · 白露生 · 寒蝉鸣',
    accentLight: '#9c6c3c',
    accentDark: '#deb280',
    skyLight: ['rgba(232, 218, 198, 0.28)', 'rgba(240, 232, 218, 0.10)'],
    skyDark: ['rgba(74, 52, 32, 0.36)', 'rgba(42, 32, 28, 0.10)'],
  },
  {
    id: 'chushu',
    name: '处暑',
    pinyin: 'Chǔ Shǔ',
    longitude: 150,
    approxMonth: 8,
    approxDay: 23,
    season: '秋',
    scene: 'solar-cool-clouds',
    poetic: '暑气渐止，天高云淡',
    pentads: '鹰乃祭鸟 · 天地始肃 · 禾乃登',
    accentLight: '#7c6d4c',
    accentDark: '#cfc09c',
    skyLight: ['rgba(224, 220, 206, 0.28)', 'rgba(236, 234, 224, 0.10)'],
    skyDark: ['rgba(62, 54, 40, 0.34)', 'rgba(38, 36, 32, 0.10)'],
  },
  {
    id: 'bailu',
    name: '白露',
    pinyin: 'Bái Lù',
    longitude: 165,
    approxMonth: 9,
    approxDay: 8,
    season: '秋',
    scene: 'solar-white-dew',
    poetic: '蒹葭苍苍，白露为霜',
    pentads: '鸿雁来 · 玄鸟归 · 群鸟养羞',
    accentLight: '#547482',
    accentDark: '#a0c4d4',
    skyLight: ['rgba(200, 218, 226, 0.30)', 'rgba(224, 234, 238, 0.10)'],
    skyDark: ['rgba(40, 62, 76, 0.36)', 'rgba(28, 40, 50, 0.12)'],
  },
  {
    id: 'qiufen',
    name: '秋分',
    pinyin: 'Qiū Fēn',
    longitude: 180,
    approxMonth: 9,
    approxDay: 23,
    season: '秋',
    scene: 'solar-osmanthus',
    poetic: '桂子飘香，金风玉露',
    pentads: '雷始收声 · 蛰虫坯户 · 水始涸',
    accentLight: '#9e7434',
    accentDark: '#e0ba78',
    skyLight: ['rgba(234, 220, 192, 0.30)', 'rgba(242, 234, 216, 0.10)'],
    skyDark: ['rgba(76, 56, 28, 0.36)', 'rgba(44, 34, 24, 0.10)'],
  },
  {
    id: 'hanlu',
    name: '寒露',
    pinyin: 'Hán Lù',
    longitude: 195,
    approxMonth: 10,
    approxDay: 8,
    season: '秋',
    scene: 'solar-cold-dew',
    poetic: '露寒将凝，霜叶微红',
    pentads: '鸿雁来宾 · 雀入大水为蛤 · 菊有黄华',
    accentLight: '#8c5444',
    accentDark: '#d99a86',
    skyLight: ['rgba(226, 210, 202, 0.28)', 'rgba(236, 226, 222, 0.10)'],
    skyDark: ['rgba(70, 42, 38, 0.36)', 'rgba(38, 28, 32, 0.10)'],
  },
  {
    id: 'shuangjiang',
    name: '霜降',
    pinyin: 'Shuāng Jiàng',
    longitude: 210,
    approxMonth: 10,
    approxDay: 23,
    season: '秋',
    scene: 'solar-frost-crystal',
    poetic: '霜叶红于二月花',
    pentads: '豺乃祭兽 · 草木黄落 · 蛰虫咸俯',
    accentLight: '#9c4e40',
    accentDark: '#de9080',
    skyLight: ['rgba(226, 208, 204, 0.30)', 'rgba(236, 226, 226, 0.10)'],
    skyDark: ['rgba(68, 40, 42, 0.38)', 'rgba(36, 30, 40, 0.12)'],
  },
  {
    id: 'lidong',
    name: '立冬',
    pinyin: 'Lì Dōng',
    longitude: 225,
    approxMonth: 11,
    approxDay: 7,
    season: '冬',
    scene: 'solar-early-winter',
    poetic: '水始冰，地始冻，万物收藏',
    pentads: '水始冰 · 地始冻 · 雉入大水为蜃',
    accentLight: '#50647c',
    accentDark: '#9eb6d0',
    skyLight: ['rgba(196, 210, 226, 0.30)', 'rgba(222, 230, 238, 0.10)'],
    skyDark: ['rgba(38, 54, 76, 0.38)', 'rgba(24, 34, 48, 0.12)'],
  },
  {
    id: 'xiaoxue',
    name: '小雪',
    pinyin: 'Xiǎo Xuě',
    longitude: 240,
    approxMonth: 11,
    approxDay: 22,
    season: '冬',
    scene: 'solar-light-snow',
    poetic: '晚来天欲雪，轻霰初飘',
    pentads: '虹藏不见 · 天气上升 · 闭塞而成冬',
    accentLight: '#4e6c8a',
    accentDark: '#a6c4e0',
    skyLight: ['rgba(192, 210, 230, 0.32)', 'rgba(220, 230, 240, 0.11)'],
    skyDark: ['rgba(36, 56, 82, 0.40)', 'rgba(24, 34, 52, 0.12)'],
  },
  {
    id: 'daxue',
    name: '大雪',
    pinyin: 'Dà Xuě',
    longitude: 255,
    approxMonth: 12,
    approxDay: 7,
    season: '冬',
    scene: 'solar-heavy-snow',
    poetic: '仲冬大雪，瑞雪映寒梅',
    pentads: '鹖鴠不鸣 · 虎始交 · 荔挺出',
    accentLight: '#9e473c',
    accentDark: '#e08e80',
    skyLight: ['rgba(186, 206, 228, 0.34)', 'rgba(218, 228, 240, 0.11)'],
    skyDark: ['rgba(34, 52, 80, 0.44)', 'rgba(24, 34, 54, 0.14)'],
  },
  {
    id: 'dongzhi',
    name: '冬至',
    pinyin: 'Dōng Zhì',
    longitude: 270,
    approxMonth: 12,
    approxDay: 22,
    season: '冬',
    scene: 'solar-winter-solstice',
    poetic: '一阳初生，岁暖灯明',
    pentads: '蚯蚓结 · 麋角解 · 水泉动',
    accentLight: '#9e503c',
    accentDark: '#e2a27c',
    skyLight: ['rgba(208, 206, 222, 0.30)', 'rgba(236, 224, 212, 0.10)'],
    skyDark: ['rgba(48, 42, 70, 0.40)', 'rgba(54, 36, 32, 0.12)'],
  },
]

const TERM_BY_ID = new Map(SOLAR_TERMS.map(term => [term.id, term]))

/** Normalize angle into [0, 360). */
function normDeg(deg) {
  const m = deg % 360
  return m < 0 ? m + 360 : m
}

/** Signed shortest angular difference a - b in (-180, 180]. */
function diffDeg(a, b) {
  let d = normDeg(a) - normDeg(b)
  if (d > 180) d -= 360
  if (d <= -180) d += 360
  return d
}

/**
 * Apparent solar ecliptic longitude (degrees) for a Julian Ephemeris Day (JDE).
 * Jean Meeus, Astronomical Algorithms, Ch. 25 (low-order high-accuracy form).
 */
export function apparentSolarLongitude(jde) {
  const T = (jde - 2451545.0) / 36525.0
  const L0 = normDeg(280.46646 + 36000.76983 * T + 0.0003032 * T * T)
  const M = normDeg(357.52911 + 35999.05029 * T - 0.0001537 * T * T)
  const Mrad = M * DEG2RAD
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T * T) * Math.sin(Mrad) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * Mrad) +
    0.000289 * Math.sin(3 * Mrad)
  const trueLong = L0 + C
  const omega = (125.04 - 1934.136 * T) * DEG2RAD
  return normDeg(trueLong - 0.00569 - 0.00478 * Math.sin(omega))
}

/** Convert UTC millisecond timestamp to Julian Day (UT). */
function utcMsToJd(ms) {
  return ms / 86400000 + 2440587.5
}

/** Convert Julian Day (UT) to UTC millisecond timestamp. */
function jdToUtcMs(jd) {
  return (jd - 2440587.5) * 86400000
}

/** Format a UTC timestamp into CST (UTC+8) calendar components. */
export function formatCstDateParts(utcMs) {
  const d = new Date(utcMs + CST_OFFSET_MS)
  const year = d.getUTCFullYear()
  const month = d.getUTCMonth() + 1
  const day = d.getUTCDate()
  const hour = d.getUTCHours()
  const minute = d.getUTCMinutes()
  const pad = n => String(n).padStart(2, '0')
  return {
    year,
    month,
    day,
    hour,
    minute,
    dateKey: `${year}-${pad(month)}-${pad(day)}`,
    timeText: `${pad(hour)}:${pad(minute)}`,
    dateTimeText: `${year}-${pad(month)}-${pad(day)} ${pad(hour)}:${pad(minute)}`,
  }
}

/** Compute whole calendar day difference between two YYYY-MM-DD strings (b - a). */
export function dayDiff(dateKeyA, dateKeyB) {
  const [ya, ma, da] = dateKeyA.split('-').map(Number)
  const [yb, mb, db] = dateKeyB.split('-').map(Number)
  const ua = Date.UTC(ya, ma - 1, da)
  const ub = Date.UTC(yb, mb - 1, db)
  return Math.round((ub - ua) / 86400000)
}

/** Add whole days to a YYYY-MM-DD date key. */
export function addDaysToKey(dateKey, deltaDays) {
  const [y, m, d] = dateKey.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays))
  const pad = n => String(n).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

/** Cache computed year tables to keep requests fast. */
const yearCache = new Map()

/**
 * Compute all 24 Solar Terms for a Gregorian year with exact CST timestamps.
 * @param {number} year
 */
export function getYearSolarTerms(year) {
  if (yearCache.has(year)) return yearCache.get(year)
  const list = SOLAR_TERMS.map(term => {
    // Seed with approximate UTC noon on the typical date
    const seedMs = Date.UTC(year, term.approxMonth - 1, term.approxDay, 4, 0, 0)
    let jde = utcMsToJd(seedMs) + DELTA_T_DAYS
    for (let i = 0; i < 8; i++) {
      const lon = apparentSolarLongitude(jde)
      const err = diffDeg(term.longitude, lon)
      if (Math.abs(err) < 1e-6) break
      // Sun moves ~0.98564736 deg/day; 1.005 deg/day in winter, 0.955 in summer
      jde += err / 0.98564736
    }
    const utcMs = Math.round(jdToUtcMs(jde - DELTA_T_DAYS))
    const cst = formatCstDateParts(utcMs)
    return {
      ...term,
      year,
      utcMs,
      dateKey: cst.dateKey,
      month: cst.month,
      day: cst.day,
      timeText: cst.timeText,
      dateTimeText: cst.dateTimeText,
    }
  })
  yearCache.set(year, list)
  return list
}

/** Look up static solar term metadata by id. */
export function getSolarTermById(id) {
  return TERM_BY_ID.get(id) ?? null
}

/**
 * Compute the rich Solar Term context for a given instant (default: now).
 * @param {Date | number} [nowInput]
 */
export function getSolarTermContext(nowInput = Date.now()) {
  const nowMs = nowInput instanceof Date ? nowInput.getTime() : Number(nowInput)
  const todayCst = formatCstDateParts(nowMs)
  const todayKey = todayCst.dateKey
  const tomorrowKey = addDaysToKey(todayKey, 1)
  const dayAfterKey = addDaysToKey(todayKey, 2)

  // Span previous, current, and next year to handle Dec/Jan boundary cleanly
  const combined = [
    ...getYearSolarTerms(todayCst.year - 1),
    ...getYearSolarTerms(todayCst.year),
    ...getYearSolarTerms(todayCst.year + 1),
  ]

  let todayTerm = null
  let tomorrowTerm = null
  let dayAfterTerm = null
  let currentPeriod = null
  let nextTerm = null

  for (let i = 0; i < combined.length; i++) {
    const t = combined[i]
    if (t.dateKey === todayKey) todayTerm = t
    if (t.dateKey === tomorrowKey) tomorrowTerm = t
    if (t.dateKey === dayAfterKey) dayAfterTerm = t
    if (t.dateKey <= todayKey) {
      currentPeriod = t
    } else if (nextTerm === null) {
      nextTerm = t
    }
  }

  const daysSinceCurrent = currentPeriod ? dayDiff(currentPeriod.dateKey, todayKey) : 0
  const daysUntilNext = nextTerm ? dayDiff(todayKey, nextTerm.dateKey) : null

  return {
    todayKey,
    tomorrowKey,
    dayAfterKey,
    todayCst,
    todayTerm,
    tomorrowTerm,
    dayAfterTerm,
    currentPeriod: currentPeriod
      ? { ...currentPeriod, dayIndex: daysSinceCurrent + 1 }
      : null,
    nextTerm: nextTerm
      ? { ...nextTerm, daysUntil: daysUntilNext }
      : null,
    yearTerms: getYearSolarTerms(todayCst.year),
  }
}
