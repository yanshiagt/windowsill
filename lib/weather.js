/**
 * Live weather fetcher, WMO classifier, city presets, and the
 * Solar-Term vs Weather Scene Decision Engine.
 *
 * Key design invariant (per user specification):
 * - A Solar Term scene (`kind: 'solar-term'`) ALWAYS clearly identifies itself as a
 *   节气 (e.g. `明日 · 大雪节气` / `今日 · 大雪节气`, `badge: '节气'`, `explicitSolarTerm: true`).
 * - A Weather scene (`kind: 'weather'`) NEVER mentions 节气 (e.g. `后天预报 · 大雪` or
 *   `当前 · 大雪`, `badge: null`, `explicitSolarTerm: false`) and uses meteorological visuals.
 */

import { addDaysToKey, getSolarTermById } from './solar-terms.js'

/** Curated built-in cities with Chinese province metadata for authoritative CMA weather. */
export const PRESET_CITIES = [
  { name: '北京', province: '北京', region: '中国 · 华北', latitude: 39.9042, longitude: 116.4074, timezone: 'Asia/Shanghai' },
  { name: '上海', province: '上海', region: '中国 · 华东', latitude: 31.2304, longitude: 121.4737, timezone: 'Asia/Shanghai' },
  { name: '广州', province: '广东', region: '中国 · 华南', latitude: 23.1291, longitude: 113.2644, timezone: 'Asia/Shanghai' },
  { name: '深圳', province: '广东', region: '中国 · 华南', latitude: 22.5431, longitude: 114.0579, timezone: 'Asia/Shanghai' },
  { name: '杭州', province: '浙江', region: '中国 · 华东', latitude: 30.2741, longitude: 120.1551, timezone: 'Asia/Shanghai' },
  { name: '成都', province: '四川', region: '中国 · 西南', latitude: 30.5728, longitude: 104.0668, timezone: 'Asia/Shanghai' },
  { name: '重庆', province: '重庆', region: '中国 · 西南', latitude: 29.5630, longitude: 106.5516, timezone: 'Asia/Shanghai' },
  { name: '武汉', province: '湖北', region: '中国 · 华中', latitude: 30.5928, longitude: 114.3055, timezone: 'Asia/Shanghai' },
  { name: '西安', province: '陕西', region: '中国 · 西北', latitude: 34.3416, longitude: 108.9398, timezone: 'Asia/Shanghai' },
  { name: '南京', province: '江苏', region: '中国 · 华东', latitude: 32.0603, longitude: 118.7969, timezone: 'Asia/Shanghai' },
  { name: '苏州', province: '江苏', region: '中国 · 华东', latitude: 31.2989, longitude: 120.5853, timezone: 'Asia/Shanghai' },
  { name: '哈尔滨', province: '黑龙江', region: '中国 · 东北', latitude: 45.8038, longitude: 126.5349, timezone: 'Asia/Shanghai' },
  { name: '沈阳', province: '辽宁', region: '中国 · 东北', latitude: 41.8057, longitude: 123.4315, timezone: 'Asia/Shanghai' },
  { name: '长春', province: '吉林', region: '中国 · 东北', latitude: 43.8171, longitude: 125.3235, timezone: 'Asia/Shanghai' },
  { name: '天津', province: '天津', region: '中国 · 华北', latitude: 39.3434, longitude: 117.3616, timezone: 'Asia/Shanghai' },
  { name: '郑州', province: '河南', region: '中国 · 华中', latitude: 34.7466, longitude: 113.6253, timezone: 'Asia/Shanghai' },
  { name: '长沙', province: '湖南', region: '中国 · 华中', latitude: 28.2282, longitude: 112.9388, timezone: 'Asia/Shanghai' },
  { name: '青岛', province: '山东', region: '中国 · 华东', latitude: 36.0671, longitude: 120.3826, timezone: 'Asia/Shanghai' },
  { name: '昆明', province: '云南', region: '中国 · 西南', latitude: 25.0389, longitude: 102.7183, timezone: 'Asia/Shanghai' },
  { name: '乌鲁木齐', province: '新疆', region: '中国 · 西北', latitude: 43.8256, longitude: 87.6168, timezone: 'Asia/Shanghai' },
  { name: '香港', province: '香港', region: '中国 · 港澳台', latitude: 22.3193, longitude: 114.1694, timezone: 'Asia/Hong_Kong' },
  { name: '台北', province: '台湾', region: '中国 · 港澳台', latitude: 25.0330, longitude: 121.5654, timezone: 'Asia/Taipei' },
  { name: '东京', province: '', region: '日本', latitude: 35.6762, longitude: 139.6503, timezone: 'Asia/Tokyo' },
  { name: '新加坡', province: '', region: '新加坡', latitude: 1.3521, longitude: 103.8198, timezone: 'Asia/Singapore' },
]

