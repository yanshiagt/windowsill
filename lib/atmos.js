/**
 * Atmos — continuous physical weather state vector for the 「临窗」 canopy theme.
 *
 * The classic canopy maps a discrete scene id to a hand-tuned preset. 「临窗」 instead
 * renders from a small set of continuous physical quantities so that 2-level breeze
 * drizzle and 7-level gale downpour look genuinely different:
 *
 *   rainRate / snowRate (mm/h water equivalent), windSpeed / windGust (m/s @10 m),
 *   windDir (meteorological degrees, direction the wind blows FROM), cloudCover (%),
 *   visibility (m), temp, humidity, sun altitude / azimuth, moon phase.
 *
 * Sources, in priority order:
 *   1. CMA (Tencent) live label stays authoritative for *whether* it rains / snows.
 *   2. Open-Meteo `current` (15-min, keyless) supplies magnitudes: precipitation rate,
 *      wind, gusts, direction, cloud cover, visibility.
 *   3. Label-based estimates (CMA hourly rain classes) fill anything missing.
 *   4. Sun / moon are computed locally (NOAA low-precision solar ephemeris).
 */

const DEG = Math.PI / 180
const RAD = 180 / Math.PI

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v))
}

function finite(v) {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

// ---------------------------------------------------------------------------
// Wind helpers
// ---------------------------------------------------------------------------

/** Beaufort level -> mean wind speed (m/s), empirical v = 0.836 · B^1.5. */
export function beaufortToMs(level) {
  const b = Number(level)
  if (!Number.isFinite(b)) return null
  return 0.836 * Math.pow(clamp(b, 0, 17), 1.5)
}

/** Mean wind speed (m/s) -> fractional Beaufort level (inverse of beaufortToMs). */
export function msToBeaufort(ms) {
  const v = Number(ms)
  if (!Number.isFinite(v) || v <= 0) return 0
  return clamp(Math.pow(v / 0.836, 2 / 3), 0, 17)
}

/**
 * Parse CMA / Tencent `wind_power` strings into a Beaufort level.
 * Examples: '7-8' -> 7.5, '3' -> 3, '<3' -> 2, '微风' -> 1.5.
 */
export function parseCmaWindPower(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (/微风/.test(s)) return 1.5
  const nums = (s.match(/\d+(?:\.\d+)?/g) || []).map(Number).filter(Number.isFinite)
  if (nums.length === 0) return null
  if (/^</.test(s) || /以下|小于/.test(s)) return Math.max(0, nums[0] - 1)
  return nums.reduce((a, b) => a + b, 0) / nums.length
}

const CN_WIND_DIR = {
  北: 0, 东北: 45, 东: 90, 东南: 135, 南: 180, 西南: 225, 西: 270, 西北: 315,
}

/** Parse Chinese wind direction names (北风 / 东北风 …) into meteorological degrees. */
export function parseCnWindDirection(name) {
  const s = String(name ?? '').replace(/[风向]/g, '').trim()
  return Object.prototype.hasOwnProperty.call(CN_WIND_DIR, s) ? CN_WIND_DIR[s] : null
}

// ---------------------------------------------------------------------------
// Astronomy (sun & moon)
// ---------------------------------------------------------------------------

/**
 * Low-precision solar position (NOAA / Astronomical Almanac), accurate to ~0.3°.
 * @returns {{ altitude: number, azimuth: number }} degrees; azimuth from north, clockwise.
 */
export function solarPosition(ms, latitude, longitude) {
  const lat = Number(latitude) * DEG
  const lon = Number(longitude)
  const jd = ms / 86400000 + 2440587.5
  const n = jd - 2451545.0
  const L = ((280.460 + 0.9856474 * n) % 360 + 360) % 360
  const g = (((357.528 + 0.9856003 * n) % 360 + 360) % 360) * DEG
  const lambda = (L + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * DEG
  const eps = (23.439 - 0.0000004 * n) * DEG
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda))
  const dec = Math.asin(Math.sin(eps) * Math.sin(lambda))
  const gmstHours = ((18.697374558 + 24.06570982441908 * n) % 24 + 24) % 24
  let ha = gmstHours * 15 + lon - ra * RAD
  ha = ((ha + 180) % 360 + 360) % 360 - 180
  const H = ha * DEG
  const sinAlt = Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(H)
  const altitude = Math.asin(clamp(sinAlt, -1, 1)) * RAD
  let azimuth = Math.atan2(-Math.sin(H), Math.tan(dec) * Math.cos(lat) - Math.sin(lat) * Math.cos(H)) * RAD
  azimuth = (azimuth + 360) % 360
  return { altitude, azimuth }
}