/** Weather scene palette & preview catalog (pure meteorological visuals, NO solar term mentions). */
export const WEATHER_SCENES = [
  {
    id: 'weather-heavy-snow',
    label: '大雪',
    icon: 'snow-heavy',
    severity: 90,
    notable: true,
    accentLight: '#3569a0',
    accentDark: '#93c5fd',
    skyLight: ['rgba(130, 178, 226, 0.35)', 'rgba(212, 230, 248, 0.12)'],
    skyDark: ['rgba(30, 62, 108, 0.50)', 'rgba(20, 38, 66, 0.15)'],
  },
  {
    id: 'weather-light-snow',
    label: '小雪',
    icon: 'snow-light',
    severity: 70,
    notable: true,
    accentLight: '#4676a8',
    accentDark: '#a5ccf5',
    skyLight: ['rgba(148, 194, 236, 0.30)', 'rgba(220, 236, 250, 0.10)'],
    skyDark: ['rgba(34, 66, 108, 0.44)', 'rgba(24, 42, 68, 0.13)'],
  },
  {
    id: 'weather-thunderstorm',
    label: '雷阵雨',
    icon: 'thunder',
    severity: 95,
    notable: true,
    accentLight: '#564c92',
    accentDark: '#b8aee6',
    skyLight: ['rgba(128, 138, 196, 0.36)', 'rgba(204, 210, 238, 0.12)'],
    skyDark: ['rgba(48, 42, 94, 0.52)', 'rgba(28, 26, 58, 0.15)'],
  },
  {
    id: 'weather-heavy-rain',
    label: '大雨',
    icon: 'rain-heavy',
    severity: 85,
    notable: true,
    accentLight: '#30668c',
    accentDark: '#82bce0',
    skyLight: ['rgba(114, 162, 206, 0.35)', 'rgba(200, 222, 240, 0.12)'],
    skyDark: ['rgba(24, 54, 92, 0.50)', 'rgba(18, 36, 60, 0.15)'],
  },
  {
    id: 'weather-rain',
    label: '小雨',
    icon: 'rain-light',
    severity: 65,
    notable: true,
    accentLight: '#3e7498',
    accentDark: '#92c2e0',
    skyLight: ['rgba(128, 180, 220, 0.31)', 'rgba(210, 230, 244, 0.10)'],
    skyDark: ['rgba(26, 62, 98, 0.44)', 'rgba(18, 38, 60, 0.13)'],
  },
  {
    id: 'weather-drizzle',
    label: '毛毛雨',
    icon: 'drizzle',
    severity: 55,
    notable: true,
    accentLight: '#427888',
    accentDark: '#96c8d6',
    skyLight: ['rgba(138, 190, 208, 0.29)', 'rgba(214, 234, 240, 0.10)'],
    skyDark: ['rgba(28, 68, 86, 0.42)', 'rgba(20, 44, 56, 0.12)'],
  },
  {
    id: 'weather-fog',
    label: '大雾',
    icon: 'fog',
    severity: 50,
    notable: true,
    accentLight: '#567282',
    accentDark: '#b2c4d0',
    skyLight: ['rgba(164, 194, 206, 0.28)', 'rgba(226, 238, 242, 0.09)'],
    skyDark: ['rgba(50, 70, 84, 0.42)', 'rgba(34, 48, 58, 0.12)'],
  },
  {
    id: 'weather-clear-day',
    label: '晴',
    icon: 'sun',
    severity: 15,
    notable: false,
    accentLight: '#a67632',
    accentDark: '#e6c27a',
    skyLight: ['rgba(130, 196, 248, 0.32)', 'rgba(248, 224, 180, 0.13)'],
    skyDark: ['rgba(36, 86, 142, 0.42)', 'rgba(92, 74, 46, 0.13)'],
  },
  {
    id: 'weather-clear-night',
    label: '晴夜',
    icon: 'moon',
    severity: 15,
    notable: false,
    accentLight: '#4a5290',
    accentDark: '#aeb8ee',
    skyLight: ['rgba(134, 154, 214, 0.33)', 'rgba(210, 218, 242, 0.11)'],
    skyDark: ['rgba(24, 38, 86, 0.52)', 'rgba(20, 28, 60, 0.15)'],
  },
  {
    id: 'weather-cloudy',
    label: '多云',
    icon: 'cloudy',
    severity: 20,
    notable: false,
    accentLight: '#4e6f8c',
    accentDark: '#9eb8d0',
    skyLight: ['rgba(122, 184, 240, 0.38)', 'rgba(208, 232, 250, 0.14)'],
    skyDark: ['rgba(36, 70, 110, 0.46)', 'rgba(28, 46, 72, 0.14)'],
  },
  {
    id: 'weather-overcast',
    label: '阴',
    icon: 'overcast',
    severity: 25,
    notable: false,
    accentLight: '#506b82',
    accentDark: '#9cb2c8',
    skyLight: ['rgba(134, 170, 208, 0.36)', 'rgba(206, 224, 240, 0.13)'],
    skyDark: ['rgba(42, 64, 96, 0.46)', 'rgba(28, 44, 68, 0.14)'],
  },
]

const WEATHER_SCENE_BY_ID = new Map(WEATHER_SCENES.map(s => [s.id, s]))

/**
 * Classify a WMO weather code into Chinese label, visual scene, icon, and severity.
 * @param {number} code - WMO weather interpretation code (0-99).
 * @param {boolean} [isDay=true] - whether it is daytime (for clear sky).
 * @param {number} [snowfallCm=0] - optional daily snowfall in cm to upgrade heavy snow detection.
 */