/**
 * Moon phase from mean synodic month.
 * @returns {{ phase: number, illumination: number }} phase 0 = new, 0.5 = full.
 */
export function moonPhase(ms) {
  const jd = ms / 86400000 + 2440587.5
  const synodic = 29.530588853
  const phase = (((jd - 2451550.1) / synodic) % 1 + 1) % 1
  const illumination = (1 - Math.cos(2 * Math.PI * phase)) / 2
  return { phase, illumination }
}

// ---------------------------------------------------------------------------
// Label-based estimates (CMA hourly precipitation classes)
// ---------------------------------------------------------------------------

/**
 * Estimate precipitation rate (mm/h, water equivalent) from a Chinese label / scene id.
 * CMA hourly classes: 小雨 ≤2.5, 中雨 2.6–8, 大雨 8.1–15.9, 暴雨 ≥16.
 */
export function estimatePrecipFromLabel(label = '', sceneId = '') {
  const s = String(label || '')
  let rain = 0
  let snow = 0
  if (/特大暴雨/.test(s)) rain = 80
  else if (/大暴雨/.test(s)) rain = 50
  else if (/暴雨/.test(s)) rain = 28
  else if (/大雨/.test(s)) rain = 12
  else if (/中雨/.test(s)) rain = 5
  else if (/雷阵雨|雷雨/.test(s)) rain = 7
  else if (/阵雨/.test(s)) rain = 4
  else if (/冻雨/.test(s)) rain = 2
  else if (/毛毛雨|细雨|零星/.test(s)) rain = 0.4
  else if (/小雨/.test(s)) rain = 1.5
  else if (/雨夹雪/.test(s)) { rain = 1.2; snow = 0.6 }
  else if (/雨/.test(s)) rain = 2

  if (/暴雪/.test(s)) snow = 3.5
  else if (/大雪/.test(s)) snow = 1.8
  else if (/中雪/.test(s)) snow = 0.8
  else if (/阵雪/.test(s)) snow = 0.6
  else if (/小雪/.test(s)) snow = 0.3
  else if (/雪/.test(s) && snow === 0) snow = 0.5

  if (rain === 0 && snow === 0) {
    switch (sceneId) {
      case 'weather-drizzle': rain = 0.4; break
      case 'weather-rain': rain = 1.5; break
      case 'weather-heavy-rain': rain = 12; break
      case 'weather-thunderstorm': rain = 7; break
      case 'weather-light-snow': snow = 0.3; break
      case 'weather-heavy-snow': snow = 1.8; break
      default: break
    }
  }
  return { rain, snow }
}

/** Cloud-cover band (%) implied by a scene id: [min, typical, max]. */
function cloudBandForScene(sceneId, label = '') {
  if (/雨|雪|雹/.test(label) || /drizzle|rain|thunder|snow/.test(sceneId)) return [85, 98, 100]
  if (/雾|霾/.test(label) || sceneId === 'weather-fog') return [70, 92, 100]
  if (/阴/.test(label) || sceneId === 'weather-overcast') return [80, 95, 100]
  if (/多云|少云|晴间/.test(label) || sceneId === 'weather-cloudy') return [25, 55, 80]
  if (/晴/.test(label) || /clear/.test(sceneId)) return [0, 10, 35]
  return [0, 50, 100]
}

function visibilityForScene(sceneId, label = '', rainRate = 0) {
  if (/大雾|浓雾/.test(label)) return 300
  if (/雾/.test(label) || sceneId === 'weather-fog') return 800
  if (/霾/.test(label)) return 3000
  if (rainRate >= 16) return 2500
  if (rainRate >= 8) return 5000
  if (rainRate > 0) return 10000
  return 18000
}