export function classifyWmoCode(code, isDay = true, snowfallCm = 0) {
  const c = Number(code)
  let label = '多云'
  let sceneId = 'weather-cloudy'

  if (c === 0) {
    label = isDay ? '晴' : '晴夜'
    sceneId = isDay ? 'weather-clear-day' : 'weather-clear-night'
  } else if (c === 1) {
    label = isDay ? '晴间多云' : '少云'
    sceneId = isDay ? 'weather-clear-day' : 'weather-clear-night'
  } else if (c === 2) {
    label = '多云'
    sceneId = 'weather-cloudy'
  } else if (c === 3) {
    label = '阴'
    sceneId = 'weather-overcast'
  } else if (c === 45 || c === 48) {
    label = c === 48 ? '冻雾' : '雾'
    sceneId = 'weather-fog'
  } else if (c === 51 || c === 53 || c === 55 || c === 56 || c === 57) {
    label = c >= 56 ? '冻毛毛雨' : '毛毛雨'
    sceneId = 'weather-drizzle'
  } else if (c === 61 || c === 80) {
    label = c === 80 ? '阵雨' : '小雨'
    sceneId = 'weather-rain'
  } else if (c === 63 || c === 66 || c === 81) {
    label = c === 66 ? '冻雨' : '中雨'
    sceneId = 'weather-rain'
  } else if (c === 65 || c === 67 || c === 82) {
    label = c === 67 ? '强冻雨' : '大雨'
    sceneId = 'weather-heavy-rain'
  } else if (c === 71 || c === 77 || c === 85) {
    label = c === 85 ? '阵雪' : '小雪'
    sceneId = snowfallCm >= 5 ? 'weather-heavy-snow' : 'weather-light-snow'
  } else if (c === 73) {
    label = snowfallCm >= 6 ? '大雪' : '中雪'
    sceneId = snowfallCm >= 4 ? 'weather-heavy-snow' : 'weather-light-snow'
  } else if (c === 75 || c === 86) {
    label = c === 86 ? '大阵雪' : '大雪'
    sceneId = 'weather-heavy-snow'
  } else if (c === 95 || c === 96 || c === 99) {
    label = c === 95 ? '雷阵雨' : '雷雨冰雹'
    sceneId = 'weather-thunderstorm'
  }

  const meta = WEATHER_SCENE_BY_ID.get(sceneId) ?? WEATHER_SCENES[0]
  return {
    code: c,
    label,
    scene: meta.id,
    icon: meta.icon,
    severity: meta.severity,
    notable: meta.notable,
    accentLight: meta.accentLight,
    accentDark: meta.accentDark,
    skyLight: meta.skyLight,
    skyDark: meta.skyDark,
  }
}

/**
 * Classify official China Meteorological Administration (CMA / Tencent Weather) code & label.
 * @param {string} cmaCode - 2-digit CMA weather code (e.g. '00' 晴, '01' 多云, '02' 阴, '07' 小雨, '16' 大雪).
 * @param {string} rawLabel - Official Chinese weather name from CMA.
 * @param {boolean} [isDay=true]
 */
export function classifyCmaWeather(cmaCode, rawLabel = '', isDay = true) {
  const code = String(cmaCode || '').padStart(2, '0')
  const text = String(rawLabel || '').trim()
  let sceneId = 'weather-cloudy'

  if (code === '00' || text === '晴') {
    sceneId = isDay ? 'weather-clear-day' : 'weather-clear-night'
  } else if (code === '01' || text.includes('多云')) {
    sceneId = 'weather-cloudy'
  } else if (code === '02' || text === '阴') {
    sceneId = 'weather-overcast'
  } else if (code === '04' || code === '05' || text.includes('雷')) {
    sceneId = 'weather-thunderstorm'
  } else if (['16', '17', '27', '28'].includes(code) || text.includes('大雪') || text.includes('暴雪')) {
    sceneId = 'weather-heavy-snow'
  } else if (['06', '13', '14', '15', '26'].includes(code) || text.includes('雪')) {
    sceneId = 'weather-light-snow'
  } else if (['09', '10', '11', '12', '23', '24', '25'].includes(code) || text.includes('大雨') || text.includes('暴雨')) {
    sceneId = 'weather-heavy-rain'
  } else if (['03', '07', '08', '19', '21', '22'].includes(code) || text.includes('雨')) {
    sceneId = text.includes('毛毛') || text.includes('微') ? 'weather-drizzle' : 'weather-rain'
  } else if (['18', '20', '29', '30', '31', '53', '54', '55', '56'].includes(code) || text.includes('雾') || text.includes('霾') || text.includes('沙') || text.includes('尘')) {
    sceneId = 'weather-fog'
  }

  const meta = WEATHER_SCENE_BY_ID.get(sceneId) ?? WEATHER_SCENES[0]
  return {
    code: Number(code) || 0,
    label: text || meta.label,
    scene: meta.id,
    icon: meta.icon,
    severity: meta.severity,
    notable: meta.notable,
    accentLight: meta.accentLight,
    accentDark: meta.accentDark,
    skyLight: meta.skyLight,
    skyDark: meta.skyDark,
  }
}

/** Normalize Chinese administrative province name for Tencent CMA lookup. */
function cleanCnProvince(raw) {
  return String(raw || '')
    .trim()
    .replace(/(省|市|壮族自治区|回族自治区|维吾尔自治区|自治区|特别行政区)$/, '')
}

/** Resolve province/city pair for Chinese cities (built-in table + Tencent city/like). */
async function resolveChineseCmaLocation(cityName, provinceHint = '') {
  const cleanCity = String(cityName || '').trim().replace(/市$/, '')
  if (!cleanCity || !/[\u4e00-\u9fff]/.test(cleanCity)) return null

  const cleanProv = cleanCnProvince(provinceHint)
  if (cleanProv) return { province: cleanProv, city: cleanCity }

  const preset = PRESET_CITIES.find(c => c.name === cleanCity || c.name === cityName)
  if (preset && preset.province) {
    return { province: preset.province, city: preset.name }
  }

  try {
    const res = await fetch(`https://wis.qq.com/city/like?source=pc&city=${encodeURIComponent(cleanCity)}`, {
      signal: AbortSignal.timeout(3500),
      headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' },
    })
    if (!res.ok) return null
    const data = await res.json()
    const entries = Object.values(data?.data || {})
    if (entries.length === 0) return null
    const parts = String(entries[0]).split(',').map(s => s.trim()).filter(Boolean)
    if (parts.length >= 2) {
      return { province: cleanCnProvince(parts[0]), city: parts[1], county: parts[2] || '' }
    }
  } catch { /* ignore */ }
  return null
}