// ---------------------------------------------------------------------------
// Open-Meteo enrichment (keyless)
// ---------------------------------------------------------------------------

/** Normalize an Open-Meteo `current` payload into atmos enrichment fields. */
export function normalizeOpenMeteoAtmos(payload, nowMs = Date.now()) {
  const cur = payload?.current
  if (!cur || typeof cur !== 'object') return null
  const interval = finite(cur.interval) || 900
  const perHour = 3600 / interval
  const rainMm = (finite(cur.rain) || 0) + (finite(cur.showers) || 0)
  const precipMm = finite(cur.precipitation)
  const snowCm = finite(cur.snowfall) || 0
  return {
    source: 'open-meteo',
    fetchedAt: nowMs,
    rainRate: Math.max(0, (rainMm > 0 ? rainMm : Math.max(0, (precipMm || 0) - snowCm)) * perHour),
    // 1 cm fresh snow ≈ 1 mm water (10:1 ratio)
    snowRate: Math.max(0, snowCm * perHour),
    windSpeed: finite(cur.wind_speed_10m),
    windGust: finite(cur.wind_gusts_10m),
    windDir: finite(cur.wind_direction_10m),
    cloudCover: finite(cur.cloud_cover),
    visibility: finite(cur.visibility),
    temp: finite(cur.temperature_2m),
    humidity: finite(cur.relative_humidity_2m),
    weatherCode: finite(cur.weather_code),
    isDay: cur.is_day === undefined ? null : cur.is_day !== 0,
  }
}

/** Fetch Open-Meteo current physical fields used by 「临窗」. Never throws. */
export async function fetchAtmosEnrichment({ latitude, longitude, timeoutMs = 6000 } = {}) {
  const lat = Number(latitude)
  const lon = Number(longitude)
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const params = new URLSearchParams({
    latitude: String(lat),
    longitude: String(lon),
    current: [
      'temperature_2m', 'relative_humidity_2m', 'precipitation', 'rain', 'showers', 'snowfall',
      'weather_code', 'cloud_cover', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m',
      'visibility', 'is_day',
    ].join(','),
    wind_speed_unit: 'ms',
    timezone: 'auto',
  })
  try {
    const res = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: 'application/json' },
    })
    if (!res.ok) return null
    return normalizeOpenMeteoAtmos(await res.json())
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Atmos vector
// ---------------------------------------------------------------------------

const ENRICH_MAX_AGE_MS = 90 * 60 * 1000

/**
 * Build the continuous atmos vector for the scene currently shown on the canopy.
 *
 * @param {object} opts
 * @param {object|null} opts.scene - activeScene from decideSceneState (weather or solar-term)
 * @param {object|null} opts.live - weather.current (CMA / Open-Meteo / wttr)
 * @param {object|null} opts.enrich - normalizeOpenMeteoAtmos() output
 * @param {number} opts.nowMs
 * @param {number} opts.latitude
 * @param {number} opts.longitude
 */