/** Fetch authoritative Chinese live & forecast weather from Tencent CMA (`wis.qq.com`). */
async function fetchTencentCmaWeather({ province, city, county = '', cityName, latitude, longitude, timezone }) {
  const params = new URLSearchParams({
    source: 'pc',
    weather_type: 'observe|forecast_24h',
    province,
    city,
  })
  if (county) params.set('county', county)

  const res = await fetch(`https://wis.qq.com/weather/common?${params.toString()}`, {
    signal: AbortSignal.timeout(5500),
    headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' },
  })
  if (!res.ok) throw new Error(`Tencent CMA HTTP ${res.status}`)
  const payload = await res.json()
  const obs = payload?.data?.observe
  const fc = payload?.data?.forecast_24h
  if (!obs || !obs.weather || !fc) throw new Error('Tencent CMA returned empty weather')

  // Determine local hour in CST to know day/night for clear sky
  const cstHour = new Date(Date.now() + 8 * 3600 * 1000).getUTCHours()
  const isDay = cstHour >= 6 && cstHour < 18
  const currentInfo = classifyCmaWeather(obs.weather_code, obs.weather_short || obs.weather, isDay)

  const forecastList = Object.values(fc)
    .filter(item => item && typeof item.time === 'string')
    .sort((a, b) => a.time.localeCompare(b.time))

  // Find today's index (CST YYYY-MM-DD) so daily[0] is always today and daily[1] is tomorrow
  const nowCst = new Date(Date.now() + 8 * 3600 * 1000)
  const todayKey = `${nowCst.getUTCFullYear()}-${String(nowCst.getUTCMonth() + 1).padStart(2, '0')}-${String(nowCst.getUTCDate()).padStart(2, '0')}`
  const startIdx = forecastList.findIndex(item => item.time >= todayKey)
  const yesterdayItem = startIdx > 0 ? forecastList[startIdx - 1] : null
  const relevant = startIdx >= 0 ? forecastList.slice(startIdx) : forecastList.slice(1)

  const yesterday = yesterdayItem
    ? {
      dateKey: yesterdayItem.time,
      tempMax: Number.isFinite(Number(yesterdayItem.max_degree)) ? Math.round(Number(yesterdayItem.max_degree)) : null,
      tempMin: Number.isFinite(Number(yesterdayItem.min_degree)) ? Math.round(Number(yesterdayItem.min_degree)) : null,
    }
    : null

  const daily = relevant.map(item => {
    const dayLabel = item.day_weather_short || item.day_weather || item.night_weather_short || item.night_weather || ''
    const dayCode = item.day_weather_code || item.night_weather_code || '01'
    const info = classifyCmaWeather(dayCode, dayLabel, true)
    const tMax = Number(item.max_degree)
    const tMin = Number(item.min_degree)
    const aqi = Number(item.aqi)
    return {
      dateKey: item.time,
      code: info.code,
      label: info.label,
      nightLabel: item.night_weather_short || item.night_weather || '',
      scene: info.scene,
      icon: info.icon,
      severity: info.severity,
      notable: info.notable,
      tempMax: Number.isFinite(tMax) ? Math.round(tMax) : null,
      tempMin: Number.isFinite(tMin) ? Math.round(tMin) : null,
      tempRange: Number.isFinite(tMin) && Number.isFinite(tMax) ? `${Math.round(tMin)}°~${Math.round(tMax)}°` : '',
      precipitationProbability: null,
      snowfallCm: 0,
      precipitationMm: 0,
      aqi: Number.isFinite(aqi) ? aqi : null,
      aqiName: item.aqi_name || '',
      accentLight: info.accentLight,
      accentDark: info.accentDark,
      skyLight: info.skyLight,
      skyDark: info.skyDark,
    }
  })

  const todayAqi = daily[0]?.aqi ?? null
  const todayAqiName = daily[0]?.aqiName || ''
  const temp = Number(obs.degree)
  const humidity = Number(obs.humidity)

  return {
    source: 'tencent-cma',
    sourceLabel: '中国气象局 · 腾讯气象',
    cityName: cityName || city,
    province,
    latitude,
    longitude,
    timezone: timezone || 'Asia/Shanghai',
    fetchedAt: Date.now(),
    current: {
      time: obs.update_time || '',
      temp: Number.isFinite(temp) ? Math.round(temp) : null,
      apparentTemp: null,
      humidity: Number.isFinite(humidity) ? Math.round(humidity) : null,
      windKmh: null,
      windText: [obs.wind_direction_name, obs.wind_power ? `${obs.wind_power}级` : ''].filter(Boolean).join(' '),
      windPower: obs.wind_power || '',
      windDirName: obs.wind_direction_name || '',
      aqi: todayAqi,
      aqiName: todayAqiName,
      isDay,
      ...currentInfo,
    },
    yesterday,
    daily,
  }
}

/**
 * Fetch live + forecast weather:
 * 1. Chinese cities -> Authoritative China Meteorological Administration via Tencent Weather (`wis.qq.com`).
 * 2. Global / fallback -> Open-Meteo (`api.open-meteo.com`) + `wttr.in` fallback.
 */
export async function fetchWeatherData({ latitude, longitude, timezone = 'auto', cityName = '', province = '', county = '' }) {
  const lat = Number(latitude)
  const lon = Number(longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    throw new Error('无效的经纬度坐标')
  }

  // Primary for China: authoritative CMA weather via Tencent Weather
  const cmaLoc = await resolveChineseCmaLocation(cityName, province)
  if (cmaLoc) {
    try {
      return await fetchTencentCmaWeather({
        province: cmaLoc.province,
        city: cmaLoc.city,
        county: county || cmaLoc.county || '',
        cityName: cityName || cmaLoc.city,
        latitude: lat,
        longitude: lon,
        timezone,
      })
    } catch {
      // Fall through cleanly to Open-Meteo
    }
  }

  try {
    const params = new URLSearchParams({
      latitude: String(lat),
      longitude: String(lon),
      current: 'temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day',
      daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,snowfall_sum,precipitation_sum',
      timezone: timezone || 'auto',
      forecast_days: '14',
    })
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
      signal: AbortSignal.timeout(7000),
      headers: { accept: 'application/json' },
    })
    if (!res.ok) throw new Error(`Open-Meteo HTTP ${res.status}`)
    const data = await res.json()
    return normalizeOpenMeteo(data, cityName)
  } catch (primaryErr) {
    try {
      const res = await fetch(`https://wttr.in/${lat.toFixed(4)},${lon.toFixed(4)}?format=j1`, {
        signal: AbortSignal.timeout(7000),
        headers: { accept: 'application/json' },
      })
      if (!res.ok) throw new Error(`wttr.in HTTP ${res.status}`)
      const data = await res.json()
      return normalizeWttr(data, cityName, lat, lon)
    } catch {
      throw primaryErr
    }
  }
}

function normalizeOpenMeteo(data, cityName) {
  const cur = data.current || {}
  const daily = data.daily || {}
  const times = Array.isArray(daily.time) ? daily.time : []
  const isDay = cur.is_day !== 0
  const currentInfo = classifyWmoCode(cur.weather_code ?? 0, isDay)

  const days = times.map((dateKey, idx) => {
    const code = Array.isArray(daily.weather_code) ? daily.weather_code[idx] : 0
    const snowCm = Array.isArray(daily.snowfall_sum) ? Number(daily.snowfall_sum[idx] || 0) : 0
    const rainMm = Array.isArray(daily.precipitation_sum) ? Number(daily.precipitation_sum[idx] || 0) : 0
    const pop = Array.isArray(daily.precipitation_probability_max) ? Number(daily.precipitation_probability_max[idx] ?? 0) : null
    const tMax = Array.isArray(daily.temperature_2m_max) ? Math.round(Number(daily.temperature_2m_max[idx])) : null
    const tMin = Array.isArray(daily.temperature_2m_min) ? Math.round(Number(daily.temperature_2m_min[idx])) : null
    const info = classifyWmoCode(code, true, snowCm)
    return {
      dateKey,
      code: info.code,
      label: info.label,
      scene: info.scene,
      icon: info.icon,
      severity: info.severity,
      notable: info.notable,
      tempMax: tMax,
      tempMin: tMin,
      tempRange: tMin !== null && tMax !== null ? `${tMin}°~${tMax}°` : '',
      precipitationProbability: pop,
      snowfallCm: snowCm,
      precipitationMm: rainMm,
      accentLight: info.accentLight,
      accentDark: info.accentDark,
      skyLight: info.skyLight,
      skyDark: info.skyDark,
    }
  })

  return {
    source: 'open-meteo',
    sourceLabel: 'Open-Meteo 全球气象',
    cityName,
    latitude: data.latitude,
    longitude: data.longitude,
    timezone: data.timezone || 'Asia/Shanghai',
    fetchedAt: Date.now(),
    current: {
      time: cur.time || '',
      temp: typeof cur.temperature_2m === 'number' ? Math.round(cur.temperature_2m) : null,
      apparentTemp: typeof cur.apparent_temperature === 'number' ? Math.round(cur.apparent_temperature) : null,
      humidity: typeof cur.relative_humidity_2m === 'number' ? Math.round(cur.relative_humidity_2m) : null,
      windKmh: typeof cur.wind_speed_10m === 'number' ? Math.round(cur.wind_speed_10m) : null,
      isDay,
      ...currentInfo,
    },
    daily: days,
  }
}

/** Minimal WWO code -> WMO code mapping for wttr.in fallback. */
function wwoToWmo(wwo) {
  const c = Number(wwo)
  if (c === 113) return 0
  if (c === 116) return 2
  if (c === 119 || c === 122) return 3
  if (c === 143 || c === 248 || c === 260) return 45
  if (c === 200 || c === 386 || c === 389 || c === 392 || c === 395) return 95
  if (c === 338 || c === 335 || c === 371 || c === 230) return 75
  if (c === 326 || c === 329 || c === 332 || c === 368 || c === 227 || c === 179) return 71
  if (c === 308 || c === 305 || c === 359 || c === 356) return 65
  if (c === 296 || c === 299 || c === 302 || c === 353 || c === 176) return 61
  if (c === 263 || c === 266) return 51
  return 2
}