export function buildAtmos({ scene = null, live = null, enrich = null, nowMs = Date.now(), latitude, longitude } = {}) {
  const isWeather = scene?.kind === 'weather'
  const label = isWeather ? String(scene.weatherLabel || scene.title || '') : ''
  const sceneId = isWeather ? String(scene.scene || '') : ''
  const isLiveScene = isWeather && !scene.isPreview && (scene.dayOffset === 0 || scene.dayOffset === undefined)
  const enrichFresh = enrich && Number.isFinite(enrich.fetchedAt) && nowMs - enrich.fetchedAt < ENRICH_MAX_AGE_MS
    ? enrich
    : null

  // --- precipitation: CMA label decides IF, Open-Meteo refines HOW MUCH ---
  const est = estimatePrecipFromLabel(label, sceneId)
  let rainRate = est.rain
  let snowRate = est.snow
  let precipSource = rainRate > 0 || snowRate > 0 ? 'label' : 'none'
  if (isLiveScene && enrichFresh) {
    if (est.rain > 0 && enrichFresh.rainRate > 0) {
      rainRate = clamp(enrichFresh.rainRate, est.rain * 0.4, est.rain * 2.5)
      precipSource = 'open-meteo'
    }
    if (est.snow > 0 && enrichFresh.snowRate > 0) {
      snowRate = clamp(enrichFresh.snowRate, est.snow * 0.4, est.snow * 2.5)
      precipSource = 'open-meteo'
    }
  }

  // --- wind: Open-Meteo m/s > CMA Beaufort > km/h > calm default ---
  let windSpeed = null
  let windDir = null
  let windGust = null
  let windSource = 'estimate'
  if (enrichFresh && Number.isFinite(enrichFresh.windSpeed)) {
    windSpeed = enrichFresh.windSpeed
    windDir = enrichFresh.windDir
    windGust = enrichFresh.windGust
    windSource = 'open-meteo'
  }
  if (windSpeed === null && live) {
    const level = parseCmaWindPower(live.windPower)
    if (level !== null) {
      windSpeed = beaufortToMs(level)
      windSource = 'cma'
    } else if (Number.isFinite(Number(live.windKmh)) && live.windKmh !== null) {
      windSpeed = Number(live.windKmh) / 3.6
      windSource = 'kmh'
    }
  }
  if (windDir === null && live) windDir = parseCnWindDirection(live.windDirName)
  if (windSpeed === null) windSpeed = 2.4
  if (windDir === null) windDir = 90
  if (!Number.isFinite(windGust) || windGust === null || windGust < windSpeed) windGust = windSpeed * 1.4

  // --- cloud / visibility, clamped to what the authoritative label implies ---
  const band = cloudBandForScene(sceneId, label)
  const cloudCover = isLiveScene && enrichFresh && Number.isFinite(enrichFresh.cloudCover)
    ? clamp(enrichFresh.cloudCover, band[0], band[2])
    : band[1]
  const visEstimate = visibilityForScene(sceneId, label, rainRate)
  const visibility = isLiveScene && enrichFresh && Number.isFinite(enrichFresh.visibility)
    ? Math.min(enrichFresh.visibility, visEstimate * 2)
    : visEstimate

  const rawSun = solarPosition(nowMs, latitude, longitude)
  let sun = rawSun
  if (!isLiveScene && isWeather) {
    if (sceneId === 'weather-clear-night') {
      if (rawSun.altitude > -12) sun = { altitude: -28, azimuth: 215 }
    } else if (sceneId === 'weather-clear-day') {
      if (rawSun.altitude < 14) sun = { altitude: 32, azimuth: 132 }
    } else if (rawSun.altitude < 8) {
      sun = { altitude: 26, azimuth: 145 }
    }
    if (sceneId === 'weather-drizzle') {
      windSpeed = Math.min(windSpeed, 2.2)
      windGust = windSpeed * 1.25
    } else if (sceneId === 'weather-heavy-rain') {
      windSpeed = Math.max(windSpeed, 8.8)
      windGust = Math.max(windGust, windSpeed * 1.45)
    } else if (sceneId === 'weather-thunderstorm') {
      windSpeed = Math.max(windSpeed, 11.2)
      windGust = Math.max(windGust, windSpeed * 1.55)
    }
  }
  const moon = moonPhase(nowMs)
  const thunder = /雷/.test(label) || sceneId === 'weather-thunderstorm'
  const precip = rainRate > 0 && snowRate > 0 ? 'mixed' : rainRate > 0 ? 'rain' : snowRate > 0 ? 'snow' : 'none'

  const round = (v, d = 2) => Math.round(v * 10 ** d) / 10 ** d
  return {
    version: 1,
    computedAt: nowMs,
    sceneId,
    label,
    precip,
    rainRate: round(rainRate),
    snowRate: round(snowRate),
    windSpeed: round(windSpeed),
    windGust: round(windGust),
    windDir: Math.round(windDir),
    cloudCover: Math.round(cloudCover),
    visibility: Math.round(visibility),
    temp: finite(live?.temp ?? enrichFresh?.temp),
    humidity: finite(live?.humidity ?? enrichFresh?.humidity),
    thunder,
    sun: { altitude: round(sun.altitude), azimuth: round(sun.azimuth) },
    moon: { phase: round(moon.phase, 3), illumination: round(moon.illumination, 3) },
    sources: { precip: precipSource, wind: windSource, enrich: enrichFresh ? 'open-meteo' : 'none' },
  }
}