function normalizeWttr(data, cityName, lat, lon) {
  const cur = (data.current_condition && data.current_condition[0]) || {}
  const wmo = wwoToWmo(cur.weatherCode)
  const currentInfo = classifyWmoCode(wmo, true)
  const daily = (Array.isArray(data.weather) ? data.weather : []).map(day => {
    const mid = (Array.isArray(day.hourly) && (day.hourly[4] || day.hourly[0])) || {}
    const info = classifyWmoCode(wwoToWmo(mid.weatherCode), true)
    const tMax = Number(day.maxtempC)
    const tMin = Number(day.mintempC)
    return {
      dateKey: day.date,
      code: info.code,
      label: info.label,
      scene: info.scene,
      icon: info.icon,
      severity: info.severity,
      notable: info.notable,
      tempMax: Number.isFinite(tMax) ? Math.round(tMax) : null,
      tempMin: Number.isFinite(tMin) ? Math.round(tMin) : null,
      tempRange: Number.isFinite(tMin) && Number.isFinite(tMax) ? `${Math.round(tMin)}°~${Math.round(tMax)}°` : '',
      precipitationProbability: null,
      snowfallCm: Number(day.totalSnow_cm || 0),
      precipitationMm: 0,
      accentLight: info.accentLight,
      accentDark: info.accentDark,
      skyLight: info.skyLight,
      skyDark: info.skyDark,
    }
  })
  return {
    source: 'wttr.in',
    sourceLabel: 'wttr.in',
    cityName,
    latitude: lat,
    longitude: lon,
    timezone: 'Asia/Shanghai',
    fetchedAt: Date.now(),
    current: {
      time: cur.localObsDateTime || '',
      temp: Number.isFinite(Number(cur.temp_C)) ? Math.round(Number(cur.temp_C)) : null,
      apparentTemp: Number.isFinite(Number(cur.FeelsLikeC)) ? Math.round(Number(cur.FeelsLikeC)) : null,
      humidity: Number.isFinite(Number(cur.humidity)) ? Math.round(Number(cur.humidity)) : null,
      windKmh: Number.isFinite(Number(cur.windspeedKmph)) ? Math.round(Number(cur.windspeedKmph)) : null,
      isDay: true,
      ...currentInfo,
    },
    daily,
  }
}

/** Search cities via built-in presets + Open-Meteo geocoding API. */
export async function searchCities(query) {
  const q = String(query || '').trim()
  const presetMatches = q === ''
    ? PRESET_CITIES
    : PRESET_CITIES.filter(c => c.name.includes(q) || c.region.includes(q))

  if (q === '' || q.length < 1) return presetMatches

  try {
    const params = new URLSearchParams({
      name: q,
      count: '8',
      language: 'zh',
      format: 'json',
    })
    const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`, {
      signal: AbortSignal.timeout(5000),
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return presetMatches
    const data = await res.json()
    const remote = (Array.isArray(data.results) ? data.results : []).map(item => ({
      name: item.name,
      province: item.country_code === 'CN' ? cleanCnProvince(item.admin1 || '') : '',
      region: [item.country, item.admin1].filter(Boolean).join(' · '),
      latitude: item.latitude,
      longitude: item.longitude,
      timezone: item.timezone || 'auto',
    }))
    const seen = new Set(presetMatches.map(c => `${c.name}|${c.latitude.toFixed(1)}`))
    const merged = [...presetMatches]
    for (const r of remote) {
      const k = `${r.name}|${Number(r.latitude).toFixed(1)}`
      if (!seen.has(k)) {
        seen.add(k)
        merged.push(r)
      }
    }
    return merged.slice(0, 12)
  } catch {
    return presetMatches
  }
}

/** Auto-locate city via IP geolocation. */
export async function locateByIp() {
  const providers = [
    async () => {
      const res = await fetch('https://ipwho.is/', { signal: AbortSignal.timeout(4500) })
      if (!res.ok) throw new Error('ipwho failed')
      const d = await res.json()
      if (!d.success) throw new Error('ipwho unsuccessful')
      return {
        name: d.city || d.region || '当前位置',
        region: [d.country, d.region].filter(Boolean).join(' · '),
        latitude: Number(d.latitude),
        longitude: Number(d.longitude),
        timezone: (d.timezone && d.timezone.id) || 'auto',
      }
    },
    async () => {
      const res = await fetch('https://get.geojs.io/v1/ip/geo.json', { signal: AbortSignal.timeout(4500) })
      if (!res.ok) throw new Error('geojs failed')
      const d = await res.json()
      return {
        name: d.city || d.region || '当前位置',
        region: [d.country, d.region].filter(Boolean).join(' · '),
        latitude: Number(d.latitude),
        longitude: Number(d.longitude),
        timezone: d.timezone || 'auto',
      }
    },
  ]
  for (const fn of providers) {
    try {
      const loc = await fn()
      if (Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) return loc
    } catch { /* try next */ }
  }
  throw new Error('自动定位失败，请手动搜索或选择城市')
}

/** Format relative day prefix for scene banners. */
function dayPrefix(offset) {
  if (offset === 0) return '今日'
  if (offset === 1) return '明日'
  if (offset === 2) return '后天'
  return `${offset}天后`
}

/** Build a Solar Term scene descriptor (ALWAYS explicitly marked as 节气). */
export function buildSolarTermScene(term, dayOffset = 0, extra = {}) {
  const prefix = dayOffset === null ? '预览' : dayPrefix(dayOffset)
  return {
    id: `solar:${term.id}:${dayOffset ?? 'preview'}`,
    kind: 'solar-term',
    explicitSolarTerm: true,
    badge: '节气',
    dayOffset,
    dayLabel: prefix,
    termId: term.id,
    termName: term.name,
    // Always explicitly write 「XX节气」 to distinguish clearly from weather!
    title: `${term.name}节气`,
    headline: `${prefix} · ${term.name}节气`,
    subtitle: term.poetic,
    pentads: term.pentads,
    season: term.season,
    dateKey: term.dateKey || '',
    timeText: term.timeText || '',
    scene: term.scene,
    accentLight: term.accentLight,
    accentDark: term.accentDark,
    skyLight: term.skyLight,
    skyDark: term.skyDark,
    isPreview: Boolean(extra.isPreview),
    reason: extra.reason || (dayOffset === 0 ? '今日正值节气' : dayOffset === 1 ? '明日即为节气（提前呈现节气景象）' : '节气景象预览'),
  }
}

/** Build a Weather scene descriptor (NEVER mentions 节气!). */
export function buildWeatherScene(weatherInfo, dayOffset = 0, extra = {}) {
  const isLive = dayOffset === 0 && !extra.isForecast
  const prefix = dayOffset === null
    ? '天气预览'
    : isLive
      ? (extra.cityName || '当前')
      : `${dayPrefix(dayOffset)}预报`
  const tempText = isLive && weatherInfo.temp !== null && weatherInfo.temp !== undefined
    ? `${weatherInfo.temp}°C`
    : (weatherInfo.tempRange || '')

  return {
    id: `weather:${weatherInfo.scene}:${dayOffset ?? 'preview'}`,
    kind: 'weather',
    explicitSolarTerm: false,
    badge: null, // Explicitly NO 节气 badge!
    dayOffset,
    dayLabel: isLive ? '今日实况' : (dayOffset === null ? '天气预览' : `${dayPrefix(dayOffset)}预报`),
    weatherLabel: weatherInfo.label,
    title: weatherInfo.label,
    headline: `${prefix} · ${weatherInfo.label}`,
    subtitle: tempText,
    cityName: extra.cityName || '',
    dateKey: weatherInfo.dateKey || '',
    temp: weatherInfo.temp ?? null,
    tempRange: weatherInfo.tempRange || '',
    humidity: weatherInfo.humidity ?? null,
    windKmh: weatherInfo.windKmh ?? null,
    precipitationProbability: weatherInfo.precipitationProbability ?? null,
    icon: weatherInfo.icon || 'cloudy',
    scene: weatherInfo.scene,
    severity: weatherInfo.severity ?? 20,
    notable: Boolean(weatherInfo.notable),
    accentLight: weatherInfo.accentLight,
    accentDark: weatherInfo.accentDark,
    skyLight: weatherInfo.skyLight,
    skyDark: weatherInfo.skyDark,
    isPreview: Boolean(extra.isPreview),
    reason: extra.reason || (isLive ? '当前实时天气景象' : `${dayPrefix(dayOffset)}天气预报景象`),
  }
}

/** Compute contextual care hints (umbrella for rain/snow, coat for sudden temperature drop >= 3°C). */
export function computeCareHints({ dayWeather, liveWeather = null, prevDay = null, dayLabel = '今日' }) {
  const daytimeLabels = [liveWeather?.label, dayWeather?.label].filter(Boolean)
  const nightLabel = dayWeather?.nightLabel || ''
  const labels = [...daytimeLabels, ...(nightLabel ? [nightLabel] : [])]
  const scenes = [liveWeather?.scene, dayWeather?.scene].filter(Boolean)
  const precipRegex = /[雨雪雹]/
  const precipScenes = new Set([
    'weather-drizzle',
    'weather-rain',
    'weather-heavy-rain',
    'weather-thunderstorm',
    'weather-light-snow',
    'weather-heavy-snow',
  ])

  const daytimeHasPrecip =
    daytimeLabels.some(l => precipRegex.test(l)) ||
    scenes.some(s => precipScenes.has(s)) ||
    Number(dayWeather?.precipitationProbability || 0) >= 50
  const nightHasPrecip = Boolean(nightLabel && precipRegex.test(nightLabel))
  const hasPrecip = daytimeHasPrecip || nightHasPrecip
  const nightOnlyPrecip = !daytimeHasPrecip && nightHasPrecip

  const precipWord =
    daytimeLabels.find(l => precipRegex.test(l)) ||
    (nightHasPrecip ? nightLabel : '') ||
    (hasPrecip ? '雨雪' : '')

  // Detect sudden temperature drop vs previous day (max or min drops >= 3°C)
  let dropDeg = 0
  if (prevDay && dayWeather) {
    const maxDrop = (typeof prevDay.tempMax === 'number' && typeof dayWeather.tempMax === 'number')
      ? prevDay.tempMax - dayWeather.tempMax
      : 0
    const minDrop = (typeof prevDay.tempMin === 'number' && typeof dayWeather.tempMin === 'number')
      ? prevDay.tempMin - dayWeather.tempMin
      : 0
    dropDeg = Math.max(0, maxDrop, minDrop)
  }

  const suddenDrop = dropDeg >= 3
  const needScarf = suddenDrop

  const umbrellaTip = hasPrecip
    ? (nightOnlyPrecip ? `${dayLabel}夜间有${precipWord}，记得带伞` : `${dayLabel}有${precipWord}，记得带伞`)
    : ''
  const scarfTip = suddenDrop
    ? `${dayLabel}降温 ${dropDeg}°C，注意添衣保暖`
    : ''

  return {
    needUmbrella: hasPrecip,
    needScarf,
    dropDeg,
    suddenDrop,
    nightOnlyPrecip,
    umbrellaTip,
    scarfTip,
  }
}

/**
 * Decide the active scene, solarBanner, and 2-day timeline (今天 / 明天).
 * Background ALWAYS follows today's live weather (even on Solar Term days);
 * Solar Term days display their seasonal emblem + title cleanly on the left.
 */
export function decideSceneState({ solar, weather, config, preview = null }) {
  const cityName = (weather && weather.cityName) || (config && config.cityName) || '北京'
  const leadDays = Number.isFinite(Number(config?.solarTermLeadDays)) ? Math.max(0, Math.min(1, Number(config.solarTermLeadDays))) : 1

  const dailyByDate = new Map()
  if (weather && Array.isArray(weather.daily)) {
    for (const d of weather.daily) dailyByDate.set(d.dateKey, d)
  }

  // Build 2-day timeline: 今天 (0), 明天 (1) ONLY
  const timeline = [0, 1].map(offset => {
    const dateKey = addDaysToKey(solar.todayKey, offset)
    const term = offset === 0 ? solar.todayTerm : solar.tomorrowTerm
    const dayWeather = dailyByDate.get(dateKey) || (weather && Array.isArray(weather.daily) ? weather.daily[offset] : null)
    const liveWeather = offset === 0 && weather && weather.current ? weather.current : null
    const prevDay = offset === 0
      ? (weather?.yesterday || null)
      : (dailyByDate.get(solar.todayKey) || (weather && Array.isArray(weather.daily) ? weather.daily[0] : null))

    const solarScene = term ? buildSolarTermScene(term, offset) : null
    const weatherScene = offset === 0 && liveWeather
      ? buildWeatherScene({ ...liveWeather, dateKey, tempRange: dayWeather?.tempRange || '' }, 0, { cityName })
      : dayWeather
        ? buildWeatherScene(dayWeather, offset, { cityName, isForecast: true })
        : null

    const care = computeCareHints({
      dayWeather,
      liveWeather,
      prevDay,
      dayLabel: dayPrefix(offset),
    })

    return {
      offset,
      dayLabel: dayPrefix(offset),
      dateKey,
      solarTerm: term,
      solarScene,
      weather: dayWeather || liveWeather || null,
      weatherScene,
      care,
      primaryScene: weatherScene || solarScene,
    }
  })

  const todayWeatherScene = timeline[0].weatherScene
  const tomorrowWeatherScene = timeline[1].weatherScene

  const highlights = []
  if (todayWeatherScene) highlights.push(todayWeatherScene)
  if (tomorrowWeatherScene) highlights.push(tomorrowWeatherScene)

  // Background ALWAYS follows today's live weather (even on Solar Term days)!
  // Fallback to current solar term only when live weather is unavailable.
  let autoScene = todayWeatherScene || tomorrowWeatherScene || (
    solar.todayTerm
      ? buildSolarTermScene(solar.todayTerm, 0, { reason: '天气暂不可用，显示今日节气' })
      : solar.currentPeriod
        ? buildSolarTermScene(solar.currentPeriod, 0, { reason: '天气暂不可用，显示当前节气' })
        : null
  )

  // Apply explicit preview override if user selected one
  let activeScene = autoScene
  if (preview && preview.kind === 'solar-term' && preview.termId) {
    const base = getSolarTermById(preview.termId)
    if (base) {
      const yearMatch = solar.yearTerms.find(t => t.id === base.id) || base
      activeScene = buildSolarTermScene(yearMatch, preview.dayOffset ?? null, {
        isPreview: true,
        reason: preview.reason || '手动预览节气景象',
      })
    }
  } else if (preview && preview.kind === 'weather' && preview.sceneId) {
    const meta = WEATHER_SCENE_BY_ID.get(preview.sceneId)
    if (meta) {
      const targetOffset = preview.dayOffset ?? null
      const realSlot = targetOffset === 1 ? tomorrowWeatherScene : todayWeatherScene
      const hasExplicitTemp = typeof preview.temp === 'number' && Number.isFinite(preview.temp)
      const resolvedTemp = hasExplicitTemp
        ? preview.temp
        : (targetOffset === 1 ? null : (realSlot?.temp ?? null))
      const resolvedTempRange = preview.tempRange || realSlot?.tempRange || ''
      const resolvedHumidity = realSlot?.humidity ?? null
      activeScene = buildWeatherScene({
        label: preview.label || meta.label,
        scene: meta.id,
        icon: meta.icon,
        severity: meta.severity,
        notable: meta.notable,
        temp: resolvedTemp,
        tempRange: resolvedTempRange,
        humidity: resolvedHumidity,
        accentLight: meta.accentLight,
        accentDark: meta.accentDark,
        skyLight: meta.skyLight,
        skyDark: meta.skyDark,
      }, targetOffset, {
        cityName,
        isForecast: (targetOffset ?? 0) > 0,
        isPreview: true,
        reason: preview.reason || '手动预览天气景象（仅试看天幕，温度保留实况）',
      })
    }
  } else if (preview && preview.kind === 'day' && typeof preview.dayOffset === 'number') {
    const slot = timeline[preview.dayOffset]
    if (slot) {
      if (preview.prefer === 'weather' && slot.weatherScene) {
        activeScene = { ...slot.weatherScene, isPreview: true }
      } else if (preview.prefer === 'solar-term' && slot.solarScene) {
        activeScene = { ...slot.solarScene, isPreview: true }
      } else if (slot.primaryScene) {
        activeScene = { ...slot.primaryScene, isPreview: true }
      }
    }
  }

  // Separate solar-term banner metadata (so even when backgroundFollow === 'today-weather',
  // the top bar can still show today's / tomorrow's solar term emblem & title cleanly!)
  const solarBanner = solar.todayTerm
    ? buildSolarTermScene(solar.todayTerm, 0)
    : (leadDays >= 1 && solar.tomorrowTerm ? buildSolarTermScene(solar.tomorrowTerm, 1) : null)

  return {
    activeScene,
    autoScene,
    solarBanner,
    highlights,
    timeline,
    secondaryWeather: todayWeatherScene,
  }
}
