/**
 * Client half of @local/dsh-solar-weather for DeepSeek Harness (V2 Minimalist Editorial).
 *
 * Design principles:
 * - Zero floating card/pill chrome at rest: solar term, city, and today+tomorrow weather
 *   sit directly embedded inside the gossamer top atmospheric strip.
 * - Directly displays BOTH Today (今) and Tomorrow (明) weather inline (no Day-After-Tomorrow,
 *   no manual clicking required to read both days).
 * - Clean Windows titlebar integration: horizontally feathers out before the top-right
 *   Minimize / Maximize / Close caption buttons so native controls never clash with the sky.
 * - Clear visual & semantic separation between Solar Term scenes (节气) and Weather scenes (天气).
 */
;(() => {
  const __MOD_URL__ = typeof document !== 'undefined' ? document.currentScript?.src : undefined

  window.__ModuleLoader__.load({
    id: '@local/dsh-solar-weather',
    factory(require) {
      const React = require('react')
      const h = React.createElement
      const { useCallback, useEffect, useMemo, useRef, useState } = React

      const PANEL_ID = 'solar-weather'
      const API_PREFIX = '/solar-weather'
      const STYLE_TAG_ID = '@local/dsh-solar-weather/styles-v20'

      function apiUrl(subpath) {
        const full = API_PREFIX + subpath
        try {
          const page = new URL(window.location.href || window.location.origin + '/')
          const mod = new URL(__MOD_URL__ || page.href, page)
          const idx = mod.pathname.indexOf('/plugins/')
          if (mod.origin === page.origin && idx >= 0) {
            const base = new URL(mod.pathname.slice(0, idx + 1), page)
            return new URL(full.slice(1), base).toString()
          }
        } catch { /* fallback */ }
        return full
      }

      async function callApi(subpath, init) {
        const res = await fetch(apiUrl(subpath), {
          ...init,
          headers: {
            accept: 'application/json',
            ...(init && init.body ? { 'content-type': 'application/json' } : {}),
            ...(init && init.headers ? init.headers : {}),
          },
        })
        const text = await res.text()
        let json = null
        try { json = text ? JSON.parse(text) : null } catch { json = null }
        if (!res.ok) throw new Error((json && json.error) || `HTTP ${res.status}`)
        return json
      }

      // -----------------------------------------------------------------------
      // Shared reactive client store
      // -----------------------------------------------------------------------
      const listeners = new Set()
      let storeState = {
        loaded: false,
        loading: false,
        error: '',
        data: null,
        labAtmos: null,
        collapsed: false,
        dark: typeof document !== 'undefined' && document.body?.hasAttribute('data-ds-dark-theme'),
      }

      function emit() {
        for (const fn of listeners) {
          try { fn(storeState) } catch { /* ignore */ }
        }
      }

      function setStore(patch) {
        storeState = { ...storeState, ...patch }
        emit()
      }

      let refreshTimer = null
      let midnightTimer = null
      let themeObserver = null
      let eventSource = null
      let sseReconnectTimer = null
      let activeSubscribers = 0

      async function fetchState(endpoint = '/state', init = undefined) {
        setStore({ loading: true, error: '' })
        try {
          const data = await callApi(endpoint, init)
          setStore({ loaded: true, loading: false, error: '', data })
          return data
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          setStore({ loading: false, error: msg })
          return null
        }
      }

      async function mutateReminderApi(payload) {
        const res = await callApi('/reminders', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        if (res && res.reminders && storeState.data) {
          setStore({ data: { ...storeState.data, reminders: res.reminders } })
        } else {
          void fetchState('/state')
        }
        return res
      }

      async function mutateCategoryApi(payload) {
        const res = await callApi('/categories', {
          method: 'POST',
          body: JSON.stringify(payload),
        })
        if (res && res.reminders && storeState.data) {
          setStore({ data: { ...storeState.data, reminders: res.reminders } })
        } else {
          void fetchState('/state')
        }
        return res
      }

      async function fetchRemindersMonth(year, month) {
        const res = await callApi(`/reminders?year=${year}&month=${month}`)
        if (res && res.reminders && storeState.data) {
          setStore({ data: { ...storeState.data, reminders: res.reminders } })
        }
        return res?.reminders || null
      }

      function connectEventStream() {
        if (typeof EventSource === 'undefined' || eventSource !== null) return
        try {
          const es = new EventSource(apiUrl('/events'))
          eventSource = es
          es.onmessage = (evt) => {
            try {
              const msg = JSON.parse(evt.data || '{}')
              if (msg.type === 'reminders' || msg.type === 'config' || msg.type === 'caldav') {
                void fetchState('/state')
              }
            } catch { /* ignore */ }
          }
          es.onerror = () => {
            try { es.close() } catch { /* ignore */ }
            if (eventSource === es) eventSource = null
            if (activeSubscribers > 0 && sseReconnectTimer === null) {
              sseReconnectTimer = setTimeout(() => {
                sseReconnectTimer = null
                if (activeSubscribers > 0) connectEventStream()
              }, 5000)
            }
          }
        } catch { /* ignore */ }
      }

      function scheduleMidnightRefresh() {
        if (midnightTimer) clearTimeout(midnightTimer)
        const now = new Date()
        const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 10)
        const waitMs = Math.max(10000, next.getTime() - now.getTime())
        midnightTimer = setTimeout(() => {
          void fetchState('/refresh', { method: 'POST' })
          scheduleMidnightRefresh()
        }, Math.min(waitMs, 24 * 3600 * 1000))
      }

      function ensureStoreLifecycle() {
        if (refreshTimer === null) {
          void fetchState('/state')
          refreshTimer = setInterval(() => {
            if (!document.hidden) void fetchState('/state')
          }, 15 * 60 * 1000)
          scheduleMidnightRefresh()
        }
        connectEventStream()
        if (themeObserver === null && typeof MutationObserver !== 'undefined' && document.body) {
          const readDark = () => document.body.hasAttribute('data-ds-dark-theme')
          setStore({ dark: readDark() })
          themeObserver = new MutationObserver(() => {
            const d = readDark()
            if (d !== storeState.dark) setStore({ dark: d })
          })
          themeObserver.observe(document.body, { attributes: true, attributeFilter: ['data-ds-dark-theme'] })
        }
      }

      function teardownStoreLifecycle() {
        if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null }
        if (midnightTimer) { clearTimeout(midnightTimer); midnightTimer = null }
        if (sseReconnectTimer) { clearTimeout(sseReconnectTimer); sseReconnectTimer = null }
        if (eventSource) { try { eventSource.close() } catch { /* ignore */ } eventSource = null }
        if (themeObserver) { themeObserver.disconnect(); themeObserver = null }
      }

      function useSolarWeatherStore() {
        const [snap, setSnap] = useState(storeState)
        useEffect(() => {
          activeSubscribers += 1
          ensureStoreLifecycle()
          listeners.add(setSnap)
          setSnap(storeState)
          return () => {
            listeners.delete(setSnap)
            activeSubscribers -= 1
            if (activeSubscribers <= 0) {
              activeSubscribers = 0
              teardownStoreLifecycle()
            }
          }
        }, [])
        return snap
      }

      // -----------------------------------------------------------------------
      // Minimalist Stylesheet (DSH-native typography & seamless background embed)
      // -----------------------------------------------------------------------
      const CSS = `
.dsh-sw-overlay-root {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 0;
  z-index: 30;
  pointer-events: none !important;
  user-select: none;
  font-family: var(--dsh-font-family-text, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif);
}

/* Gossamer atmospheric canopy: soft vertical dissolve + right-side clearance for Win caption buttons */
.dsh-sw-canopy {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  z-index: 58;
  pointer-events: none !important;
  overflow: hidden;
  transition: height 0.4s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.4s ease;
  -webkit-mask-image: linear-gradient(to bottom, rgba(0,0,0,0.96) 0px, rgba(0,0,0,0.74) var(--dsh-sw-seam-y, 36px), rgba(0,0,0,0.20) 76%, transparent 100%);
  mask-image: linear-gradient(to bottom, rgba(0,0,0,0.96) 0px, rgba(0,0,0,0.74) var(--dsh-sw-seam-y, 36px), rgba(0,0,0,0.20) 76%, transparent 100%);
}

/* On Windows custom titlebar, cleanly yield right 148px to native Minimize/Maximize/Close buttons */
html[data-windows-titlebar] .dsh-sw-canopy {
  right: 148px;
  -webkit-mask-image:
    linear-gradient(to bottom, rgba(0,0,0,0.96) 0px, rgba(0,0,0,0.74) var(--dsh-sw-seam-y, 36px), rgba(0,0,0,0.20) 76%, transparent 100%),
    linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,1) calc(100% - 96px), transparent 100%);
  -webkit-mask-composite: source-in;
  mask-image:
    linear-gradient(to bottom, rgba(0,0,0,0.96) 0px, rgba(0,0,0,0.74) var(--dsh-sw-seam-y, 36px), rgba(0,0,0,0.20) 76%, transparent 100%),
    linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,1) calc(100% - 96px), transparent 100%);
  mask-composite: intersect;
}

.dsh-sw-canopy canvas {
  display: block;
  width: 100%;
  height: 100%;
  pointer-events: none !important;
}

/* Lightweight left-sidebar atmospheric wing: tracks live sidebar width and never intrudes on chat */
.dsh-sw-canopy-side {
  position: fixed;
  top: 0;
  left: 0;
  bottom: 0;
  width: 0;
  z-index: 58;
  pointer-events: none !important;
  overflow: hidden;
  transition: opacity 0.4s ease;
  -webkit-mask-image: linear-gradient(
    to bottom,
    rgba(0,0,0,0.96) 0px,
    rgba(0,0,0,0.74) var(--dsh-sw-seam-y, 36px),
    rgba(0,0,0,0.68) 180px,
    rgba(0,0,0,0.56) 66%,
    rgba(0,0,0,0.26) 90%,
    transparent 100%
  );
  mask-image: linear-gradient(
    to bottom,
    rgba(0,0,0,0.96) 0px,
    rgba(0,0,0,0.74) var(--dsh-sw-seam-y, 36px),
    rgba(0,0,0,0.68) 180px,
    rgba(0,0,0,0.56) 66%,
    rgba(0,0,0,0.26) 90%,
    transparent 100%
  );
}

.dsh-sw-canopy-side canvas {
  display: block;
  pointer-events: none !important;
}

/* Embedded top bar anchor — flush inside native titlebar strip, zero floating box chrome */
.dsh-sw-bar-anchor {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: var(--dsh-windows-titlebar-height, 36px);
  z-index: 64;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0 24px;
  box-sizing: border-box;
  pointer-events: none !important;
}

/* Respect Windows right caption buttons (148px) and left sidebar area */
html[data-windows-titlebar] .dsh-sw-bar-anchor {
  right: 154px;
  padding-left: 16px;
  padding-right: 16px;
}

.dsh-sw-bar-anchor.align-left,
html[data-windows-titlebar] .dsh-sw-bar-anchor.align-left {
  justify-content: flex-start;
  padding-left: var(--dsh-sw-left-clearance, 248px);
}
@media (max-width: 1024px) {
  .dsh-sw-bar-anchor.align-left {
    padding-left: var(--dsh-sw-left-clearance, 72px);
  }
  html[data-windows-titlebar] .dsh-sw-bar-anchor.align-left {
    padding-left: var(--dsh-sw-left-clearance, 200px);
  }
}

/* Lock Solar-Term + Weather ~5 chars (60px) left of center to align with DSH split-pane,
   while Reminders expand strictly rightward with extra breathing room before caption buttons */
.dsh-sw-bar-grid {
  width: 100%;
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr) 120px;
  align-items: center;
  column-gap: 4px;
  pointer-events: none;
}
.dsh-sw-bar-anchor.align-left .dsh-sw-bar-grid {
  display: inline-flex;
  width: auto;
  max-width: 100%;
  gap: 4px;
}
.dsh-sw-bar-center {
  grid-column: 2;
  justify-self: center;
  display: inline-flex;
  align-items: center;
  min-width: 0;
}
.dsh-sw-bar-right {
  grid-column: 3 / span 2;
  justify-self: start;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

/* The embedded ambient readout itself: unified 12px/16px baseline, zero floating box chrome */
.dsh-sw-ambient {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  height: 26px;
  padding: 0 9px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 84%, transparent);
  font: inherit;
  font-size: 12px;
  font-weight: 400;
  letter-spacing: 0.01em;
  line-height: 16px;
  white-space: nowrap;
  max-width: 100%;
  overflow: hidden;
  cursor: pointer;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  transition: background 0.18s ease, color 0.18s ease, opacity 0.18s ease;
}

.dsh-sw-ambient:hover,
.dsh-sw-ambient[aria-expanded="true"] {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}

.dsh-sw-ambient-solar {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 16px;
  line-height: 16px;
  min-width: 0;
}

.dsh-sw-emblem {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  line-height: 0;
}

.dsh-sw-term-title {
  display: inline-flex;
  align-items: center;
  height: 16px;
  font-size: 12px;
  font-weight: 500;
  line-height: 16px;
  letter-spacing: 0.02em;
  color: var(--dsw-alias-label-primary, #171717);
}

.dsh-sw-hairline {
  width: 1px;
  height: 11px;
  background: currentColor;
  opacity: 0.16;
  flex: none;
}

.dsh-sw-city {
  display: inline-flex;
  align-items: center;
  height: 16px;
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  flex: none;
}

.dsh-sw-day-inline {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 16px;
  font-size: 12px;
  line-height: 16px;
  font-variant-numeric: tabular-nums;
  color: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 78%, transparent);
}
.dsh-sw-day-inline.is-primary {
  color: var(--dsw-alias-label-primary, #171717);
  font-weight: 500;
}
.dsh-sw-day-prefix {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-weight: 400;
}
.dsh-sw-day-temp {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  font-weight: 400;
}
.dsh-sw-care {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  height: 16px;
  margin-left: 1px;
  flex: none;
}
.dsh-sw-care-item {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
}
.dsh-sw-dot-sep {
  display: inline-flex;
  align-items: center;
  height: 16px;
  line-height: 16px;
  opacity: 0.34;
  font-size: 12px;
}

.dsh-sw-preview-reset {
  appearance: none;
  border: 0;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 7%, transparent);
  color: var(--dsw-alias-label-secondary, #666);
  border-radius: 5px;
  padding: 2px 6px;
  margin-left: 2px;
  font: inherit;
  font-size: 10.5px;
  cursor: pointer;
  pointer-events: auto;
  -webkit-app-region: no-drag;
}
.dsh-sw-preview-reset:hover {
  color: var(--dsw-alias-label-primary, #111);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 12%, transparent);
}

.dsh-sw-collapsed-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #888);
  font: inherit;
  font-size: 11.5px;
  padding: 3px 8px;
  border-radius: 6px;
  cursor: pointer;
  opacity: 0.65;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  pointer-events: auto;
  -webkit-app-region: no-drag;
}
.dsh-sw-collapsed-btn:hover {
  opacity: 1;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
}

/* Minimalist Popover Card */
.dsh-sw-pop-wrap {
  position: fixed;
  top: calc(var(--dsh-windows-titlebar-height, 36px) + 6px);
  left: 50%;
  transform: translateX(-50%);
  z-index: 68;
  pointer-events: auto;
  -webkit-app-region: no-drag;
}
html[data-windows-titlebar] .dsh-sw-pop-wrap {
  left: calc(50% - 134px);
}
.dsh-sw-pop-wrap.align-left,
html[data-windows-titlebar] .dsh-sw-pop-wrap.align-left {
  left: var(--dsh-sw-left-clearance, 248px);
  right: auto;
  max-width: calc(100vw - var(--dsh-sw-left-clearance, 248px) - 16px);
  transform: none;
}
.dsh-sw-pop-wrap.align-left .dsh-sw-popover {
  max-width: 100%;
}

.dsh-sw-popover {
  width: min(372px, calc(100vw - 32px));
  border-radius: 12px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.24)));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #ffffff)) 96%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.14), 0 1px 2px rgba(0, 0, 0, 0.06);
  backdrop-filter: blur(22px) saturate(1.2);
  -webkit-backdrop-filter: blur(22px) saturate(1.2);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  box-sizing: border-box;
  animation: dsh-sw-fade-in 0.16s cubic-bezier(0.16, 1, 0.3, 1);
}
@keyframes dsh-sw-fade-in {
  from { opacity: 0; transform: translateY(-4px); }
  to { opacity: 1; transform: translateY(0); }
}

.dsh-sw-pop-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}
.dsh-sw-pop-headline {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 14px;
  font-weight: 500;
}
.dsh-sw-pop-headline.is-solar {
  font-family: "Songti SC", "Noto Serif SC", Georgia, serif;
  font-size: 15px;
}
.dsh-sw-pop-meta {
  margin-top: 3px;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #777);
  line-height: 1.5;
}
.dsh-sw-subtle-pill {
  font-size: 10.5px;
  padding: 2px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-secondary, #666);
  white-space: nowrap;
}

/* 2-Day Grid (Today & Tomorrow ONLY) */
.dsh-sw-2day {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.dsh-sw-day-card {
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-base, transparent);
  border-radius: 9px;
  padding: 9px 10px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-sw-day-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #777);
}
.dsh-sw-day-top b {
  color: var(--dsw-alias-label-primary, #171717);
  font-weight: 500;
}
.dsh-sw-day-chip {
  appearance: none;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 5px 7px;
  border-radius: 6px;
  border: 0.5px solid transparent;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4%, transparent);
  color: var(--dsw-alias-label-primary, #222);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  text-align: left;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.dsh-sw-day-chip:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 8%, transparent);
}
.dsh-sw-day-chip.is-solar {
  color: #9e4334;
  background: rgba(166, 66, 50, 0.07);
}
body[data-ds-dark-theme] .dsh-sw-day-chip.is-solar {
  color: #e49888;
  background: rgba(228, 152, 136, 0.10);
}

/* 5-Day Forecast Micro-Strip inside Weather Popover */
.dsh-sw-5day {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 5px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-5day-item {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 3px;
  padding: 6px 4px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.14));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 2.5%, transparent);
  text-align: center;
}
.dsh-sw-5day-item.is-today {
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.26));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
}
.dsh-sw-5day-dow {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #777);
  white-space: nowrap;
}
.dsh-sw-5day-item.is-today .dsh-sw-5day-dow {
  color: var(--dsw-alias-label-primary, #171717);
  font-weight: 500;
}
.dsh-sw-5day-lbl {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #666);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 100%;
}
.dsh-sw-5day-temp {
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  color: var(--dsw-alias-label-primary, #171717);
  opacity: 0.85;
  white-space: nowrap;
}

.dsh-sw-pop-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}

/* Quiet architectural buttons & segmented controls */
.dsh-sw-btn {
  appearance: none;
  font: inherit;
  font-size: 12px;
  font-weight: 450;
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.20));
  background: transparent;
  color: var(--dsw-alias-label-primary, #222);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, border-color 0.14s ease, color 0.14s ease;
}
.dsh-sw-btn:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.32));
}
.dsh-sw-btn:disabled { opacity: 0.45; cursor: default; }
.dsh-sw-btn.ghost {
  border-color: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  padding: 5px 8px;
}
.dsh-sw-btn.ghost:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary, #171717);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
}
.dsh-sw-btn.solid {
  background: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
  border-color: transparent;
}
.dsh-sw-btn.solid:hover:not(:disabled) {
  opacity: 0.88;
  background: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-btn.active {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 9%, transparent);
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.36));
  font-weight: 500;
}

.dsh-sw-seg {
  display: inline-flex;
  padding: 2px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, transparent);
  gap: 2px;
}
.dsh-sw-seg button {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 11.5px;
  padding: 4px 10px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.14s ease, color 0.14s ease;
}
.dsh-sw-seg button.is-on {
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #171717);
  font-weight: 500;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.08);
}

/* Control Panel (Sidebar main & Modal) */
.dsh-sw-panel {
  height: 100%;
  overflow: auto;
  padding: 26px 28px 56px;
  color: var(--dsw-alias-label-primary);
  box-sizing: border-box;
}
.dsh-sw-panel-inner {
  max-width: 920px;
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.dsh-sw-panel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  padding-bottom: 2px;
}
.dsh-sw-panel-brand {
  display: flex;
  align-items: baseline;
  gap: 10px;
  flex-wrap: wrap;
}
.dsh-sw-panel-title {
  margin: 0;
  font-size: 19px;
  font-weight: 600;
  letter-spacing: -0.01em;
  line-height: 1.25;
}
.dsh-sw-panel-sub {
  margin: 0;
  font-size: 12.5px;
  color: var(--dsw-alias-label-secondary);
  letter-spacing: 0.04em;
}
.dsh-sw-card {
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.22)));
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)));
  border-radius: 12px;
  padding: 16px 18px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.dsh-sw-card-head {
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-sw-row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-sw-input {
  font: inherit;
  font-size: 12.5px;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  border: 1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.22));
  border-radius: 8px;
  padding: 6px 10px;
  outline: none;
}
.dsh-sw-input:focus {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary, rgba(128,128,128,0.5)));
}
.dsh-sw-switch {
  position: relative;
  width: 34px;
  height: 20px;
  border-radius: 999px;
  border: 0;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 16%, transparent);
  cursor: pointer;
  padding: 0;
  flex: none;
  transition: background 0.16s ease;
}
.dsh-sw-switch[aria-checked="true"] {
  background: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-switch-knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-base, #fff);
  transition: transform 0.16s ease;
}
.dsh-sw-switch[aria-checked="true"] .dsh-sw-switch-knob {
  transform: translateX(14px);
}
.dsh-sw-grid-terms {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
  gap: 7px;
}
.dsh-sw-term-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  border-radius: 9px;
  padding: 8px 10px;
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
  font: inherit;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.dsh-sw-term-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4%, var(--dsw-alias-bg-base));
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.30));
}
.dsh-sw-term-btn.is-active {
  border-color: rgba(166, 66, 50, 0.45);
  background: rgba(166, 66, 50, 0.06);
}
.dsh-sw-term-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 4px;
}
.dsh-sw-term-name {
  font-family: "Songti SC", "Noto Serif SC", Georgia, serif;
  font-size: 13.5px;
  font-weight: 500;
}
.dsh-sw-term-date {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-sw-term-poetic {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  opacity: 0.85;
}
.dsh-sw-grid-weather {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(106px, 1fr));
  gap: 7px;
}
.dsh-sw-weather-btn {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  border-radius: 9px;
  padding: 8px 10px;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 7px;
  font: inherit;
  font-size: 12px;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.dsh-sw-weather-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4%, var(--dsw-alias-bg-base));
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.30));
}
.dsh-sw-weather-btn.is-active {
  border-color: var(--dsw-alias-label-primary);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, var(--dsw-alias-bg-base));
}
.dsh-sw-city-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-sw-setting-list {
  display: flex;
  flex-direction: column;
}
.dsh-sw-setting-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.14));
  font-size: 12.5px;
}
.dsh-sw-setting-row:last-child {
  border-bottom: 0;
  padding-bottom: 0;
}
.dsh-sw-setting-row:first-child {
  padding-top: 0;
}

/* Compact 2-Column Bento Appearance & Scheduling Grid */
.dsh-sw-pref-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  transition: opacity 0.16s ease;
}
.dsh-sw-pref-body.is-dimmed {
  opacity: 0.52;
}
.dsh-sw-pref-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.dsh-sw-pref-tile {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 11px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-base, transparent);
  min-height: 38px;
  box-sizing: border-box;
}
.dsh-sw-pref-tile.is-full {
  grid-column: 1 / -1;
}
.dsh-sw-pref-label {
  font-size: 12px;
  color: var(--dsw-alias-label-primary);
  white-space: nowrap;
}
.dsh-sw-pref-label-stack {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
  flex-wrap: wrap;
}
.dsh-sw-pref-subhint {
  font-size: 11px;
  color: var(--dsw-alias-label-tertiary);
}
.dsh-sw-pref-val {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
  margin-left: 5px;
}
.dsh-sw-pref-range {
  width: 112px;
  accent-color: var(--dsw-alias-label-primary, #171717);
  cursor: pointer;
}
.dsh-sw-pref-toggles {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
/* Weather Lab (Linchuang physics tuner inside Preview Gallery) */
.dsh-sw-lab {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.dsh-sw-lab-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex-wrap: wrap;
}
.dsh-sw-lab-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.dsh-sw-lab-chip {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.20));
  background: var(--dsw-alias-bg-base, transparent);
  color: var(--dsw-alias-label-primary);
  border-radius: 999px;
  padding: 4px 10px;
  font: inherit;
  font-size: 11.5px;
  cursor: pointer;
  transition: border-color 0.14s ease, background 0.14s ease;
}
.dsh-sw-lab-chip:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, var(--dsw-alias-bg-base));
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.32));
}
.dsh-sw-lab-chip.is-active {
  border-color: var(--dsw-alias-label-primary);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 8%, var(--dsw-alias-bg-base));
  font-weight: 500;
}
.dsh-sw-lab-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.dsh-sw-lab-ctrl {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
  background: var(--dsw-alias-bg-base, transparent);
}
.dsh-sw-lab-ctrl-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 11.5px;
  color: var(--dsw-alias-label-primary);
}
.dsh-sw-lab-ctrl-val {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-sw-lab-range {
  width: 100%;
  accent-color: var(--dsw-alias-label-primary, #171717);
  cursor: pointer;
}
.dsh-sw-pref-toggle-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 11px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-base, transparent);
  font-size: 12px;
}
@media (max-width: 720px) {
  .dsh-sw-pref-grid,
  .dsh-sw-pref-toggles {
    grid-template-columns: 1fr;
  }
}
.dsh-sw-muted {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
}

/* Modal Wrapper */
.dsh-sw-modal-mask {
  position: fixed;
  inset: 0;
  z-index: 54;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  background: rgba(0, 0, 0, 0.36);
  backdrop-filter: blur(4px);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 50px 20px 24px;
  box-sizing: border-box;
}
.dsh-sw-modal-box {
  width: min(880px, 100%);
  max-height: 100%;
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.24)));
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.28);
  overflow: hidden;
}
.dsh-sw-modal-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 12px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.18));
  flex: none;
}
.dsh-sw-modal-brand {
  display: inline-flex;
  align-items: baseline;
  gap: 8px;
}
.dsh-sw-modal-title {
  font-weight: 600;
  font-size: 14px;
  color: var(--dsw-alias-label-primary);
}
.dsh-sw-modal-sub {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  letter-spacing: 0.03em;
}
.dsh-sw-modal-body {
  flex: 1;
  min-height: 0;
  overflow: auto;
}
.dsh-sw-modal-body .dsh-sw-panel {
  padding: 16px 20px 26px;
  height: auto;
}

/* Top-bar right-side reminder trigger (unified 12px/16px alignment!) */
.dsh-sw-rem-trigger {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 26px;
  padding: 0 8px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: color-mix(in srgb, var(--dsw-alias-label-primary, #1f2328) 84%, transparent);
  font: inherit;
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
  max-width: min(300px, 100%);
  overflow: hidden;
  cursor: pointer;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  transition: background 0.16s ease, color 0.16s ease, opacity 0.16s ease;
}
.dsh-sw-rem-trigger:hover,
.dsh-sw-rem-trigger[aria-expanded="true"] {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-rem-trigger.is-quiet {
  color: var(--dsw-alias-label-secondary, #6b7280);
  opacity: 0.72;
}
.dsh-sw-rem-trigger.is-quiet:hover {
  opacity: 1;
}
.dsh-sw-rem-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #c97a32;
  flex: none;
}
body[data-ds-dark-theme] .dsh-sw-rem-dot {
  background: #e6a866;
}
.dsh-sw-rem-stage {
  position: relative;
  display: grid;
  align-items: center;
  height: 20px;
  min-width: 0;
  flex: 1 1 auto;
  overflow: hidden;
}
.dsh-sw-rem-stage.is-transitioning {
  -webkit-mask-image: linear-gradient(to bottom, transparent 0%, #000 18%, #000 82%, transparent 100%);
  mask-image: linear-gradient(to bottom, transparent 0%, #000 18%, #000 82%, transparent 100%);
}
.dsh-sw-rem-slide {
  grid-area: 1 / 1;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
  overflow: hidden;
  will-change: transform, opacity;
}
.dsh-sw-rem-slide.is-leave-down {
  pointer-events: none;
  animation: dsh-sw-rem-leave-down 0.48s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
.dsh-sw-rem-slide.is-enter-top {
  animation: dsh-sw-rem-enter-top 0.48s cubic-bezier(0.22, 1, 0.36, 1) forwards;
}
@keyframes dsh-sw-rem-leave-down {
  0% { opacity: 1; transform: translateY(0); }
  100% { opacity: 0; transform: translateY(90%); }
}
@keyframes dsh-sw-rem-enter-top {
  0% { opacity: 0; transform: translateY(-90%); }
  100% { opacity: 1; transform: translateY(0); }
}
.dsh-sw-nl-chip {
  appearance: none;
  font: inherit;
  font-size: 10.5px;
  line-height: 15px;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.24));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, transparent);
  color: var(--dsw-alias-label-secondary, #555);
  cursor: pointer;
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}
.dsh-sw-nl-chip:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 10%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}

/* Microsoft To Do-inspired Quick-Add Composer */
.dsh-sw-qa-wrap {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dsh-sw-qa-box {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 4px 3px 6px;
  border-radius: 9px;
  border: 1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-base, #fff);
  transition: border-color 0.14s ease, box-shadow 0.14s ease;
}
.dsh-sw-qa-box:focus-within {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary, rgba(128,128,128,0.46)));
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary, var(--dsw-alias-label-primary, #171717)) 12%, transparent);
}
.dsh-sw-qa-cat {
  appearance: none;
  font: inherit;
  font-size: 11px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, #555);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, transparent);
  border: 0;
  border-radius: 6px;
  padding: 3px 6px;
  cursor: pointer;
  outline: none;
  flex: none;
  transition: background 0.12s ease, color 0.12s ease;
}
.dsh-sw-qa-cat:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 9%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-qa-input {
  flex: 1 1 110px;
  min-width: 0;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-primary, #171717);
  background: transparent;
  border: 0;
  padding: 4px 4px;
  outline: none;
}
.dsh-sw-qa-input::placeholder {
  color: var(--dsw-alias-label-secondary, #8c959f);
  opacity: 0.78;
}
.dsh-sw-qa-tools {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.dsh-sw-qa-icon-wrap {
  position: relative;
  display: inline-flex;
}
.dsh-sw-qa-icon-btn {
  appearance: none;
  width: 26px;
  height: 26px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #6b7280);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  padding: 0;
  position: relative;
  transition: background 0.12s ease, color 0.12s ease;
}
.dsh-sw-qa-icon-btn:hover,
.dsh-sw-qa-icon-btn.is-open {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 7%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-qa-icon-btn.is-active {
  color: #3a70b8;
  background: rgba(58, 112, 184, 0.10);
}
body[data-ds-dark-theme] .dsh-sw-qa-icon-btn.is-active {
  color: #82b5f2;
  background: rgba(130, 181, 242, 0.14);
}
.dsh-sw-qa-icon-dot {
  position: absolute;
  top: 4px;
  right: 4px;
  width: 4.5px;
  height: 4.5px;
  border-radius: 50%;
  background: currentColor;
}
.dsh-sw-qa-submit {
  appearance: none;
  width: 26px;
  height: 26px;
  margin-left: 3px;
  border-radius: 999px;
  border: 0;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 9%, transparent);
  color: var(--dsw-alias-label-secondary, #8c959f);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: not-allowed;
  padding: 0;
  flex: none;
  transition: background 0.14s ease, color 0.14s ease, transform 0.1s ease, opacity 0.14s ease;
}
.dsh-sw-qa-submit.is-ready {
  background: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
  cursor: pointer;
}
.dsh-sw-qa-submit.is-ready:hover {
  opacity: 0.88;
}
.dsh-sw-qa-submit.is-ready:active {
  transform: scale(0.92);
}
.dsh-sw-qa-menu {
  position: absolute;
  bottom: calc(100% + 7px);
  right: 0;
  min-width: 196px;
  padding: 5px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.24)));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #ffffff)) 98%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16), 0 1px 3px rgba(0, 0, 0, 0.06);
  backdrop-filter: blur(18px);
  -webkit-backdrop-filter: blur(18px);
  z-index: 86;
  display: flex;
  flex-direction: column;
  gap: 2px;
  animation: dsh-sw-fade-in 0.12s cubic-bezier(0.16, 1, 0.3, 1);
}
.dsh-sw-qa-menu.is-down {
  bottom: auto;
  top: calc(100% + 5px);
  left: 0;
  right: auto;
}
.dsh-sw-qa-menu-title {
  font-size: 10.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-secondary, #888);
  padding: 3px 8px 4px;
}
.dsh-sw-qa-menu-item {
  appearance: none;
  width: 100%;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #171717);
  font: inherit;
  font-size: 12px;
  line-height: 17px;
  padding: 6px 8px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  cursor: pointer;
  text-align: left;
  transition: background 0.1s ease;
}
.dsh-sw-qa-menu-item:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
}
.dsh-sw-qa-menu-item.is-selected {
  background: rgba(58, 112, 184, 0.10);
  color: #3a70b8;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-qa-menu-item.is-selected {
  background: rgba(130, 181, 242, 0.14);
  color: #82b5f2;
}
.dsh-sw-qa-menu-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #888);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.dsh-sw-qa-menu-sep {
  height: 1px;
  background: var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
  margin: 3px 4px;
}
.dsh-sw-qa-menu-danger {
  color: #c24b4b;
}
body[data-ds-dark-theme] .dsh-sw-qa-menu-danger {
  color: #ef8b8b;
}
.dsh-sw-qa-custom {
  padding: 6px 6px 4px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.dsh-sw-qa-custom-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 5px;
}

/* Direct Embedded Mini Date & Time Pickers (Zero extra-click native inputs) */
.dsh-sw-mp-date {
  width: 224px;
  padding: 5px 5px 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-sw-mp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
}
.dsh-sw-mp-nav {
  appearance: none;
  width: 22px;
  height: 22px;
  border-radius: 6px;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.dsh-sw-mp-nav:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 7%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-mp-month {
  font-size: 12px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.dsh-sw-mp-today-btn {
  appearance: none;
  border: 0;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 10.5px;
  padding: 2px 6px;
  border-radius: 5px;
  cursor: pointer;
}
.dsh-sw-mp-today-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 11%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-mp-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 2px;
}
.dsh-sw-mp-dow {
  font-size: 10px;
  color: var(--dsw-alias-label-secondary, #888);
  text-align: center;
  padding: 1px 0 3px;
}
.dsh-sw-mp-day {
  appearance: none;
  height: 25px;
  border-radius: 6px;
  border: 1px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-primary, #171717);
  font: inherit;
  font-size: 11.5px;
  font-variant-numeric: tabular-nums;
  padding: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  transition: background 0.1s ease, color 0.1s ease, border-color 0.1s ease;
}
.dsh-sw-mp-day:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 7%, transparent);
}
.dsh-sw-mp-day.is-out {
  color: var(--dsw-alias-label-secondary, #999);
  opacity: 0.45;
}
.dsh-sw-mp-day.is-today {
  border-color: color-mix(in srgb, #3a70b8 55%, transparent);
  color: #3a70b8;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-mp-day.is-today {
  border-color: color-mix(in srgb, #82b5f2 55%, transparent);
  color: #82b5f2;
}
.dsh-sw-mp-day.is-selected {
  background: var(--dsw-alias-label-primary, #171717);
  border-color: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
  font-weight: 600;
  opacity: 1;
}
.dsh-sw-mp-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 5px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-mp-preview {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #666);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.dsh-sw-mp-time {
  width: 214px;
  padding: 5px 5px 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-sw-mp-time-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 2px 2px 4px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-mp-time-readout {
  font-size: 15px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0.02em;
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-mp-qmins {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.dsh-sw-mp-qmin {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.20));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 10.5px;
  font-variant-numeric: tabular-nums;
  padding: 1.5px 5px;
  border-radius: 5px;
  cursor: pointer;
}
.dsh-sw-mp-qmin:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-mp-qmin.is-on {
  background: rgba(58, 112, 184, 0.12);
  border-color: rgba(58, 112, 184, 0.35);
  color: #3a70b8;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-mp-qmin.is-on {
  background: rgba(130, 181, 242, 0.16);
  border-color: rgba(130, 181, 242, 0.38);
  color: #82b5f2;
}
.dsh-sw-mp-cols {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 6px;
}
.dsh-sw-mp-col-wrap {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dsh-sw-mp-col-label {
  font-size: 10px;
  color: var(--dsw-alias-label-secondary, #888);
  text-align: center;
}
.dsh-sw-mp-col {
  height: 146px;
  overflow-y: auto;
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding: 2px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 2%, transparent);
  scrollbar-width: thin;
}
.dsh-sw-mp-slot {
  appearance: none;
  flex: none;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary, #171717);
  font: inherit;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background 0.08s ease;
}
.dsh-sw-mp-slot:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 7%, transparent);
}
.dsh-sw-mp-slot.is-selected {
  background: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
  font-weight: 600;
}
.dsh-sw-qa-dows {
  display: flex;
  align-items: center;
  gap: 3px;
}
.dsh-sw-qa-dow {
  appearance: none;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.22));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.dsh-sw-qa-dow.is-on {
  background: var(--dsw-alias-label-primary, #171717);
  border-color: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
  font-weight: 500;
}
.dsh-sw-qa-chips {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
  padding-left: 2px;
}
.dsh-sw-qa-chip {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  line-height: 15px;
  padding: 2px 6px;
  border-radius: 6px;
  border: 0.5px solid rgba(58, 112, 184, 0.28);
  background: rgba(58, 112, 184, 0.08);
  color: #3a70b8;
}
body[data-ds-dark-theme] .dsh-sw-qa-chip {
  border-color: rgba(130, 181, 242, 0.32);
  background: rgba(130, 181, 242, 0.12);
  color: #82b5f2;
}
.dsh-sw-qa-chip-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  padding: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
.dsh-sw-qa-chip-x {
  appearance: none;
  border: 0;
  background: transparent;
  color: inherit;
  font: inherit;
  font-size: 11.5px;
  line-height: 1;
  padding: 0 1px;
  opacity: 0.65;
  cursor: pointer;
}
.dsh-sw-qa-chip-x:hover {
  opacity: 1;
}
.dsh-sw-rem-prefix {
  font-size: 12px;
  line-height: 16px;
  color: var(--dsw-alias-label-secondary, #6b7280);
  flex: none;
  font-variant-numeric: tabular-nums;
}
.dsh-sw-rem-title {
  font-size: 12px;
  line-height: 16px;
  font-weight: 450;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-sw-rem-more {
  font-size: 11px;
  line-height: 14px;
  padding: 0 4px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 8%, transparent);
  color: var(--dsw-alias-label-secondary, #666);
  flex: none;
  font-variant-numeric: tabular-nums;
}

/* Monthly Overview Popover */
.dsh-sw-rem-pop {
  width: min(504px, calc(100vw - 32px));
}
.dsh-sw-cal-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dsh-sw-cal-month {
  font-size: 13.5px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
}
.dsh-sw-cat-filters {
  position: relative;
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.dsh-sw-cat-filter {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font: inherit;
  font-size: 11px;
  line-height: 15px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.20));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.dsh-sw-cat-filter:hover {
  color: var(--dsw-alias-label-primary, #171717);
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.34));
}
.dsh-sw-cat-filter.is-on {
  background: color-mix(in srgb, var(--cat-color, var(--dsw-alias-label-primary, #171717)) 14%, transparent);
  border-color: color-mix(in srgb, var(--cat-color, var(--dsw-alias-label-primary, #171717)) 48%, transparent);
  color: var(--cat-color, var(--dsw-alias-label-primary, #171717));
  font-weight: 500;
}
.dsh-sw-cat-manage-btn {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font: inherit;
  font-size: 11px;
  line-height: 15px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px dashed var(--dsw-alias-border-l3, rgba(128,128,128,0.26));
  background: transparent;
  color: var(--dsw-alias-label-secondary, #777);
  cursor: pointer;
  transition: background 0.12s ease, border-color 0.12s ease, color 0.12s ease;
}
.dsh-sw-cat-manage-btn:hover,
.dsh-sw-cat-manage-btn.is-open {
  border-style: solid;
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.36));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-tag-mgr {
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  z-index: 46;
  width: 312px;
  max-width: 100%;
  border-radius: 11px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.26)));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #ffffff)) 98%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.20), 0 1px 3px rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(22px) saturate(1.2);
  -webkit-backdrop-filter: blur(22px) saturate(1.2);
  padding: 10px 11px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  box-sizing: border-box;
  animation: dsh-sw-fade-in 0.12s ease;
}
.dsh-sw-tag-mgr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.dsh-sw-tag-mgr-title {
  font-size: 12px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.dsh-sw-tag-add-form {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-tag-add-row {
  display: flex;
  align-items: center;
  gap: 6px;
}
.dsh-sw-tag-add-row .dsh-sw-input {
  flex: 1;
  min-width: 0;
  padding: 4.5px 8px;
  font-size: 11.5px;
}
.dsh-sw-tag-swatches {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.dsh-sw-tag-swatch {
  appearance: none;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1.5px solid transparent;
  background: var(--sw-color, #6c727a);
  cursor: pointer;
  padding: 0;
  transition: transform 0.12s ease, box-shadow 0.12s ease;
}
.dsh-sw-tag-swatch:hover {
  transform: scale(1.16);
}
.dsh-sw-tag-swatch.is-selected {
  box-shadow: 0 0 0 1.5px var(--dsw-alias-bg-base, #fff), 0 0 0 3px var(--sw-color, #171717);
  transform: scale(1.08);
}
.dsh-sw-tag-mgr-err {
  font-size: 11px;
  color: #c24b4b;
  line-height: 1.4;
}
body[data-ds-dark-theme] .dsh-sw-tag-mgr-err {
  color: #ef8b8b;
}
.dsh-sw-tag-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
  max-height: 220px;
  overflow: auto;
  padding-right: 2px;
}
.dsh-sw-tag-item {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 4px 6px;
  border-radius: 7px;
  border: 1px solid transparent;
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dsh-sw-tag-item:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4%, transparent);
  border-color: var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-tag-row {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.dsh-sw-tag-color-btn {
  appearance: none;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  border: 1px solid color-mix(in srgb, var(--dsw-alias-label-primary, #000) 14%, transparent);
  background: var(--cat-color, #6c727a);
  cursor: pointer;
  padding: 0;
  flex: none;
  transition: transform 0.12s ease;
}
.dsh-sw-tag-color-btn:hover {
  transform: scale(1.18);
}
.dsh-sw-tag-name-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-primary, #171717);
  font: inherit;
  font-size: 12px;
  font-weight: 450;
  text-align: left;
  padding: 2px 4px;
  margin: -2px -4px;
  border-radius: 5px;
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
}
.dsh-sw-tag-name-btn:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, transparent);
}
.dsh-sw-tag-name-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: 12px;
  padding: 2px 6px;
  border-radius: 5px;
  border: 1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.34));
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #171717);
  outline: none;
}
.dsh-sw-tag-count {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #888);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.dsh-sw-tag-del {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #888);
  font: inherit;
  font-size: 10.5px;
  padding: 2px 6px;
  border-radius: 5px;
  cursor: pointer;
  flex: none;
  white-space: nowrap;
  transition: background 0.12s ease, color 0.12s ease;
}
.dsh-sw-tag-del:hover {
  color: #c24b4b;
  background: rgba(194, 75, 75, 0.10);
}
.dsh-sw-tag-del.is-armed {
  color: #fff;
  background: #c24b4b;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-tag-del:hover {
  color: #ef8b8b;
  background: rgba(239, 139, 139, 0.14);
}
body[data-ds-dark-theme] .dsh-sw-tag-del.is-armed {
  color: #fff;
  background: #b84242;
}
.dsh-sw-tag-recolor {
  padding-left: 21px;
  padding-bottom: 2px;
}
.dsh-sw-tag-mgr-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 7px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #888);
}
.dsh-sw-tag-new-hint {
  font-size: 10px;
  padding: 1px 5px;
  border-radius: 4px;
  background: color-mix(in srgb, #2e7d8a 14%, transparent);
  color: #2e7d8a;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-tag-new-hint {
  background: color-mix(in srgb, #6ec4d2 18%, transparent);
  color: #6ec4d2;
}
.dsh-sw-cat-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--cat-color, #6c727a);
  flex: none;
}
.dsh-sw-cat-pill {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  font-size: 10.5px;
  line-height: 15px;
  font-weight: 500;
  padding: 1px 6px;
  border-radius: 5px;
  background: color-mix(in srgb, var(--cat-color, #6c727a) 13%, transparent);
  color: var(--cat-color, #6c727a);
  white-space: nowrap;
  flex: none;
}
.dsh-sw-cat-select {
  font: inherit;
  font-size: 11px;
  padding: 5px 6px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.20));
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #171717);
  cursor: pointer;
  outline: none;
}
.dsh-sw-cal-wrap {
  position: relative;
}
.dsh-sw-cal-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  gap: 3px;
}
.dsh-sw-cal-dow {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #888);
  padding: 2px 0 4px;
  text-align: center;
}
.dsh-sw-cal-cell {
  appearance: none;
  border: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #fff) 65%, transparent);
  color: var(--dsw-alias-label-primary, #222);
  border-radius: 8px;
  min-height: 54px;
  padding: 3px 3px 4px;
  display: flex;
  flex-direction: column;
  align-items: stretch;
  justify-content: flex-start;
  gap: 2px;
  font: inherit;
  text-align: left;
  cursor: pointer;
  overflow: hidden;
  transition: background 0.12s ease, border-color 0.12s ease, box-shadow 0.12s ease;
}
.dsh-sw-cal-grid.is-large .dsh-sw-cal-cell {
  min-height: 68px;
  padding: 4px 5px 5px;
  gap: 3px;
}
.dsh-sw-cal-cell:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, var(--dsw-alias-bg-base, #fff));
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.32));
}
.dsh-sw-cal-cell.is-today {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5%, var(--dsw-alias-bg-base, #fff));
  border-color: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 24%, transparent);
}
.dsh-sw-cal-cell.is-selected {
  border-color: var(--dsw-alias-label-primary, #171717);
  box-shadow: inset 0 0 0 0.8px var(--dsw-alias-label-primary, #171717);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 7%, var(--dsw-alias-bg-base, #fff));
}
.dsh-sw-cal-cell-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 2px;
}
.dsh-sw-cal-day-wrap {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  min-width: 0;
}
.dsh-sw-cal-weather-ico {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  line-height: 0;
  opacity: 0.9;
  flex: none;
}
.dsh-sw-cal-daynum {
  font-size: 11px;
  line-height: 15px;
  font-variant-numeric: tabular-nums;
  padding: 0 3px;
  border-radius: 4px;
  color: var(--dsw-alias-label-secondary, #666);
}
.dsh-sw-cal-cell.has-items .dsh-sw-cal-daynum {
  color: var(--dsw-alias-label-primary, #171717);
  font-weight: 500;
}
.dsh-sw-cal-cell.is-today .dsh-sw-cal-daynum {
  background: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
  font-weight: 600;
}
.dsh-sw-cal-tags {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.dsh-sw-cal-tag {
  display: block;
  font-size: 9.5px;
  line-height: 13px;
  padding: 1px 3px;
  border-radius: 4px;
  border-left: 2px solid var(--cat-color, #6c727a);
  background: color-mix(in srgb, var(--cat-color, #6c727a) 13%, transparent);
  color: var(--cat-color, #6c727a);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.dsh-sw-cal-grid.is-large .dsh-sw-cal-tag {
  font-size: 10.5px;
  line-height: 15px;
  padding: 1px 4px;
}
.dsh-sw-cal-tag.is-done {
  opacity: 0.48;
  text-decoration: line-through;
}
.dsh-sw-cal-tag-cat {
  font-weight: 600;
  margin-right: 2px;
}
.dsh-sw-cal-more {
  font-size: 9.5px;
  line-height: 12px;
  color: var(--dsw-alias-label-secondary, #777);
  padding-left: 2px;
  font-variant-numeric: tabular-nums;
}

/* Floating Hover Preview Card on Calendar Date */
.dsh-sw-cal-preview {
  position: absolute;
  z-index: 32;
  pointer-events: none;
  width: 248px;
  max-width: calc(100% - 6px);
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.24)));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #ffffff)) 98%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.18), 0 1px 3px rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(20px) saturate(1.2);
  -webkit-backdrop-filter: blur(20px) saturate(1.2);
  padding: 9px 11px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  box-sizing: border-box;
  animation: dsh-sw-fade-in 0.12s ease;
}
.dsh-sw-cal-preview-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-bottom: 5px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
  font-size: 11.5px;
  font-weight: 500;
}
.dsh-sw-cal-preview-list {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.dsh-sw-cal-preview-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dsh-sw-cal-preview-row {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}
.dsh-sw-cal-preview-title {
  font-size: 12px;
  font-weight: 450;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1;
}
.dsh-sw-cal-preview-title.is-done {
  text-decoration: line-through;
  opacity: 0.52;
}
.dsh-sw-cal-preview-time {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #777);
  font-variant-numeric: tabular-nums;
  flex: none;
}
.dsh-sw-cal-preview-note {
  font-size: 10.5px;
  color: var(--dsw-alias-label-secondary, #777);
  padding-left: 2px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-sw-cal-preview-foot {
  font-size: 10px;
  color: var(--dsw-alias-label-secondary, #888);
  padding-top: 3px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}

.dsh-sw-rem-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 220px;
  overflow: auto;
  padding-right: 2px;
}
.dsh-sw-rem-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-base, transparent);
  transition: background 0.12s ease, border-color 0.12s ease;
}
.dsh-sw-rem-row:hover {
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.32));
}
.dsh-sw-rem-check {
  appearance: none;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  border: 1.4px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.42));
  background: transparent;
  cursor: pointer;
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  padding: 0;
  color: var(--dsw-alias-bg-base, #fff);
}
.dsh-sw-rem-check.is-done {
  background: var(--dsw-alias-label-primary, #171717);
  border-color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-rem-body {
  flex: 1;
  min-width: 0;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.dsh-sw-rem-name {
  font-size: 12.5px;
  font-weight: 450;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dsh-sw-rem-name.is-done {
  text-decoration: line-through;
  opacity: 0.5;
}
.dsh-sw-rem-sub {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #777);
  display: flex;
  align-items: center;
  gap: 6px;
  font-variant-numeric: tabular-nums;
}
/* To Do-Inspired Auto-Save Reminder Detail Inspector */
.dsh-sw-detail {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 10px 11px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.22)));
  background: var(--dsw-alias-bg-base, #fff);
  position: relative;
}
.dsh-sw-detail-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dsh-sw-detail-back {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 11.5px;
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 2px 5px 2px 2px;
  border-radius: 6px;
  cursor: pointer;
}
.dsh-sw-detail-back:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 6%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-detail-saved {
  font-size: 10.5px;
  color: #2e7d55;
  opacity: 0.9;
}
body[data-ds-dark-theme] .dsh-sw-detail-saved {
  color: #6bc497;
}
.dsh-sw-detail-title-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 2px 6px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-detail-title-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: 13.5px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary, #171717);
  background: transparent;
  border: 0;
  border-radius: 6px;
  padding: 3px 5px;
  margin: -3px -5px;
  outline: none;
  transition: background 0.12s ease;
}
.dsh-sw-detail-title-input:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 3.5%, transparent);
}
.dsh-sw-detail-title-input:focus {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 5.5%, transparent);
}
.dsh-sw-detail-title-input.is-done {
  text-decoration: line-through;
  opacity: 0.55;
}
.dsh-sw-detail-actions {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.dsh-sw-detail-action {
  position: relative;
  display: flex;
  align-items: center;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 2%, transparent);
  transition: border-color 0.12s ease, background 0.12s ease;
}
.dsh-sw-detail-action:hover,
.dsh-sw-detail-action.is-open {
  border-color: var(--dsw-alias-border-l4, rgba(128,128,128,0.32));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4.5%, transparent);
}
.dsh-sw-detail-action-btn {
  appearance: none;
  flex: 1;
  min-width: 0;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #666);
  font: inherit;
  font-size: 12px;
  padding: 6.5px 9px;
  display: flex;
  align-items: center;
  gap: 8px;
  cursor: pointer;
  text-align: left;
}
.dsh-sw-detail-action.is-set .dsh-sw-detail-action-btn {
  color: #3a70b8;
  font-weight: 450;
}
body[data-ds-dark-theme] .dsh-sw-detail-action.is-set .dsh-sw-detail-action-btn {
  color: #82b5f2;
}
.dsh-sw-detail-action-key {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #888);
  font-weight: 400;
  margin-left: auto;
  white-space: nowrap;
}
.dsh-sw-detail-action-clear {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #888);
  width: 24px;
  height: 24px;
  margin-right: 3px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  font-size: 13px;
  line-height: 1;
  flex: none;
}
.dsh-sw-detail-action-clear:hover {
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 8%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-detail-section {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dsh-sw-detail-note-wrap {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  padding: 6px 8px;
  border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 2%, transparent);
  color: var(--dsw-alias-label-secondary, #777);
}
.dsh-sw-detail-note-wrap:focus-within {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-border-l4, rgba(128,128,128,0.42)));
  background: var(--dsw-alias-bg-base, #fff);
}
.dsh-sw-detail-note {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: 12px;
  line-height: 1.45;
  color: var(--dsw-alias-label-primary, #171717);
  background: transparent;
  border: 0;
  outline: none;
  resize: none;
  padding: 0;
}
.dsh-sw-detail-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 7px;
  border-top: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-del-btn {
  appearance: none;
  border: 0.5px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #777);
  font: inherit;
  font-size: 11.5px;
  padding: 4px 8px;
  border-radius: 6px;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  cursor: pointer;
  transition: background 0.12s ease, color 0.12s ease, border-color 0.12s ease;
}
.dsh-sw-del-btn:hover {
  color: #c24b4b;
  background: rgba(194, 75, 75, 0.08);
}
.dsh-sw-del-btn.is-armed {
  color: #fff;
  background: #c24b4b;
  border-color: #c24b4b;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-del-btn:hover {
  color: #ef8b8b;
  background: rgba(239, 139, 139, 0.12);
}
body[data-ds-dark-theme] .dsh-sw-del-btn.is-armed {
  color: #fff;
  background: #b84242;
}

/* Master-Detail Reminders Workspace (Settings Tab) */
.dsh-sw-rem-workspace {
  border: 1px solid var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.22)));
  background: var(--dsw-alias-settings-card-fill, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1)));
  border-radius: 12px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.dsh-sw-rem-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}
.dsh-sw-rem-split {
  display: grid;
  grid-template-columns: minmax(0, 1.32fr) minmax(290px, 1fr);
  gap: 14px;
  align-items: stretch;
}
.dsh-sw-rem-side {
  display: flex;
  flex-direction: column;
  gap: 9px;
  padding: 11px 12px;
  border-radius: 10px;
  border: 1px solid var(--dsw-alias-border-l3, rgba(128,128,128,0.18));
  background: var(--dsw-alias-bg-module-platform, color-mix(in srgb, var(--dsw-alias-bg-base, #fff) 72%, transparent));
  min-height: 360px;
  box-sizing: border-box;
}
.dsh-sw-rem-side-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-bottom: 7px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
}
.dsh-sw-rem-side-title {
  font-size: 13px;
  font-weight: 500;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.dsh-sw-rem-side-list {
  flex: 1;
  min-height: 160px;
  max-height: 330px;
  overflow: auto;
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding-right: 2px;
}
.dsh-sw-rem-side-empty {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  text-align: center;
  gap: 6px;
  padding: 24px 12px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.dsh-sw-rem-row.is-selected {
  border-color: var(--dsw-alias-label-primary, #171717);
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4%, var(--dsw-alias-bg-base, #fff));
}
.dsh-sw-rem-chevron {
  font-size: 13px;
  color: var(--dsw-alias-label-secondary, #999);
  opacity: 0.45;
  flex: none;
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.dsh-sw-rem-row:hover .dsh-sw-rem-chevron {
  opacity: 0.9;
  transform: translateX(1px);
}
@media (max-width: 780px) {
  .dsh-sw-rem-split {
    grid-template-columns: 1fr;
  }
  .dsh-sw-rem-side {
    min-height: 0;
  }
}

/* ControlPanel Top Tabs */
.dsh-sw-tabs {
  display: flex;
  gap: 4px;
  border-bottom: 1px solid var(--dsw-alias-border-l2, rgba(128,128,128,0.16));
  margin-bottom: 2px;
}
.dsh-sw-tab-btn {
  appearance: none;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  font-weight: 450;
  padding: 8px 12px 9px;
  margin-bottom: -1px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  transition: color 0.14s ease, border-color 0.14s ease;
}
.dsh-sw-tab-btn:hover {
  color: var(--dsw-alias-label-primary);
}
.dsh-sw-tab-btn.is-active {
  color: var(--dsw-alias-label-primary);
  border-bottom-color: var(--dsw-alias-label-primary);
  font-weight: 500;
}
.dsh-sw-tab-count {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 8%, transparent);
  color: var(--dsw-alias-label-secondary);
  font-variant-numeric: tabular-nums;
}
.dsh-sw-ai-hint {
  font-size: 11.5px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
  padding: 9px 12px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--dsw-alias-label-primary, #000) 4%, transparent);
}

/* 24 Solar Term Cinnabar Micro-Label inside Calendar Cells */
.dsh-sw-cal-solar {
  font-family: "Songti SC", "Noto Serif SC", Georgia, serif;
  font-size: 9.5px;
  line-height: 12px;
  color: #a64232;
  white-space: nowrap;
  flex: none;
  font-weight: 500;
}
body[data-ds-dark-theme] .dsh-sw-cal-solar {
  color: #e49686;
}
.dsh-sw-cal-preview-solar {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 5px 7px;
  border-radius: 7px;
  background: rgba(166, 66, 50, 0.07);
  color: #963c2e;
  font-size: 11px;
}
body[data-ds-dark-theme] .dsh-sw-cal-preview-solar {
  background: rgba(228, 150, 134, 0.11);
  color: #eab0a3;
}

/* Overdue Reminders Amber Recovery Bar */
.dsh-sw-overdue-bar {
  border-radius: 9px;
  border: 0.5px solid rgba(196, 125, 34, 0.34);
  background: rgba(196, 125, 34, 0.08);
  padding: 6px 9px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
body[data-ds-dark-theme] .dsh-sw-overdue-bar {
  border-color: rgba(235, 178, 92, 0.32);
  background: rgba(235, 178, 92, 0.10);
}
.dsh-sw-overdue-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.dsh-sw-overdue-toggle {
  appearance: none;
  border: 0;
  background: transparent;
  color: #9e6214;
  font: inherit;
  font-size: 11.5px;
  font-weight: 500;
  padding: 0;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 5px;
}
body[data-ds-dark-theme] .dsh-sw-overdue-toggle {
  color: #ebb25c;
}
.dsh-sw-overdue-act {
  appearance: none;
  border: 0.5px solid rgba(196, 125, 34, 0.35);
  background: color-mix(in srgb, var(--dsw-alias-bg-base, #fff) 70%, transparent);
  color: #9e6214;
  font: inherit;
  font-size: 10.5px;
  font-weight: 500;
  padding: 2px 7px;
  border-radius: 6px;
  cursor: pointer;
  white-space: nowrap;
}
.dsh-sw-overdue-act:hover {
  background: rgba(196, 125, 34, 0.16);
}
body[data-ds-dark-theme] .dsh-sw-overdue-act {
  border-color: rgba(235, 178, 92, 0.35);
  color: #f0be72;
}
.dsh-sw-overdue-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding-top: 4px;
  border-top: 0.5px solid rgba(196, 125, 34, 0.20);
}
.dsh-sw-overdue-row {
  display: flex;
  align-items: center;
  gap: 7px;
  font-size: 11.5px;
}
.dsh-sw-overdue-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-overdue-age {
  font-size: 10.5px;
  color: #9e6214;
  white-space: nowrap;
  flex: none;
}
body[data-ds-dark-theme] .dsh-sw-overdue-age {
  color: #ebb25c;
}

/* Completed Collapse & Search Bar */
.dsh-sw-done-toggle {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #888);
  font: inherit;
  font-size: 11px;
  padding: 4px 2px 2px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  align-self: flex-start;
}
.dsh-sw-done-toggle:hover {
  color: var(--dsw-alias-label-primary, #171717);
}
.dsh-sw-rem-search {
  font: inherit;
  font-size: 11.5px;
  padding: 4px 9px;
  border-radius: 7px;
  border: 1px solid var(--dsw-alias-border-l4, rgba(128,128,128,0.22));
  background: var(--dsw-alias-bg-base, #fff);
  color: var(--dsw-alias-label-primary, #171717);
  outline: none;
  width: 156px;
}
.dsh-sw-rem-search:focus {
  border-color: var(--dsw-alias-state-business-primary, var(--dsw-alias-border-l4, rgba(128,128,128,0.45)));
}

/* Top-Bar Reminder Hover Quick-Done Button + Due Bell Pulse */
.dsh-sw-rem-quick-done {
  appearance: none;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  border: 1.2px solid color-mix(in srgb, var(--dsw-alias-label-primary, #171717) 35%, transparent);
  background: transparent;
  color: var(--dsw-alias-label-primary, #171717);
  font-size: 10px;
  line-height: 1;
  padding: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  flex: none;
  opacity: 0;
  transform: scale(0.85);
  transition: opacity 0.14s ease, transform 0.14s ease, background 0.12s ease, color 0.12s ease;
}
.dsh-sw-rem-trigger:hover .dsh-sw-rem-quick-done,
.dsh-sw-rem-quick-done:focus-visible {
  opacity: 0.85;
  transform: scale(1);
}
.dsh-sw-rem-quick-done:hover {
  opacity: 1;
  background: var(--dsw-alias-label-primary, #171717);
  border-color: var(--dsw-alias-label-primary, #171717);
  color: var(--dsw-alias-bg-base, #fff);
}
@keyframes dsh-sw-bell-pulse {
  0%, 100% { transform: scale(1) rotate(0deg); }
  20% { transform: scale(1.16) rotate(-10deg); }
  45% { transform: scale(1.16) rotate(10deg); }
  70% { transform: scale(1.06) rotate(-5deg); }
}
.dsh-sw-bell-due {
  display: inline-flex;
  animation: dsh-sw-bell-pulse 1.5s ease-in-out infinite;
}

/* Due-Time Non-Blocking Floating Toast Stack */
.dsh-sw-due-stack {
  position: fixed;
  top: calc(var(--dsh-windows-titlebar-height, 36px) + 10px);
  right: 16px;
  z-index: 76;
  width: min(326px, calc(100vw - 28px));
  display: flex;
  flex-direction: column;
  gap: 8px;
  pointer-events: none;
}
.dsh-sw-due-toast {
  pointer-events: auto;
  -webkit-app-region: no-drag;
  border-radius: 12px;
  border: 1px solid color-mix(in srgb, #d4a644 48%, var(--dsw-alias-settings-card-stroke, var(--dsw-alias-border-l4, rgba(128,128,128,0.28))));
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-2, var(--dsw-alias-bg-layer-1, #ffffff)) 96%, transparent);
  color: var(--dsw-alias-label-primary, #171717);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.16), 0 1px 4px rgba(0, 0, 0, 0.08);
  backdrop-filter: blur(22px) saturate(1.25);
  -webkit-backdrop-filter: blur(22px) saturate(1.25);
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  animation: dsh-sw-fade-in 0.18s cubic-bezier(0.16, 1, 0.3, 1);
}
.dsh-sw-due-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
}
.dsh-sw-due-title {
  font-size: 13px;
  font-weight: 500;
  line-height: 1.4;
  word-break: break-word;
}
.dsh-sw-due-meta {
  font-size: 11px;
  color: var(--dsw-alias-label-secondary, #777);
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
}
.dsh-sw-due-actions {
  display: flex;
  align-items: center;
  gap: 5px;
  flex-wrap: wrap;
}
.dsh-sw-due-actions .dsh-sw-btn {
  padding: 3.5px 9px;
  font-size: 11.5px;
}
`

      function ensureStyles() {
        if (typeof document === 'undefined') return
        // Clean up any previous version style tag
        document.querySelectorAll('style[data-plugin="@local/dsh-solar-weather"]').forEach(el => {
          if (el.dataset.pluginCss !== STYLE_TAG_ID) el.remove()
        })
        if (document.querySelector(`style[data-plugin-css="${STYLE_TAG_ID}"]`)) return
        const tag = document.createElement('style')
        tag.dataset.plugin = '@local/dsh-solar-weather'
        tag.dataset.pluginCss = STYLE_TAG_ID
        tag.textContent = CSS
        document.head.appendChild(tag)
      }

      // -----------------------------------------------------------------------
      // Fine-stroke minimalist SVG weather icons
      // -----------------------------------------------------------------------
      function WeatherIcon({ type, size = 13 }) {
        const common = {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.65,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { flex: 'none', opacity: 0.78 },
        }
        if (type === 'snow-heavy' || type === 'snow-light') {
          return h('svg', common,
            h('line', { x1: 12, y1: 3.5, x2: 12, y2: 20.5 }),
            h('line', { x1: 4.6, y1: 7.75, x2: 19.4, y2: 16.25 }),
            h('line', { x1: 19.4, y1: 7.75, x2: 4.6, y2: 16.25 }),
            type === 'snow-heavy' ? h('circle', { cx: 12, cy: 12, r: 1.8, fill: 'currentColor', stroke: 'none' }) : null,
          )
        }
        if (type === 'thunder') {
          return h('svg', common,
            h('path', { d: 'M17.5 15.5H7a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17.2 7.2 3.6 3.6 0 0 1 17.5 15.5Z' }),
            h('polyline', { points: '13 13 10.6 17.2 13.4 17.2 11.4 21.5' }),
          )
        }
        if (type === 'rain-heavy' || type === 'rain-light' || type === 'drizzle') {
          return h('svg', common,
            h('path', { d: 'M18 14.2H7a4 4 0 0 1-.4-7.98A5.5 5.5 0 0 1 17.3 5.8 3.5 3.5 0 0 1 18 14.2Z' }),
            h('line', { x1: 9.2, y1: 17.5, x2: 8.2, y2: 20.5 }),
            h('line', { x1: 13.8, y1: 17.5, x2: 12.8, y2: 20.5 }),
            type === 'rain-heavy' ? h('line', { x1: 17.8, y1: 17.5, x2: 16.8, y2: 20.5 }) : null,
          )
        }
        if (type === 'sun') {
          return h('svg', common,
            h('circle', { cx: 12, cy: 12, r: 4 }),
            h('path', { d: 'M12 3v1.8M12 19.2V21M5.4 5.4l1.3 1.3M17.3 17.3l1.3 1.3M3 12h1.8M19.2 12H21M5.4 18.6l1.3-1.3M17.3 6.7l1.3-1.3' }),
          )
        }
        if (type === 'moon') {
          return h('svg', common,
            h('path', { d: 'M19.5 14.5A7.5 7.5 0 0 1 9.5 4.5a7.2 7.2 0 1 0 10 10Z' }),
          )
        }
        if (type === 'fog') {
          return h('svg', common,
            h('line', { x1: 4.5, y1: 9, x2: 19.5, y2: 9 }),
            h('line', { x1: 6.5, y1: 13.5, x2: 18.5, y2: 13.5 }),
            h('line', { x1: 4.5, y1: 18, x2: 15.5, y2: 18 }),
          )
        }
        return h('svg', common,
          h('path', { d: 'M17.5 17.5H7a4.2 4.2 0 0 1-.4-8.38A5.4 5.4 0 0 1 17.2 8.2 3.6 3.6 0 0 1 17.5 17.5Z' }),
        )
      }

      /**
       * Minimalist contextual care micro-icons shown right beside temperature:
       * - 'umbrella' (雨伞): rain / snow / precipitation
       * - 'coat' (保暖围巾 + 降温向下箭头): sudden cooling (>=3°C drop vs previous day)
       */
      function CareIcon({ kind, tip, suddenDrop = false, dark = false, size = 14 }) {
        const svgProps = {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: 'none' },
        }
        if (kind === 'umbrella') {
          const color = dark ? '#8bc2ea' : '#4a7fa8'
          return h('span', { className: 'dsh-sw-care-item', title: tip || '雨雪天气，记得带伞' },
            h('svg', svgProps,
              h('path', { d: 'M3.5 12.2A8.5 8.5 0 0 1 20.5 12.2Z', fill: color, fillOpacity: 0.22, stroke: color, strokeWidth: 1.7 }),
              h('path', { d: 'M12 3.2v1.2M12 12.2v6.6a1.8 1.8 0 0 1-3.6 0', stroke: color, strokeWidth: 1.7 }),
            ),
          )
        }
        // Warm scarf (reads as "添衣保暖"), with subtle icy ↓ arrow on sudden cooling
        const warm = dark ? '#e8a082' : '#bc6248'
        const cool = dark ? '#8bc2ea' : '#4a7fa8'
        return h('span', { className: 'dsh-sw-care-item', title: tip || '明显降温，注意添衣保暖', style: { gap: '1px' } },
          suddenDrop
            ? h('svg', {
              width: Math.max(7, Math.round(size * 0.56)),
              height: size,
              viewBox: '0 0 12 24',
              fill: 'none',
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
              'aria-hidden': true,
              style: { display: 'block', flex: 'none' },
            },
              h('path', { d: 'M6 5V18.2M2.5 14.8L6 18.6L9.5 14.8', stroke: cool, strokeWidth: 2.1 }),
            )
            : null,
          // Knitted scarf: neck wrap + hanging tail with stripe and fringe (reads clearly even at 13px)
          h('svg', svgProps,
            h('path', {
              d: 'M12.7 12.4L12.2 20H17.6L17.9 12',
              fill: warm,
              fillOpacity: 0.22,
              stroke: warm,
              strokeWidth: 1.5,
            }),
            h('path', { d: 'M12.4 16.2H17.7', stroke: warm, strokeWidth: 1.2 }),
            h('path', { d: 'M13.5 20.2V21.9M14.9 20.2V21.9M16.3 20.2V21.9', stroke: warm, strokeWidth: 1.1 }),
            h('path', { d: 'M3.8 6.4C5.2 11 8.4 13.2 12 13.2S18.8 11 20.2 6.4', stroke: warm, strokeWidth: 3.3 }),
          ),
        )
      }

      function CareBadges({ care, dark, size = 14 }) {
        if (!care || (!care.needUmbrella && !care.needScarf)) return null
        return h('span', { className: 'dsh-sw-care' },
          care.needUmbrella ? h(CareIcon, { kind: 'umbrella', tip: care.umbrellaTip, dark, size }) : null,
          care.needScarf ? h(CareIcon, { kind: 'coat', tip: care.scarfTip, suddenDrop: Boolean(care.suddenDrop), dark, size }) : null,
        )
      }

      function BellIcon({ size = 13, active = false, dark = false } = {}) {
        const goldStroke = dark ? '#ecc463' : '#c68f22'
        const goldFill = dark ? '#f3d078' : '#dca434'
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: goldStroke,
          strokeWidth: active ? 1.85 : 1.65,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: 'none', opacity: active ? 0.98 : 0.78 },
        },
          h('path', {
            d: 'M18 8.5A6 6 0 0 0 6 8.5c0 6.5-2.5 8-2.5 8h17s-2.5-1.5-2.5-8',
            fill: goldFill,
            fillOpacity: active ? 0.28 : 0.14,
          }),
          h('path', { d: 'M13.73 20a2 2 0 0 1-3.46 0' }),
        )
      }

      function QuickCalendarIcon({ size = 14 } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', flex: 'none' },
        },
          h('rect', { x: 3.5, y: 5, width: 17, height: 15.5, rx: 2.5 }),
          h('line', { x1: 8, y1: 3, x2: 8, y2: 6.5 }),
          h('line', { x1: 16, y1: 3, x2: 16, y2: 6.5 }),
          h('line', { x1: 3.5, y1: 9.8, x2: 20.5, y2: 9.8 }),
        )
      }

      function QuickClockIcon({ size = 14 } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', flex: 'none' },
        },
          h('circle', { cx: 12, cy: 12.5, r: 8 }),
          h('path', { d: 'M12 8.5v4.2l2.8 1.7' }),
          h('path', { d: 'M5.2 4.8L3.4 6.6M18.8 4.8l1.8 1.8' }),
        )
      }

      function QuickRepeatIcon({ size = 14 } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', flex: 'none' },
        },
          h('path', { d: 'M17 2.8l3.2 3.2-3.2 3.2' }),
          h('path', { d: 'M4 11V9.5A3.5 3.5 0 0 1 7.5 6h12.5' }),
          h('path', { d: 'M7 21.2L3.8 18 7 14.8' }),
          h('path', { d: 'M20 13v1.5A3.5 3.5 0 0 1 16.5 18H4' }),
        )
      }

      function QuickSubmitArrowIcon({ size = 14 } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 2.1, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', flex: 'none' },
        },
          h('line', { x1: 5, y1: 12, x2: 19, y2: 12 }),
          h('polyline', { points: '13 6 19 12 13 18' }),
        )
      }

      function NoteIcon({ size = 13 } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', flex: 'none', marginTop: '2px' },
        },
          h('path', { d: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z' }),
          h('polyline', { points: '14 3 14 9 20 9' }),
          h('line', { x1: 8, y1: 13, x2: 16, y2: 13 }),
          h('line', { x1: 8, y1: 17, x2: 13, y2: 17 }),
        )
      }

      function TrashIcon({ size = 13 } = {}) {
        return h('svg', {
          width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
          stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'aria-hidden': true, style: { display: 'block', flex: 'none' },
        },
          h('polyline', { points: '3 6 5 6 21 6' }),
          h('path', { d: 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6' }),
          h('path', { d: 'M10 11v6M14 11v6' }),
          h('path', { d: 'M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2' }),
        )
      }

      function SidebarIcon({ size = 18 } = {}) {
        return h('svg', {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
        },
          h('circle', { cx: 12, cy: 12, r: 8.2, strokeDasharray: '2.5 2.5' }),
          h('line', { x1: 12, y1: 6.8, x2: 12, y2: 17.2 }),
          h('line', { x1: 7.5, y1: 9.4, x2: 16.5, y2: 14.6 }),
          h('line', { x1: 16.5, y1: 9.4, x2: 7.5, y2: 14.6 }),
        )
      }

      /**
       * 24 bespoke miniature editorial SVG illustrations — one evocative seasonal emblem
       * for each Chinese Solar Term, rendered cleanly to the left of the Solar Term text.
       */
      function SolarTermEmblem({ termId, size = 17, dark = false }) {
        const ink = dark ? '#d8e0ec' : '#4a5568'
        const ice = dark ? '#9ec5eb' : '#5882b0'
        const snow = dark ? '#eef6ff' : '#7aa2cc'
        const plum = dark ? '#e48385' : '#c05256'
        const leaf = dark ? '#8ec9a4' : '#4c8c64'
        const blossom = dark ? '#e6a8b8' : '#cc7088'
        const rain = dark ? '#8fc4d8' : '#4d8ca8'
        const gold = dark ? '#e8c074' : '#c48d32'
        const warm = dark ? '#e89c6c' : '#c96a38'
        const autumn = dark ? '#df9064' : '#bc5d38'
        const mist = dark ? '#aebcc8' : '#7b8c9e'

        const svgProps = {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: 'none' },
        }

        let content = null
        switch (termId) {
          case 'daxue': // 踏雪寒梅：枯枝 + 红梅 + 飞雪
            content = [
              h('path', { key: 'b', d: 'M4 19C7.5 16.5 11.5 13 17.5 7.5', stroke: ink, strokeWidth: 1.5 }),
              h('path', { key: 'b2', d: 'M10.5 14C12 14.8 14 14.8 16 14', stroke: ink, strokeWidth: 1.2 }),
              h('circle', { key: 'p1', cx: 16.2, cy: 8.6, r: 2.3, fill: plum, opacity: 0.92 }),
              h('circle', { key: 'p2', cx: 18.6, cy: 10.2, r: 1.7, fill: plum, opacity: 0.78 }),
              h('circle', { key: 'p3', cx: 11.2, cy: 10.6, r: 1.9, fill: plum, opacity: 0.85 }),
              h('circle', { key: 'c1', cx: 16.2, cy: 8.6, r: 0.65, fill: '#fef3c7' }),
              h('circle', { key: 's1', cx: 7, cy: 7, r: 1.15, fill: snow, opacity: 0.9 }),
              h('circle', { key: 's2', cx: 19.5, cy: 16.5, r: 0.95, fill: snow, opacity: 0.8 }),
              h('circle', { key: 's3', cx: 13.5, cy: 5, r: 0.8, fill: snow, opacity: 0.75 }),
            ]
            break
          case 'xiaoxue': // 轻霰初雪：细巧六角雪晶
            content = [
              h('path', { key: 'a', d: 'M12 4v16M5.1 8l13.8 8M18.9 8L5.1 16', stroke: ice, strokeWidth: 1.4 }),
              h('circle', { key: 'c', cx: 12, cy: 12, r: 2.1, fill: snow, opacity: 0.45 }),
              h('circle', { key: 'd1', cx: 6.5, cy: 17.5, r: 1, fill: snow, opacity: 0.7 }),
            ]
            break
          case 'dongzhi': // 冬至：一阳初生暖日 + 冬夜微芒
            content = [
              h('path', { key: 'h', d: 'M3.5 16.5h17', stroke: ink, strokeWidth: 1.3, opacity: 0.6 }),
              h('path', { key: 's', d: 'M6.5 16.5a5.5 5.5 0 0 1 11 0', fill: warm, opacity: 0.85 }),
              h('path', { key: 'r', d: 'M12 5.5v2.2M7.2 7.8l1.4 1.4M16.8 7.8l-1.4 1.4', stroke: gold, strokeWidth: 1.4 }),
            ]
            break
          case 'xiaohan': // 小寒：冰凌凝霜
            content = [
              h('path', { key: 'i1', d: 'M7 5l2 10 2-10z', fill: ice, opacity: 0.78 }),
              h('path', { key: 'i2', d: 'M13 5l2.2 13.5L17.4 5z', fill: snow, opacity: 0.9 }),
              h('path', { key: 'top', d: 'M4.5 5h15', stroke: ice, strokeWidth: 1.5 }),
            ]
            break
          case 'dahan': // 大寒：岁寒松雪
            content = [
              h('path', { key: 't', d: 'M12 4.5l5.5 7.5h-3l4 6H5.5l4-6h-3z', fill: leaf, opacity: 0.72 }),
              h('path', { key: 'sn', d: 'M9.6 8.2L12 4.5l2.4 3.7c-.8.7-1.6.7-2.4 0-.8.7-1.6.7-2.4 0z', fill: snow }),
              h('line', { key: 'tr', x1: 12, y1: 18, x2: 12, y2: 20.5, stroke: ink, strokeWidth: 1.6 }),
            ]
            break
          case 'lichun': // 立春：新柳嫩芽
            content = [
              h('path', { key: 'st', d: 'M12 19.5V10.5', stroke: leaf, strokeWidth: 1.6 }),
              h('path', { key: 'l1', d: 'M12 12.5C12 8.2 15.5 6 19 6.5c-.4 3.6-2.8 6-7 6z', fill: leaf, opacity: 0.88 }),
              h('path', { key: 'l2', d: 'M12 14.5C12 10.8 9 8.8 5.8 9.2c.3 3.2 2.4 5.3 6.2 5.3z', fill: leaf, opacity: 0.6 }),
            ]
            break
          case 'yushui': // 雨水：润物水滴 + 涟漪
            content = [
              h('path', { key: 'd', d: 'M12 4.5C9.4 8.5 7.8 10.8 7.8 13a4.2 4.2 0 0 0 8.4 0c0-2.2-1.6-4.5-4.2-8.5z', fill: rain, opacity: 0.85 }),
              h('ellipse', { key: 'r', cx: 12, cy: 19, rx: 6.5, ry: 1.5, stroke: rain, strokeWidth: 1.2, opacity: 0.65 }),
            ]
            break
          case 'jingzhe': // 惊蛰：春雷破云
            content = [
              h('path', { key: 'c', d: 'M17.5 13.5H7.2a3.7 3.7 0 0 1-.4-7.38 4.8 4.8 0 0 1 9.2 1.18 3.2 3.2 0 0 1 1.5 6.2z', fill: mist, opacity: 0.55 }),
              h('path', { key: 'z', d: 'M12.8 11.5L10 16h2.6l-1.4 4.2 4.2-5.4h-2.5z', fill: gold }),
            ]
            break
          case 'chunfen': // 春分：桃花五瓣
            content = [
              h('circle', { key: 'p1', cx: 12, cy: 7.5, r: 2.6, fill: blossom, opacity: 0.86 }),
              h('circle', { key: 'p2', cx: 16.2, cy: 10.6, r: 2.6, fill: blossom, opacity: 0.8 }),
              h('circle', { key: 'p3', cx: 14.6, cy: 15.5, r: 2.6, fill: blossom, opacity: 0.84 }),
              h('circle', { key: 'p4', cx: 9.4, cy: 15.5, r: 2.6, fill: blossom, opacity: 0.8 }),
              h('circle', { key: 'p5', cx: 7.8, cy: 10.6, r: 2.6, fill: blossom, opacity: 0.86 }),
              h('circle', { key: 'c', cx: 12, cy: 12, r: 1.6, fill: gold }),
            ]
            break
          case 'qingming': // 清明：杏花微雨
            content = [
              h('path', { key: 'r1', d: 'M7 6l-1.5 4M11.5 5.5L10 9.5', stroke: rain, strokeWidth: 1.3, opacity: 0.85 }),
              h('path', { key: 'br', d: 'M7 18.5C10.5 15.5 14.5 13 19 10.5', stroke: ink, strokeWidth: 1.4 }),
              h('circle', { key: 'f1', cx: 15.5, cy: 12.2, r: 2.4, fill: blossom, opacity: 0.88 }),
              h('circle', { key: 'f2', cx: 12, cy: 15, r: 1.8, fill: blossom, opacity: 0.75 }),
            ]
            break
          case 'guyu': // 谷雨：雨生百谷
            content = [
              h('path', { key: 'r1', d: 'M8 5l-1 3M12 4.5l-1 3M16 5l-1 3', stroke: rain, strokeWidth: 1.3, opacity: 0.85 }),
              h('path', { key: 'g1', d: 'M12 19.5v-7.5', stroke: leaf, strokeWidth: 1.6 }),
              h('path', { key: 'g2', d: 'M12 15.5c0-3.2 2.8-5 5.5-4.8-.3 2.8-2.3 4.8-5.5 4.8z', fill: leaf, opacity: 0.85 }),
              h('path', { key: 'g3', d: 'M12 17c0-2.6-2.4-4.2-4.8-4 .3 2.4 2 4 4.8 4z', fill: leaf, opacity: 0.62 }),
            ]
            break
          case 'lixia': // 立夏：初夏新叶
            content = [
              h('path', { key: 'lf', d: 'M6 18C6 10.5 11.2 6 18.5 5.5 18 12.8 13.5 18 6 18z', fill: leaf, opacity: 0.84 }),
              h('path', { key: 'vn', d: 'M6 18L15 9', stroke: dark ? '#1f2937' : '#ffffff', strokeWidth: 1.2, opacity: 0.7 }),
            ]
            break
          case 'xiaoman': // 小满：饱满麦穗
          case 'mangzhong': // 芒种：风吹麦浪
            content = [
              h('path', { key: 's', d: 'M12 20V6', stroke: gold, strokeWidth: 1.5 }),
              h('ellipse', { key: 'e1', cx: 9.8, cy: 14.5, rx: 1.6, ry: 2.6, transform: 'rotate(-28 9.8 14.5)', fill: gold, opacity: 0.85 }),
              h('ellipse', { key: 'e2', cx: 14.2, cy: 13.5, rx: 1.6, ry: 2.6, transform: 'rotate(28 14.2 13.5)', fill: gold, opacity: 0.85 }),
              h('ellipse', { key: 'e3', cx: 9.8, cy: 10.2, rx: 1.5, ry: 2.4, transform: 'rotate(-28 9.8 10.2)', fill: gold, opacity: 0.9 }),
              h('ellipse', { key: 'e4', cx: 14.2, cy: 9.2, rx: 1.5, ry: 2.4, transform: 'rotate(28 14.2 9.2)', fill: gold, opacity: 0.9 }),
            ]
            break
          case 'xiazhi': // 夏至：荷花初绽
            content = [
              h('path', { key: 'm', d: 'M12 5.5c2.2 3 2.5 6.8 0 10.2-2.5-3.4-2.2-7.2 0-10.2z', fill: blossom, opacity: 0.92 }),
              h('path', { key: 'l', d: 'M11.2 15.5C8 14 6.2 11.2 6.8 8.2c2.8 1.4 4.3 3.8 4.4 7.3z', fill: blossom, opacity: 0.68 }),
              h('path', { key: 'r', d: 'M12.8 15.5c3.2-1.5 5-4.3 4.4-7.3-2.8 1.4-4.3 3.8-4.4 7.3z', fill: blossom, opacity: 0.68 }),
              h('ellipse', { key: 'w', cx: 12, cy: 18.2, rx: 6.5, ry: 1.6, fill: leaf, opacity: 0.55 }),
            ]
            break
          case 'xiaoshu': // 小暑：夏夜流萤
            content = [
              h('path', { key: 'mn', d: 'M15.8 13.2a5.8 5.8 0 0 1-7-7 5.8 5.8 0 1 0 7 7z', fill: gold, opacity: 0.8 }),
              h('circle', { key: 'f1', cx: 16.5, cy: 7.5, r: 1.4, fill: leaf }),
              h('circle', { key: 'f2', cx: 18.2, cy: 15.8, r: 1.1, fill: gold }),
            ]
            break
          case 'dashu': // 大暑：盛夏烈日
            content = [
              h('circle', { key: 's', cx: 12, cy: 12, r: 4.3, fill: warm, opacity: 0.9 }),
              h('path', { key: 'r', d: 'M12 3.8v2M12 18.2v2M3.8 12h2M18.2 12h2M6.2 6.2l1.4 1.4M16.4 16.4l1.4 1.4M6.2 17.8l1.4-1.4M16.4 7.6l1.4-1.4', stroke: gold, strokeWidth: 1.5 }),
            ]
            break
          case 'liqiu': // 立秋：一叶知秋
            content = [
              h('path', { key: 'l', d: 'M6.5 17.5C7 11 11.8 6.5 18 6c-.5 6.2-5 11-11.5 11.5z', fill: autumn, opacity: 0.85 }),
              h('path', { key: 'v', d: 'M6.5 17.5L15 9', stroke: dark ? '#1f2937' : '#fff8ed', strokeWidth: 1.1, opacity: 0.75 }),
            ]
            break
          case 'chushu': // 处暑：天高云淡
            content = [
              h('path', { key: 'c', d: 'M17.8 16H7a3.5 3.5 0 0 1-.4-6.98 4.6 4.6 0 0 1 8.8 1.1 3 3 0 0 1 2.4 5.88z', fill: mist, opacity: 0.62 }),
              h('path', { key: 'g', d: 'M14 6.5c1.2-.8 2.2-.8 3 0 .8-.8 1.8-.8 3 0', stroke: ink, strokeWidth: 1.2, opacity: 0.75 }),
            ]
            break
          case 'bailu': // 白露：蒹葭白露
            content = [
              h('path', { key: 'b', d: 'M6 19.5C8.5 13 12 8.5 17.5 6.5', stroke: leaf, strokeWidth: 1.5 }),
              h('circle', { key: 'd', cx: 14.2, cy: 12.2, r: 3.1, fill: rain, opacity: 0.85 }),
              h('circle', { key: 'hl', cx: 13.3, cy: 11.3, r: 0.9, fill: '#ffffff', opacity: 0.85 }),
            ]
            break
          case 'qiufen': // 秋分：金桂飘香
            content = [
              h('circle', { key: 'o1', cx: 10.5, cy: 9.5, r: 2.2, fill: gold, opacity: 0.9 }),
              h('circle', { key: 'o2', cx: 14.8, cy: 11.2, r: 2.2, fill: gold, opacity: 0.82 }),
              h('circle', { key: 'o3', cx: 11.2, cy: 14.2, r: 2.1, fill: gold, opacity: 0.88 }),
              h('path', { key: 'lf', d: 'M6.5 17.5C8 15 11.5 15 15.5 16.5', stroke: leaf, strokeWidth: 1.4 }),
            ]
            break
          case 'hanlu': // 寒露：秋菊凝露
            content = [
              h('circle', { key: 'c', cx: 12, cy: 12, r: 2.2, fill: gold }),
              h('path', { key: 'p', d: 'M12 5.2v3M12 15.8v3M5.2 12h3M15.8 12h3M7.2 7.2l2.1 2.1M14.7 14.7l2.1 2.1M7.2 16.8l2.1-2.1M14.7 9.3l2.1-2.1', stroke: autumn, strokeWidth: 1.7 }),
            ]
            break
          case 'shuangjiang': // 霜降：霜叶微红
            content = [
              h('path', { key: 'm', d: 'M12 4.8l1.8 4.4 4.4-1-2.4 4 3 2.5-4.4.5-.6 3.5-1.8-2.2-1.8 2.2-.6-3.5-4.4-.5 3-2.5-2.4-4 4.4 1z', fill: plum, opacity: 0.86 }),
              h('circle', { key: 'fr', cx: 17.5, cy: 6.5, r: 1.2, fill: snow }),
            ]
            break
          case 'lidong': // 立冬：冬山冷月
          default:
            content = [
              h('path', { key: 'mt', d: 'M3.5 18L9.5 9.5l3.5 4.5 2.5-3L20.5 18z', fill: ice, opacity: 0.72 }),
              h('circle', { key: 'mn', cx: 16.5, cy: 7.2, r: 2.1, fill: snow, opacity: 0.88 }),
            ]
            break
        }

        return h('span', { className: 'dsh-sw-emblem' }, h('svg', svgProps, content))
      }

      // -----------------------------------------------------------------------
      // Refined, understated atmospheric Canvas 2D renderer
      // -----------------------------------------------------------------------
      function scenePresetSpec(sceneKey, dark) {
        switch (sceneKey) {
          // ---- Solar Term scenes (refined Eastern atmospheric minimalism) ----
          case 'solar-heavy-snow':
            return {
              mode: 'snow',
              count: 58,
              speedY: [0.38, 1.05],
              windX: 0.28,
              size: [1.0, 2.8],
              crystals: true,
              plumPetals: 6, // Dusty muted winter-plum petals
              moonGlow: true,
              color: dark ? '228, 238, 250' : '118, 146, 178',
            }
          case 'solar-light-snow':
            return {
              mode: 'snow',
              count: 32,
              speedY: [0.28, 0.72],
              windX: 0.18,
              size: [0.9, 2.2],
              crystals: true,
              plumPetals: 0,
              moonGlow: false,
              color: dark ? '220, 234, 248' : '128, 152, 180',
            }
          case 'solar-minor-cold':
          case 'solar-major-cold':
          case 'solar-early-winter':
            return {
              mode: 'frost',
              count: sceneKey === 'solar-major-cold' ? 36 : 24,
              color: dark ? '194, 224, 248' : '94, 134, 174',
              windX: 0.14,
            }
          case 'solar-winter-solstice':
            return {
              mode: 'frost',
              count: 28,
              color: dark ? '236, 198, 148' : '176, 118, 72',
              windX: 0.1,
              lanternGlow: true,
            }
          case 'solar-spring-blossom':
          case 'solar-peach-blossom':
            return {
              mode: 'petals',
              count: sceneKey === 'solar-peach-blossom' ? 22 : 16,
              colors: sceneKey === 'solar-peach-blossom'
                ? ['#d89aaa', '#e4b8c4', '#c98899']
                : ['#dfb4c0', '#a6ceb8', '#d4c6b8'],
            }
          case 'solar-spring-rain':
          case 'solar-qingming-rain':
          case 'solar-grain-rain':
            return {
              mode: 'rain',
              count: sceneKey === 'solar-grain-rain' ? 46 : 34,
              speedY: [2.6, 4.4],
              windX: -0.65,
              length: [9, 15],
              color: dark ? '164, 212, 210' : '86, 136, 138',
              softPetals: sceneKey === 'solar-qingming-rain' ? 5 : 2,
            }
          case 'solar-thunder-awake':
            return {
              mode: 'rain',
              count: 46,
              speedY: [3.6, 5.8],
              windX: -1.0,
              length: [11, 18],
              color: dark ? '184, 178, 232' : '106, 98, 152',
              lightning: true,
              softPetals: 3,
            }
          case 'solar-early-summer':
          case 'solar-lotus-firefly':
          case 'solar-wheat-wind':
            return {
              mode: 'fireflies',
              count: 22,
              color: sceneKey === 'solar-wheat-wind'
                ? (dark ? '234, 200, 124' : '178, 136, 56')
                : (dark ? '156, 224, 176' : '78, 146, 102'),
              sunbeams: sceneKey === 'solar-wheat-wind',
            }
          case 'solar-solstice-sun':
          case 'solar-cicada-heat':
          case 'solar-scorching-sun':
            return {
              mode: 'sun',
              count: 20,
              rays: sceneKey === 'solar-scorching-sun' ? 4 : 3,
              color: dark ? '242, 198, 128' : '206, 142, 68',
            }
          case 'solar-autumn-leaf':
          case 'solar-osmanthus':
          case 'solar-cold-dew':
            return {
              mode: 'leaves',
              count: sceneKey === 'solar-osmanthus' ? 24 : 16,
              osmanthus: sceneKey === 'solar-osmanthus',
              colors: sceneKey === 'solar-osmanthus'
                ? ['#d4a44a', '#e0ba6c', '#c4923c']
                : ['#c47e48', '#b45a46', '#cfa056'],
            }
          case 'solar-cool-clouds':
            return {
              mode: 'clouds',
              count: 7,
              color: dark ? '198, 206, 220' : '138, 152, 168',
            }
          case 'solar-white-dew':
          case 'solar-frost-crystal':
            return {
              mode: 'frost',
              count: 26,
              color: sceneKey === 'solar-white-dew'
                ? (dark ? '176, 216, 232' : '90, 138, 156')
                : (dark ? '226, 158, 140' : '168, 86, 70'),
              windX: 0.12,
            }

          // ---- Weather scenes (masterpiece atmospheric optics, zero muddy gray) ----
          case 'weather-heavy-snow':
            return {
              mode: 'snow',
              count: 68,
              speedY: [0.68, 1.55],
              windX: 0.78,
              size: [1.1, 2.8],
              crystals: true,
              bokeh: true,
              plumPetals: 0,
              moonGlow: false,
              windStreaks: true,
              frostRim: true,
              color: dark ? '228, 242, 255' : '96, 138, 186',
              bokehColor: dark ? '236, 246, 255' : '255, 255, 255',
            }
          case 'weather-light-snow':
            return {
              mode: 'snow',
              count: 38,
              speedY: [0.36, 0.92],
              windX: 0.30,
              size: [1.0, 2.4],
              crystals: true,
              bokeh: true,
              plumPetals: 0,
              moonGlow: false,
              frostRim: true,
              color: dark ? '222, 238, 255' : '106, 146, 190',
              bokehColor: dark ? '232, 244, 255' : '255, 255, 255',
            }
          case 'weather-thunderstorm':
            return {
              mode: 'rain',
              count: 72,
              speedY: [4.8, 7.6],
              windX: -1.65,
              length: [14, 24],
              color: dark ? '186, 212, 250' : '74, 108, 162',
              tipColor: dark ? '232, 242, 255' : '118, 152, 206',
              lightning: true,
              stormCrown: true,
              glassDrops: 8,
            }
          case 'weather-heavy-rain':
            return {
              mode: 'rain',
              count: 64,
              speedY: [4.3, 6.8],
              windX: -1.25,
              length: [12, 22],
              color: dark ? '168, 210, 246' : '64, 118, 168',
              tipColor: dark ? '224, 242, 255' : '112, 166, 214',
              stormCrown: true,
              glassDrops: 8,
            }
          case 'weather-rain':
            return {
              mode: 'rain',
              count: 42,
              speedY: [3.0, 5.0],
              windX: -0.75,
              length: [10, 17],
              color: dark ? '168, 214, 244' : '72, 128, 174',
              tipColor: dark ? '222, 242, 255' : '122, 176, 218',
              glassDrops: 6,
            }
          case 'weather-drizzle':
            return {
              mode: 'rain',
              count: 32,
              speedY: [1.9, 3.2],
              windX: -0.32,
              length: [7, 12],
              color: dark ? '174, 218, 236' : '82, 140, 166',
              tipColor: dark ? '224, 244, 250' : '130, 184, 206',
              glassDrops: 5,
            }
          case 'weather-fog':
            return {
              mode: 'fog',
              count: 20,
              color: dark ? '172, 196, 214' : '118, 152, 174',
              mistColor: dark ? '164, 194, 214' : '255, 255, 255',
            }
          case 'weather-clear-day':
            return {
              mode: 'sun',
              count: 22,
              rays: 3,
              sunBloom: true,
              color: dark ? '244, 212, 134' : '226, 172, 78',
              glowColor: dark ? '250, 218, 142' : '255, 232, 176',
            }
          case 'weather-clear-night':
            return {
              mode: 'stars',
              count: 52,
              crescentMoon: true,
              milkyWay: true,
              color: dark ? '224, 234, 255' : '92, 112, 182',
            }
          case 'weather-overcast':
            return {
              mode: 'overcast',
              count: 10,
              crepuscular: true,
              color: dark ? '172, 198, 228' : '112, 146, 182',
              rimColor: dark ? '204, 224, 248' : '255, 255, 255',
            }
          case 'weather-cloudy':
          default:
            return {
              mode: 'clouds',
              count: 8,
              sunPeek: true,
              color: dark ? '176, 204, 234' : '112, 152, 192',
              rimColor: dark ? '214, 232, 252' : '255, 255, 255',
            }
        }
      }

      function drawSnowCrystal(ctx, x, y, r, rot) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(rot)
        ctx.beginPath()
        for (let i = 0; i < 6; i++) {
          const a = (Math.PI / 3) * i
          const ca = Math.cos(a)
          const sa = Math.sin(a)
          ctx.moveTo(0, 0)
          ctx.lineTo(ca * r, sa * r)
          if (r >= 2.1) {
            const bx = ca * r * 0.62
            const by = sa * r * 0.62
            const bl = r * 0.32
            ctx.moveTo(bx, by)
            ctx.lineTo(bx + Math.cos(a + 0.58) * bl, by + Math.sin(a + 0.58) * bl)
            ctx.moveTo(bx, by)
            ctx.lineTo(bx + Math.cos(a - 0.58) * bl, by + Math.sin(a - 0.58) * bl)
          }
        }
        ctx.stroke()
        ctx.restore()
      }

      function drawBokehOrb(ctx, x, y, r, rgb, alpha) {
        const g = ctx.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, `rgba(${rgb}, ${alpha})`)
        g.addColorStop(0.52, `rgba(${rgb}, ${alpha * 0.55})`)
        g.addColorStop(1, `rgba(${rgb}, 0)`)
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(x, y, r, 0, Math.PI * 2)
        ctx.fill()
      }

      function drawFourPointStar(ctx, x, y, r, rgb, alpha) {
        ctx.save()
        ctx.translate(x, y)
        const halo = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 2.4)
        halo.addColorStop(0, `rgba(${rgb}, ${alpha * 0.72})`)
        halo.addColorStop(0.45, `rgba(${rgb}, ${alpha * 0.18})`)
        halo.addColorStop(1, `rgba(${rgb}, 0)`)
        ctx.fillStyle = halo
        ctx.beginPath()
        ctx.arc(0, 0, r * 2.4, 0, Math.PI * 2)
        ctx.fill()
        ctx.fillStyle = `rgba(${rgb}, ${alpha})`
        ctx.beginPath()
        const arm = r * 2.2
        const waist = r * 0.28
        ctx.moveTo(0, -arm)
        ctx.quadraticCurveTo(waist, -waist, arm, 0)
        ctx.quadraticCurveTo(waist, waist, 0, arm)
        ctx.quadraticCurveTo(-waist, waist, -arm, 0)
        ctx.quadraticCurveTo(-waist, -waist, 0, -arm)
        ctx.closePath()
        ctx.fill()
        ctx.restore()
      }

      function drawVolumetricShaft(ctx, cx, cy, length, halfW, angleRad, rgb, alpha) {
        if (alpha <= 0.002) return
        ctx.save()
        ctx.translate(cx, cy)
        ctx.rotate(angleRad)
        ctx.scale(1, Math.max(0.05, halfW / Math.max(1, length * 0.5)))
        const rad = length * 0.5
        const g = ctx.createRadialGradient(0, 0, 0, 0, 0, rad)
        g.addColorStop(0, `rgba(${rgb}, ${alpha})`)
        g.addColorStop(0.48, `rgba(${rgb}, ${alpha * 0.48})`)
        g.addColorStop(1, `rgba(${rgb}, 0)`)
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(0, 0, rad, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      function drawSculptedCloud(ctx, c, dark, spec, alphaScale) {
        const baseA = c.alpha * alphaScale
        if (baseA <= 0.004) return
        const bellyRgb = spec.color || (dark ? '146, 174, 210' : '88, 128, 172')
        const rimRgb = spec.rimColor || (dark ? '206, 226, 248' : '255, 255, 255')
        const bellyAlpha = baseA * (dark ? 0.40 : 0.48)
        const rimAlpha = Math.min(0.95, baseA * (dark ? 0.46 : 1.32))

        // Pass 1: Cool atmospheric celadon-slate underside (gives unmistakable 3D volume)
        for (const pf of c.puffs) {
          const px = c.x + pf.ox
          const py = c.y + pf.oy + pf.ry * 0.28
          const g = ctx.createRadialGradient(px, py, pf.rx * 0.06, px, py, pf.rx)
          g.addColorStop(0, `rgba(${bellyRgb}, ${bellyAlpha})`)
          g.addColorStop(0.58, `rgba(${bellyRgb}, ${bellyAlpha * 0.38})`)
          g.addColorStop(1, `rgba(${bellyRgb}, 0)`)
          ctx.fillStyle = g
          ctx.save()
          ctx.translate(px, py)
          ctx.scale(1, pf.ry / Math.max(1, pf.rx))
          ctx.beginPath()
          ctx.arc(0, 0, pf.rx, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }

        // Pass 2: Luminous sunlit pearl-silver crown (radiant cloud silhouette against sky)
        for (const pf of c.puffs) {
          const px = c.x + pf.ox - pf.rx * 0.05
          const py = c.y + pf.oy - pf.ry * 0.16
          const g = ctx.createRadialGradient(px, py, pf.rx * 0.04, px, py, pf.rx * 0.94)
          g.addColorStop(0, `rgba(${rimRgb}, ${rimAlpha})`)
          g.addColorStop(0.52, `rgba(${rimRgb}, ${rimAlpha * 0.52})`)
          g.addColorStop(1, `rgba(${rimRgb}, 0)`)
          ctx.fillStyle = g
          ctx.save()
          ctx.translate(px, py)
          ctx.scale(1, (pf.ry * 0.86) / Math.max(1, pf.rx * 0.94))
          ctx.beginPath()
          ctx.arc(0, 0, pf.rx * 0.94, 0, Math.PI * 2)
          ctx.fill()
          ctx.restore()
        }
      }

      function drawOvercastStratus(ctx, maxX, maxY, now, dark, isSide) {
        // Serene Song-celadon layered silk stratus ribbons:
        // Upper 2 bands share identical global geometry across Top & Side canvases for 0px seam at x=sideWidth
        const sharedBands = [
          { baseY: 14, amp: 4.0, bandH: 30, speed: 0.65, phase0: 0.4, scale: 1.0 },
          { baseY: 32, amp: 4.5, bandH: 34, speed: -0.52, phase0: 2.3, scale: 0.82 },
        ]
        const sideOnlyBands = [
          { baseY: 102, amp: 9.0, bandH: 74, speed: 0.48, phase0: 4.1, scale: 0.72 },
          { baseY: 186, amp: 11.0, bandH: 88, speed: -0.38, phase0: 5.8, scale: 0.52 },
        ]
        const bands = isSide ? sharedBands.concat(sideOnlyBands) : sharedBands
        const t = now * 0.00022
        for (const b of bands) {
          if (b.baseY - b.bandH > maxY) continue
          const phase = t * b.speed + b.phase0
          const step = 28
          const halfGrad = b.bandH * 0.65 + b.amp
          const grad = ctx.createLinearGradient(0, b.baseY - halfGrad, 0, b.baseY + halfGrad)
          const topA = (dark ? 0.11 : 0.46) * b.scale
          const botA = (dark ? 0.14 : 0.20) * b.scale
          grad.addColorStop(0, dark ? 'rgba(196, 220, 248, 0)' : 'rgba(255, 255, 255, 0)')
          grad.addColorStop(0.36, dark ? `rgba(196, 220, 248, ${topA.toFixed(3)})` : `rgba(255, 255, 255, ${topA.toFixed(3)})`)
          grad.addColorStop(0.68, dark ? `rgba(88, 122, 166, ${botA.toFixed(3)})` : `rgba(104, 144, 188, ${botA.toFixed(3)})`)
          grad.addColorStop(1, 'rgba(104, 144, 188, 0)')

          ctx.fillStyle = grad
          ctx.beginPath()
          ctx.moveTo(0, b.baseY - halfGrad)
          for (let x = 0; x <= maxX + step; x += step) {
            const wy = b.baseY + Math.sin(x * 0.0068 + phase) * b.amp + Math.cos(x * 0.0034 - phase * 0.6) * (b.amp * 0.45)
            ctx.lineTo(x, wy - b.bandH * 0.55)
          }
          for (let x = maxX + step; x >= 0; x -= step) {
            const wy = b.baseY + Math.sin(x * 0.0068 + phase) * b.amp + Math.cos(x * 0.0034 - phase * 0.6) * (b.amp * 0.45)
            ctx.lineTo(x, wy + b.bandH * 0.55)
          }
          ctx.closePath()
          ctx.fill()
        }
      }

      function drawCrescentMoon(ctx, cx, cy, r, dark, alpha) {
        if (alpha <= 0.01) return
        ctx.save()
        // Outer poetic atmospheric aureole
        const aura = ctx.createRadialGradient(cx, cy, r * 0.4, cx, cy, r * 5.2)
        aura.addColorStop(0, dark ? `rgba(226, 236, 255, ${0.20 * alpha})` : `rgba(255, 255, 255, ${0.34 * alpha})`)
        aura.addColorStop(0.35, dark ? `rgba(176, 196, 244, ${0.09 * alpha})` : `rgba(182, 196, 238, ${0.14 * alpha})`)
        aura.addColorStop(1, 'rgba(176, 196, 244, 0)')
        ctx.fillStyle = aura
        ctx.beginPath()
        ctx.arc(cx, cy, r * 5.2, 0, Math.PI * 2)
        ctx.fill()

        // Crisp translucent crescent carved on an off-angle
        ctx.translate(cx, cy)
        ctx.rotate(-0.36)
        ctx.fillStyle = dark ? `rgba(238, 244, 255, ${0.72 * alpha})` : `rgba(255, 255, 255, ${0.84 * alpha})`
        ctx.beginPath()
        ctx.arc(0, 0, r, -Math.PI * 0.5, Math.PI * 0.5, true)
        ctx.bezierCurveTo(-r * 0.35, r * 0.65, -r * 0.35, -r * 0.65, 0, -r)
        ctx.closePath()
        ctx.fill()
        ctx.restore()
      }

      function drawGlassDroplet(ctx, d, dark, alphaScale) {
        const a = d.alpha * alphaScale
        if (a <= 0.02) return
        ctx.save()
        // Whisper-thin sliding wet trail above a gliding droplet
        if (d.trailLen > 2) {
          const tg = ctx.createLinearGradient(d.x, d.y - d.trailLen, d.x, d.y)
          tg.addColorStop(0, dark ? 'rgba(196, 224, 248, 0)' : 'rgba(120, 162, 198, 0)')
          tg.addColorStop(1, dark ? `rgba(206, 230, 252, ${a * 0.24})` : `rgba(120, 162, 198, ${a * 0.26})`)
          ctx.strokeStyle = tg
          ctx.lineWidth = Math.max(0.7, d.r * 0.42)
          ctx.lineCap = 'round'
          ctx.beginPath()
          ctx.moveTo(d.x, d.y - d.trailLen)
          ctx.lineTo(d.x, d.y)
          ctx.stroke()
        }
        // Subtle lower meniscus shadow
        const ry = d.r * 1.24
        ctx.fillStyle = dark ? `rgba(0, 0, 0, ${a * 0.34})` : `rgba(56, 94, 132, ${a * 0.16})`
        ctx.beginPath()
        ctx.ellipse(d.x + 0.4, d.y + 0.9, d.r * 1.02, ry * 0.98, 0, 0, Math.PI * 2)
        ctx.fill()
        // Refractive translucent droplet body
        const body = ctx.createRadialGradient(d.x - d.r * 0.25, d.y - ry * 0.25, d.r * 0.08, d.x, d.y, ry * 1.15)
        body.addColorStop(0, dark ? `rgba(226, 242, 255, ${a * 0.42})` : `rgba(255, 255, 255, ${a * 0.72})`)
        body.addColorStop(0.65, dark ? `rgba(156, 198, 236, ${a * 0.16})` : `rgba(164, 202, 232, ${a * 0.22})`)
        body.addColorStop(1, dark ? `rgba(116, 164, 212, ${a * 0.26})` : `rgba(98, 144, 186, ${a * 0.28})`)
        ctx.fillStyle = body
        ctx.beginPath()
        ctx.ellipse(d.x, d.y, d.r, ry, 0, 0, Math.PI * 2)
        ctx.fill()
        // Pinpoint glass specular glint at upper-left
        ctx.fillStyle = `rgba(255, 255, 255, ${Math.min(0.92, a * (dark ? 0.75 : 0.95))})`
        ctx.beginPath()
        ctx.arc(d.x - d.r * 0.34, d.y - ry * 0.34, Math.max(0.55, d.r * 0.28), 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      function drawPetal(ctx, x, y, r, rot, color, alpha, flutter = 0) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(rot)
        ctx.scale(1, Math.max(0.30, Math.abs(Math.cos(flutter))))
        ctx.globalAlpha = alpha
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.moveTo(0, -r * 0.65)
        ctx.bezierCurveTo(r * 0.85, -r * 0.95, r * 1.15, r * 0.25, 0, r * 0.85)
        ctx.bezierCurveTo(-r * 1.15, r * 0.25, -r * 0.85, -r * 0.95, 0, -r * 0.65)
        ctx.closePath()
        ctx.fill()
        ctx.restore()
      }

      function drawLeaf(ctx, x, y, r, rot, color, alpha, flutter = 0) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(rot)
        ctx.scale(1, Math.max(0.32, Math.abs(Math.cos(flutter))))
        ctx.globalAlpha = alpha
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.moveTo(-r * 1.1, 0)
        ctx.quadraticCurveTo(0, -r * 0.78, r * 1.1, 0)
        ctx.quadraticCurveTo(0, r * 0.78, -r * 1.1, 0)
        ctx.closePath()
        ctx.fill()
        ctx.strokeStyle = 'rgba(255, 250, 238, 0.38)'
        ctx.lineWidth = 0.55
        ctx.beginPath()
        ctx.moveTo(-r * 0.85, 0)
        ctx.lineTo(r * 0.85, 0)
        ctx.stroke()
        ctx.restore()
      }

      function scaleRgbaAlpha(rgba, factor) {
        const m = String(rgba || '').match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/i)
        if (!m) return 'rgba(0, 0, 0, 0)'
        const baseA = m[4] !== undefined ? Number(m[4]) : 1
        const nextA = Math.max(0, Math.min(1, baseA * factor))
        return `rgba(${m[1]}, ${m[2]}, ${m[3]}, ${nextA.toFixed(3)})`
      }

      function detectDockedSidebar(anchorEl) {
        if (typeof document === 'undefined' || typeof window === 'undefined') {
          return { frame: null, sidebarEl: null, width: 0 }
        }
        const winW = window.innerWidth || 0
        const maxAllowedW = Math.max(460, Math.round(winW * 0.55))
        const overlayLayer = anchorEl?.closest?.('[data-shell-overlay]') || document.querySelector('[data-shell-overlay]')
        const frame = overlayLayer?.parentElement || null

        if (frame) {
          // Never paint a left wing in drawer mode or fullscreen rightbar mode (would overlap chat/content)
          if (frame.hasAttribute('data-sidebar-drawer') || frame.hasAttribute('data-rightbar-fullscreen')) {
            return { frame, sidebarEl: null, width: 0 }
          }

          let sidebarEl = null
          const marker = frame.querySelector('[data-sidebar-toggle], [data-sidebar-scrollport]')
          if (marker) {
            let cur = marker
            while (cur && cur.parentElement && cur.parentElement !== frame) {
              cur = cur.parentElement
            }
            if (
              cur &&
              cur.parentElement === frame &&
              cur !== overlayLayer &&
              !cur.hasAttribute('data-rightbar-col') &&
              !cur.hasAttribute('data-shell-bottom') &&
              !cur.hasAttribute('data-shell-leading') &&
              !cur.hasAttribute('data-sidebar-mask')
            ) {
              sidebarEl = cur
            }
          }

          if (!sidebarEl) {
            for (const child of Array.from(frame.children || [])) {
              if (
                child === overlayLayer ||
                child.hasAttribute('data-rightbar-col') ||
                child.hasAttribute('data-shell-bottom') ||
                child.hasAttribute('data-shell-leading') ||
                child.hasAttribute('data-sidebar-mask') ||
                child.querySelector?.('[data-global-panel]')
              ) {
                continue
              }
              const r = child.getBoundingClientRect?.()
              if (r && r.left <= 4 && r.width >= 24 && r.width <= maxAllowedW && r.height >= 200) {
                sidebarEl = child
                break
              }
            }
          }

          if (!sidebarEl) return { frame, sidebarEl: null, width: 0 }
          const rect = sidebarEl.getBoundingClientRect?.()
          if (!rect || rect.left > 6 || rect.width < 24 || rect.width > maxAllowedW || rect.height < 160) {
            return { frame, sidebarEl, width: 0 }
          }
          return { frame, sidebarEl, width: Math.max(0, Math.round(rect.right)) }
        }

        // Standalone / preview fallback (outside DSH AppFrame)
        const fallbackEl = document.querySelector('[data-dsh-sidebar], aside[data-sidebar], .dsh-mock-sidebar')
        if (!fallbackEl) return { frame: null, sidebarEl: null, width: 0 }
        const rect = fallbackEl.getBoundingClientRect?.()
        if (!rect || rect.left > 6 || rect.width < 24 || rect.width > maxAllowedW || rect.height < 160) {
          return { frame: null, sidebarEl: fallbackEl, width: 0 }
        }
        return { frame: null, sidebarEl: fallbackEl, width: Math.max(0, Math.round(rect.right)) }
      }

      /**
       * Compute exact left clearance (in px) for left-aligned titlebar readout & popovers
       * so they NEVER collide with Windows/Linux `[data-windows-menu]` (应用/编辑),
       * collapsed sidebar leading buttons, or macOS traffic lights, and align cleanly
       * with the main workspace edge when the docked sidebar is expanded.
       */
      function measureLeftTitlebarClearance(anchorEl) {
        if (typeof document === 'undefined' || typeof window === 'undefined') return 248
        const root = document.documentElement
        const isWin = root.hasAttribute('data-windows-titlebar')
        const isMac = root.getAttribute('data-platform') === 'darwin'
        const isFullscreen = root.hasAttribute('data-fullscreen')
        const winW = window.innerWidth || 1280
        const gap = 14

        let minSafe = isWin && !isFullscreen
          ? (root.hasAttribute('data-windows-sidebar-collapsed') ? 200 : 168)
          : (isMac && !isFullscreen ? 88 : 20)

        // 1) Measure actual Windows/Linux caption menubar (`应用 编辑` / `Application Edit`)
        const winMenu = document.querySelector('[data-windows-menu]')
        if (winMenu) {
          const r = winMenu.getBoundingClientRect?.()
          if (r && r.width > 0 && r.height > 0 && r.right > 0) {
            minSafe = Math.max(minSafe, Math.ceil(r.right) + gap)
          }
        }

        // 2) Measure any visible titlebar leading controls (sidebar opener / toggle / new session)
        const leadingNodes = document.querySelectorAll('[data-shell-leading], [data-sidebar-opener], [data-sidebar-toggle]')
        for (const el of leadingNodes) {
          const r = el.getBoundingClientRect?.()
          if (r && r.width > 0 && r.height > 0 && r.top >= -4 && r.top < 48 && r.right < winW * 0.5) {
            minSafe = Math.max(minSafe, Math.ceil(r.right) + gap)
          }
        }

        // 3) When docked sidebar is expanded (not icon rail), flush-align with main workspace edge
        const side = detectDockedSidebar(anchorEl)
        if (side.width >= 140) {
          minSafe = Math.max(minSafe, side.width + 8)
        }

        return Math.max(16, Math.min(minSafe, Math.max(200, Math.round(winW * 0.45))))
      }

      function readTitlebarSeamHeight(heightPx) {
        let titlebarH = 36
        if (typeof document !== 'undefined' && typeof getComputedStyle === 'function') {
          const raw = getComputedStyle(document.documentElement).getPropertyValue('--dsh-windows-titlebar-height')
          const parsed = parseFloat(raw)
          if (Number.isFinite(parsed) && parsed >= 24 && parsed <= 64) {
            titlebarH = Math.round(parsed)
          }
        }
        return Math.max(20, Math.min(titlebarH, Math.round(heightPx * 0.48)))
      }

      function SkyCanvas({ scene, heightPx, opacity, dark, reducedMotion, sidebarCanopy = true }) {
        const topWrapRef = useRef(null)
        const topCanvasRef = useRef(null)
        const sideWrapRef = useRef(null)
        const sideCanvasRef = useRef(null)
        const seamY = readTitlebarSeamHeight(heightPx)

        useEffect(() => {
          const topCanvas = topCanvasRef.current
          const topWrap = topWrapRef.current
          const sideCanvas = sideCanvasRef.current
          const sideWrap = sideWrapRef.current
          if (!topCanvas || !scene) return
          const topCtx = topCanvas.getContext('2d')
          if (!topCtx) return
          const sideCtx = sideCanvas ? sideCanvas.getContext('2d') : null

          const spec = scenePresetSpec(scene.scene, dark)
          const skyStops = dark
            ? (scene.skyDark || ['rgba(34, 52, 80, 0.36)', 'rgba(24, 34, 54, 0.10)'])
            : (scene.skyLight || ['rgba(186, 206, 228, 0.30)', 'rgba(218, 228, 240, 0.09)'])

          const prefersReduced = reducedMotion ||
            (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

          let topWidth = 0
          let topHeight = heightPx
          let sideWidth = 0
          let sideBufW = 420
          let sideHeight = 0
          let sideSeedW = 320
          let dpr = Math.min(window.devicePixelRatio || 1, 2)
          let particles = []
          let extras = []
          let clouds = []
          let glassDrops = []
          let flashAlpha = 0
          let flashX = 0.5
          let flashPulse = 0
          let nextFlashAt = performance.now() + 3400 + Math.random() * 5600
          let shootingStar = null
          let nextShootAt = performance.now() + 4500 + Math.random() * 6500
          let trackedFrame = null
          let trackedSidebar = null
          let resizeObs = null
          let mutObs = null

          const rand = (a, b) => a + Math.random() * (b - a)

          function buildCloudCluster(zone, idx, isOvercast) {
            const isSide = zone === 'side'
            const layer = idx % 3 // 0 far, 1 mid, 2 near
            const scale = isSide ? (0.72 + layer * 0.16) : (0.85 + layer * 0.22)
            const baseRx = (isOvercast ? rand(56, 98) : rand(44, 78)) * scale
            const baseRy = baseRx * rand(0.24, 0.34)
            const puffCount = isOvercast ? 6 : 5
            const puffs = []
            for (let k = 0; k < puffCount; k++) {
              const frac = (k / (puffCount - 1)) - 0.5
              const dome = 1 - Math.abs(frac) * 0.55
              puffs.push({
                ox: frac * baseRx * 1.65 + rand(-10, 10),
                oy: (Math.abs(frac) * 0.42 - 0.16) * baseRy + rand(-4, 4),
                rx: baseRx * rand(0.42, 0.68) * dome,
                ry: baseRy * rand(0.72, 1.08) * dome,
              })
            }
            const spanX = baseRx * 1.75
            return {
              zone,
              layer,
              x: isSide ? rand(-40, sideSeedW + 40) : rand(-80, topWidth + 80),
              y: isSide
                ? (layer === 0 ? rand(14, 78) : layer === 1 ? rand(62, Math.min(185, sideHeight * 0.24)) : rand(140, Math.min(310, sideHeight * 0.40)))
                : rand(8, Math.max(18, topHeight * 0.50)),
              spanX,
              spanY: baseRy * 1.4,
              vx: (0.06 + layer * 0.055) * rand(0.85, 1.2),
              alpha: isSide
                ? (isOvercast ? rand(0.22, 0.38) : rand(0.26, 0.44)) * (layer === 2 ? 0.78 : 1)
                : (isOvercast ? rand(0.26, 0.42) : rand(0.30, 0.48)),
              puffs,
            }
          }

          function createGlassDrop(initial) {
            const xSpan = Math.max(44, sideSeedW - 22)
            return {
              x: rand(14, xSpan),
              y: initial ? rand(46, Math.max(160, sideHeight * 0.78)) : rand(42, Math.max(120, sideHeight * 0.35)),
              r: rand(2.0, 3.6),
              alpha: rand(0.52, 0.84),
              vy: 0,
              waitUntil: performance.now() + rand(1200, 9500),
              sliding: false,
              slideEndY: 0,
              trailLen: 0,
            }
          }

          function applyWingDomGeometry(nextSideW) {
            const clamped = sidebarCanopy ? Math.max(0, Math.min(nextSideW, Math.max(0, topWidth - 80))) : 0
            sideWidth = clamped
            if (topWrap) {
              topWrap.style.clipPath = clamped > 0 ? `inset(0 0 0 ${clamped}px)` : ''
            }
            if (sideWrap) {
              sideWrap.style.width = clamped > 0 ? `${clamped}px` : '0px'
              sideWrap.style.display = clamped > 0 ? 'block' : 'none'
            }
          }

          function syncSideCanvasBacking(force) {
            if (!sideCanvas || !sideCtx) return
            const nextH = Math.max(240, Math.round(window.innerHeight || 800))
            const neededW = Math.min(Math.max(420, sideWidth + 24), Math.max(420, Math.round(window.innerWidth || 1200)))
            const nextDpr = Math.min(window.devicePixelRatio || 1, 2)
            if (!force && nextH === sideHeight && neededW <= sideBufW && nextDpr === dpr) return
            sideHeight = nextH
            sideBufW = neededW
            dpr = nextDpr
            sideCanvas.width = Math.round(sideBufW * dpr)
            sideCanvas.height = Math.round(sideHeight * dpr)
            sideCanvas.style.width = `${sideBufW}px`
            sideCanvas.style.height = `${sideHeight}px`
            sideCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
          }

          function createParticle(zone, initial) {
            const isSide = zone === 'side'
            const xMin = isSide ? -10 : (sideWidth > 0 ? sideWidth - 10 : -15)
            const xMax = isSide ? (sideSeedW + 10) : (topWidth + 20)
            const ySpan = isSide ? sideHeight : topHeight

            if (spec.mode === 'snow') {
              const roll = Math.random()
              const depth = roll < 0.34 ? 0 : roll < 0.82 ? 1 : 2 // 0 far dust, 1 mid crystal, 2 foreground bokeh
              const isBokeh = spec.bokeh && depth === 2
              const speedScale = depth === 0 ? 0.58 : depth === 1 ? 1.0 : 1.28
              return {
                zone,
                depth,
                isBokeh,
                x: rand(xMin, xMax),
                y: initial ? rand(-topHeight * 0.2, ySpan) : rand(-14, -4),
                r: isBokeh ? rand(3.2, 6.2) : (depth === 0 ? rand(0.75, 1.35) : rand(spec.size[0] + 0.6, spec.size[1] + 1.0)),
                vy: rand(spec.speedY[0], spec.speedY[1]) * speedScale,
                vx: (spec.windX + rand(-0.18, 0.22)) * (0.7 + depth * 0.22),
                phase: rand(0, Math.PI * 2),
                sway: rand(0.22, 0.68),
                rot: rand(0, Math.PI * 2),
                vrot: rand(-0.018, 0.018),
                alpha: isBokeh ? rand(0.18, 0.34) : (depth === 0 ? rand(0.22, 0.44) : rand(0.42, 0.78)),
                isCrystal: !isBokeh && depth === 1 && spec.crystals && Math.random() < 0.48,
              }
            }
            if (spec.mode === 'rain') {
              const roll = Math.random()
              const depth = roll < 0.36 ? 0 : roll < 0.84 ? 1 : 2 // 0 distant mist rain, 1 mid silk, 2 near bright
              const speedScale = depth === 0 ? 0.68 : depth === 1 ? 1.0 : 1.26
              const len = rand(spec.length[0], spec.length[1]) * (depth === 0 ? 0.72 : depth === 1 ? 1.0 : 1.22)
              return {
                zone,
                depth,
                x: rand(xMin - 15, xMax + 30),
                y: initial ? rand(-topHeight, ySpan) : -len - rand(0, 14),
                len,
                lw: depth === 0 ? 0.6 : depth === 1 ? 0.95 : 1.25,
                vy: rand(spec.speedY[0], spec.speedY[1]) * speedScale,
                vx: (spec.windX + rand(-0.16, 0.16)) * (0.8 + depth * 0.15),
                alpha: depth === 0 ? rand(0.18, 0.34) : depth === 1 ? rand(0.36, 0.62) : rand(0.50, 0.76),
              }
            }
            if (spec.mode === 'petals' || spec.mode === 'leaves') {
              return {
                zone,
                x: rand(xMin, xMax),
                y: initial ? rand(-16, ySpan) : rand(-14, -4),
                r: spec.osmanthus ? rand(1.6, 2.7) : rand(2.8, 5.0),
                vy: rand(0.24, 0.68),
                vx: rand(0.18, 0.58),
                phase: rand(0, Math.PI * 2),
                flutter: rand(0, Math.PI * 2),
                vflutter: rand(0.025, 0.055),
                rot: rand(0, Math.PI * 2),
                vrot: rand(-0.028, 0.028),
                color: spec.colors[Math.floor(Math.random() * spec.colors.length)],
                alpha: rand(0.36, 0.68),
              }
            }
            if (spec.mode === 'frost' || spec.mode === 'fireflies' || spec.mode === 'sun' || spec.mode === 'stars') {
              const isHero = (spec.mode === 'stars' || spec.mode === 'frost') && Math.random() < 0.18
              const isBokeh = spec.mode === 'sun' && Math.random() < 0.36
              return {
                zone,
                isHero,
                isBokeh,
                x: rand(Math.max(0, xMin), xMax),
                y: rand(4, ySpan * 0.90),
                r: isBokeh ? rand(3.2, 6.4) : (isHero ? rand(1.5, 2.3) : (spec.mode === 'stars' ? rand(0.55, 1.35) : rand(1.1, 2.3))),
                vx: spec.mode === 'stars' ? 0 : rand(-0.14, 0.24),
                vy: spec.mode === 'sun' ? rand(-0.18, -0.04) : spec.mode === 'frost' ? rand(0.08, 0.28) : rand(-0.10, 0.10),
                phase: rand(0, Math.PI * 2),
                twinkle: rand(0.012, 0.036),
                alpha: isBokeh ? rand(0.14, 0.28) : rand(0.30, 0.72),
              }
            }
            // Airy suspended mist/atmospheric micro-motes for overcast / cloudy / fog
            return {
              zone,
              x: rand(Math.max(0, xMin), xMax),
              y: isSide ? rand(8, Math.min(sideHeight * 0.76, 560)) : rand(4, topHeight * 0.82),
              r: rand(0.8, 1.8),
              vx: rand(0.06, 0.22),
              vy: rand(-0.05, 0.06),
              phase: rand(0, Math.PI * 2),
              twinkle: rand(0.008, 0.022),
              alpha: spec.mode === 'fog' ? rand(0.16, 0.36) : rand(0.10, 0.24),
            }
          }

          function createExtra(zone, i, kind) {
            const isSide = zone === 'side'
            const xMin = isSide ? 0 : Math.max(0, sideWidth)
            const xMax = isSide ? sideSeedW : topWidth
            const ySpan = isSide ? sideHeight : topHeight
            if (kind === 'plum') {
              return {
                zone,
                x: rand(xMin, xMax),
                y: rand(-16, ySpan),
                r: rand(2.4, 3.8),
                vy: rand(0.26, 0.60),
                vx: rand(0.18, 0.50),
                rot: rand(0, Math.PI * 2),
                vrot: rand(-0.026, 0.026),
                flutter: rand(0, Math.PI * 2),
                vflutter: rand(0.024, 0.048),
                phase: rand(0, Math.PI * 2),
                color: i % 2 === 0 ? '#bd6264' : '#d28688',
                alpha: rand(0.36, 0.62),
              }
            }
            return {
              zone,
              x: rand(xMin, xMax),
              y: rand(-10, ySpan),
              r: rand(2.2, 3.4),
              vy: rand(0.22, 0.52),
              vx: rand(-0.28, 0.18),
              rot: rand(0, Math.PI * 2),
              vrot: rand(-0.024, 0.024),
              flutter: rand(0, Math.PI * 2),
              vflutter: rand(0.024, 0.048),
              phase: rand(0, Math.PI * 2),
              color: i % 2 === 0 ? '#d8a0ae' : '#9cc8b2',
              alpha: rand(0.32, 0.56),
            }
          }

          function seed() {
            particles = []
            extras = []
            clouds = []
            glassDrops = []
            sideSeedW = Math.max(320, sideWidth)
            const activeTopSpan = Math.max(240, topWidth - (sidebarCanopy ? sideWidth : 0))
            const isAtmosphericCloud = spec.mode === 'clouds' || spec.mode === 'overcast' || spec.mode === 'fog'

            if (spec.mode === 'clouds' || spec.mode === 'overcast') {
              const isOvercast = spec.mode === 'overcast'
              const topCloudCount = isOvercast ? 8 : 6
              for (let i = 0; i < topCloudCount; i++) {
                clouds.push(buildCloudCluster('top', i, isOvercast))
              }
              if (sidebarCanopy && sideHeight > 0) {
                const sideCloudCount = isOvercast ? 5 : 4
                for (let i = 0; i < sideCloudCount; i++) {
                  clouds.push(buildCloudCluster('side', i, isOvercast))
                }
              }
            } else if (spec.stormCrown) {
              for (let i = 0; i < 6; i++) {
                const c = buildCloudCluster('top', i, true)
                c.y = rand(2, Math.min(20, topHeight * 0.34))
                c.alpha *= 0.72
                clouds.push(c)
              }
              if (sidebarCanopy && sideHeight > 0) {
                for (let i = 0; i < 3; i++) {
                  const c = buildCloudCluster('side', i, true)
                  c.y = rand(6, 72)
                  c.alpha *= 0.68
                  clouds.push(c)
                }
              }
            }

            const baseCount = isAtmosphericCloud ? (spec.mode === 'fog' ? 18 : 12) : (spec.count || 28)
            const topCount = Math.max(8, Math.round(baseCount * Math.min(1.3, Math.max(0.55, activeTopSpan / 1200))))
            for (let i = 0; i < topCount; i++) {
              particles.push(createParticle('top', true))
            }

            if (sidebarCanopy && sideHeight > 0) {
              const heightFactor = Math.min(1.25, Math.max(0.65, sideHeight / 820))
              const widthFactor = Math.min(1.3, Math.max(0.85, sideSeedW / 320))
              const sideCount = Math.max(10, Math.round(baseCount * (isAtmosphericCloud ? 0.95 : 0.88) * heightFactor * widthFactor))
              for (let i = 0; i < sideCount; i++) {
                particles.push(createParticle('side', true))
              }
              if (spec.glassDrops) {
                for (let i = 0; i < spec.glassDrops; i++) {
                  glassDrops.push(createGlassDrop(true))
                }
              }
            }

            if (spec.mode === 'snow' && spec.plumPetals) {
              for (let i = 0; i < spec.plumPetals; i++) extras.push(createExtra('top', i, 'plum'))
              if (sidebarCanopy && sideHeight > 0) {
                const sideExtra = Math.max(2, Math.round(spec.plumPetals * 0.7))
                for (let i = 0; i < sideExtra; i++) extras.push(createExtra('side', i, 'plum'))
              }
            }
            if (spec.mode === 'rain' && spec.softPetals) {
              for (let i = 0; i < spec.softPetals; i++) extras.push(createExtra('top', i, 'soft'))
              if (sidebarCanopy && sideHeight > 0) {
                const sideExtra = Math.max(2, Math.round(spec.softPetals * 0.7))
                for (let i = 0; i < sideExtra; i++) extras.push(createExtra('side', i, 'soft'))
              }
            }
          }

          function stepParticles(now) {
            const hasSide = sidebarCanopy && sideWidth > 0
            const floorFor = (p) => (hasSide && (p.zone === 'side' || p.x <= sideWidth + 10) ? sideHeight + 10 : topHeight + 10)
            const respawnX = (zone) => (zone === 'side' ? rand(-12, sideSeedW + 12) : rand(hasSide ? sideWidth - 12 : -15, topWidth + 20))

            for (const c of clouds) {
              c.x += c.vx
              if (c.zone === 'side' && hasSide) {
                if (c.x - c.spanX > sideSeedW + 30) c.x = -c.spanX - 24
              } else if (c.x - c.spanX > topWidth + 40) {
                c.x = -c.spanX - 24
              }
            }

            if (glassDrops.length > 0 && hasSide) {
              for (const d of glassDrops) {
                if (!d.sliding) {
                  d.trailLen = Math.max(0, d.trailLen - 0.18)
                  if (now >= d.waitUntil) {
                    d.sliding = true
                    d.vy = rand(0.32, 0.78)
                    d.slideEndY = Math.min(sideHeight - 36, d.y + rand(48, 175))
                  }
                } else {
                  d.y += d.vy
                  d.x += Math.sin(d.y * 0.06) * 0.12
                  d.trailLen = Math.min(34, d.trailLen + d.vy * 0.85)
                  if (d.y >= d.slideEndY || d.y > sideHeight - 28) {
                    d.sliding = false
                    d.vy = 0
                    d.waitUntil = now + rand(2600, 9000)
                    if (d.y > sideHeight - 54) {
                      Object.assign(d, createGlassDrop(false))
                    }
                  }
                }
              }
            }

            if (spec.mode === 'snow') {
              for (const p of particles) {
                p.phase += 0.017
                p.x += p.vx + Math.sin(p.phase) * p.sway * 0.42 + Math.cos(p.phase * 0.5) * 0.08
                p.y += p.vy
                p.rot += p.vrot
                if (p.y > floorFor(p)) { p.y = -6; p.x = respawnX(p.zone) }
                if (p.zone === 'side' && p.y > topHeight + 8) {
                  if (p.x > sideSeedW + 14) p.x = -8
                  if (p.x < -14) p.x = sideSeedW + 8
                } else {
                  if (p.x > topWidth + 12) p.x = hasSide && p.zone === 'top' ? Math.max(-8, sideWidth - 8) : -8
                  if (p.x < -14) p.x = topWidth + 8
                }
              }
              for (const ep of extras) {
                ep.phase += 0.022
                ep.flutter += ep.vflutter || 0.03
                ep.x += ep.vx + Math.sin(ep.phase) * 0.4
                ep.y += ep.vy
                ep.rot += ep.vrot
                if (ep.y > floorFor(ep)) { ep.y = -6; ep.x = respawnX(ep.zone) }
                if (ep.zone === 'side' && ep.y > topHeight + 8) {
                  if (ep.x > sideSeedW + 14) ep.x = -8
                } else if (ep.x > topWidth + 12) {
                  ep.x = hasSide && ep.zone === 'top' ? Math.max(-8, sideWidth - 8) : -8
                }
              }
            } else if (spec.mode === 'rain') {
              for (const p of particles) {
                p.x += p.vx
                p.y += p.vy
                if (p.y > floorFor(p)) { p.y = -p.len; p.x = respawnX(p.zone) + 18 }
                if (p.zone === 'side' && p.y > topHeight + 8) {
                  if (p.x < -20) p.x = sideSeedW + 18
                } else if (p.x < -20) {
                  p.x = topWidth + 20
                }
              }
              for (const ep of extras) {
                ep.phase += 0.024
                ep.flutter += ep.vflutter || 0.03
                ep.x += ep.vx + Math.sin(ep.phase) * 0.3
                ep.y += ep.vy
                ep.rot += ep.vrot
                if (ep.y > floorFor(ep)) { ep.y = -6; ep.x = respawnX(ep.zone) }
              }
            } else if (spec.mode === 'petals' || spec.mode === 'leaves') {
              for (const p of particles) {
                p.phase += 0.022
                p.flutter += p.vflutter || 0.032
                p.x += p.vx + Math.sin(p.phase) * 0.48
                p.y += p.vy
                p.rot += p.vrot
                if (p.y > floorFor(p)) { p.y = -6; p.x = respawnX(p.zone) }
                if (p.zone === 'side' && p.y > topHeight + 8) {
                  if (p.x > sideSeedW + 14) p.x = -10
                } else if (p.x > topWidth + 12) {
                  p.x = hasSide && p.zone === 'top' ? Math.max(-10, sideWidth - 10) : -10
                }
              }
            } else {
              for (const p of particles) {
                p.phase += p.twinkle || 0.018
                p.x += p.vx
                p.y += p.vy
                const maxY = p.zone === 'side' && hasSide ? sideHeight : topHeight
                if (p.y > maxY + 5) { p.y = -3; p.x = respawnX(p.zone) }
                if (p.y < -5) { p.y = maxY - 3; p.x = respawnX(p.zone) }
                if (p.zone === 'side' && hasSide) {
                  if (p.x > sideSeedW + 8) p.x = -3
                  if (p.x < -8) p.x = sideSeedW + 3
                } else {
                  if (p.x > topWidth + 5) p.x = hasSide ? Math.max(-3, sideWidth - 3) : -3
                  if (p.x < -5) p.x = topWidth + 3
                }
              }
              if (spec.mode === 'stars') {
                if (!shootingStar && now >= nextShootAt) {
                  shootingStar = {
                    x: rand(topWidth * 0.28, topWidth * 0.86),
                    y: rand(5, 18),
                    vx: -5.4,
                    vy: 1.55,
                    life: 1,
                  }
                  nextShootAt = now + 7000 + Math.random() * 8500
                }
                if (shootingStar) {
                  shootingStar.x += shootingStar.vx
                  shootingStar.y += shootingStar.vy
                  shootingStar.life -= 0.038
                  if (shootingStar.life <= 0) shootingStar = null
                }
              }
            }

            if (spec.lightning) {
              if (now >= nextFlashAt) {
                flashAlpha = 0.24
                flashPulse = 1
                flashX = rand(0.18, 0.82)
                nextFlashAt = now + 4600 + Math.random() * 7200
              }
              if (flashAlpha > 0.008) {
                flashAlpha *= 0.82
                if (flashPulse === 1 && flashAlpha < 0.07) {
                  flashAlpha = 0.17
                  flashPulse = 0
                }
              } else {
                flashAlpha = 0
              }
            }
          }

          function drawMistRibbons(ctx, maxX, maxY, now, isSide) {
            const rgb = spec.mistColor || (dark ? '176, 204, 224' : '255, 255, 255')
            const coolRgb = spec.color || (dark ? '140, 174, 198' : '128, 162, 184')
            const sharedBands = [
              { baseY: 16, amp: 4.5, thickness: 32, speed: 0.75, phase0: 0.3, scale: 1.0, useCool: false },
              { baseY: 36, amp: 5.5, thickness: 38, speed: -0.58, phase0: 2.2, scale: 0.80, useCool: true },
            ]
            const sideOnlyBands = [
              { baseY: 112, amp: 10.0, thickness: 76, speed: 0.52, phase0: 4.0, scale: 0.68, useCool: false },
              { baseY: 204, amp: 12.0, thickness: 92, speed: -0.40, phase0: 5.7, scale: 0.48, useCool: true },
            ]
            const bands = isSide ? sharedBands.concat(sideOnlyBands) : sharedBands
            const t = now * 0.00026
            for (const b of bands) {
              if (b.baseY - b.thickness > maxY) continue
              const phase = t * b.speed + b.phase0
              const halfGrad = b.thickness * 0.65 + b.amp
              const grad = ctx.createLinearGradient(0, b.baseY - halfGrad, 0, b.baseY + halfGrad)
              const peakA = (dark ? 0.11 : 0.34) * b.scale
              const tone = b.useCool ? coolRgb : rgb
              grad.addColorStop(0, `rgba(${tone}, 0)`)
              grad.addColorStop(0.48, `rgba(${tone}, ${peakA.toFixed(3)})`)
              grad.addColorStop(1, `rgba(${tone}, 0)`)
              ctx.fillStyle = grad
              ctx.beginPath()
              const step = 30
              ctx.moveTo(0, b.baseY - halfGrad)
              for (let x = 0; x <= maxX + step; x += step) {
                const wy = b.baseY + Math.sin(x * 0.008 + phase) * b.amp + Math.cos(x * 0.004 - phase * 0.7) * (b.amp * 0.45)
                ctx.lineTo(x, wy - b.thickness * 0.55)
              }
              for (let x = maxX + step; x >= 0; x -= step) {
                const wy = b.baseY + Math.sin(x * 0.008 + phase) * b.amp + Math.cos(x * 0.004 - phase * 0.7) * (b.amp * 0.45)
                ctx.lineTo(x, wy + b.thickness * 0.55)
              }
              ctx.closePath()
              ctx.fill()
            }
          }

          function drawParticleLayer(ctx, bounds) {
            const { minX, maxX, minY, maxY, isSide } = bounds
            const lowerFactor = isSide ? (dark ? 0.90 : 0.86) : 1
            const alphaMult = (y) => {
              if (!isSide || y <= seamY) return 1
              const t = Math.min(1, (y - seamY) / 64)
              return 1 - t * (1 - lowerFactor)
            }
            // Prevent side-pool particles parked beyond a collapsed rail from double-populating the top strip
            const skipOnTop = (p) => !isSide && sideWidth > 0 && p.zone === 'side' && p.x > sideWidth + 18

            // Draw volumetric sculpted clouds first so precipitation/motes float naturally in front
            if (clouds.length > 0) {
              for (const c of clouds) {
                if (skipOnTop(c)) continue
                if (c.x + c.spanX < minX || c.x - c.spanX > maxX || c.y + c.spanY < minY || c.y - c.spanY > maxY) continue
                drawSculptedCloud(ctx, c, dark, spec, alphaMult(c.y))
              }
            }

            if (spec.mode === 'snow') {
              for (const p of particles) {
                if (skipOnTop(p)) continue
                if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue
                const a = p.alpha * alphaMult(p.y)
                if (p.isBokeh) {
                  drawBokehOrb(ctx, p.x, p.y, p.r, spec.bokehColor || spec.color, a)
                } else if (p.isCrystal) {
                  ctx.strokeStyle = `rgba(${spec.color}, ${a})`
                  ctx.lineWidth = 0.72
                  drawSnowCrystal(ctx, p.x, p.y, p.r, p.rot)
                } else {
                  const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, p.r * 0.95)
                  g.addColorStop(0, `rgba(${spec.color}, ${a})`)
                  g.addColorStop(1, `rgba(${spec.color}, 0)`)
                  ctx.fillStyle = g
                  ctx.beginPath()
                  ctx.arc(p.x, p.y, p.r * 0.95, 0, Math.PI * 2)
                  ctx.fill()
                }
              }
              for (const ep of extras) {
                if (skipOnTop(ep)) continue
                if (ep.x < minX || ep.x > maxX || ep.y < minY || ep.y > maxY) continue
                drawPetal(ctx, ep.x, ep.y, ep.r, ep.rot, ep.color, ep.alpha * alphaMult(ep.y), ep.flutter)
              }
            } else if (spec.mode === 'rain') {
              ctx.lineCap = 'round'
              const tipRgb = spec.tipColor || spec.color
              for (const p of particles) {
                if (skipOnTop(p)) continue
                if (p.x < minX || p.x > maxX || p.y + p.len < minY || p.y > maxY) continue
                const a = p.alpha * alphaMult(p.y)
                const x2 = p.x + p.vx * 1.45
                const y2 = p.y + p.len
                const rg = ctx.createLinearGradient(p.x, p.y, x2, y2)
                rg.addColorStop(0, `rgba(${spec.color}, 0)`)
                rg.addColorStop(0.68, `rgba(${spec.color}, ${a * 0.82})`)
                rg.addColorStop(1, `rgba(${tipRgb}, ${Math.min(0.95, a * 1.25)})`)
                ctx.strokeStyle = rg
                ctx.lineWidth = p.lw || 0.82
                ctx.beginPath()
                ctx.moveTo(p.x, p.y)
                ctx.lineTo(x2, y2)
                ctx.stroke()
              }
              for (const ep of extras) {
                if (skipOnTop(ep)) continue
                if (ep.x < minX || ep.x > maxX || ep.y < minY || ep.y > maxY) continue
                drawPetal(ctx, ep.x, ep.y, ep.r, ep.rot, ep.color, ep.alpha * alphaMult(ep.y), ep.flutter)
              }
            } else if (spec.mode === 'petals' || spec.mode === 'leaves') {
              for (const p of particles) {
                if (skipOnTop(p)) continue
                if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue
                const a = p.alpha * alphaMult(p.y)
                if (spec.mode === 'leaves' && !spec.osmanthus) {
                  drawLeaf(ctx, p.x, p.y, p.r, p.rot, p.color, a, p.flutter)
                } else {
                  drawPetal(ctx, p.x, p.y, p.r, p.rot, p.color, a, p.flutter)
                }
              }
            } else {
              for (const p of particles) {
                if (skipOnTop(p)) continue
                if (p.x < minX || p.x > maxX || p.y < minY || p.y > maxY) continue
                const pulse = 0.42 + 0.58 * Math.sin(p.phase)
                const a = p.alpha * pulse * alphaMult(p.y)
                if (p.isBokeh) {
                  drawBokehOrb(ctx, p.x, p.y, p.r, spec.glowColor || spec.color, a)
                } else if (p.isHero) {
                  drawFourPointStar(ctx, p.x, p.y, p.r, spec.color, a)
                } else {
                  ctx.fillStyle = `rgba(${spec.color}, ${a})`
                  ctx.beginPath()
                  ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
                  ctx.fill()
                  if (spec.mode === 'fireflies' || spec.mode === 'frost' || spec.mode === 'sun') {
                    drawBokehOrb(ctx, p.x, p.y, p.r * 3.0, spec.glowColor || spec.color, a * 0.34)
                  }
                }
              }
              if (spec.mode === 'stars' && shootingStar) {
                if (shootingStar.x >= minX - 48 && shootingStar.x <= maxX + 48 && shootingStar.y <= maxY + 24) {
                  const tx = shootingStar.x - shootingStar.vx * 6.5
                  const ty = shootingStar.y - shootingStar.vy * 6.5
                  const mg = ctx.createLinearGradient(shootingStar.x, shootingStar.y, tx, ty)
                  mg.addColorStop(0, `rgba(255, 255, 255, ${shootingStar.life * 0.88})`)
                  mg.addColorStop(0.35, `rgba(${spec.color}, ${shootingStar.life * 0.55})`)
                  mg.addColorStop(1, `rgba(${spec.color}, 0)`)
                  ctx.strokeStyle = mg
                  ctx.lineWidth = 1.25
                  ctx.lineCap = 'round'
                  ctx.beginPath()
                  ctx.moveTo(shootingStar.x, shootingStar.y)
                  ctx.lineTo(tx, ty)
                  ctx.stroke()
                }
              }
            }
          }

          function drawTopCanvas(now) {
            const ctx = topCtx
            const width = topWidth
            const height = topHeight
            ctx.clearRect(0, 0, width, height)

            // 1. Luminous atmospheric sky wash anchored at seamY so titlebar matches sidebar seamlessly
            const seamStop = Math.max(0.15, Math.min(0.75, seamY / Math.max(1, height)))
            const grad = ctx.createLinearGradient(0, 0, 0, height)
            grad.addColorStop(0, skyStops[0])
            grad.addColorStop(seamStop, skyStops[1])
            grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
            ctx.fillStyle = grad
            ctx.fillRect(0, 0, width, height)

            // 2. Bespoke atmospheric optics (soft feathered glows — zero crude polygons)
            const breathe = 0.86 + 0.14 * Math.sin(now * 0.00085)
            if (spec.sunBloom || spec.mode === 'sun' || spec.sunbeams) {
              const glowRgb = spec.glowColor || spec.color
              const startX = sideWidth > 0 ? sideWidth + (width - sideWidth) * 0.16 : width * 0.22
              const spanX = sideWidth > 0 ? (width - sideWidth) * 0.68 : width * 0.56
              // Warm sunlit sky bloom
              const bloomX = startX + spanX * 0.15
              const bg = ctx.createRadialGradient(bloomX, -8, 6, bloomX, -8, Math.max(160, height * 2.4))
              bg.addColorStop(0, `rgba(${glowRgb}, ${(dark ? 0.18 : 0.34) * breathe})`)
              bg.addColorStop(0.55, `rgba(${glowRgb}, ${(dark ? 0.06 : 0.12) * breathe})`)
              bg.addColorStop(1, `rgba(${glowRgb}, 0)`)
              ctx.fillStyle = bg
              ctx.fillRect(0, 0, width, height)

              const rays = spec.rays || 3
              for (let i = 0; i < rays; i++) {
                const bx = startX + i * (spanX / Math.max(1, rays - 1))
                drawVolumetricShaft(ctx, bx + 20, height * 0.45, height * 2.4, 24 + i * 4, 0.44, glowRgb, (dark ? 0.11 : 0.18) * breathe)
              }
            }

            if (spec.crepuscular) {
              // Overcast "云隙天光": layered celadon-silver silk stratus + breathing sky-break veil
              drawOvercastStratus(ctx, width, height, now, dark, false)
              const drift = Math.sin(now * 0.00035) * 28
              const cRgb = dark ? '194, 218, 246' : '255, 255, 255'
              const anchorX = sideWidth > 0 ? sideWidth + (width - sideWidth) * 0.36 : width * 0.42
              drawVolumetricShaft(ctx, anchorX + drift, height * 0.40, height * 2.6, 48, 0.32, cRgb, (dark ? 0.14 : 0.46) * breathe)
              drawVolumetricShaft(ctx, anchorX + 190 - drift * 0.6, height * 0.42, height * 2.3, 40, 0.28, cRgb, (dark ? 0.10 : 0.34) * breathe)
            }

            if (spec.sunPeek) {
              // Cloudy warm sky-break shimmer peeking softly behind bright cumulus
              const px = sideWidth > 0 ? sideWidth + (width - sideWidth) * 0.28 : width * 0.34
              const pg = ctx.createRadialGradient(px, 6, 4, px, 6, height * 1.9)
              pg.addColorStop(0, dark ? `rgba(214, 232, 255, ${0.14 * breathe})` : `rgba(255, 248, 228, ${0.38 * breathe})`)
              pg.addColorStop(1, 'rgba(255, 248, 228, 0)')
              ctx.fillStyle = pg
              ctx.fillRect(0, 0, width, height)
            }

            if (spec.milkyWay) {
              const mx = sideWidth > 0 ? sideWidth + (width - sideWidth) * 0.52 : width * 0.52
              drawVolumetricShaft(ctx, mx, height * 0.42, Math.max(360, width * 0.65), 26, -0.08, dark ? '164, 186, 244' : '255, 255, 255', dark ? 0.12 : 0.22)
            }

            if (spec.crescentMoon && sideWidth < 120) {
              drawCrescentMoon(ctx, Math.max(sideWidth + 46, 76), Math.min(24, height * 0.36), 8.5, dark, 0.92)
            }

            if (spec.moonGlow) {
              const mx = Math.max(sideWidth + 110, width * 0.28)
              const mg = ctx.createRadialGradient(mx, 10, 2, mx, 10, height * 1.35)
              mg.addColorStop(0, dark ? 'rgba(216, 232, 250, 0.16)' : 'rgba(255, 255, 255, 0.32)')
              mg.addColorStop(1, 'rgba(216, 232, 250, 0)')
              ctx.fillStyle = mg
              ctx.fillRect(0, 0, width, height)
            }
            if (spec.lanternGlow) {
              const lx = width * 0.78
              const lg = ctx.createRadialGradient(lx, 10, 2, lx, 10, height * 1.35)
              lg.addColorStop(0, dark ? 'rgba(236, 174, 92, 0.18)' : 'rgba(220, 152, 68, 0.16)')
              lg.addColorStop(1, 'rgba(236, 174, 92, 0)')
              ctx.fillStyle = lg
              ctx.fillRect(0, 0, width, height)
            }

            if (spec.frostRim) {
              const fg = ctx.createLinearGradient(0, 0, 0, 14)
              fg.addColorStop(0, dark ? 'rgba(216, 238, 255, 0.14)' : 'rgba(255, 255, 255, 0.36)')
              fg.addColorStop(1, 'rgba(255, 255, 255, 0)')
              ctx.fillStyle = fg
              ctx.fillRect(0, 0, width, 14)
            }

            if (spec.mode === 'fog') {
              drawMistRibbons(ctx, width, height, now, false)
            }

            if (spec.lightning && flashAlpha > 0.008) {
              // Localized sheet-lightning cloud pocket bloom (realistic, never harsh full-bar strobe)
              const lx = width * flashX
              const lg = ctx.createRadialGradient(lx, 6, 4, lx, 10, Math.max(220, width * 0.32))
              lg.addColorStop(0, `rgba(232, 240, 255, ${flashAlpha * 1.35})`)
              lg.addColorStop(0.5, `rgba(196, 212, 252, ${flashAlpha * 0.55})`)
              lg.addColorStop(1, 'rgba(196, 212, 252, 0)')
              ctx.fillStyle = lg
              ctx.fillRect(0, 0, width, height)
            }

            if (spec.mode === 'snow' && spec.windStreaks) {
              ctx.strokeStyle = `rgba(${spec.color}, ${dark ? 0.08 : 0.10})`
              ctx.lineWidth = 0.8
              const offset = (now * 0.055) % 260
              ctx.beginPath()
              for (let sx = -100 + offset; sx < width + 100; sx += 260) {
                ctx.moveTo(sx, 8)
                ctx.lineTo(sx + 52, 20)
              }
              ctx.stroke()
            }

            // 3. Sculpted clouds & parallax micro-particles
            drawParticleLayer(ctx, {
              minX: Math.max(-24, sideWidth - 24),
              maxX: width + 24,
              minY: -24,
              maxY: height + 24,
              isSide: false,
            })
          }

          function drawSideCanvas(now) {
            if (!sideCtx || !sidebarCanopy || sideWidth <= 0 || sideHeight <= 0) return
            const ctx = sideCtx
            const w = sideWidth
            const h = sideHeight
            ctx.clearRect(0, 0, sideBufW, h)

            // 1. Lightweight luminous sky wash: identical across 0..seamY, softly dissolving by ~42% height
            const washEnd = Math.min(h, Math.max(260, Math.min(400, Math.round(h * 0.44))))
            const seamStop = Math.max(0.04, Math.min(0.35, seamY / Math.max(1, washEnd)))
            const midStop = Math.min(0.72, seamStop + (1 - seamStop) * 0.42)
            const grad = ctx.createLinearGradient(0, 0, 0, washEnd)
            grad.addColorStop(0, skyStops[0])
            grad.addColorStop(seamStop, skyStops[1])
            grad.addColorStop(midStop, scaleRgbaAlpha(skyStops[1], 0.38))
            grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
            ctx.fillStyle = grad
            ctx.fillRect(0, 0, w, washEnd)

            // 2. Bespoke side-window atmosphere (light shafts, moon aureole, mist ribbons, frost rim)
            const breathe = 0.86 + 0.14 * Math.sin(now * 0.00085)
            if ((spec.sunBloom || spec.mode === 'sun' || spec.sunbeams) && w >= 120) {
              const glowRgb = spec.glowColor || spec.color
              const bg = ctx.createRadialGradient(w * 0.18, 0, 6, w * 0.18, 0, Math.min(260, w * 1.15))
              bg.addColorStop(0, `rgba(${glowRgb}, ${(dark ? 0.18 : 0.34) * breathe})`)
              bg.addColorStop(0.55, `rgba(${glowRgb}, ${(dark ? 0.06 : 0.11) * breathe})`)
              bg.addColorStop(1, `rgba(${glowRgb}, 0)`)
              ctx.fillStyle = bg
              ctx.fillRect(0, 0, w, Math.min(h, 300))
              drawVolumetricShaft(ctx, w * 0.38, 128, 300, 34, 0.56, glowRgb, (dark ? 0.11 : 0.17) * breathe)
              drawVolumetricShaft(ctx, w * 0.64, 152, 260, 26, 0.52, glowRgb, (dark ? 0.08 : 0.12) * breathe)
            }

            if (spec.crepuscular && w >= 110) {
              // Layered Song-celadon silk stratus + diagonal silver sky-break light filtering down upper sidebar
              drawOvercastStratus(ctx, w, Math.min(h, 360), now, dark, true)
              const drift = Math.sin(now * 0.00035) * 16
              const cRgb = dark ? '194, 218, 246' : '255, 255, 255'
              drawVolumetricShaft(ctx, w * 0.48 + drift, 142, 330, 48, 0.42, cRgb, (dark ? 0.13 : 0.44) * breathe)
            }

            if (spec.sunPeek && w >= 110) {
              const pg = ctx.createRadialGradient(w * 0.72, 46, 4, w * 0.72, 46, Math.min(220, w * 0.95))
              pg.addColorStop(0, dark ? `rgba(214, 232, 255, ${0.13 * breathe})` : `rgba(255, 248, 228, ${0.34 * breathe})`)
              pg.addColorStop(1, 'rgba(255, 248, 228, 0)')
              ctx.fillStyle = pg
              ctx.fillRect(0, 0, w, 260)
            }

            if (spec.crescentMoon && w >= 140) {
              drawCrescentMoon(ctx, Math.min(w - 42, Math.max(54, w * 0.78)), 58, 9.5, dark, 0.92)
            }

            if (spec.frostRim) {
              const fg = ctx.createLinearGradient(0, 0, 0, 14)
              fg.addColorStop(0, dark ? 'rgba(216, 238, 255, 0.14)' : 'rgba(255, 255, 255, 0.36)')
              fg.addColorStop(1, 'rgba(255, 255, 255, 0)')
              ctx.fillStyle = fg
              ctx.fillRect(0, 0, w, 14)
            }

            if (spec.mode === 'fog') {
              drawMistRibbons(ctx, w, Math.min(h, 420), now, true)
            }

            if (spec.lightning && flashAlpha > 0.008) {
              const fg = ctx.createRadialGradient(w * 0.5, 24, 6, w * 0.5, 40, Math.min(h * 0.45, 320))
              fg.addColorStop(0, `rgba(222, 234, 255, ${flashAlpha * 0.72})`)
              fg.addColorStop(0.5, `rgba(196, 212, 252, ${flashAlpha * 0.28})`)
              fg.addColorStop(1, 'rgba(196, 212, 252, 0)')
              ctx.fillStyle = fg
              ctx.fillRect(0, 0, w, Math.min(h, 360))
            }

            // 3. Volumetric clouds + airy full-height weather particles flowing from titlebar down the sidebar
            drawParticleLayer(ctx, {
              minX: -24,
              maxX: w + 24,
              minY: -24,
              maxY: h + 24,
              isSide: true,
            })

            // 4. Signature "Windowsill" detail: translucent raindrops clinging to the sidebar glass
            if (glassDrops.length > 0 && w >= 120) {
              for (const d of glassDrops) {
                if (d.x > w - 14) continue
                drawGlassDroplet(ctx, d, dark, 1)
              }
            }

            // 5. Below the titlebar seam, softly feather rightmost ~10px so canopy kisses chat border cleanly
            const featherW = Math.min(10, Math.max(4, Math.round(w * 0.14)))
            if (w > featherW && h > seamY) {
              ctx.save()
              ctx.globalCompositeOperation = 'destination-out'
              const rampH = 16
              const steps = 4
              for (let s = 0; s < steps; s++) {
                const y0 = seamY + (rampH / steps) * s
                const y1 = seamY + (rampH / steps) * (s + 1)
                const strength = ((s + 1) / steps) * 0.90
                const rg = ctx.createLinearGradient(w - featherW, 0, w, 0)
                rg.addColorStop(0, 'rgba(0, 0, 0, 0)')
                rg.addColorStop(1, `rgba(0, 0, 0, ${strength.toFixed(2)})`)
                ctx.fillStyle = rg
                ctx.fillRect(w - featherW, y0, featherW + 2, y1 - y0 + 0.5)
              }
              if (h > seamY + rampH) {
                const fg = ctx.createLinearGradient(w - featherW, 0, w, 0)
                fg.addColorStop(0, 'rgba(0, 0, 0, 0)')
                fg.addColorStop(1, 'rgba(0, 0, 0, 0.90)')
                ctx.fillStyle = fg
                ctx.fillRect(w - featherW, seamY + rampH, featherW + 2, h - (seamY + rampH))
              }
              ctx.restore()
            }
          }

          function drawFrame(now, step) {
            if (sidebarCanopy && trackedFrame && trackedSidebar) {
              // Track live CSS grid transitions / drag-resizes at display refresh rate with zero React re-renders
              if (trackedFrame.hasAttribute('data-animating') || trackedFrame.hasAttribute('data-dragging')) {
                const probe = detectDockedSidebar(topWrap)
                if (probe.width !== sideWidth) {
                  applyWingDomGeometry(probe.width)
                  if (sideWidth > sideBufW) syncSideCanvasBacking(true)
                }
              }
            }
            if (step) stepParticles(now)
            drawTopCanvas(now)
            drawSideCanvas(now)
          }

          function refreshSidebarGeometry(redrawStatic) {
            if (!sidebarCanopy) {
              trackedFrame = null
              trackedSidebar = null
              applyWingDomGeometry(0)
              if (redrawStatic && prefersReduced) drawFrame(performance.now(), false)
              return
            }
            const prevW = sideWidth
            const prevSidebar = trackedSidebar
            const probe = detectDockedSidebar(topWrap)
            trackedFrame = probe.frame
            trackedSidebar = probe.sidebarEl
            applyWingDomGeometry(probe.width)
            if (sideWidth > 0) {
              syncSideCanvasBacking(sideWidth > sideBufW)
              if (sideWidth > sideSeedW) {
                sideSeedW = Math.max(sideWidth, 320)
              }
            }
            if (trackedSidebar !== prevSidebar && resizeObs) {
              resizeObs.disconnect()
              if (trackedFrame) resizeObs.observe(trackedFrame)
              if (trackedSidebar) resizeObs.observe(trackedSidebar)
            }
            if (redrawStatic && prefersReduced && prevW !== sideWidth) {
              drawFrame(performance.now(), false)
            }
          }

          function resize() {
            const rect = topCanvas.getBoundingClientRect()
            topWidth = Math.max(240, Math.round(rect.width || window.innerWidth))
            topHeight = heightPx
            dpr = Math.min(window.devicePixelRatio || 1, 2)
            topCanvas.width = Math.round(topWidth * dpr)
            topCanvas.height = Math.round(topHeight * dpr)
            topCtx.setTransform(dpr, 0, 0, dpr, 0, 0)
            refreshSidebarGeometry(false)
            if (sidebarCanopy) syncSideCanvasBacking(true)
            seed()
          }

          resize()

          // Observe live sidebar resizes, collapses, drawer transitions, and late mounts
          if (sidebarCanopy && typeof ResizeObserver !== 'undefined') {
            resizeObs = new ResizeObserver(() => {
              refreshSidebarGeometry(true)
            })
            if (trackedFrame) resizeObs.observe(trackedFrame)
            if (trackedSidebar) resizeObs.observe(trackedSidebar)
          }
          if (sidebarCanopy && typeof MutationObserver !== 'undefined') {
            const obsTarget = trackedFrame || document.body
            if (obsTarget) {
              mutObs = new MutationObserver(() => {
                refreshSidebarGeometry(true)
              })
              mutObs.observe(obsTarget, {
                attributes: true,
                attributeFilter: ['data-sidebar-collapsed', 'data-sidebar-drawer', 'data-rightbar-fullscreen', 'data-animating', 'data-dragging'],
                childList: true,
              })
            }
          }

          let lateCheckTimer = null
          if (sidebarCanopy && sideWidth === 0) {
            lateCheckTimer = setTimeout(() => {
              refreshSidebarGeometry(true)
            }, 140)
          }

          let rafId = null
          if (prefersReduced) {
            drawFrame(performance.now(), false)
          } else {
            const loop = (now) => {
              if (!document.hidden) drawFrame(now, true)
              rafId = requestAnimationFrame(loop)
            }
            rafId = requestAnimationFrame(loop)
          }

          const onResize = () => {
            resize()
            if (prefersReduced) drawFrame(performance.now(), false)
          }
          window.addEventListener('resize', onResize)
          return () => {
            if (lateCheckTimer !== null) clearTimeout(lateCheckTimer)
            if (rafId !== null) cancelAnimationFrame(rafId)
            if (resizeObs) resizeObs.disconnect()
            if (mutObs) mutObs.disconnect()
            window.removeEventListener('resize', onResize)
          }
        }, [scene?.scene, heightPx, dark, reducedMotion, sidebarCanopy, seamY])

        return h(React.Fragment, null,
          h('div', {
            ref: topWrapRef,
            className: 'dsh-sw-canopy',
            style: { height: `${heightPx}px`, opacity, '--dsh-sw-seam-y': `${seamY}px` },
            'aria-hidden': true,
          }, h('canvas', { ref: topCanvasRef })),
          sidebarCanopy
            ? h('div', {
              ref: sideWrapRef,
              className: 'dsh-sw-canopy-side',
              style: { opacity, display: 'none', '--dsh-sw-seam-y': `${seamY}px` },
              'aria-hidden': true,
            }, h('canvas', { ref: sideCanvasRef }))
            : null,
        )
      }

      // -----------------------------------------------------------------------
      // 「临窗」 (Linchuang) WebGL2 Continuous Physical Atmosphere Engine
      //   "Paint light and water, never flat tinted overlays."
      //   - Pass 1: Atmospheric scattering, Kelvin sunlight, komorebi dappled
      //             foliage, sweeping rain-curtain squalls, mist & cloud shadows
      //   - Pass 2: Instanced 3-depth physical particles (Marshall-Palmer /
      //             Atlas raindrops, sunlit dust motes, temp-driven snow, stars)
      //   - Pass 3: Sidebar windowpane droplets & wind-sheared glass streaks
      //   - Auto-falls back cleanly to Classic SkyCanvas if WebGL2 unavailable.
      // -----------------------------------------------------------------------
      const LINCHUANG_FACING_DEG = { north: 0, east: 90, south: 180, west: 270 }
      const LINCHUANG_INTENSITY_SCALE = { subtle: 0.65, balanced: 1.0, rich: 1.38 }

      const LINCHUANG_LAB_PRESETS = [
        {
          id: 'breeze-drizzle',
          label: '微风细雨 · 2级',
          atmos: { rainRate: 0.7, snowRate: 0, windSpeed: 2.0, windGust: 2.8, windDir: 105, cloudCover: 90, visibility: 11000, temp: 16, humidity: 86, thunder: false, sun: { altitude: 24, azimuth: 145 }, moon: { phase: 0.25, illumination: 0.5 } },
        },
        {
          id: 'slanted-rain',
          label: '斜风中雨 · 5级',
          atmos: { rainRate: 5.5, snowRate: 0, windSpeed: 8.8, windGust: 13.0, windDir: 95, cloudCover: 96, visibility: 6500, temp: 14, humidity: 92, thunder: false, sun: { altitude: 22, azimuth: 150 }, moon: { phase: 0.25, illumination: 0.5 } },
        },
        {
          id: 'gale-downpour',
          label: '瓢泼骤雨 · 8级',
          atmos: { rainRate: 26, snowRate: 0, windSpeed: 18.5, windGust: 27.5, windDir: 90, cloudCover: 100, visibility: 2200, temp: 13, humidity: 97, thunder: true, sun: { altitude: 18, azimuth: 155 }, moon: { phase: 0.25, illumination: 0.5 } },
        },
        {
          id: 'morning-sun',
          label: '晨光微风 · 9点',
          atmos: { rainRate: 0, snowRate: 0, windSpeed: 2.2, windGust: 3.1, windDir: 120, cloudCover: 8, visibility: 20000, temp: 21, humidity: 48, thunder: false, sun: { altitude: 24, azimuth: 116 }, moon: { phase: 0.25, illumination: 0.5 } },
        },
        {
          id: 'afternoon-sun',
          label: '午后暖阳 · 15点',
          atmos: { rainRate: 0, snowRate: 0, windSpeed: 3.4, windGust: 4.8, windDir: 220, cloudCover: 12, visibility: 20000, temp: 25, humidity: 42, thunder: false, sun: { altitude: 34, azimuth: 234 }, moon: { phase: 0.25, illumination: 0.5 } },
        },
        {
          id: 'golden-hour',
          label: '日落琥珀 · 18点',
          atmos: { rainRate: 0, snowRate: 0, windSpeed: 2.6, windGust: 3.6, windDir: 250, cloudCover: 16, visibility: 18000, temp: 20, humidity: 50, thunder: false, sun: { altitude: 6, azimuth: 256 }, moon: { phase: 0.25, illumination: 0.5 } },
        },
      ]

      const LINCHUANG_BG_VS = `#version 300 es
precision highp float;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`

      const LINCHUANG_BG_FS = `#version 300 es
precision highp float;

uniform vec2 uCanvasSize;
uniform vec2 uGlobalSize;
uniform float uDpr;
uniform float uTime;
uniform float uDark;
uniform float uIsSide;
uniform float uTopHeight;
uniform float uSeamY;
uniform float uSideWidth;
uniform float uIntensity;

uniform float uRainRate;
uniform float uSnowRate;
uniform float uWindSpeed;
uniform float uWindScreenX;
uniform float uWindGust;
uniform float uCloudCover;
uniform float uVisibility;
uniform float uSunAlt;
uniform float uSunRelX;
uniform float uSunDirect;
uniform float uMoonIllum;
uniform float uThunderFlash;
uniform float uRainTilt;

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm3(vec2 p) {
  float v = 0.0;
  float amp = 0.52;
  mat2 rot = mat2(0.80, 0.60, -0.60, 0.80);
  for (int i = 0; i < 3; i++) {
    v += amp * vnoise(p);
    p = rot * p * 2.03 + vec2(17.1, 31.7);
    amp *= 0.5;
  }
  return v;
}

void main() {
  // Global CSS coordinate (x right, y down from top of window)
  vec2 pos = vec2(gl_FragCoord.x / uDpr, (uCanvasSize.y - gl_FragCoord.y) / uDpr);

  // Seam-identical vertical envelope for 0..uSeamY, branching smoothly below into sidebar edge-dense falloff
  float topNormY = clamp(pos.y / max(1.0, uTopHeight), 0.0, 1.0);
  float topEnv = pow(1.0 - topNormY, 1.15);

  float belowSeam = smoothstep(uSeamY - 2.0, uSeamY + 30.0, pos.y);
  float env = topEnv;
  float sideOnly = 0.0;
  if (uIsSide > 0.5) {
    float sideFracX = clamp(pos.x / max(1.0, uSideWidth), 0.0, 1.0);
    float sideFracY = clamp(pos.y / max(1.0, uGlobalSize.y), 0.0, 1.0);
    float sideVert = 1.0 - smoothstep(0.08, 0.88, sideFracY);
    float sideHoriz = mix(1.0, 0.34, smoothstep(0.0, 1.0, sideFracX));
    float rightFeather = 1.0 - smoothstep(max(0.0, uSideWidth - 11.0), max(1.0, uSideWidth), pos.x);
    float sideEnv = mix(topEnv, max(topEnv * 0.86, sideVert * sideHoriz * 0.96), belowSeam);
    env = sideEnv * mix(1.0, rightFeather, belowSeam);
    sideOnly = belowSeam * rightFeather * sideVert;
  }

  if (env < 0.002) {
    fragColor = vec4(0.0);
    return;
  }

  // Continuous atmospheric state weights
  float dayAmt = smoothstep(-7.0, 11.0, uSunAlt);
  float twilightAmt = smoothstep(-10.0, 0.0, uSunAlt) * (1.0 - smoothstep(2.0, 16.0, uSunAlt));
  float rainAmt = smoothstep(0.0, 0.65, uRainRate);
  float snowAmt = smoothstep(0.0, 0.20, uSnowRate);
  float precipAmt = clamp(max(rainAmt, snowAmt), 0.0, 1.0);
  float clearness = clamp(1.0 - uCloudCover * 0.80, 0.0, 1.0) * (1.0 - precipAmt * 0.92);
  float sunVis = dayAmt * clearness;

  vec3 col = vec3(0.0);
  float alpha = 0.0;

  // =========================================================================
  // 1. SUNLIGHT RECIPE — real azimuth, Kelvin temperature, shafts & komorebi
  // =========================================================================
  if (sunVis > 0.01 || twilightAmt * (1.0 - precipAmt) > 0.02) {
    float goldenT = 1.0 - smoothstep(3.0, 22.0, uSunAlt);
    float noonT = smoothstep(32.0, 58.0, uSunAlt);

    // Kelvin sunlight palette (2800K honey-amber -> 4500K warm ivory-gold -> 5800K crisp noon)
    vec3 warmSun = (uDark > 0.5)
      ? mix(mix(vec3(1.00, 0.82, 0.50), vec3(0.96, 0.90, 0.76), noonT), vec3(1.00, 0.62, 0.28), goldenT)
      : mix(mix(vec3(1.00, 0.83, 0.50), vec3(0.99, 0.90, 0.70), noonT), vec3(1.00, 0.66, 0.30), goldenT);

    // Cool sky ambient counter-tone (creates luminous warmth via simultaneous contrast, never flat yellow)
    vec3 coolSky = (uDark > 0.5)
      ? mix(vec3(0.18, 0.36, 0.58), vec3(0.32, 0.24, 0.42), goldenT * 0.65)
      : mix(vec3(0.56, 0.77, 0.95), vec3(0.76, 0.73, 0.86), goldenT * 0.60);

    // True solar source along window axis (morning left, noon center, afternoon right for south window)
    float sunX = uGlobalSize.x * (0.5 + uSunRelX * 0.44);
    float sunY = -uTopHeight * 0.42;
    float directBoost = 0.72 + 0.28 * clamp(uSunDirect, 0.0, 1.0);

    // Broad directional daylight gradient across the window frame
    vec2 dSun = vec2((pos.x - sunX) / max(320.0, uGlobalSize.x * 0.62), (pos.y - sunY) / max(180.0, uGlobalSize.y * 0.52));
    float sunHalo = exp(-dot(dSun, dSun) * 1.45);
    float farSky = clamp(1.0 - sunHalo * 0.85, 0.0, 1.0);

    // Soft slanted atmospheric light shafts along solar angle (zero harsh polygon rays)
    float beamSlope = -uSunRelX * mix(0.88, 0.22, noonT);
    float rayX = (pos.x - sunX) - pos.y * beamSlope;
    float drift = uTime * (0.04 + clamp(uWindSpeed, 0.0, 12.0) * 0.004);
    float shaftNoise = fbm3(vec2(rayX * 0.0038, drift * 0.45 + pos.y * 0.0008));
    float shafts = smoothstep(0.38, 0.82, shaftNoise) * exp(-abs(rayX) / max(240.0, uGlobalSize.x * 0.46));
    float shaftFadeY = exp(-pos.y / max(180.0, uGlobalSize.y * 0.48));
    shafts *= shaftFadeY;

    // Combine cool sky ambient + warm directional window light
    float baseA = (uDark > 0.5)
      ? (0.14 * farSky + 0.34 * sunHalo + 0.22 * shafts)
      : (0.18 * farSky + 0.36 * sunHalo + 0.24 * shafts);
    vec3 sunCol = mix(coolSky, warmSun, clamp(sunHalo * 0.85 + shafts * 0.62 + goldenT * 0.22, 0.0, 1.0));

    // Komorebi (dappled sunlit foliage light & whisper-soft leaf shade) projected on sidebar & upper edge
    float komoMask = clamp(sideOnly * 1.25 + (1.0 - belowSeam) * sunHalo * 0.52, 0.0, 1.0);
    if (komoMask > 0.01) {
      float wSpd = clamp(uWindSpeed, 0.0, 14.0);
      float swayFreq = 0.48 + wSpd * 0.16;
      float swayAmp = 4.5 + wSpd * 2.5;
      // Skew canopy coordinates along solar ray slope so leaf shadows slant with the sun
      vec2 kPos = vec2(pos.x - pos.y * beamSlope * 0.52, pos.y * 0.72);
      vec2 sway1 = vec2(sin(uTime * swayFreq + pos.y * 0.008), cos(uTime * swayFreq * 0.73 + pos.x * 0.010)) * swayAmp;
      vec2 sway2 = vec2(cos(uTime * swayFreq * 1.27 - pos.y * 0.012), sin(uTime * swayFreq * 0.91 + pos.x * 0.015)) * (swayAmp * 0.62);
      float c1 = fbm3((kPos + sway1) * 0.0155);
      float c2 = vnoise((kPos + sway2) * 0.036 + vec2(9.4, 3.1));
      float canopy = c1 * 0.66 + c2 * 0.34;

      // Warm sunlit openings between leaves + delicate cool-sage dappled shade intervals
      float aperture = smoothstep(0.47, 0.73, canopy) * komoMask;
      float leafShade = smoothstep(0.45, 0.20, canopy) * komoMask;

      vec3 komoLight = (uDark > 0.5)
        ? mix(warmSun, vec3(1.00, 0.94, 0.76), 0.42)
        : mix(warmSun, vec3(1.00, 0.88, 0.54), 0.40);
      vec3 komoShadow = (uDark > 0.5)
        ? vec3(0.08, 0.14, 0.22)
        : vec3(0.38, 0.50, 0.58);

      float apA = aperture * ((uDark > 0.5) ? 0.25 : 0.27);
      float shA = leafShade * ((uDark > 0.5) ? 0.06 : 0.085);
      vec3 kMixCol = (sunCol * baseA + komoLight * apA + komoShadow * shA) / max(0.001, baseA + apA + shA);
      sunCol = kMixCol;
      baseA = baseA + apA + shA;
    }

    float wSun = max(sunVis, twilightAmt * (1.0 - precipAmt) * 0.65) * directBoost;
    col += sunCol * (baseA * wSun);
    alpha += baseA * wSun;
  }

  // =========================================================================
  // 2. CLOUDY / OVERCAST DIFFUSED SKYLIGHT — celadon-pearl, moving cloud shadows
  // =========================================================================
  float overcastAmt = dayAmt * smoothstep(0.22, 0.85, uCloudCover) * (1.0 - precipAmt * 0.88);
  if (overcastAmt > 0.01) {
    float driftX = uWindScreenX * 4.5 * uTime;
    float cWave1 = fbm3(vec2((pos.x - driftX) * 0.0032, pos.y * 0.0068 + uTime * 0.012));
    float cWave2 = vnoise(vec2((pos.x - driftX * 1.45) * 0.0075, pos.y * 0.011 - uTime * 0.018));
    float cloudLuma = smoothstep(0.26, 0.78, cWave1 * 0.68 + cWave2 * 0.32);

    vec3 darkCloud = (uDark > 0.5) ? vec3(0.14, 0.23, 0.35) : vec3(0.56, 0.69, 0.80);
    vec3 silverBreak = (uDark > 0.5) ? vec3(0.32, 0.45, 0.60) : vec3(0.84, 0.90, 0.95);
    vec3 ocCol = mix(darkCloud, silverBreak, cloudLuma);
    float ocA = mix((uDark > 0.5) ? 0.22 : 0.19, (uDark > 0.5) ? 0.30 : 0.26, cloudLuma) * overcastAmt;

    col += ocCol * ocA;
    alpha += ocA;
  }

  // =========================================================================
  // 3. RAIN RECIPE — mineral cool air, distant mist wash, sweeping rain curtains
  // =========================================================================
  if (rainAmt > 0.005) {
    float heavyT = smoothstep(1.5, 22.0, uRainRate);
    float visHaze = smoothstep(14000.0, 1800.0, uVisibility);
    float windT = smoothstep(2.0, 15.0, uWindSpeed);

    // Base rainy sky light: mineral celadon-slate (Garden of Words tone — never muddy grey)
    vec3 rainTop = (uDark > 0.5)
      ? mix(vec3(0.13, 0.24, 0.36), vec3(0.11, 0.20, 0.32), heavyT)
      : mix(vec3(0.54, 0.68, 0.80), vec3(0.45, 0.59, 0.71), heavyT);
    vec3 rainMist = (uDark > 0.5)
      ? vec3(0.24, 0.35, 0.47)
      : vec3(0.82, 0.88, 0.93);

    // Distant atmospheric whitening / humidity haze (scales with downpour & low visibility)
    float mistAmt = clamp(heavyT * 0.68 + visHaze * 0.42, 0.0, 1.0);
    float mistProfile = mix(0.45, 1.0, smoothstep(0.0, 1.0, topNormY * 0.85 + sideOnly * 0.55));
    vec3 rainBaseCol = mix(rainTop, rainMist, mistAmt * 0.52 * mistProfile);
    float rainBaseA = mix((uDark > 0.5) ? 0.24 : 0.19, (uDark > 0.5) ? 0.38 : 0.30, heavyT * 0.75 + visHaze * 0.25);

    // Sweeping rain-curtain squall bands (the optical backbone of downpour / 瓢泼感)
    float squallWeight = smoothstep(1.6, 18.0, uRainRate) * (0.38 + 0.62 * windT);
    if (squallWeight > 0.01) {
      float sTilt = sin(uRainTilt);
      float cTilt = cos(uRainTilt);
      float across = pos.x * cTilt - pos.y * sTilt;
      float along = pos.x * sTilt + pos.y * cTilt;

      // Gusting advection wave so curtains surge & relax organically
      float gustAdv = uWindScreenX * 18.0 * uTime + sin(uTime * 0.58) * (16.0 + uWindGust * 2.2);
      float fallAdv = uTime * (190.0 + uRainRate * 10.0);

      float bandMacro = fbm3(vec2((across - gustAdv) * 0.0042, (along - fallAdv * 0.28) * 0.0009));
      float bandFine = vnoise(vec2((across - gustAdv * 1.35) * 0.044, (along - fallAdv * 0.95) * 0.0048));
      float curtain = smoothstep(0.36, 0.78, bandMacro) * (0.55 + 0.45 * smoothstep(0.28, 0.82, bandFine));

      vec3 curtainCol = (uDark > 0.5)
        ? vec3(0.56, 0.73, 0.88)
        : vec3(0.36, 0.53, 0.68);
      float curtainA = curtain * squallWeight * ((uDark > 0.5) ? 0.24 : 0.24);
      rainBaseCol = (rainBaseCol * rainBaseA + curtainCol * curtainA) / max(0.001, rainBaseA + curtainA);
      rainBaseA += curtainA;
    }

    // Subtle glass condensation sheen along the outer-left edge of sidebar in heavy rain
    if (sideOnly > 0.01 && heavyT > 0.05) {
      float edgeWet = (1.0 - smoothstep(0.0, uSideWidth * 0.62, pos.x)) * sideOnly * heavyT;
      float wetTex = vnoise(vec2(pos.x * 0.035, pos.y * 0.018 - uTime * 0.22));
      float wetA = edgeWet * (0.04 + 0.06 * wetTex);
      vec3 wetCol = (uDark > 0.5) ? vec3(0.48, 0.66, 0.84) : vec3(0.76, 0.85, 0.92);
      rainBaseCol = (rainBaseCol * rainBaseA + wetCol * wetA) / max(0.001, rainBaseA + wetA);
      rainBaseA += wetA;
    }

    // Internal cloud lightning glow (localized soft bloom inside upper clouds, never blinding)
    if (uThunderFlash > 0.001) {
      vec2 lPos = vec2(pos.x - uGlobalSize.x * 0.34, pos.y - 12.0);
      float lGlow = exp(-dot(lPos / vec2(320.0, 96.0), lPos / vec2(320.0, 96.0)));
      vec3 lCol = (uDark > 0.5) ? vec3(0.84, 0.91, 1.00) : vec3(0.95, 0.97, 1.00);
      float lA = lGlow * uThunderFlash * ((uDark > 0.5) ? 0.34 : 0.24);
      rainBaseCol = (rainBaseCol * rainBaseA + lCol * lA) / max(0.001, rainBaseA + lA);
      rainBaseA += lA;
    }

    col += rainBaseCol * (rainBaseA * rainAmt);
    alpha += rainBaseA * rainAmt;
  }

  // =========================================================================
  // 4. SNOW & NIGHT & FOG CONTINUOUS SUPPORT
  // =========================================================================
  if (snowAmt > 0.005) {
    vec3 snowCol = (uDark > 0.5) ? vec3(0.22, 0.34, 0.50) : vec3(0.68, 0.80, 0.92);
    float frostRim = (1.0 - smoothstep(0.0, 8.0, pos.y)) * ((uDark > 0.5) ? 0.16 : 0.18);
    float sA = ((uDark > 0.5) ? 0.26 : 0.20) + frostRim;
    col += mix(snowCol, vec3(0.92, 0.96, 1.00), clamp(frostRim * 3.0, 0.0, 1.0)) * (sA * snowAmt);
    alpha += sA * snowAmt;
  }

  float nightAmt = (1.0 - dayAmt) * (1.0 - rainAmt * 0.65) * (1.0 - snowAmt * 0.55);
  if (nightAmt > 0.01) {
    vec3 nightCol = (uDark > 0.5) ? vec3(0.11, 0.19, 0.36) : vec3(0.32, 0.44, 0.64);
    float moonX = (uSideWidth > 100.0) ? uSideWidth * 0.72 : uGlobalSize.x * 0.24;
    vec2 dMoon = (pos - vec2(moonX, 34.0)) / vec2(150.0, 95.0);
    float moonGlow = exp(-dot(dMoon, dMoon) * 1.6) * (0.35 + 0.65 * uMoonIllum) * (1.0 - uCloudCover * 0.7);
    vec3 nCol = mix(nightCol, vec3(0.76, 0.87, 1.00), clamp(moonGlow * 0.75, 0.0, 1.0));
    float nA = (((uDark > 0.5) ? 0.26 : 0.17) + moonGlow * ((uDark > 0.5) ? 0.20 : 0.12)) * nightAmt;
    col += nCol * nA;
    alpha += nA;
  }

  float fogAmt = smoothstep(4200.0, 500.0, uVisibility) * (1.0 - rainAmt * 0.75);
  if (fogAmt > 0.01) {
    float fWave = fbm3(vec2((pos.x - uTime * (8.0 + uWindScreenX * 2.5)) * 0.005, pos.y * 0.012));
    vec3 fCol = (uDark > 0.5) ? vec3(0.38, 0.47, 0.56) : vec3(0.78, 0.84, 0.89);
    float fA = smoothstep(0.24, 0.80, fWave) * ((uDark > 0.5) ? 0.24 : 0.22) * fogAmt;
    col += fCol * fA;
    alpha += fA;
  }

  // Final premultiplied output modulated by spatial envelope and intensity/focus breathing
  float finalA = clamp(alpha * env * uIntensity, 0.0, 0.82);
  vec3 finalRgb = (alpha > 0.0001) ? clamp(col / alpha, 0.0, 1.0) : vec3(0.0);
  fragColor = vec4(finalRgb * finalA, finalA);
}
`

      // Pass 2: Instanced physical particles (raindrops, sunlit dust, snow, night stars)
      const LINCHUANG_PARTICLE_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec2 aPos;
layout(location = 2) in vec2 aDir;
layout(location = 3) in vec2 aSize;
layout(location = 4) in vec3 aMeta;

uniform vec2 uCanvasSize;
uniform float uDpr;

out vec2 vUv;
out vec2 vGlobalPos;
out vec3 vMeta;

void main() {
  vec2 cssCanvas = uCanvasSize / uDpr;
  float kind = aMeta.y;
  vec2 p;
  if (kind < 0.5) {
    // Oriented raindrop streak: aDir is unit fall vector, aSize.x = half-width, aSize.y = length
    vec2 fwd = aDir;
    vec2 right = vec2(-fwd.y, fwd.x);
    p = aPos + right * (aQuad.x * aSize.x) + fwd * ((aQuad.y - 0.5) * aSize.y);
  } else {
    // Circular soft particle (dust mote / snowflake / star)
    p = aPos + aQuad * aSize.x;
  }
  vec2 ndc = vec2((p.x / max(1.0, cssCanvas.x)) * 2.0 - 1.0, 1.0 - (p.y / max(1.0, cssCanvas.y)) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aQuad;
  vGlobalPos = p;
  vMeta = aMeta;
}
`

      const LINCHUANG_PARTICLE_FS = `#version 300 es
precision highp float;

in vec2 vUv;
in vec2 vGlobalPos;
in vec3 vMeta;

uniform vec2 uGlobalSize;
uniform float uDark;
uniform float uIsSide;
uniform float uTopHeight;
uniform float uSeamY;
uniform float uSideWidth;
uniform float uIntensity;
uniform vec3 uSunWarmColor;

out vec4 fragColor;

void main() {
  float alpha = vMeta.x;
  float kind = vMeta.y;
  float softness = vMeta.z;

  // Spatial seam-safe envelope for particles (particles flow down the full sidebar!)
  float mask = 1.0;
  if (uIsSide > 0.5) {
    float belowSeam = smoothstep(uSeamY - 2.0, uSeamY + 18.0, vGlobalPos.y);
    float rightFeather = 1.0 - smoothstep(max(0.0, uSideWidth - 11.0), max(1.0, uSideWidth), vGlobalPos.x);
    float botFeather = 1.0 - smoothstep(uGlobalSize.y * 0.78, uGlobalSize.y * 0.99, vGlobalPos.y);
    mask = mix(1.0, rightFeather, belowSeam) * botFeather;
  } else {
    float topBot = 1.0 - smoothstep(uTopHeight * 0.58, uTopHeight, vGlobalPos.y);
    mask = topBot;
  }
  if (mask < 0.01) discard;

  vec3 rgb = vec3(1.0);
  float shape = 0.0;

  if (kind < 0.5) {
    // Physical raindrop streak: Gaussian cross-section + tapered teardrop tail -> luminous refractive tip
    float along = clamp(vUv.y * 0.5 + 0.5, 0.0, 1.0); // 0 = top tail, 1 = leading bottom nose
    float widthTaper = mix(0.28, 1.0, pow(along, 0.65));
    float dCross = abs(vUv.x) / max(0.15, widthTaper);
    float core = exp(-dCross * dCross * mix(5.2, 2.1, softness));
    float tail = smoothstep(0.0, 0.52, along) * (1.0 - smoothstep(0.90, 1.0, along));
    shape = core * tail;
    if (shape < 0.015) discard;

    // Leading refractive highlight near the tip of the drop
    float tipGlint = smoothstep(0.62, 0.95, along) * exp(-dCross * dCross * 7.5);
    if (uDark > 0.5) {
      rgb = mix(vec3(0.64, 0.82, 0.96), vec3(0.95, 0.99, 1.00), tipGlint * 0.78);
    } else {
      rgb = mix(vec3(0.18, 0.34, 0.50), vec3(0.74, 0.86, 0.95), tipGlint * 0.42);
    }
  } else if (kind < 1.5) {
    // Sunlit dust mote / bokeh orb
    float r = length(vUv);
    if (r > 1.0) discard;
    shape = exp(-r * r * mix(3.6, 1.9, softness)) * (1.0 - smoothstep(0.75, 1.0, r));
    rgb = (uDark > 0.5)
      ? mix(uSunWarmColor, vec3(1.0, 0.97, 0.88), 0.58)
      : mix(uSunWarmColor, vec3(0.95, 0.66, 0.24), 0.48);
  } else if (kind < 2.5) {
    // Snowflake: cold powder = crisp glint; wet snow = soft round puff
    float r = length(vUv);
    if (r > 1.0) discard;
    shape = exp(-r * r * mix(4.6, 2.0, softness)) * (1.0 - smoothstep(0.72, 1.0, r));
    rgb = (uDark > 0.5) ? vec3(0.90, 0.95, 1.00) : vec3(0.42, 0.56, 0.70);
  } else {
    // Night star with delicate cross-diffraction
    float r = length(vUv);
    if (r > 1.0) discard;
    float core = exp(-r * r * 14.0);
    float crossD = (exp(-abs(vUv.x) * 14.0) * exp(-abs(vUv.y) * 3.4) + exp(-abs(vUv.y) * 14.0) * exp(-abs(vUv.x) * 3.4)) * 0.36;
    shape = clamp(core + crossD * softness, 0.0, 1.0) * (1.0 - smoothstep(0.8, 1.0, r));
    rgb = (uDark > 0.5) ? vec3(0.88, 0.93, 1.00) : vec3(0.46, 0.58, 0.76);
  }

  float a = clamp(alpha * shape * mask * uIntensity, 0.0, 0.92);
  fragColor = vec4(rgb * a, a);
}
`

      // Pass 3: Sidebar windowpane glass droplets & wind-sheared water streaks
      const LINCHUANG_DROP_VS = `#version 300 es
precision highp float;

layout(location = 0) in vec2 aQuad;
layout(location = 1) in vec2 aPos;
layout(location = 2) in vec3 aShape; // rx, ry, tiltRad
layout(location = 3) in vec3 aMeta;  // alpha, stretchFactor, thunderBoost

uniform vec2 uCanvasSize;
uniform float uDpr;

out vec2 vUv;
out vec2 vGlobalPos;
out vec3 vMeta;

void main() {
  vec2 cssCanvas = uCanvasSize / uDpr;
  float c = cos(aShape.z);
  float s = sin(aShape.z);
  vec2 local = vec2(aQuad.x * aShape.x, aQuad.y * aShape.y);
  vec2 rot = vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  vec2 p = aPos + rot;
  vec2 ndc = vec2((p.x / max(1.0, cssCanvas.x)) * 2.0 - 1.0, 1.0 - (p.y / max(1.0, cssCanvas.y)) * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  vUv = aQuad;
  vGlobalPos = p;
  vMeta = aMeta;
}
`

      const LINCHUANG_DROP_FS = `#version 300 es
precision highp float;

in vec2 vUv;
in vec2 vGlobalPos;
in vec3 vMeta;

uniform vec2 uGlobalSize;
uniform float uDark;
uniform float uSeamY;
uniform float uSideWidth;
uniform float uIntensity;

out vec4 fragColor;

void main() {
  float alpha = vMeta.x;
  float stretch = vMeta.y;
  float thunder = vMeta.z;

  // Slightly tapered teardrop profile (narrower at top, rounder at bottom)
  vec2 q = vUv;
  float taper = mix(0.76, 1.08, clamp(q.y * 0.5 + 0.5, 0.0, 1.0));
  vec2 dq = vec2(q.x / taper, q.y);
  float r = length(dq);
  if (r > 1.15) discard;

  float belowSeam = smoothstep(uSeamY - 2.0, uSeamY + 18.0, vGlobalPos.y);
  float rightFeather = 1.0 - smoothstep(max(0.0, uSideWidth - 11.0), max(1.0, uSideWidth), vGlobalPos.x);
  float botFeather = 1.0 - smoothstep(uGlobalSize.y * 0.80, uGlobalSize.y * 0.99, vGlobalPos.y);
  float mask = mix(1.0, rightFeather, belowSeam) * botFeather;
  if (mask < 0.01) discard;

  // 1. Translucent drop body
  float body = 1.0 - smoothstep(0.72, 0.98, r);
  // 2. Bottom caustic refraction crescent (skylight focused at lower rim of droplet)
  float caustic = smoothstep(0.10, 0.72, dq.y) * smoothstep(0.32, 0.86, r) * body;
  // 3. Faint refractive shadow lip just beneath the droplet (grounds it crisply on light mode)
  float shadowR = length(dq - vec2(0.0, 0.16));
  float rimShadow = (1.0 - smoothstep(0.76, 1.08, shadowR)) * (1.0 - body * 0.72) * smoothstep(-0.1, 0.65, dq.y);
  // 4. Pinpoint upper-left specular glint
  float spec = exp(-dot(dq - vec2(-0.26, -0.32), dq - vec2(-0.26, -0.32)) * mix(22.0, 10.0, stretch));

  vec3 bodyCol = (uDark > 0.5) ? vec3(0.46, 0.66, 0.86) : vec3(0.32, 0.49, 0.66);
  vec3 shadowCol = (uDark > 0.5) ? vec3(0.06, 0.12, 0.20) : vec3(0.16, 0.29, 0.44);
  vec3 causticCol = (uDark > 0.5) ? vec3(0.78, 0.90, 1.00) : vec3(0.94, 0.98, 1.00);
  vec3 specCol = vec3(1.0);

  float aBody = body * ((uDark > 0.5) ? 0.22 : 0.28);
  float aShadow = rimShadow * ((uDark > 0.5) ? 0.14 : 0.36);
  float aCaustic = caustic * ((uDark > 0.5) ? 0.36 : 0.38);
  float aSpec = spec * (((uDark > 0.5) ? 0.66 : 0.86) + thunder * 0.40);

  float aTotal = clamp((aBody + aShadow + aCaustic + aSpec) * alpha * mask * uIntensity, 0.0, 0.90);
  vec3 rgb = (bodyCol * aBody + shadowCol * aShadow + causticCol * aCaustic + specCol * aSpec)
    / max(0.001, aBody + aShadow + aCaustic + aSpec);
  fragColor = vec4(clamp(rgb, 0.0, 1.0) * aTotal, aTotal);
}
`

      function compileGlShader(gl, type, src) {
        const sh = gl.createShader(type)
        if (!sh) return null
        gl.shaderSource(sh, src)
        gl.compileShader(sh)
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          gl.deleteShader(sh)
          return null
        }
        return sh
      }

      function createGlProgram(gl, vsSrc, fsSrc) {
        const vs = compileGlShader(gl, gl.VERTEX_SHADER, vsSrc)
        const fs = compileGlShader(gl, gl.FRAGMENT_SHADER, fsSrc)
        if (!vs || !fs) {
          if (vs) gl.deleteShader(vs)
          if (fs) gl.deleteShader(fs)
          return null
        }
        const prog = gl.createProgram()
        gl.attachShader(prog, vs)
        gl.attachShader(prog, fs)
        gl.linkProgram(prog)
        gl.deleteShader(vs)
        gl.deleteShader(fs)
        if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
          gl.deleteProgram(prog)
          return null
        }
        return prog
      }

      function initLinchuangGlSurface(canvas) {
        if (!canvas) return null
        const gl = canvas.getContext('webgl2', {
          alpha: true,
          premultipliedAlpha: true,
          antialias: true,
          depth: false,
          stencil: false,
          powerPreference: 'low-power',
          preserveDrawingBuffer: false,
        })
        if (!gl) return null

        const bgProg = createGlProgram(gl, LINCHUANG_BG_VS, LINCHUANG_BG_FS)
        const ptProg = createGlProgram(gl, LINCHUANG_PARTICLE_VS, LINCHUANG_PARTICLE_FS)
        const dpProg = createGlProgram(gl, LINCHUANG_DROP_VS, LINCHUANG_DROP_FS)
        if (!bgProg || !ptProg || !dpProg) {
          if (bgProg) gl.deleteProgram(bgProg)
          if (ptProg) gl.deleteProgram(ptProg)
          if (dpProg) gl.deleteProgram(dpProg)
          return null
        }

        const quadVerts = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1])
        const quadBuf = gl.createBuffer()
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf)
        gl.bufferData(gl.ARRAY_BUFFER, quadVerts, gl.STATIC_DRAW)

        const bgVao = gl.createVertexArray()

        // Instanced particle VAO (stride 9 floats = 36 bytes)
        const ptVao = gl.createVertexArray()
        const ptBuf = gl.createBuffer()
        gl.bindVertexArray(ptVao)
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf)
        gl.enableVertexAttribArray(0)
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, ptBuf)
        gl.enableVertexAttribArray(1)
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 36, 0)
        gl.vertexAttribDivisor(1, 1)
        gl.enableVertexAttribArray(2)
        gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 8)
        gl.vertexAttribDivisor(2, 1)
        gl.enableVertexAttribArray(3)
        gl.vertexAttribPointer(3, 2, gl.FLOAT, false, 36, 16)
        gl.vertexAttribDivisor(3, 1)
        gl.enableVertexAttribArray(4)
        gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 36, 24)
        gl.vertexAttribDivisor(4, 1)

        // Instanced glass-droplet VAO (stride 8 floats = 32 bytes)
        const dpVao = gl.createVertexArray()
        const dpBuf = gl.createBuffer()
        gl.bindVertexArray(dpVao)
        gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf)
        gl.enableVertexAttribArray(0)
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
        gl.bindBuffer(gl.ARRAY_BUFFER, dpBuf)
        gl.enableVertexAttribArray(1)
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 32, 0)
        gl.vertexAttribDivisor(1, 1)
        gl.enableVertexAttribArray(2)
        gl.vertexAttribPointer(2, 3, gl.FLOAT, false, 32, 8)
        gl.vertexAttribDivisor(2, 1)
        gl.enableVertexAttribArray(3)
        gl.vertexAttribPointer(3, 3, gl.FLOAT, false, 32, 20)
        gl.vertexAttribDivisor(3, 1)
        gl.bindVertexArray(null)

        const uMap = (prog, names) => {
          const out = {}
          for (const n of names) out[n] = gl.getUniformLocation(prog, n)
          return out
        }

        const bgU = uMap(bgProg, [
          'uCanvasSize', 'uGlobalSize', 'uDpr', 'uTime', 'uDark', 'uIsSide',
          'uTopHeight', 'uSeamY', 'uSideWidth', 'uIntensity',
          'uRainRate', 'uSnowRate', 'uWindSpeed', 'uWindScreenX', 'uWindGust',
          'uCloudCover', 'uVisibility', 'uSunAlt', 'uSunRelX', 'uSunDirect',
          'uMoonIllum', 'uThunderFlash', 'uRainTilt',
        ])
        const ptU = uMap(ptProg, [
          'uCanvasSize', 'uGlobalSize', 'uDpr', 'uDark', 'uIsSide',
          'uTopHeight', 'uSeamY', 'uSideWidth', 'uIntensity', 'uSunWarmColor',
        ])
        const dpU = uMap(dpProg, [
          'uCanvasSize', 'uGlobalSize', 'uDpr', 'uDark', 'uSeamY', 'uSideWidth', 'uIntensity',
        ])

        return {
          gl,
          bgProg, ptProg, dpProg,
          bgVao, ptVao, dpVao,
          quadBuf, ptBuf, dpBuf,
          bgU, ptU, dpU,
          destroy() {
            try {
              gl.deleteVertexArray(bgVao)
              gl.deleteVertexArray(ptVao)
              gl.deleteVertexArray(dpVao)
              gl.deleteBuffer(quadBuf)
              gl.deleteBuffer(ptBuf)
              gl.deleteBuffer(dpBuf)
              gl.deleteProgram(bgProg)
              gl.deleteProgram(ptProg)
              gl.deleteProgram(dpProg)
            } catch { /* ignore */ }
          },
        }
      }

      function normalizeLinchuangTarget(rawAtmos, windowFacing) {
        const a = rawAtmos && typeof rawAtmos === 'object' ? rawAtmos : {}
        const facingDeg = LINCHUANG_FACING_DEG[windowFacing] ?? 180
        const windSpeed = Number.isFinite(Number(a.windSpeed)) ? Math.max(0, Number(a.windSpeed)) : 2.2
        const windGust = Number.isFinite(Number(a.windGust)) ? Math.max(windSpeed, Number(a.windGust)) : windSpeed * 1.38
        const windDir = Number.isFinite(Number(a.windDir)) ? Number(a.windDir) : 95
        const sunAlt = Number.isFinite(Number(a.sun?.altitude)) ? Number(a.sun.altitude) : 28
        const sunAz = Number.isFinite(Number(a.sun?.azimuth)) ? Number(a.sun.azimuth) : 135
        const moonIllum = Number.isFinite(Number(a.moon?.illumination)) ? Number(a.moon.illumination) : 0.45

        const deg = Math.PI / 180
        // Looking out facingDeg: East(90) is left of South(180), so wind FROM East blows left->right (+X)
        const windRelRad = (windDir - facingDeg) * deg
        const windScreenX = -Math.sin(windRelRad) * windSpeed
        const windOnshore = Math.cos(windRelRad)

        // Sun horizontal projection: morning East(-90 from South) -> sunRelX < 0 (upper-left)
        const sunRelRad = (sunAz - facingDeg) * deg
        const sunRelX = Math.sin(sunRelRad)
        const sunDirect = Math.cos(sunRelRad)

        return {
          rainRate: Number.isFinite(Number(a.rainRate)) ? Math.max(0, Number(a.rainRate)) : 0,
          snowRate: Number.isFinite(Number(a.snowRate)) ? Math.max(0, Number(a.snowRate)) : 0,
          windSpeed,
          windGust,
          windScreenX,
          windOnshore,
          cloudCover: Number.isFinite(Number(a.cloudCover)) ? Math.max(0, Math.min(1, Number(a.cloudCover) / 100)) : 0.25,
          visibility: Number.isFinite(Number(a.visibility)) ? Math.max(200, Number(a.visibility)) : 18000,
          temp: Number.isFinite(Number(a.temp)) ? Number(a.temp) : 18,
          sunAlt,
          sunRelX,
          sunDirect,
          moonIllum,
          thunder: Boolean(a.thunder),
        }
      }

      function LinchuangSkyCanvas({
        scene,
        atmos,
        heightPx,
        opacity,
        intensity = 'balanced',
        windowFacing = 'south',
        dark,
        reducedMotion,
        sidebarCanopy = true,
        isLabActive = false,
        onUnsupported,
      }) {
        const topWrapRef = useRef(null)
        const topCanvasRef = useRef(null)
        const sideWrapRef = useRef(null)
        const sideCanvasRef = useRef(null)
        const targetRef = useRef(normalizeLinchuangTarget(atmos, windowFacing))
        const livePropsRef = useRef({
          intensity: LINCHUANG_INTENSITY_SCALE[intensity] ?? 1.0,
          dark: Boolean(dark),
          isLabActive: Boolean(isLabActive),
        })

        // Keep refs hot without tearing down WebGL2 contexts when sliders or weather shift
        targetRef.current = normalizeLinchuangTarget(atmos, windowFacing)
        livePropsRef.current = {
          intensity: LINCHUANG_INTENSITY_SCALE[intensity] ?? 1.0,
          dark: Boolean(dark),
          isLabActive: Boolean(isLabActive),
        }

        const seamY = useMemo(() => {
          if (typeof document === 'undefined') return 36
          const raw = getComputedStyle(document.documentElement).getPropertyValue('--dsh-windows-titlebar-height')
          const parsed = parseFloat(raw)
          return Number.isFinite(parsed) && parsed > 0 ? parsed : 36
        }, [])

        useEffect(() => {
          const topCanvas = topCanvasRef.current
          const topWrap = topWrapRef.current
          if (!topCanvas || !topWrap) return

          const topSurf = initLinchuangGlSurface(topCanvas)
          if (!topSurf) {
            if (typeof onUnsupported === 'function') onUnsupported()
            return
          }
          const sideCanvas = sidebarCanopy ? sideCanvasRef.current : null
          const sideWrap = sidebarCanopy ? sideWrapRef.current : null
          const sideSurf = sideCanvas ? initLinchuangGlSurface(sideCanvas) : null

          const prefersReduced =
            Boolean(reducedMotion) ||
            (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches)

          let topWidth = 0
          let topHeight = heightPx
          let sideWidth = 0
          let sideBufW = 0
          let sideBufH = 0
          let dpr = 1
          let trackedFrame = null
          let trackedSidebar = null
          let resizeObs = null
          let mutObs = null

          // Continuous physics state (starts directly at initial target so first frame is accurate)
          const cur = { ...targetRef.current }
          let focusScale = 1.0
          let lastUserInputMs = -999999
          let nextThunderMs = performance.now() + 14000 + Math.random() * 14000
          let thunderStartMs = -999999

          const onUserActivity = (ev) => {
            const tag = ev?.target?.tagName
            if (tag === 'INPUT' && ev.target.type === 'range') return
            lastUserInputMs = performance.now()
          }
          document.addEventListener('keydown', onUserActivity, { passive: true })

          // Pre-allocated particle pools (zero per-frame GC churn)
          const MAX_RAIN = 340
          const MAX_DUST = 28
          const MAX_SNOW = 140
          const MAX_STARS = 44
          const MAX_DROPS = 46

          const rand = (lo, hi) => lo + Math.random() * (hi - lo)
          const smoothstep = (e0, e1, x) => {
            const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0 || 1)))
            return t * t * (3 - 2 * t)
          }

          // Sample raindrop diameter (mm) from Marshall-Palmer distribution Lambda = 4.1 * R^-0.21
          function sampleDropDiameter(rainRate) {
            const R = Math.max(0.15, rainRate)
            const lambda = 4.1 * Math.pow(R, -0.21)
            const u = Math.max(0.02, Math.random())
            return Math.max(0.35, Math.min(4.0, -Math.log(u) / lambda + 0.30))
          }

          // Atlas terminal velocity vt(D) = 9.65 - 10.3 * exp(-0.6 * D) (m/s)
          function atlasTerminalVelocity(diamMm) {
            return Math.max(1.7, 9.65 - 10.3 * Math.exp(-0.6 * diamMm))
          }

          const rainPool = Array.from({ length: MAX_RAIN }, (_, idx) => {
            const layer = idx < MAX_RAIN * 0.54 ? 0 : idx < MAX_RAIN * 0.91 ? 1 : 2
            const diam = sampleDropDiameter(Math.max(1, cur.rainRate))
            return {
              x: Math.random() * 1400,
              y: Math.random() * 820,
              layer,
              diam,
              vt: atlasTerminalVelocity(diam),
              seed: Math.random(),
              inSide: Math.random() < 0.42,
            }
          })

          const dustPool = Array.from({ length: MAX_DUST }, () => ({
            x: Math.random() * 1200,
            y: Math.random() * 680,
            r: rand(2.2, 5.4),
            phase: rand(0, Math.PI * 2),
            speed: rand(0.28, 0.72),
            drift: rand(5, 16),
            inSide: Math.random() < 0.62,
          }))

          const snowPool = Array.from({ length: MAX_SNOW }, (_, idx) => ({
            x: Math.random() * 1400,
            y: Math.random() * 820,
            layer: idx < MAX_SNOW * 0.5 ? 0 : idx < MAX_SNOW * 0.88 ? 1 : 2,
            seed: Math.random(),
            inSide: Math.random() < 0.45,
          }))

          const starPool = Array.from({ length: MAX_STARS }, () => ({
            x: Math.random() * 1400,
            y: Math.random() * 340,
            r: rand(1.4, 3.2),
            phase: rand(0, Math.PI * 2),
            speed: rand(0.4, 1.3),
            cross: Math.random() < 0.25 ? 1 : 0,
            inSide: Math.random() < 0.35,
          }))

          const dropPool = Array.from({ length: MAX_DROPS }, () => ({
            x: rand(6, 260),
            y: rand(28, 680),
            r: rand(1.4, 3.4),
            vx: 0,
            vy: 0,
            sliding: Math.random() < 0.26,
            slideTimer: rand(1.2, 7.5),
            alpha: rand(0.45, 0.95),
          }))

          const ptData = new Float32Array((MAX_RAIN + MAX_DUST + MAX_SNOW + MAX_STARS) * 9)
          const dpData = new Float32Array(MAX_DROPS * 8)

          function applyWingDomGeometry(nextW) {
            sideWidth = Math.max(0, Math.round(nextW))
            if (sideWrap) {
              sideWrap.style.width = `${sideWidth}px`
              sideWrap.style.display = sideWidth > 0 ? 'block' : 'none'
            }
            if (topWrap) {
              topWrap.style.clipPath = sideWidth > 0 ? `inset(0 0 0 ${sideWidth}px)` : ''
            }
          }

          function syncSideBacking(forceResize) {
            if (!sideCanvas || !sideSurf || !sidebarCanopy) return
            const winH = Math.max(240, window.innerHeight || 720)
            const neededW = Math.max(sideWidth, 340)
            if (!forceResize && sideBufW >= sideWidth && sideBufH === winH) return
            sideBufW = Math.max(sideBufW, neededW)
            sideBufH = winH
            sideCanvas.style.width = `${sideBufW}px`
            sideCanvas.style.height = `${sideBufH}px`
            sideCanvas.width = Math.round(sideBufW * dpr)
            sideCanvas.height = Math.round(sideBufH * dpr)
          }

          function refreshSidebarGeometry(redrawStatic) {
            if (!sidebarCanopy) {
              trackedFrame = null
              trackedSidebar = null
              applyWingDomGeometry(0)
              if (redrawStatic && prefersReduced) renderFrame(performance.now(), 0)
              return
            }
            const prevW = sideWidth
            const prevSidebar = trackedSidebar
            const probe = detectDockedSidebar(topWrap)
            trackedFrame = probe.frame
            trackedSidebar = probe.sidebarEl
            applyWingDomGeometry(probe.width)
            if (sideWidth > 0) syncSideBacking(sideWidth > sideBufW)
            if (trackedSidebar !== prevSidebar && resizeObs) {
              resizeObs.disconnect()
              if (trackedFrame) resizeObs.observe(trackedFrame)
              if (trackedSidebar) resizeObs.observe(trackedSidebar)
            }
            if (redrawStatic && prefersReduced && prevW !== sideWidth) {
              renderFrame(performance.now(), 0)
            }
          }

          function resize() {
            const rect = topCanvas.getBoundingClientRect()
            topWidth = Math.max(240, Math.round(rect.width || window.innerWidth))
            topHeight = heightPx
            dpr = Math.min(window.devicePixelRatio || 1, 2)
            topCanvas.width = Math.round(topWidth * dpr)
            topCanvas.height = Math.round(topHeight * dpr)
            refreshSidebarGeometry(false)
            if (sidebarCanopy) syncSideBacking(true)
            // Keep pools distributed cleanly inside current window bounds
            const winH = Math.max(topHeight + 120, sideBufH || window.innerHeight || 720)
            const sW = Math.max(240, sideWidth || 260)
            for (const p of rainPool) {
              p.x = p.inSide ? rand(-30, sW + 30) : rand(-40, topWidth + 40)
              p.y = p.inSide ? rand(-20, winH) : rand(-20, topHeight + 18)
            }
            for (const d of dropPool) {
              d.x = rand(8, Math.max(40, sW - 14))
              d.y = rand(seamY + 4, winH * 0.86)
            }
          }

          function stepPhysics(nowMs, dtSec) {
            const tgt = targetRef.current
            const lp = livePropsRef.current
            // Smooth 8s weather cross-fade in live mode, snappy 0.22s in Weather Lab
            const smoothRate = lp.isLabActive ? Math.min(1, dtSec * 6.5) : Math.min(1, dtSec * 0.35)
            const lerp = (a, b, k) => a + (b - a) * k
            cur.rainRate = lerp(cur.rainRate, tgt.rainRate, smoothRate)
            cur.snowRate = lerp(cur.snowRate, tgt.snowRate, smoothRate)
            cur.windSpeed = lerp(cur.windSpeed, tgt.windSpeed, smoothRate)
            cur.windGust = lerp(cur.windGust, tgt.windGust, smoothRate)
            cur.windScreenX = lerp(cur.windScreenX, tgt.windScreenX, smoothRate)
            cur.windOnshore = lerp(cur.windOnshore, tgt.windOnshore, smoothRate)
            cur.cloudCover = lerp(cur.cloudCover, tgt.cloudCover, smoothRate)
            cur.visibility = lerp(cur.visibility, tgt.visibility, smoothRate)
            cur.temp = lerp(cur.temp, tgt.temp, smoothRate)
            cur.sunAlt = lerp(cur.sunAlt, tgt.sunAlt, smoothRate)
            cur.sunRelX = lerp(cur.sunRelX, tgt.sunRelX, smoothRate)
            cur.sunDirect = lerp(cur.sunDirect, tgt.sunDirect, smoothRate)
            cur.moonIllum = lerp(cur.moonIllum, tgt.moonIllum, smoothRate)
            cur.thunder = tgt.thunder

            // Living focus-breathing: dim smoothly to 0.62 during active typing, return after 8s calm
            const isTypingActive = !lp.isLabActive && (nowMs - lastUserInputMs < 8000)
            const targetFocus = isTypingActive ? 0.62 : 1.0
            const focusRate = isTypingActive ? Math.min(1, dtSec / 1.5) : Math.min(1, dtSec / 4.0)
            focusScale = lerp(focusScale, targetFocus, focusRate)

            // Thunderstorm localized double-pulse (<= 120ms, >= 20s spacing)
            let thunderFlash = 0
            if (cur.thunder && cur.rainRate > 2) {
              if (nowMs >= nextThunderMs) {
                thunderStartMs = nowMs
                nextThunderMs = nowMs + 22000 + Math.random() * 18000
              }
              const age = nowMs - thunderStartMs
              if (age >= 0 && age < 260) {
                const p1 = Math.exp(-Math.pow((age - 38) / 26, 2))
                const p2 = 0.62 * Math.exp(-Math.pow((age - 150) / 36, 2))
                thunderFlash = Math.min(1, p1 + p2)
              }
            }

            const tSec = nowMs * 0.001
            const motionScale = isTypingActive ? 0.78 : 1.0
            const simDt = Math.min(0.05, dtSec) * motionScale
            const winH = Math.max(topHeight + 120, sideBufH || window.innerHeight || 720)
            const sW = Math.max(56, sideWidth || 260)

            // Effective turbulent cross-wind even when wind blows nearly head-on
            const headOnEddy = Math.abs(cur.windScreenX) < cur.windSpeed * 0.18
              ? Math.sin(tSec * 0.42) * cur.windSpeed * 0.24
              : 0
            const baseWindX = cur.windScreenX + headOnEddy
            const gustRatio = Math.max(0.15, (cur.windGust - cur.windSpeed) / Math.max(1.5, cur.windSpeed))
            const rainAmt = smoothstep(0.0, 0.5, cur.rainRate)
            const snowAmt = smoothstep(0.0, 0.18, cur.snowRate)
            const dayAmt = smoothstep(-6, 11, cur.sunAlt)
            const sunVis = dayAmt * Math.max(0, 1 - cur.cloudCover * 0.80) * (1 - Math.max(rainAmt, snowAmt) * 0.92)
            const nightAmt = (1 - dayAmt) * (1 - Math.max(rainAmt, snowAmt) * 0.7) * (1 - cur.cloudCover * 0.65)

            // Mean rain tilt for shader sweeping curtains
            const meanVt = atlasTerminalVelocity(Math.min(3.0, 0.85 + Math.pow(Math.max(0.1, cur.rainRate), 0.22) * 0.65))
            const rainTilt = Math.max(-0.98, Math.min(0.98, Math.atan2(baseWindX * 0.85, meanVt)))

            // Pack instanced particles into shared Float32Array
            let ptCount = 0
            const pushPt = (x, y, dx, dy, sx, sy, alpha, kind, soft) => {
              const o = ptCount * 9
              if (o + 9 > ptData.length) return
              ptData[o] = x
              ptData[o + 1] = y
              ptData[o + 2] = dx
              ptData[o + 3] = dy
              ptData[o + 4] = sx
              ptData[o + 5] = sy
              ptData[o + 6] = alpha
              ptData[o + 7] = kind
              ptData[o + 8] = soft
              ptCount++
            }

            // 1) Physical Raindrops (Marshall-Palmer diameter + Atlas vt + gust + gentle breeze sway)
            if (rainAmt > 0.01) {
              const rNorm = smoothstep(0.1, 28, cur.rainRate)
              const activeRain = Math.round(92 + rNorm * (MAX_RAIN - 92))
              const breezeWeight = smoothstep(5.2, 0.6, cur.windSpeed)
              const darkBoost = lp.dark ? 1.06 : 1.38

              for (let i = 0; i < activeRain; i++) {
                const p = rainPool[i]
                if (!sidebarCanopy && p.inSide) continue
                const depthScale = p.layer === 0 ? 0.52 : p.layer === 1 ? 1.0 : 1.72
                const gustWave = 1 + gustRatio * (0.55 * Math.sin(tSec * 0.72 + p.x * 0.0042) + 0.45 * Math.sin(tSec * 1.48 - p.x * 0.0068))
                const localWindX = baseWindX * gustWave

                // True physical tilt angle: lighter drops tilt more than heavy drops
                const rawTheta = Math.atan2(localWindX * 0.92, p.vt)
                const theta = Math.max(-1.05, Math.min(1.05, rawTheta))
                const vy = p.vt * (62 + rNorm * 34) * depthScale
                // Low-wind gentle sway ("微微飘动") for fine/mid droplets
                const sway = breezeWeight * (22 + 28 * Math.max(0, 1 - p.diam / 2.6))
                  * Math.sin(tSec * (1.15 + p.seed * 1.35) + p.seed * 6.283 + p.y * 0.011)
                const vx = vy * Math.tan(theta) + sway

                if (simDt > 0) {
                  p.x += vx * simDt
                  p.y += vy * simDt
                  const maxY = p.inSide ? winH + 26 : topHeight + 28
                  const minX = p.inSide ? -50 : -70
                  const maxX = p.inSide ? sW + 50 : topWidth + 70
                  if (p.y > maxY || p.x < minX || p.x > maxX) {
                    p.diam = sampleDropDiameter(cur.rainRate)
                    p.vt = atlasTerminalVelocity(p.diam)
                    if (p.y > maxY) {
                      p.y = rand(-32, -4)
                      const windLead = Math.max(-120, Math.min(120, -vx * 0.25))
                      p.x = p.inSide ? rand(-24 + windLead * 0.4, sW + 24 + windLead * 0.4) : rand(-30 + windLead, topWidth + 30 + windLead)
                    } else if (p.x < minX) {
                      p.x = maxX - 4
                      p.y = rand(0, maxY * 0.85)
                    } else {
                      p.x = minX + 4
                      p.y = rand(0, maxY * 0.85)
                    }
                  }
                }

                const speedMag = Math.hypot(vx, vy) || 1
                const dx = vx / speedMag
                const dy = vy / speedMag
                const halfW = (p.layer === 0 ? 0.55 : p.layer === 1 ? 0.82 : 2.15) * (0.72 + Math.min(1.1, p.diam * 0.36))
                const streakLen = Math.min(p.layer === 2 ? 46 : 36, Math.max(7, (p.vt * 2.4 + speedMag * 0.024) * depthScale))
                const baseA = p.layer === 0 ? 0.22 : p.layer === 1 ? 0.44 : 0.24
                const soft = p.layer === 0 ? 0.35 : p.layer === 1 ? 0.12 : 0.88
                pushPt(p.x, p.y, dx, dy, halfW, streakLen, baseA * rainAmt * darkBoost, 0.0, soft)
              }
            }

            // 2) Sunlit Dust Motes (Clear Day)
            if (sunVis > 0.08) {
              const activeDust = Math.round(14 + sunVis * (MAX_DUST - 14))
              for (let i = 0; i < activeDust; i++) {
                const d = dustPool[i]
                if (!sidebarCanopy && d.inSide) continue
                if (simDt > 0) {
                  d.phase += d.speed * simDt
                  d.x += (Math.sin(d.phase) * d.drift + baseWindX * 2.2) * simDt
                  d.y += (-4.5 + Math.cos(d.phase * 0.7) * 5.0) * simDt
                  const maxX = d.inSide ? sW : topWidth
                  const maxY = d.inSide ? winH * 0.76 : topHeight
                  if (d.y < -8) d.y = maxY + 6
                  if (d.y > maxY + 8) d.y = -6
                  if (d.x < -8) d.x = maxX + 6
                  if (d.x > maxX + 8) d.x = -6
                }
                const pulse = 0.45 + 0.55 * Math.sin(tSec * (0.9 + d.speed) + d.phase)
                const dustA = (lp.dark ? 0.48 : 0.46) * pulse * sunVis
                pushPt(d.x, d.y, 1, 0, d.r, d.r, dustA, 1.0, 0.65)
              }
            }

            // 3) Temperature-driven Snowflakes (wet clumps near 0C vs fine powder below -8C)
            if (snowAmt > 0.01) {
              const wetT = smoothstep(-9, 1, cur.temp)
              const activeSnow = Math.round(44 + smoothstep(0.1, 3.0, cur.snowRate) * (MAX_SNOW - 44))
              for (let i = 0; i < activeSnow; i++) {
                const p = snowPool[i]
                if (!sidebarCanopy && p.inSide) continue
                const depthScale = p.layer === 0 ? 0.55 : p.layer === 1 ? 1.0 : 1.55
                const vy = (24 + wetT * 26) * depthScale
                const turb = (1 - wetT * 0.5) * 28 * Math.sin(tSec * (1.2 + p.seed) + p.y * 0.018 + p.seed * 6.28)
                const vx = baseWindX * 14 * depthScale + turb
                if (simDt > 0) {
                  p.x += vx * simDt
                  p.y += vy * simDt
                  const maxY = p.inSide ? winH + 14 : topHeight + 14
                  const maxX = p.inSide ? sW + 24 : topWidth + 24
                  if (p.y > maxY) { p.y = -10; p.x = rand(-20, maxX) }
                  if (p.x < -24) p.x = maxX
                  if (p.x > maxX) p.x = -24
                }
                const rad = (p.layer === 0 ? 1.4 : p.layer === 1 ? 2.4 : 4.2) * (0.72 + wetT * 0.58)
                pushPt(p.x, p.y, 1, 0, rad, rad, (p.layer === 2 ? 0.34 : 0.52) * snowAmt, 2.0, 0.35 + wetT * 0.5)
              }
            }

            // 4) Clear Night Stars
            if (nightAmt > 0.08) {
              for (let i = 0; i < MAX_STARS; i++) {
                const s = starPool[i]
                if (!sidebarCanopy && s.inSide) continue
                const tw = 0.45 + 0.55 * Math.sin(tSec * s.speed + s.phase)
                const sx = s.inSide ? (s.x % Math.max(48, sW - 8)) : (s.x % Math.max(240, topWidth))
                const sy = s.inSide ? (s.y % Math.max(120, winH * 0.52)) : (s.y % Math.max(32, topHeight * 0.78))
                pushPt(sx, sy, 1, 0, s.r, s.r, (lp.dark ? 0.62 : 0.40) * tw * nightAmt, 3.0, s.cross)
              }
            }

            // 5) Sidebar Windowpane Glass Droplets & Wind-Sheared Streaks
            let dpCount = 0
            if (rainAmt > 0.04 && sideWidth > 36 && sideSurf) {
              const heavyT = smoothstep(1.2, 20, cur.rainRate)
              const windT = smoothstep(3.0, 14.0, cur.windSpeed)
              const stretch = Math.min(1, heavyT * 0.55 + windT * 0.65)
              const activeDrops = Math.round(14 + Math.max(heavyT, windT * 0.5) * (MAX_DROPS - 14))
              const glassTilt = Math.max(-0.85, Math.min(0.85, rainTilt * (0.45 + 0.55 * windT)))

              for (let i = 0; i < activeDrops; i++) {
                const d = dropPool[i]
                if (simDt > 0) {
                  d.slideTimer -= simDt
                  if (d.slideTimer <= 0) {
                    d.sliding = !d.sliding || (heavyT > 0.45 && Math.random() < 0.78)
                    d.slideTimer = d.sliding ? rand(1.4, 4.2) : rand(1.8, 6.5) * (1.2 - heavyT * 0.6)
                  }
                  if (d.sliding) {
                    const grav = (18 + d.r * 11 + heavyT * 46)
                    const windPush = baseWindX * (2.6 + windT * 5.2)
                    d.vx = windPush
                    d.vy = grav
                    d.x += d.vx * simDt
                    d.y += d.vy * simDt
                  } else {
                    // Slight vibration on glass in strong wind
                    d.x += baseWindX * 0.35 * simDt
                  }
                  if (d.y > winH * 0.88 || d.x < -8 || d.x > sideWidth + 8) {
                    d.x = rand(6, Math.max(20, sideWidth - 10))
                    d.y = rand(seamY + 2, winH * 0.48)
                    d.r = rand(1.4, 3.3 + heavyT * 0.9)
                    d.sliding = heavyT > 0.45 ? Math.random() < 0.65 : Math.random() < 0.25
                  }
                }
                const rx = d.r * (1.0 - stretch * 0.22)
                const ry = d.r * (1.22 + (d.sliding ? (0.45 + stretch * 2.8) : stretch * 0.85))
                // Negative sign aligns Y-down CSS rotation with the wind-blown rain vector
                const tilt = -(d.sliding ? glassTilt : glassTilt * 0.35)
                const o = dpCount * 8
                dpData[o] = d.x
                dpData[o + 1] = d.y
                dpData[o + 2] = rx
                dpData[o + 3] = ry
                dpData[o + 4] = tilt
                dpData[o + 5] = d.alpha * rainAmt
                dpData[o + 6] = stretch
                dpData[o + 7] = thunderFlash
                dpCount++
              }
            }

            // Compute current sun warm color for dust motes
            const goldenT = 1.0 - smoothstep(3, 22, cur.sunAlt)
            const noonT = smoothstep(32, 58, cur.sunAlt)
            const sunWarm = [
              1.0,
              0.83 + noonT * 0.07 - goldenT * 0.17,
              0.50 + noonT * 0.20 - goldenT * 0.20,
            ]

            return { ptCount, dpCount, thunderFlash, rainTilt, baseWindX, sunWarm, isTypingActive }
          }

          function drawSurface(surf, canvas, isSide, nowMs, frame) {
            if (!surf || !canvas || canvas.width < 2 || canvas.height < 2) return
            const { gl, bgProg, ptProg, dpProg, bgVao, ptVao, dpVao, ptBuf, dpBuf, bgU, ptU, dpU } = surf
            const lp = livePropsRef.current
            const winH = Math.max(topHeight + 120, sideBufH || window.innerHeight || 720)
            const effectiveIntensity = lp.intensity * focusScale

            gl.viewport(0, 0, canvas.width, canvas.height)
            gl.clearColor(0, 0, 0, 0)
            gl.clear(gl.COLOR_BUFFER_BIT)
            gl.enable(gl.BLEND)
            gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA)

            // Pass 1: Atmospheric optical background + komorebi + sweeping rain curtains
            gl.useProgram(bgProg)
            gl.bindVertexArray(bgVao)
            gl.uniform2f(bgU.uCanvasSize, canvas.width, canvas.height)
            gl.uniform2f(bgU.uGlobalSize, topWidth, winH)
            gl.uniform1f(bgU.uDpr, dpr)
            gl.uniform1f(bgU.uTime, nowMs * 0.001)
            gl.uniform1f(bgU.uDark, lp.dark ? 1.0 : 0.0)
            gl.uniform1f(bgU.uIsSide, isSide ? 1.0 : 0.0)
            gl.uniform1f(bgU.uTopHeight, topHeight)
            gl.uniform1f(bgU.uSeamY, seamY)
            gl.uniform1f(bgU.uSideWidth, sideWidth)
            gl.uniform1f(bgU.uIntensity, effectiveIntensity)
            gl.uniform1f(bgU.uRainRate, cur.rainRate)
            gl.uniform1f(bgU.uSnowRate, cur.snowRate)
            gl.uniform1f(bgU.uWindSpeed, cur.windSpeed)
            gl.uniform1f(bgU.uWindScreenX, frame.baseWindX)
            gl.uniform1f(bgU.uWindGust, cur.windGust)
            gl.uniform1f(bgU.uCloudCover, cur.cloudCover)
            gl.uniform1f(bgU.uVisibility, cur.visibility)
            gl.uniform1f(bgU.uSunAlt, cur.sunAlt)
            gl.uniform1f(bgU.uSunRelX, cur.sunRelX)
            gl.uniform1f(bgU.uSunDirect, cur.sunDirect)
            gl.uniform1f(bgU.uMoonIllum, cur.moonIllum)
            gl.uniform1f(bgU.uThunderFlash, frame.thunderFlash)
            gl.uniform1f(bgU.uRainTilt, frame.rainTilt)
            gl.drawArrays(gl.TRIANGLES, 0, 3)

            // Pass 2: Instanced particles (skipped in reduced-motion static mode)
            if (!prefersReduced && frame.ptCount > 0) {
              gl.useProgram(ptProg)
              gl.bindVertexArray(ptVao)
              gl.bindBuffer(gl.ARRAY_BUFFER, ptBuf)
              gl.bufferData(gl.ARRAY_BUFFER, ptData.subarray(0, frame.ptCount * 9), gl.DYNAMIC_DRAW)
              gl.uniform2f(ptU.uCanvasSize, canvas.width, canvas.height)
              gl.uniform2f(ptU.uGlobalSize, topWidth, winH)
              gl.uniform1f(ptU.uDpr, dpr)
              gl.uniform1f(ptU.uDark, lp.dark ? 1.0 : 0.0)
              gl.uniform1f(ptU.uIsSide, isSide ? 1.0 : 0.0)
              gl.uniform1f(ptU.uTopHeight, topHeight)
              gl.uniform1f(ptU.uSeamY, seamY)
              gl.uniform1f(ptU.uSideWidth, sideWidth)
              gl.uniform1f(ptU.uIntensity, effectiveIntensity)
              gl.uniform3f(ptU.uSunWarmColor, frame.sunWarm[0], frame.sunWarm[1], frame.sunWarm[2])
              gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.ptCount)
            }

            // Pass 3: Sidebar windowpane droplets & wind-sheared streaks
            if (isSide && frame.dpCount > 0) {
              gl.useProgram(dpProg)
              gl.bindVertexArray(dpVao)
              gl.bindBuffer(gl.ARRAY_BUFFER, dpBuf)
              gl.bufferData(gl.ARRAY_BUFFER, dpData.subarray(0, frame.dpCount * 8), gl.DYNAMIC_DRAW)
              gl.uniform2f(dpU.uCanvasSize, canvas.width, canvas.height)
              gl.uniform2f(dpU.uGlobalSize, topWidth, winH)
              gl.uniform1f(dpU.uDpr, dpr)
              gl.uniform1f(dpU.uDark, lp.dark ? 1.0 : 0.0)
              gl.uniform1f(dpU.uSeamY, seamY)
              gl.uniform1f(dpU.uSideWidth, sideWidth)
              gl.uniform1f(dpU.uIntensity, effectiveIntensity)
              gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, frame.dpCount)
            }
          }

          function renderFrame(nowMs, dtSec) {
            if (sidebarCanopy && trackedFrame && trackedSidebar) {
              if (trackedFrame.hasAttribute('data-animating') || trackedFrame.hasAttribute('data-dragging')) {
                const probe = detectDockedSidebar(topWrap)
                if (probe.width !== sideWidth) {
                  applyWingDomGeometry(probe.width)
                  if (sideWidth > sideBufW) syncSideBacking(true)
                }
              }
            }
            const frame = stepPhysics(nowMs, dtSec)
            drawSurface(topSurf, topCanvas, false, nowMs, frame)
            if (sidebarCanopy && sideSurf && sideWidth > 0) {
              drawSurface(sideSurf, sideCanvas, true, nowMs, frame)
            }
            return frame
          }

          resize()

          if (sidebarCanopy && typeof ResizeObserver !== 'undefined') {
            resizeObs = new ResizeObserver(() => refreshSidebarGeometry(true))
            if (trackedFrame) resizeObs.observe(trackedFrame)
            if (trackedSidebar) resizeObs.observe(trackedSidebar)
          }
          if (sidebarCanopy && typeof MutationObserver !== 'undefined') {
            const obsTarget = trackedFrame || document.body
            if (obsTarget) {
              mutObs = new MutationObserver(() => refreshSidebarGeometry(true))
              mutObs.observe(obsTarget, {
                attributes: true,
                attributeFilter: ['data-sidebar-collapsed', 'data-sidebar-drawer', 'data-rightbar-fullscreen', 'data-animating', 'data-dragging'],
                childList: true,
              })
            }
          }

          let lateCheckTimer = null
          if (sidebarCanopy && sideWidth === 0) {
            lateCheckTimer = setTimeout(() => refreshSidebarGeometry(true), 140)
          }

          let rafId = null
          let lastMs = performance.now()
          if (prefersReduced) {
            renderFrame(lastMs, 0)
          } else {
            const loop = (now) => {
              if (!document.hidden) {
                const dtMs = now - lastMs
                const isCalmFocus = !livePropsRef.current.isLabActive && (now - lastUserInputMs < 8000)
                // Throttle gracefully to ~30fps while user is actively typing
                if (!isCalmFocus || dtMs >= 32) {
                  const dtSec = Math.min(0.05, Math.max(0.001, dtMs * 0.001))
                  lastMs = now
                  renderFrame(now, dtSec)
                }
              } else {
                lastMs = now
              }
              rafId = requestAnimationFrame(loop)
            }
            rafId = requestAnimationFrame(loop)
          }

          const onResize = () => {
            resize()
            if (prefersReduced) renderFrame(performance.now(), 0)
          }
          window.addEventListener('resize', onResize)

          return () => {
            if (lateCheckTimer !== null) clearTimeout(lateCheckTimer)
            if (rafId !== null) cancelAnimationFrame(rafId)
            if (resizeObs) resizeObs.disconnect()
            if (mutObs) mutObs.disconnect()
            window.removeEventListener('resize', onResize)
            document.removeEventListener('keydown', onUserActivity)
            topSurf.destroy()
            if (sideSurf) sideSurf.destroy()
          }
        }, [heightPx, reducedMotion, sidebarCanopy, seamY, onUnsupported])

        return h(React.Fragment, null,
          h('div', {
            ref: topWrapRef,
            className: 'dsh-sw-canopy',
            style: { height: `${heightPx}px`, opacity, '--dsh-sw-seam-y': `${seamY}px` },
            'aria-hidden': true,
          }, h('canvas', { ref: topCanvasRef })),
          sidebarCanopy
            ? h('div', {
              ref: sideWrapRef,
              className: 'dsh-sw-canopy-side',
              style: { opacity, display: 'none', '--dsh-sw-seam-y': `${seamY}px` },
              'aria-hidden': true,
            }, h('canvas', { ref: sideCanvasRef }))
            : null,
        )
      }

      function CanopyRenderer(props) {
        const [glFallback, setGlFallback] = useState(false)
        const handleUnsupported = useCallback(() => setGlFallback(true), [])
        const useLinchuang = props.theme === 'linchuang' && !glFallback && (props.isLabActive || props.scene?.kind !== 'solar-term')
        if (useLinchuang) {
          return h(LinchuangSkyCanvas, {
            scene: props.scene,
            atmos: props.atmos,
            heightPx: props.heightPx,
            opacity: props.opacity,
            intensity: props.intensity,
            windowFacing: props.windowFacing,
            dark: props.dark,
            reducedMotion: props.reducedMotion,
            sidebarCanopy: props.sidebarCanopy,
            isLabActive: props.isLabActive,
            onUnsupported: handleUnsupported,
          })
        }
        return h(SkyCanvas, {
          scene: props.scene,
          heightPx: props.heightPx,
          opacity: props.opacity,
          dark: props.dark,
          reducedMotion: props.reducedMotion,
          sidebarCanopy: props.sidebarCanopy,
        })
      }

      // -----------------------------------------------------------------------
      // Category Helpers + Shared Tag-Style Monthly Calendar with Hover Preview
      // -----------------------------------------------------------------------
      const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六']
      const DEFAULT_TAG_PALETTE = [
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

      const DEFAULT_CATEGORIES = [
        { id: 'work', label: '工作', color: '#426b91', darkColor: '#7eb2e0' },
        { id: 'life', label: '生活', color: '#457a5e', darkColor: '#79ba97' },
        { id: 'finance', label: '财务', color: '#b56e28', darkColor: '#e3a25b' },
        { id: 'health', label: '健康', color: '#b35454', darkColor: '#e08484' },
        { id: 'study', label: '学习', color: '#6b60a6', darkColor: '#a399de' },
        { id: 'anniversary', label: '纪念', color: '#9c5480', darkColor: '#d18ab4' },
        { id: 'read_later', label: '稍后看', color: '#2e7d8a', darkColor: '#6ec4d2' },
        { id: 'other', label: '其他', color: '#6c727a', darkColor: '#9ca3af' },
      ]

      function pickNextColorClient(categories, palette) {
        const swatches = Array.isArray(palette) && palette.length > 0 ? palette : DEFAULT_TAG_PALETTE
        const used = new Set((Array.isArray(categories) ? categories : []).map(c => String(c?.color || '').toLowerCase()))
        for (const sw of swatches) {
          if (sw.id === 'grey') continue
          if (!used.has(sw.color.toLowerCase())) return sw
        }
        const nonGrey = swatches.filter(s => s.id !== 'grey')
        return nonGrey[(Array.isArray(categories) ? categories.length : 0) % nonGrey.length] || swatches[0]
      }

      function catColorFor(item, dark, categories) {
        if (!item) return dark ? '#9ca3af' : '#6c727a'
        if (dark && item.categoryDarkColor) return item.categoryDarkColor
        if (!dark && item.categoryColor) return item.categoryColor
        const list = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_CATEGORIES
        const found = list.find(c => c.id === item.category) || list[list.length - 1]
        return dark ? found.darkColor : found.color
      }

      function CategoryPill({ item, dark }) {
        const color = catColorFor(item, dark)
        const label = item?.categoryLabel || '其他'
        return h('span', {
          className: 'dsh-sw-cat-pill',
          style: { '--cat-color': color },
        }, label)
      }

      function TagManagerPopover({
        categories,
        allItems = [],
        palette,
        activeCategory = '',
        year,
        month,
        dark = false,
        onClearActiveIfDeleted,
        onNotice,
        onClose,
      }) {
        const list = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_CATEGORIES
        const swatches = Array.isArray(palette) && palette.length > 0 ? palette : DEFAULT_TAG_PALETTE
        const [newLabel, setNewLabel] = useState('')
        const [newColor, setNewColor] = useState(() => pickNextColorClient(list, swatches).color)
        const [editingId, setEditingId] = useState('')
        const [editingDraft, setEditingDraft] = useState('')
        const [recolorId, setRecolorId] = useState('')
        const [armedDelId, setArmedDelId] = useState('')
        const [resetArmed, setResetArmed] = useState(false)
        const [busy, setBusy] = useState(false)
        const [err, setErr] = useState('')
        const armTimerRef = useRef(null)
        const resetTimerRef = useRef(null)

        useEffect(() => () => {
          if (armTimerRef.current) clearTimeout(armTimerRef.current)
          if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
        }, [])

        const counts = useMemo(() => {
          const map = {}
          if (Array.isArray(allItems)) {
            for (const item of allItems) {
              if (item && item.category) map[item.category] = (map[item.category] || 0) + 1
            }
          }
          return map
        }, [allItems])

        const handleAdd = async (e) => {
          e.preventDefault()
          const label = newLabel.trim()
          if (!label || busy) return
          setErr('')
          setBusy(true)
          try {
            const picked = swatches.find(s => s.color.toLowerCase() === newColor.toLowerCase())
            const res = await mutateCategoryApi({
              action: 'add',
              label,
              color: picked?.color || newColor,
              darkColor: picked?.darkColor,
              year,
              month,
            })
            setNewLabel('')
            const nextCats = res?.categories || list
            setNewColor(pickNextColorClient(nextCats, swatches).color)
            if (onNotice && res?.summary) onNotice(res.summary)
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex))
          } finally {
            setBusy(false)
          }
        }

        const commitRename = async (cat) => {
          const next = editingDraft.trim()
          setEditingId('')
          if (!next || next === cat.label) return
          setErr('')
          setBusy(true)
          try {
            const res = await mutateCategoryApi({
              action: 'update',
              id: cat.id,
              label: next,
              year,
              month,
            })
            if (onNotice && res?.summary) onNotice(res.summary)
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex))
          } finally {
            setBusy(false)
          }
        }

        const commitRecolor = async (cat, sw) => {
          setRecolorId('')
          if (cat.color?.toLowerCase() === sw.color.toLowerCase()) return
          setErr('')
          setBusy(true)
          try {
            await mutateCategoryApi({
              action: 'update',
              id: cat.id,
              color: sw.color,
              darkColor: sw.darkColor,
              year,
              month,
            })
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex))
          } finally {
            setBusy(false)
          }
        }

        const handleDelete = async (cat) => {
          if (cat.id === 'other' || busy) return
          if (armedDelId !== cat.id) {
            setArmedDelId(cat.id)
            if (armTimerRef.current) clearTimeout(armTimerRef.current)
            armTimerRef.current = setTimeout(() => setArmedDelId(''), 3200)
            return
          }
          if (armTimerRef.current) clearTimeout(armTimerRef.current)
          setArmedDelId('')
          setErr('')
          setBusy(true)
          try {
            const res = await mutateCategoryApi({ action: 'delete', id: cat.id, year, month })
            if (activeCategory === cat.id && onClearActiveIfDeleted) onClearActiveIfDeleted()
            if (onNotice && res?.summary) onNotice(res.summary)
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex))
          } finally {
            setBusy(false)
          }
        }

        const handleReset = async () => {
          if (busy) return
          if (!resetArmed) {
            setResetArmed(true)
            if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
            resetTimerRef.current = setTimeout(() => setResetArmed(false), 3200)
            return
          }
          if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
          setResetArmed(false)
          setErr('')
          setBusy(true)
          try {
            const res = await mutateCategoryApi({ action: 'reset', year, month })
            const nextCats = res?.categories || DEFAULT_CATEGORIES
            if (activeCategory && !nextCats.some(c => c.id === activeCategory) && onClearActiveIfDeleted) {
              onClearActiveIfDeleted()
            }
            setNewColor(pickNextColorClient(nextCats, swatches).color)
            if (onNotice && res?.summary) onNotice(res.summary)
          } catch (ex) {
            setErr(ex instanceof Error ? ex.message : String(ex))
          } finally {
            setBusy(false)
          }
        }

        return h('div', {
          className: 'dsh-sw-tag-mgr',
          role: 'dialog',
          'aria-label': '标签管理',
          onClick: e => e.stopPropagation(),
        },
          h('div', { className: 'dsh-sw-tag-mgr-head' },
            h('span', { className: 'dsh-sw-tag-mgr-title' },
              '标签管理',
              h('span', { className: 'dsh-sw-subtle-pill' }, `${list.length} 个`),
            ),
            h('button', {
              type: 'button',
              className: 'dsh-sw-detail-action-clear',
              title: '关闭标签管理',
              onClick: onClose,
            }, '×'),
          ),

          // Create new tag row + Morandi color picker
          h('form', { className: 'dsh-sw-tag-add-form', onSubmit: handleAdd },
            h('div', { className: 'dsh-sw-tag-add-row' },
              h('input', {
                type: 'text',
                className: 'dsh-sw-input',
                maxLength: 8,
                placeholder: '新标签名，如 出差、副业…',
                value: newLabel,
                onChange: e => { setNewLabel(e.target.value); if (err) setErr('') },
              }),
              h('button', {
                type: 'submit',
                className: 'dsh-sw-btn solid',
                style: { padding: '4px 10px', fontSize: '11.5px' },
                disabled: busy || !newLabel.trim(),
              }, '添加'),
            ),
            h('div', { className: 'dsh-sw-tag-swatches', role: 'radiogroup', 'aria-label': '选择标签色' },
              swatches.map(sw => {
                const c = dark ? sw.darkColor : sw.color
                const selected = newColor.toLowerCase() === sw.color.toLowerCase()
                return h('button', {
                  key: sw.id,
                  type: 'button',
                  className: `dsh-sw-tag-swatch${selected ? ' is-selected' : ''}`,
                  style: { '--sw-color': c },
                  title: sw.name,
                  'aria-label': `颜色 ${sw.name}`,
                  'aria-checked': selected ? 'true' : 'false',
                  onClick: () => setNewColor(sw.color),
                })
              }),
            ),
          ),

          err ? h('div', { className: 'dsh-sw-tag-mgr-err' }, err) : null,

          // Existing tags list: click dot to recolor, click label to rename, 2-step safe delete
          h('div', { className: 'dsh-sw-tag-list' },
            list.map(cat => {
              const c = dark ? cat.darkColor : cat.color
              const count = counts[cat.id] || 0
              const isOther = cat.id === 'other'
              const isEditing = editingId === cat.id
              const isRecoloring = recolorId === cat.id
              const isArmed = armedDelId === cat.id

              return h('div', { key: cat.id, className: 'dsh-sw-tag-item' },
                h('div', { className: 'dsh-sw-tag-row' },
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-tag-color-btn',
                    style: { '--cat-color': c },
                    title: '点击更换颜色',
                    onClick: () => setRecolorId(prev => (prev === cat.id ? '' : cat.id)),
                  }),
                  isEditing
                    ? h('input', {
                      type: 'text',
                      className: 'dsh-sw-tag-name-input',
                      maxLength: 8,
                      autoFocus: true,
                      value: editingDraft,
                      onChange: e => setEditingDraft(e.target.value),
                      onBlur: () => { void commitRename(cat) },
                      onKeyDown: e => {
                        if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
                        if (e.key === 'Escape') { e.stopPropagation(); setEditingId('') }
                      },
                    })
                    : h('button', {
                      type: 'button',
                      className: 'dsh-sw-tag-name-btn',
                      title: '点击重命名',
                      onClick: () => { setEditingId(cat.id); setEditingDraft(cat.label); setRecolorId('') },
                    }, cat.label),
                  count > 0 ? h('span', { className: 'dsh-sw-tag-count' }, `${count}条`) : null,
                  isOther
                    ? h('span', { className: 'dsh-sw-subtle-pill', style: { fontSize: '10px', padding: '1px 6px' }, title: '系统兜底标签，不可删除' }, '兜底')
                    : h('button', {
                      type: 'button',
                      className: `dsh-sw-tag-del${isArmed ? ' is-armed' : ''}`,
                      disabled: busy,
                      title: isArmed
                        ? (count > 0 ? `再次点击确认删除，原属 ${count} 条提醒将安全归入「其他」` : '再次点击确认删除')
                        : '删除此标签',
                      onClick: () => { void handleDelete(cat) },
                    }, isArmed ? (count > 0 ? '归入「其他」？' : '确认删除？') : '删除'),
                ),
                isRecoloring
                  ? h('div', { className: 'dsh-sw-tag-recolor' },
                    h('div', { className: 'dsh-sw-tag-swatches' },
                      swatches.map(sw => {
                        const sc = dark ? sw.darkColor : sw.color
                        const active = cat.color?.toLowerCase() === sw.color.toLowerCase()
                        return h('button', {
                          key: sw.id,
                          type: 'button',
                          className: `dsh-sw-tag-swatch${active ? ' is-selected' : ''}`,
                          style: { '--sw-color': sc },
                          title: sw.name,
                          onClick: () => { void commitRecolor(cat, sw) },
                        })
                      }),
                    ),
                  )
                  : null,
              )
            }),
          ),

          // Footer: quick-create tip + 2-step reset defaults
          h('div', { className: 'dsh-sw-tag-mgr-foot' },
            h('span', null, '输入 #标签名 也可随打随建'),
            h('button', {
              type: 'button',
              className: `dsh-sw-tag-del${resetArmed ? ' is-armed' : ''}`,
              disabled: busy,
              onClick: () => { void handleReset() },
            }, resetArmed ? '确认恢复？' : '恢复默认'),
          ),
        )
      }

      function CategoryFilterBar({
        categories,
        activeCategory,
        onChange,
        dark,
        manageable = true,
        allItems = [],
        tagColorPalette,
        year,
        month,
        onNotice,
      }) {
        const list = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_CATEGORIES
        const [mgrOpen, setMgrOpen] = useState(false)
        const barRef = useRef(null)

        useEffect(() => {
          if (!mgrOpen) return
          const onDown = (e) => {
            if (barRef.current && !barRef.current.contains(e.target)) setMgrOpen(false)
          }
          const onKey = (e) => {
            if (e.key === 'Escape') {
              if (e.target && e.target.classList && e.target.classList.contains('dsh-sw-tag-name-input')) return
              e.stopPropagation()
              setMgrOpen(false)
            }
          }
          document.addEventListener('pointerdown', onDown)
          document.addEventListener('keydown', onKey, true)
          return () => {
            document.removeEventListener('pointerdown', onDown)
            document.removeEventListener('keydown', onKey, true)
          }
        }, [mgrOpen])

        return h('div', { ref: barRef, className: 'dsh-sw-cat-filters', role: 'tablist', 'aria-label': '按分类标签筛选' },
          h('button', {
            type: 'button',
            className: `dsh-sw-cat-filter${!activeCategory ? ' is-on' : ''}`,
            onClick: () => onChange(''),
          }, '全部'),
          list.map(cat => {
            const c = dark ? cat.darkColor : cat.color
            return h('button', {
              key: cat.id,
              type: 'button',
              className: `dsh-sw-cat-filter${activeCategory === cat.id ? ' is-on' : ''}`,
              style: { '--cat-color': c },
              onClick: () => onChange(activeCategory === cat.id ? '' : cat.id),
            },
              h('span', { className: 'dsh-sw-cat-dot', style: { '--cat-color': c } }),
              cat.label,
            )
          }),
          manageable
            ? h('button', {
              type: 'button',
              className: `dsh-sw-cat-manage-btn${mgrOpen ? ' is-open' : ''}`,
              'aria-expanded': mgrOpen ? 'true' : 'false',
              title: '管理标签（新增、改名、改色、删除）',
              onClick: () => setMgrOpen(v => !v),
            }, '+ 管理')
            : null,
          manageable && mgrOpen
            ? h(TagManagerPopover, {
              categories: list,
              allItems,
              palette: tagColorPalette,
              activeCategory,
              year,
              month,
              dark,
              onClearActiveIfDeleted: () => onChange(''),
              onNotice,
              onClose: () => setMgrOpen(false),
            })
            : null,
        )
      }

      function buildWeatherDateMap(weatherData) {
        const map = {}
        const daily = Array.isArray(weatherData?.daily) ? weatherData.daily : []
        for (const d of daily) {
          if (d && d.dateKey && d.icon) {
            map[d.dateKey] = {
              icon: d.icon,
              label: d.label || '',
              tempRange: d.tempRange || '',
              accentLight: d.accentLight || '',
              accentDark: d.accentDark || '',
            }
          }
        }
        return map
      }

      function MonthCalendarGrid({
        year,
        month,
        totalDays,
        firstDayOfWeek,
        todayKey,
        byDate,
        weatherByDate = {},
        solarTerms = [],
        selectedDate,
        onSelectDate,
        dark,
        large = false,
      }) {
        const wrapRef = useRef(null)
        const [hovered, setHovered] = useState(null) // { dateKey, day, dow, list, weather, solarTerm, left, top, bottom, placeAbove }
        const maxTags = large ? 3 : 2

        const solarTermByDate = useMemo(() => {
          const map = {}
          if (Array.isArray(solarTerms)) {
            for (const t of solarTerms) {
              if (t && t.dateKey) map[t.dateKey] = t
            }
          }
          return map
        }, [solarTerms])

        const handleCellEnter = (e, dk, d, dayList, dayWeather, dayTerm) => {
          if ((!dayList || dayList.length === 0) && !dayTerm) {
            setHovered(null)
            return
          }
          const wrapEl = wrapRef.current
          const cellEl = e.currentTarget
          if (!wrapEl || !cellEl) return
          const wrapW = wrapEl.clientWidth || 440
          const wrapH = wrapEl.clientHeight || 300
          const cardW = Math.min(256, wrapW - 6)
          const cellLeft = cellEl.offsetLeft
          const cellTop = cellEl.offsetTop
          const cellW = cellEl.offsetWidth
          const cellH = cellEl.offsetHeight
          const left = Math.max(2, Math.min(wrapW - cardW - 2, Math.round(cellLeft + cellW / 2 - cardW / 2)))
          const rowIndex = Math.floor((firstDayOfWeek + d - 1) / 7)
          const placeAbove = rowIndex >= 2
          const dow = (firstDayOfWeek + d - 1) % 7
          setHovered({
            dateKey: dk,
            day: d,
            dow,
            list: dayList || [],
            weather: dayWeather || null,
            solarTerm: dayTerm || null,
            left,
            top: cellTop + cellH + 6,
            bottom: wrapH - cellTop + 6,
            placeAbove,
          })
        }

        const cells = []
        for (let i = 0; i < firstDayOfWeek; i++) {
          cells.push(h('div', { key: `empty-${i}` }))
        }
        for (let d = 1; d <= totalDays; d++) {
          const dk = `${year}-${String(month).padStart(2, '0')}-${String(d).padStart(2, '0')}`
          const dayList = byDate[dk] || []
          const dayWeather = weatherByDate?.[dk] || null
          const dayTerm = solarTermByDate[dk] || null
          const isToday = dk === todayKey
          const isSel = dk === selectedDate
          const hasItems = dayList.length > 0
          const shown = dayList.slice(0, maxTags)
          const extra = dayList.length - shown.length
          const weatherTip = dayWeather
            ? `${dayWeather.label}${dayWeather.tempRange ? ` ${dayWeather.tempRange}` : ''}`
            : ''

          cells.push(
            h('button', {
              key: dk,
              type: 'button',
              className: `dsh-sw-cal-cell${isToday ? ' is-today' : ''}${isSel ? ' is-selected' : ''}${hasItems ? ' has-items' : ''}`,
              onClick: () => onSelectDate(dk),
              onMouseEnter: (e) => handleCellEnter(e, dk, d, dayList, dayWeather, dayTerm),
              onFocus: (e) => handleCellEnter(e, dk, d, dayList, dayWeather, dayTerm),
              title: hasItems || dayTerm ? undefined : (weatherTip ? `${dk} · ${weatherTip}` : dk),
            },
              h('div', { className: 'dsh-sw-cal-cell-top' },
                h('span', { className: 'dsh-sw-cal-day-wrap' },
                  h('span', { className: 'dsh-sw-cal-daynum' }, d),
                  dayTerm ? h('span', { className: 'dsh-sw-cal-solar' }, dayTerm.name) : null,
                  dayWeather
                    ? h('span', {
                      className: 'dsh-sw-cal-weather-ico',
                      style: { color: dark ? (dayWeather.accentDark || 'currentColor') : (dayWeather.accentLight || 'currentColor') },
                      title: weatherTip,
                    }, h(WeatherIcon, { type: dayWeather.icon, size: large ? 12 : 11 }))
                    : null,
                ),
                extra > 0 ? h('span', { className: 'dsh-sw-cal-more' }, `+${extra}`) : null,
              ),
              hasItems
                ? h('div', { className: 'dsh-sw-cal-tags' },
                  shown.map((item, idx) => {
                    const c = catColorFor(item, dark)
                    return h('span', {
                      key: `${item.id}-${idx}`,
                      className: `dsh-sw-cal-tag${item.completed ? ' is-done' : ''}`,
                      style: { '--cat-color': c },
                    },
                      h('span', { className: 'dsh-sw-cal-tag-cat' }, item.categoryLabel || '其他'),
                      item.title,
                    )
                  }),
                )
                : null,
            ),
          )
        }

        return h('div', {
          ref: wrapRef,
          className: 'dsh-sw-cal-wrap',
          onMouseLeave: () => setHovered(null),
        },
          h('div', { className: `dsh-sw-cal-grid${large ? ' is-large' : ''}` },
            WEEKDAYS_ZH.map(w => h('div', { key: `dow-${w}`, className: 'dsh-sw-cal-dow' }, w)),
            ...cells,
          ),

          // Hover Reminder & Solar-Term Preview Card
          hovered
            ? h('div', {
              className: 'dsh-sw-cal-preview',
              role: 'tooltip',
              style: hovered.placeAbove
                ? { left: `${hovered.left}px`, bottom: `${hovered.bottom}px` }
                : { left: `${hovered.left}px`, top: `${hovered.top}px` },
            },
              h('div', { className: 'dsh-sw-cal-preview-head' },
                h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                  `${month}月${hovered.day}日 周${WEEKDAYS_ZH[hovered.dow]}`,
                  hovered.dateKey === todayKey ? ' · 今日' : '',
                  hovered.weather
                    ? h('span', {
                      style: {
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        fontSize: '11px',
                        fontWeight: 400,
                        color: dark ? (hovered.weather.accentDark || 'inherit') : (hovered.weather.accentLight || 'inherit'),
                      },
                    },
                      h(WeatherIcon, { type: hovered.weather.icon, size: 12 }),
                      `${hovered.weather.label}${hovered.weather.tempRange ? ` ${hovered.weather.tempRange}` : ''}`,
                    )
                    : null,
                ),
                hovered.list.length > 0
                  ? h('span', { className: 'dsh-sw-muted' }, `共 ${hovered.list.length} 项`)
                  : null,
              ),
              hovered.solarTerm
                ? h('div', { className: 'dsh-sw-cal-preview-solar' },
                  h(SolarTermEmblem, { termId: hovered.solarTerm.id, size: 14, dark }),
                  h('span', { style: { fontWeight: 500 } }, `${hovered.solarTerm.name}节气`),
                  h('span', { style: { opacity: 0.85 } }, hovered.solarTerm.timeText ? `交节 ${hovered.solarTerm.timeText}` : ''),
                  hovered.solarTerm.poetic
                    ? h('span', { style: { opacity: 0.78, marginLeft: 'auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, hovered.solarTerm.poetic)
                    : null,
                )
                : null,
              hovered.list.length > 0
                ? h('div', { className: 'dsh-sw-cal-preview-list' },
                  hovered.list.slice(0, 5).map((occ, idx) => h('div', {
                    key: `pv-${occ.id}-${idx}`,
                    className: 'dsh-sw-cal-preview-item',
                  },
                    h('div', { className: 'dsh-sw-cal-preview-row' },
                      h(CategoryPill, { item: occ, dark }),
                      h('span', { className: `dsh-sw-cal-preview-title${occ.completed ? ' is-done' : ''}` }, occ.title),
                      occ.time ? h('span', { className: 'dsh-sw-cal-preview-time' }, occ.time) : null,
                    ),
                    occ.note || occ.ruleLabel
                      ? h('div', { className: 'dsh-sw-cal-preview-note' },
                        `${occ.ruleLabel}${occ.note ? ` · ${occ.note}` : ''}${occ.completed ? ' · 已完成' : ''}`,
                      )
                      : null,
                  )),
                  hovered.list.length > 5
                    ? h('div', { className: 'dsh-sw-muted' }, `还有 ${hovered.list.length - 5} 项提醒…`)
                    : null,
                )
                : null,
              h('div', { className: 'dsh-sw-cal-preview-foot' },
                hovered.list.length > 0 ? '点击日期可筛选当日事项并直接编辑' : '点击日期可直接向当日添加提醒',
              ),
            )
            : null,
        )
      }

      // (Legacy ReminderEditorForm replaced below by unified ScheduleFlyoutMenu + QuickReminderComposer + ReminderDetailEditor)

      // -----------------------------------------------------------------------
      // Quick-Add Chinese Natural-Language Parser (mirrors lib/reminders.js)
      // -----------------------------------------------------------------------
      const CN_DOW_MAP = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }
      const CN_NUM_MAP = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }

      function parseCnNumClient(raw) {
        const s = String(raw || '').trim()
        if (/^\d+$/.test(s)) return Number(s)
        if (s === '十') return 10
        if (/^十[一二三四五六七八九]$/.test(s)) return 10 + CN_NUM_MAP[s[1]]
        if (/^[一二三]十$/.test(s)) return CN_NUM_MAP[s[0]] * 10
        if (/^[一二三]十[一二三四五六七八九]$/.test(s)) return CN_NUM_MAP[s[0]] * 10 + CN_NUM_MAP[s[2]]
        if (s.length === 1 && CN_NUM_MAP[s] !== undefined) return CN_NUM_MAP[s]
        return NaN
      }

      function parseAnchorParts(dateKey) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ''))
        if (!m) return { year: new Date().getFullYear(), month: new Date().getMonth() + 1, day: new Date().getDate(), dow: new Date().getDay() }
        const year = Number(m[1])
        const month = Number(m[2])
        const day = Number(m[3])
        const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
        return { year, month, day, dow }
      }

      function shiftDateKeyDays(dateKey, delta) {
        const p = parseAnchorParts(dateKey)
        const dt = new Date(Date.UTC(p.year, p.month - 1, p.day + delta))
        const pad = n => String(n).padStart(2, '0')
        return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
      }

      function nextWeekdayClient(todayKey, targetDow, nextWeek = false) {
        const cur = parseAnchorParts(todayKey).dow
        const monCur = cur === 0 ? 7 : cur
        const monTarget = targetDow === 0 ? 7 : targetDow
        return shiftDateKeyDays(todayKey, nextWeek ? (7 - monCur + monTarget) : (monTarget - monCur))
      }

      function parseQuickInputClient(rawText, {
        anchorDateKey,
        todayKey,
        fallbackType,
        fallbackDaysOfWeek,
        fallbackTime,
        fallbackCategory,
        categories,
        disableNaturalLanguage = false,
        lockSchedule = false,
        lockTime = false,
      }) {
        const pad = n => String(n).padStart(2, '0')
        const original = String(rawText || '').trim()
        const anchor = anchorDateKey || todayKey
        const ap = parseAnchorParts(anchor)
        const catList = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_CATEGORIES

        let text = original
        let parsed = false
        const detectedTokens = []
        let category = fallbackCategory || (catList[0]?.id || 'other')
        let tag = ''
        let newCategoryLabel = ''
        let previewColor = ''
        let previewDarkColor = ''
        let type = fallbackType || 'once'
        let date = type === 'once' ? anchor : undefined
        let dayOfMonth = type === 'monthly' ? ap.day : undefined
        let daysOfWeek = type === 'weekly'
          ? (Array.isArray(fallbackDaysOfWeek) && fallbackDaysOfWeek.length > 0 ? [...fallbackDaysOfWeek] : [ap.dow])
          : undefined
        let month = type === 'yearly' ? ap.month : undefined
        let day = type === 'yearly' ? ap.day : undefined
        let time = fallbackTime || ''

        if (!disableNaturalLanguage) {
          const consume = (m, tok) => {
            text = `${text.slice(0, m.index)} ${text.slice(m.index + m[0].length)}`.trim()
            parsed = true
            if (tok) detectedTokens.push(tok)
          }

          const hashM = /[#＃]([^\s#＃]{1,8})/.exec(text)
          if (hashM) {
            const rawHash = hashM[1].trim().slice(0, 8)
            const hit = catList.find(c => c.id === rawHash || c.label.toLowerCase() === rawHash.toLowerCase())
            if (hit) {
              category = hit.id
            } else if (rawHash) {
              newCategoryLabel = rawHash
              const nextSw = pickNextColorClient(catList)
              previewColor = nextSw.color
              previewDarkColor = nextSw.darkColor
            }
            consume(hashM, `#${rawHash}`)
          }

          const NUM = '(?:\\d{1,2}|[一二三]?十[一二三四五六七八九]?|[一二三四五六七八九])'
          if (!lockSchedule) {
            const mYearly = new RegExp(`每年\\s*(${NUM})\\s*月\\s*(${NUM})\\s*[号日]?`).exec(text)
            const mMonthly = !mYearly && new RegExp(`每月\\s*(${NUM})\\s*[号日]?`).exec(text)
            const mWeekly = !mYearly && !mMonthly && /每(?:周|星期|礼拜)\s*([一二三四五六日天](?:[\s、,，和与]*[一二三四五六日天])*)/.exec(text)
            const mDaily = !mYearly && !mMonthly && !mWeekly && /每[天日]/.exec(text)
            const mFullDate = !mYearly && !mMonthly && !mWeekly && !mDaily && /(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})[号日]?/.exec(text)
            const mMonthDay = !mYearly && !mMonthly && !mWeekly && !mDaily && !mFullDate && new RegExp(`(${NUM})月(${NUM})[号日]`).exec(text)
            const mWeekRel = !mYearly && !mMonthly && !mWeekly && !mDaily && !mFullDate && !mMonthDay && /(下|本|这)(?:周|星期|礼拜)([一二三四五六日天])/.exec(text)
            const mRelDay = !mYearly && !mMonthly && !mWeekly && !mDaily && !mFullDate && !mMonthDay && !mWeekRel && /(大后天|今天|今日|明天|明日|后天)/.exec(text)

            if (mYearly) {
              const mm = parseCnNumClient(mYearly[1])
              const dd = parseCnNumClient(mYearly[2])
              if (Number.isFinite(mm) && Number.isFinite(dd) && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
                type = 'yearly'; month = mm; day = dd
                date = undefined; dayOfMonth = undefined; daysOfWeek = undefined
                consume(mYearly, mYearly[0])
              }
            } else if (mMonthly) {
              const dd = parseCnNumClient(mMonthly[1])
              if (Number.isFinite(dd) && dd >= 1 && dd <= 31) {
                type = 'monthly'; dayOfMonth = dd
                date = undefined; daysOfWeek = undefined; month = undefined; day = undefined
                consume(mMonthly, mMonthly[0])
              }
            } else if (mWeekly) {
              const dows = [...new Set([...mWeekly[1]].map(ch => CN_DOW_MAP[ch]).filter(v => v !== undefined))].sort((a, b) => a - b)
              if (dows.length > 0) {
                type = 'weekly'; daysOfWeek = dows
                date = undefined; dayOfMonth = undefined; month = undefined; day = undefined
                consume(mWeekly, mWeekly[0])
              }
            } else if (mDaily) {
              type = 'daily'
              date = undefined; dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
              consume(mDaily, mDaily[0])
            } else if (mFullDate) {
              type = 'once'
              date = `${mFullDate[1]}-${pad(Number(mFullDate[2]))}-${pad(Number(mFullDate[3]))}`
              dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
              consume(mFullDate, mFullDate[0])
            } else if (mMonthDay) {
              const mm = parseCnNumClient(mMonthDay[1])
              const dd = parseCnNumClient(mMonthDay[2])
              if (Number.isFinite(mm) && Number.isFinite(dd) && mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
                type = 'once'
                date = `${ap.year}-${pad(mm)}-${pad(dd)}`
                dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
                consume(mMonthDay, mMonthDay[0])
              }
            } else if (mWeekRel) {
              const targetDow = CN_DOW_MAP[mWeekRel[2]]
              if (targetDow !== undefined) {
                type = 'once'
                date = nextWeekdayClient(todayKey, targetDow, mWeekRel[1] === '下')
                dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
                consume(mWeekRel, mWeekRel[0])
              }
            } else if (mRelDay) {
              const offset = mRelDay[1] === '大后天' ? 3 : (mRelDay[1] === '后天' ? 2 : (/^明/.test(mRelDay[1]) ? 1 : 0))
              type = 'once'
              date = shiftDateKeyDays(todayKey, offset)
              dayOfMonth = undefined; daysOfWeek = undefined; month = undefined; day = undefined
              consume(mRelDay, mRelDay[0])
            }
          }

          if (!lockTime) {
            const adjustHour = (hh, mer) => {
              let h = hh
              if ((mer === '下午' || mer === '晚上' || mer === '晚') && h >= 1 && h <= 11) h += 12
              if (mer === '中午' && h >= 1 && h <= 5) h += 12
              return h
            }
            const mColon = /(上午|早上|中午|下午|晚上|晚)?\s*(\d{1,2})[:：](\d{2})/.exec(text)
            const mDian = !mColon && new RegExp(`(上午|早上|中午|下午|晚上|晚)?\\s*(${NUM})点(?:(半)|(${NUM})分?)?`).exec(text)
            if (mColon) {
              const hh = adjustHour(Number(mColon[2]), mColon[1] || '')
              const mm = Number(mColon[3])
              if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) { time = `${pad(hh)}:${pad(mm)}`; consume(mColon, mColon[0]) }
            } else if (mDian) {
              const rawH = parseCnNumClient(mDian[2])
              const rawM = mDian[3] === '半' ? 30 : (mDian[4] ? parseCnNumClient(mDian[4]) : 0)
              if (Number.isFinite(rawH) && Number.isFinite(rawM)) {
                const hh = adjustHour(rawH, mDian[1] || '')
                if (hh >= 0 && hh <= 23 && rawM >= 0 && rawM <= 59) { time = `${pad(hh)}:${pad(rawM)}`; consume(mDian, mDian[0]) }
              }
            }
          }
        }

        const title = text.replace(/^[\s,，、·:：-]+|[\s,，、·:：-]+$/g, '').replace(/\s{2,}/g, ' ') || original
        const catObj = catList.find(c => c.id === category) || catList[catList.length - 1]
        const isWorkdays = type === 'weekly' && Array.isArray(daysOfWeek) && daysOfWeek.length === 5 &&
          [1, 2, 3, 4, 5].every((d, i) => daysOfWeek[i] === d)
        const ruleText = type === 'once'
          ? (date || anchor)
          : type === 'daily'
            ? '每天'
            : type === 'monthly'
              ? `每月 ${dayOfMonth} 日`
              : type === 'yearly'
                ? `每年 ${month} 月 ${day} 日`
                : isWorkdays
                  ? '工作日（周一至五）'
                  : `每周${(daysOfWeek || []).map(d => WEEKDAYS_ZH[d]).join('、')}`

        return {
          title,
          type,
          category,
          tag,
          newCategoryLabel,
          categoryLabel: newCategoryLabel || tag || catObj?.label || '其他',
          categoryColor: previewColor || catObj?.color || '#6c727a',
          categoryDarkColor: previewDarkColor || catObj?.darkColor || '#9ca3af',
          date,
          dayOfMonth,
          daysOfWeek,
          month,
          day,
          time,
          ruleText,
          parsed,
          detectedTokens,
        }
      }

      // -----------------------------------------------------------------------
      // Shared Schedule Formatting & Microsoft To Do-Inspired Flyout Menus
      // -----------------------------------------------------------------------
      function formatShortDateLabel(dk, todayKey) {
        if (!dk) return ''
        if (dk === todayKey) return '今天'
        if (dk === shiftDateKeyDays(todayKey, 1)) return '明天'
        if (dk === shiftDateKeyDays(todayKey, 2)) return '后天'
        const p = parseAnchorParts(dk)
        return `${p.month}/${p.day} 周${WEEKDAYS_ZH[p.dow]}`
      }

      function formatRepeatSummary(rep, anchorDateKey) {
        if (!rep || rep.type === 'once') return ''
        const ap = parseAnchorParts(anchorDateKey)
        if (rep.type === 'daily') return '每天'
        if (rep.type === 'monthly') return `每月${rep.dayOfMonth || ap.day}日`
        if (rep.type === 'yearly') return `每年${rep.month || ap.month}月${rep.day || ap.day}日`
        if (rep.type === 'weekly') {
          const dows = Array.isArray(rep.daysOfWeek) && rep.daysOfWeek.length > 0 ? rep.daysOfWeek : [ap.dow]
          if (dows.length === 5 && [1, 2, 3, 4, 5].every((d, i) => dows[i] === d)) return '工作日'
          return `每周${dows.map(d => WEEKDAYS_ZH[d]).join('、')}`
        }
        return ''
      }

      function formatMetaTime(ts) {
        if (!ts) return ''
        const d = new Date(ts)
        if (!Number.isFinite(d.getTime())) return ''
        const p = n => String(n).padStart(2, '0')
        return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
      }

      // Direct Embedded Mini Date Picker (immediately shows clickable month grid — zero extra click!)
      function MiniDatePicker({ value, todayKey, onChange, onCommit, onCancel }) {
        const initParts = parseAnchorParts(value || todayKey)
        const todayParts = parseAnchorParts(todayKey)
        const [viewYear, setViewYear] = useState(initParts.year)
        const [viewMonth, setViewMonth] = useState(initParts.month)

        const pad2 = n => String(n).padStart(2, '0')
        const stepMonth = (delta) => {
          let y = viewYear
          let m = viewMonth + delta
          if (m < 1) { m = 12; y -= 1 }
          if (m > 12) { m = 1; y += 1 }
          setViewYear(y)
          setViewMonth(m)
        }

        const cells = useMemo(() => {
          const firstDow = new Date(Date.UTC(viewYear, viewMonth - 1, 1)).getUTCDay()
          const daysCur = new Date(Date.UTC(viewYear, viewMonth, 0)).getUTCDate()
          const prevY = viewMonth === 1 ? viewYear - 1 : viewYear
          const prevM = viewMonth === 1 ? 12 : viewMonth - 1
          const daysPrev = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate()
          const nextY = viewMonth === 12 ? viewYear + 1 : viewYear
          const nextM = viewMonth === 12 ? 1 : viewMonth + 1

          const list = []
          for (let i = firstDow - 1; i >= 0; i--) {
            const d = daysPrev - i
            list.push({ dateKey: `${prevY}-${pad2(prevM)}-${pad2(d)}`, day: d, out: true, y: prevY, m: prevM })
          }
          for (let d = 1; d <= daysCur; d++) {
            list.push({ dateKey: `${viewYear}-${pad2(viewMonth)}-${pad2(d)}`, day: d, out: false, y: viewYear, m: viewMonth })
          }
          const need = list.length <= 35 ? 35 : 42
          let nd = 1
          while (list.length < need) {
            list.push({ dateKey: `${nextY}-${pad2(nextM)}-${pad2(nd)}`, day: nd, out: true, y: nextY, m: nextM })
            nd += 1
          }
          return list
        }, [viewYear, viewMonth])

        const isCurrentMonth = viewYear === todayParts.year && viewMonth === todayParts.month

        return h('div', { className: 'dsh-sw-mp-date' },
          h('div', { className: 'dsh-sw-mp-head' },
            h('div', { className: 'dsh-sw-row', style: { gap: '2px' } },
              h('button', { type: 'button', className: 'dsh-sw-mp-nav', title: '上个月', onClick: () => stepMonth(-1) }, '‹'),
              h('span', { className: 'dsh-sw-mp-month' }, `${viewYear}年${viewMonth}月`),
              h('button', { type: 'button', className: 'dsh-sw-mp-nav', title: '下个月', onClick: () => stepMonth(1) }, '›'),
            ),
            !isCurrentMonth
              ? h('button', {
                type: 'button',
                className: 'dsh-sw-mp-today-btn',
                onClick: () => { setViewYear(todayParts.year); setViewMonth(todayParts.month); onChange(todayKey) },
              }, '今天')
              : null,
          ),
          h('div', { className: 'dsh-sw-mp-grid' },
            WEEKDAYS_ZH.map(w => h('div', { key: `mp-dow-${w}`, className: 'dsh-sw-mp-dow' }, w)),
            cells.map(cell => h('button', {
              key: cell.dateKey,
              type: 'button',
              className: `dsh-sw-mp-day${cell.out ? ' is-out' : ''}${cell.dateKey === todayKey ? ' is-today' : ''}${cell.dateKey === value ? ' is-selected' : ''}`,
              onClick: () => {
                onChange(cell.dateKey)
                if (cell.out) { setViewYear(cell.y); setViewMonth(cell.m) }
              },
              onDoubleClick: () => onCommit(cell.dateKey),
              title: `${cell.dateKey}（双击可直接保存）`,
            }, cell.day)),
          ),
          h('div', { className: 'dsh-sw-mp-foot' },
            h('span', { className: 'dsh-sw-mp-preview' }, value ? formatShortDateLabel(value, todayKey) : '未选日期'),
            h('div', { className: 'dsh-sw-qa-custom-foot' },
              h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: onCancel }, '取消'),
              h('button', {
                type: 'button',
                className: 'dsh-sw-btn solid',
                disabled: !value,
                onClick: () => { if (value) onCommit(value) },
              }, '保存'),
            ),
          ),
        )
      }

      // Direct Embedded Mini Time Picker (immediately shows clickable Hour + Minute columns — zero extra click!)
      const HOURS_24 = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
      const MINS_60 = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'))
      const QUICK_MINS = ['00', '15', '30', '45']

      function MiniTimePicker({ value, onChange, onCommit, onCancel }) {
        const parsed = /^(\d{2}):(\d{2})$/.exec(String(value || ''))
        const selH = parsed ? parsed[1] : '09'
        const selM = parsed ? parsed[2] : '00'
        const hourColRef = useRef(null)
        const minColRef = useRef(null)

        const scrollToIndex = (el, idx) => {
          if (!el) return
          const targetTop = Math.max(0, idx * 25 - (el.clientHeight / 2) + 12)
          el.scrollTop = targetTop
        }

        useEffect(() => {
          scrollToIndex(hourColRef.current, Number(selH))
          scrollToIndex(minColRef.current, Number(selM))
        }, [])

        const pickHour = (hh) => onChange(`${hh}:${selM}`)
        const pickMin = (mm, scroll = false) => {
          onChange(`${selH}:${mm}`)
          if (scroll) scrollToIndex(minColRef.current, Number(mm))
        }

        return h('div', { className: 'dsh-sw-mp-time' },
          h('div', { className: 'dsh-sw-mp-time-top' },
            h('span', { className: 'dsh-sw-mp-time-readout' }, `${selH}:${selM}`),
            h('div', { className: 'dsh-sw-mp-qmins' },
              QUICK_MINS.map(q => h('button', {
                key: q,
                type: 'button',
                className: `dsh-sw-mp-qmin${selM === q ? ' is-on' : ''}`,
                onClick: () => pickMin(q, true),
              }, `:${q}`)),
            ),
          ),
          h('div', { className: 'dsh-sw-mp-cols' },
            h('div', { className: 'dsh-sw-mp-col-wrap' },
              h('div', { className: 'dsh-sw-mp-col-label' }, '时'),
              h('div', { ref: hourColRef, className: 'dsh-sw-mp-col' },
                HOURS_24.map(hh => h('button', {
                  key: `h-${hh}`,
                  type: 'button',
                  className: `dsh-sw-mp-slot${selH === hh ? ' is-selected' : ''}`,
                  onClick: () => pickHour(hh),
                  onDoubleClick: () => onCommit(`${hh}:${selM}`),
                }, hh)),
              ),
            ),
            h('div', { className: 'dsh-sw-mp-col-wrap' },
              h('div', { className: 'dsh-sw-mp-col-label' }, '分'),
              h('div', { ref: minColRef, className: 'dsh-sw-mp-col' },
                MINS_60.map(mm => h('button', {
                  key: `m-${mm}`,
                  type: 'button',
                  className: `dsh-sw-mp-slot${selM === mm ? ' is-selected' : ''}`,
                  onClick: () => pickMin(mm),
                  onDoubleClick: () => onCommit(`${selH}:${mm}`),
                }, mm)),
              ),
            ),
          ),
          h('div', { className: 'dsh-sw-mp-foot' },
            h('span', { className: 'dsh-sw-mp-preview' }, '双击可直接保存'),
            h('div', { className: 'dsh-sw-qa-custom-foot' },
              h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: onCancel }, '取消'),
              h('button', {
                type: 'button',
                className: 'dsh-sw-btn solid',
                onClick: () => onCommit(`${selH}:${selM}`),
              }, '保存'),
            ),
          ),
        )
      }

      function ScheduleFlyoutMenu({
        kind,
        anchorDate,
        todayKey,
        currentDate = '',
        currentTime = '',
        currentRepeat = null,
        placement = 'up',
        allowClearDate = true,
        onPickDate,
        onPickTime,
        onPickRepeat,
        onClose,
      }) {
        const [customMode, setCustomMode] = useState(false)
        const [draftDate, setDraftDate] = useState(currentDate || anchorDate || todayKey)
        const [draftTime, setDraftTime] = useState(currentTime || '09:00')
        const anchorParts = parseAnchorParts(anchorDate || todayKey)
        const [draftDows, setDraftDows] = useState(
          currentRepeat?.type === 'weekly' && currentRepeat.daysOfWeek?.length
            ? [...currentRepeat.daysOfWeek]
            : [anchorParts.dow],
        )

        useEffect(() => {
          setCustomMode(false)
          setDraftDate(currentDate || anchorDate || todayKey)
          setDraftTime(currentTime || '09:00')
          const ap = parseAnchorParts(anchorDate || todayKey)
          setDraftDows(
            currentRepeat?.type === 'weekly' && currentRepeat.daysOfWeek?.length
              ? [...currentRepeat.daysOfWeek]
              : [ap.dow],
          )
        }, [kind])

        const todayParts = parseAnchorParts(todayKey)
        const tomorrowKey = shiftDateKeyDays(todayKey, 1)
        const tomorrowParts = parseAnchorParts(tomorrowKey)
        const dayAfterKey = shiftDateKeyDays(todayKey, 2)
        const dayAfterParts = parseAnchorParts(dayAfterKey)
        const nextMondayKey = nextWeekdayClient(todayKey, 1, true)
        const laterTodayTime = useMemo(() => {
          const nowH = new Date().getHours()
          const targetH = Math.min(22, Math.max(nowH + 3, 14))
          return `${String(targetH).padStart(2, '0')}:00`
        }, [kind])

        const menuCls = `dsh-sw-qa-menu${placement === 'down' ? ' is-down' : ''}`

        if (kind === 'date') {
          return h('div', { className: menuCls, role: 'menu', 'aria-label': '选择提醒日期' },
            h('div', { className: 'dsh-sw-qa-menu-title' }, '提醒日期'),
            !customMode
              ? h(React.Fragment, null,
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentDate === todayKey ? ' is-selected' : ''}`,
                  onClick: () => { onPickDate(todayKey); onClose() },
                }, h('span', null, '今天'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `周${WEEKDAYS_ZH[todayParts.dow]}`)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentDate === tomorrowKey ? ' is-selected' : ''}`,
                  onClick: () => { onPickDate(tomorrowKey); onClose() },
                }, h('span', null, '明天'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `周${WEEKDAYS_ZH[tomorrowParts.dow]}`)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentDate === dayAfterKey ? ' is-selected' : ''}`,
                  onClick: () => { onPickDate(dayAfterKey); onClose() },
                }, h('span', null, '后天'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `周${WEEKDAYS_ZH[dayAfterParts.dow]}`)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentDate === nextMondayKey ? ' is-selected' : ''}`,
                  onClick: () => { onPickDate(nextMondayKey); onClose() },
                }, h('span', null, '下周'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `周一 · ${nextMondayKey.slice(5)}`)),
                h('div', { className: 'dsh-sw-qa-menu-sep' }),
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-qa-menu-item',
                  onClick: () => { setDraftDate(currentDate || anchorDate || todayKey); setCustomMode(true) },
                }, h('span', null, '选择日期…'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '›')),
                allowClearDate && currentDate
                  ? h(React.Fragment, null,
                    h('div', { className: 'dsh-sw-qa-menu-sep' }),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sw-qa-menu-item dsh-sw-qa-menu-danger',
                      onClick: () => { onPickDate(''); onClose() },
                    }, h('span', null, '清除已选日期')),
                  )
                  : null,
              )
              : h(MiniDatePicker, {
                value: draftDate,
                todayKey,
                onChange: setDraftDate,
                onCommit: (dk) => { onPickDate(dk); onClose() },
                onCancel: () => setCustomMode(false),
              }),
          )
        }

        if (kind === 'time') {
          return h('div', { className: menuCls, role: 'menu', 'aria-label': '选择提醒时间' },
            h('div', { className: 'dsh-sw-qa-menu-title' }, '提醒时间'),
            !customMode
              ? h(React.Fragment, null,
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentTime === laterTodayTime && (!currentDate || currentDate === todayKey) ? ' is-selected' : ''}`,
                  onClick: () => { onPickTime(laterTodayTime, !currentDate ? todayKey : null); onClose() },
                }, h('span', null, '今日晚些时候'), h('span', { className: 'dsh-sw-qa-menu-sub' }, laterTodayTime)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentTime === '09:00' && currentDate === tomorrowKey ? ' is-selected' : ''}`,
                  onClick: () => { onPickTime('09:00', tomorrowKey); onClose() },
                }, h('span', null, '明天上午'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `周${WEEKDAYS_ZH[tomorrowParts.dow]} 09:00`)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentTime === '09:00' && currentDate !== tomorrowKey ? ' is-selected' : ''}`,
                  onClick: () => { onPickTime('09:00', null); onClose() },
                }, h('span', null, '上午'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '09:00')),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentTime === '14:00' ? ' is-selected' : ''}`,
                  onClick: () => { onPickTime('14:00', null); onClose() },
                }, h('span', null, '下午'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '14:00')),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentTime === '20:00' ? ' is-selected' : ''}`,
                  onClick: () => { onPickTime('20:00', null); onClose() },
                }, h('span', null, '晚上'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '20:00')),
                h('div', { className: 'dsh-sw-qa-menu-sep' }),
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-qa-menu-item',
                  onClick: () => { setDraftTime(currentTime || '09:00'); setCustomMode(true) },
                }, h('span', null, '选择时间…'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '›')),
                currentTime
                  ? h(React.Fragment, null,
                    h('div', { className: 'dsh-sw-qa-menu-sep' }),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sw-qa-menu-item dsh-sw-qa-menu-danger',
                      onClick: () => { onPickTime('', null); onClose() },
                    }, h('span', null, '清除提醒时间')),
                  )
                  : null,
              )
              : h(MiniTimePicker, {
                value: draftTime,
                onChange: setDraftTime,
                onCommit: (hhmm) => { onPickTime(hhmm, null); onClose() },
                onCancel: () => setCustomMode(false),
              }),
          )
        }

        if (kind === 'repeat') {
          const isWorkdays = currentRepeat?.type === 'weekly' &&
            currentRepeat.daysOfWeek?.length === 5 &&
            [1, 2, 3, 4, 5].every((d, i) => currentRepeat.daysOfWeek[i] === d)
          const isSingleWeekly = currentRepeat?.type === 'weekly' &&
            currentRepeat.daysOfWeek?.length === 1 &&
            currentRepeat.daysOfWeek[0] === anchorParts.dow
          return h('div', { className: menuCls, role: 'menu', 'aria-label': '选择重复周期' },
            h('div', { className: 'dsh-sw-qa-menu-title' }, '重复周期'),
            !customMode
              ? h(React.Fragment, null,
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentRepeat?.type === 'daily' ? ' is-selected' : ''}`,
                  onClick: () => { onPickRepeat({ type: 'daily' }); onClose() },
                }, h('span', null, '每天'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '每日')),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${isWorkdays ? ' is-selected' : ''}`,
                  onClick: () => { onPickRepeat({ type: 'weekly', daysOfWeek: [1, 2, 3, 4, 5] }); onClose() },
                }, h('span', null, '工作日'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '周一至五')),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${isSingleWeekly ? ' is-selected' : ''}`,
                  onClick: () => { onPickRepeat({ type: 'weekly', daysOfWeek: [anchorParts.dow] }); onClose() },
                }, h('span', null, '每周'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `每周${WEEKDAYS_ZH[anchorParts.dow]}`)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentRepeat?.type === 'monthly' ? ' is-selected' : ''}`,
                  onClick: () => { onPickRepeat({ type: 'monthly', dayOfMonth: anchorParts.day }); onClose() },
                }, h('span', null, '每月'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `每月${anchorParts.day}日`)),
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-menu-item${currentRepeat?.type === 'yearly' ? ' is-selected' : ''}`,
                  onClick: () => { onPickRepeat({ type: 'yearly', month: anchorParts.month, day: anchorParts.day }); onClose() },
                }, h('span', null, '每年'), h('span', { className: 'dsh-sw-qa-menu-sub' }, `${anchorParts.month}月${anchorParts.day}日`)),
                h('div', { className: 'dsh-sw-qa-menu-sep' }),
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-qa-menu-item',
                  onClick: () => {
                    setDraftDows(currentRepeat?.type === 'weekly' && currentRepeat.daysOfWeek?.length ? [...currentRepeat.daysOfWeek] : [anchorParts.dow])
                    setCustomMode(true)
                  },
                }, h('span', null, '自定义星期…'), h('span', { className: 'dsh-sw-qa-menu-sub' }, '›')),
                currentRepeat && currentRepeat.type !== 'once'
                  ? h(React.Fragment, null,
                    h('div', { className: 'dsh-sw-qa-menu-sep' }),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sw-qa-menu-item dsh-sw-qa-menu-danger',
                      onClick: () => { onPickRepeat(null); onClose() },
                    }, h('span', null, '从不重复')),
                  )
                  : null,
              )
              : h('div', { className: 'dsh-sw-qa-custom' },
                h('div', { className: 'dsh-sw-qa-dows' },
                  [1, 2, 3, 4, 5, 6, 0].map(d => {
                    const on = draftDows.includes(d)
                    return h('button', {
                      key: d,
                      type: 'button',
                      className: `dsh-sw-qa-dow${on ? ' is-on' : ''}`,
                      onClick: () => setDraftDows(prev => (prev.includes(d) ? prev.filter(x => x !== d) : [...prev, d].sort((a, b) => a - b))),
                    }, WEEKDAYS_ZH[d])
                  }),
                ),
                h('div', { className: 'dsh-sw-qa-custom-foot' },
                  h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: () => setCustomMode(false) }, '取消'),
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn solid',
                    disabled: draftDows.length === 0,
                    onClick: () => {
                      if (draftDows.length > 0) onPickRepeat({ type: 'weekly', daysOfWeek: [...draftDows] })
                      onClose()
                    },
                  }, '保存'),
                ),
              ),
          )
        }
        return null
      }

      // -----------------------------------------------------------------------
      // Shared Quick-Add Composer (Date / Time / Repeat icons + Circular Right-Arrow Submit)
      // -----------------------------------------------------------------------
      function QuickReminderComposer({
        selectedDate = '',
        todayKey,
        categories,
        activeCategory = '',
        year,
        month,
        dark = false,
        onAdded,
      }) {
        const [quickTitle, setQuickTitle] = useState('')
        const [quickDate, setQuickDate] = useState('')
        const [quickTime, setQuickTime] = useState('')
        const [quickRepeat, setQuickRepeat] = useState(null)
        const [quickCategory, setQuickCategory] = useState('work')
        const [openMenu, setOpenMenu] = useState(null)
        const [ignoreNl, setIgnoreNl] = useState(false)
        const [busy, setBusy] = useState(false)
        const wrapRef = useRef(null)

        useEffect(() => {
          if (!openMenu) return
          const onDown = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpenMenu(null)
          }
          const onKey = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); setOpenMenu(null) }
          }
          document.addEventListener('pointerdown', onDown)
          document.addEventListener('keydown', onKey, true)
          return () => {
            document.removeEventListener('pointerdown', onDown)
            document.removeEventListener('keydown', onKey, true)
          }
        }, [openMenu])

        const catList = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_CATEGORIES
        useEffect(() => {
          if (activeCategory && catList.some(c => c.id === activeCategory)) {
            setQuickCategory(activeCategory)
          }
        }, [activeCategory, catList])
        const effectiveCategory = catList.some(c => c.id === quickCategory)
          ? quickCategory
          : (catList[0]?.id || 'other')

        const anchorDate = quickDate || selectedDate || todayKey
        const lockSchedule = Boolean(quickDate || quickRepeat)
        const lockTime = Boolean(quickTime)

        const detectedPlan = quickTitle.trim()
          ? parseQuickInputClient(quickTitle, {
            anchorDateKey: anchorDate,
            todayKey,
            fallbackType: quickRepeat?.type || 'once',
            fallbackDaysOfWeek: quickRepeat?.daysOfWeek,
            fallbackTime: quickTime,
            fallbackCategory: effectiveCategory,
            categories: catList,
            disableNaturalLanguage: false,
            lockSchedule,
            lockTime,
          })
          : null

        const quickPlan = quickTitle.trim()
          ? (ignoreNl
            ? parseQuickInputClient(quickTitle, {
              anchorDateKey: anchorDate,
              todayKey,
              fallbackType: quickRepeat?.type || 'once',
              fallbackDaysOfWeek: quickRepeat?.daysOfWeek,
              fallbackTime: quickTime,
              fallbackCategory: effectiveCategory,
              categories: catList,
              disableNaturalLanguage: true,
              lockSchedule,
              lockTime,
            })
            : detectedPlan)
          : null

        const toggleMenu = (kind) => setOpenMenu(prev => (prev === kind ? null : kind))

        const handleSubmit = async (e) => {
          e.preventDefault()
          if (!quickPlan || !quickPlan.title || busy) return
          setBusy(true)
          try {
            const res = await mutateReminderApi({
              action: 'add',
              title: quickPlan.title,
              category: quickPlan.category,
              newCategoryLabel: quickPlan.newCategoryLabel || undefined,
              tag: quickPlan.tag || undefined,
              type: quickPlan.type,
              date: quickPlan.type === 'once' ? quickPlan.date : undefined,
              dayOfMonth: quickPlan.type === 'monthly' ? quickPlan.dayOfMonth : undefined,
              daysOfWeek: quickPlan.type === 'weekly' ? quickPlan.daysOfWeek : undefined,
              month: quickPlan.type === 'yearly' ? quickPlan.month : undefined,
              day: quickPlan.type === 'yearly' ? quickPlan.day : undefined,
              time: quickPlan.time || undefined,
              year,
              month,
            })
            if (onAdded) onAdded(quickPlan, res?.reminder || null)
            setQuickTitle('')
            setQuickDate('')
            setQuickTime('')
            setQuickRepeat(null)
            setOpenMenu(null)
            setIgnoreNl(false)
          } finally {
            setBusy(false)
          }
        }

        return h('div', { ref: wrapRef, className: 'dsh-sw-qa-wrap' },
          h('form', { className: 'dsh-sw-qa-box', onSubmit: handleSubmit },
            h('select', {
              className: 'dsh-sw-qa-cat',
              value: effectiveCategory,
              onChange: e => setQuickCategory(e.target.value),
              title: '选择提醒分类标签',
            }, catList.map(cat => h('option', { key: cat.id, value: cat.id }, cat.label))),
            h('input', {
              type: 'text',
              className: 'dsh-sw-qa-input',
              placeholder: `添加提醒到 ${formatShortDateLabel(anchorDate, todayKey)}… 支持「明天9点开会 #工作」`,
              value: quickTitle,
              onChange: e => {
                const val = e.target.value
                setQuickTitle(val)
                if (!val.trim()) setIgnoreNl(false)
              },
            }),
            h('div', { className: 'dsh-sw-qa-tools' },
              h('div', { className: 'dsh-sw-qa-icon-wrap' },
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-icon-btn${openMenu === 'date' ? ' is-open' : ''}${quickDate ? ' is-active' : ''}`,
                  'aria-label': '设置提醒日期',
                  'aria-expanded': openMenu === 'date' ? 'true' : 'false',
                  title: quickDate ? `日期：${formatShortDateLabel(quickDate, todayKey)}（点击修改）` : '设置提醒日期',
                  onClick: () => toggleMenu('date'),
                },
                  h(QuickCalendarIcon, { size: 14 }),
                  quickDate ? h('span', { className: 'dsh-sw-qa-icon-dot' }) : null,
                ),
                openMenu === 'date'
                  ? h(ScheduleFlyoutMenu, {
                    kind: 'date',
                    anchorDate,
                    todayKey,
                    currentDate: quickDate,
                    placement: 'up',
                    onPickDate: setQuickDate,
                    onClose: () => setOpenMenu(null),
                  })
                  : null,
              ),
              h('div', { className: 'dsh-sw-qa-icon-wrap' },
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-icon-btn${openMenu === 'time' ? ' is-open' : ''}${quickTime ? ' is-active' : ''}`,
                  'aria-label': '设置提醒时间',
                  'aria-expanded': openMenu === 'time' ? 'true' : 'false',
                  title: quickTime ? `提醒时间：${quickTime}（点击修改）` : '设置提醒时间',
                  onClick: () => toggleMenu('time'),
                },
                  h(QuickClockIcon, { size: 14 }),
                  quickTime ? h('span', { className: 'dsh-sw-qa-icon-dot' }) : null,
                ),
                openMenu === 'time'
                  ? h(ScheduleFlyoutMenu, {
                    kind: 'time',
                    anchorDate,
                    todayKey,
                    currentDate: quickDate,
                    currentTime: quickTime,
                    placement: 'up',
                    onPickTime: (t, overrideDate) => {
                      if (overrideDate) setQuickDate(overrideDate)
                      setQuickTime(t)
                    },
                    onClose: () => setOpenMenu(null),
                  })
                  : null,
              ),
              h('div', { className: 'dsh-sw-qa-icon-wrap' },
                h('button', {
                  type: 'button',
                  className: `dsh-sw-qa-icon-btn${openMenu === 'repeat' ? ' is-open' : ''}${quickRepeat ? ' is-active' : ''}`,
                  'aria-label': '设置重复周期',
                  'aria-expanded': openMenu === 'repeat' ? 'true' : 'false',
                  title: quickRepeat ? `重复：${formatRepeatSummary(quickRepeat, anchorDate)}（点击修改）` : '设置重复周期',
                  onClick: () => toggleMenu('repeat'),
                },
                  h(QuickRepeatIcon, { size: 14 }),
                  quickRepeat ? h('span', { className: 'dsh-sw-qa-icon-dot' }) : null,
                ),
                openMenu === 'repeat'
                  ? h(ScheduleFlyoutMenu, {
                    kind: 'repeat',
                    anchorDate,
                    todayKey,
                    currentRepeat: quickRepeat,
                    placement: 'up',
                    onPickRepeat: setQuickRepeat,
                    onClose: () => setOpenMenu(null),
                  })
                  : null,
              ),
              // Circular background right-arrow submit button
              h('button', {
                type: 'submit',
                className: `dsh-sw-qa-submit${quickTitle.trim() && !busy ? ' is-ready' : ''}`,
                disabled: busy || !quickTitle.trim(),
                'aria-label': '添加提醒',
                title: quickTitle.trim() ? '添加提醒 (Enter)' : '请先输入提醒内容',
              }, h(QuickSubmitArrowIcon, { size: 13.5 })),
            ),
          ),

          (quickDate || quickTime || quickRepeat)
            ? h('div', { className: 'dsh-sw-qa-chips' },
              quickDate
                ? h('span', { className: 'dsh-sw-qa-chip' },
                  h('button', { type: 'button', className: 'dsh-sw-qa-chip-btn', onClick: () => toggleMenu('date') },
                    h(QuickCalendarIcon, { size: 11 }),
                    h('span', null, formatShortDateLabel(quickDate, todayKey)),
                  ),
                  h('button', { type: 'button', className: 'dsh-sw-qa-chip-x', title: '清除日期', onClick: () => setQuickDate('') }, '×'),
                )
                : null,
              quickTime
                ? h('span', { className: 'dsh-sw-qa-chip' },
                  h('button', { type: 'button', className: 'dsh-sw-qa-chip-btn', onClick: () => toggleMenu('time') },
                    h(QuickClockIcon, { size: 11 }),
                    h('span', null, quickTime),
                  ),
                  h('button', { type: 'button', className: 'dsh-sw-qa-chip-x', title: '清除提醒时间', onClick: () => setQuickTime('') }, '×'),
                )
                : null,
              quickRepeat
                ? h('span', { className: 'dsh-sw-qa-chip' },
                  h('button', { type: 'button', className: 'dsh-sw-qa-chip-btn', onClick: () => toggleMenu('repeat') },
                    h(QuickRepeatIcon, { size: 11 }),
                    h('span', null, formatRepeatSummary(quickRepeat, anchorDate)),
                  ),
                  h('button', { type: 'button', className: 'dsh-sw-qa-chip-x', title: '取消重复', onClick: () => setQuickRepeat(null) }, '×'),
                )
                : null,
            )
            : null,

          quickPlan
            ? h('div', {
              className: 'dsh-sw-muted',
              style: { fontSize: '11px', display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap', paddingLeft: '2px' },
            },
              h('span', null, quickPlan.parsed ? '已识别：' : '将创建：'),
              h(CategoryPill, { item: quickPlan, dark }),
              quickPlan.newCategoryLabel
                ? h('span', { className: 'dsh-sw-tag-new-hint' }, '+ 新标签')
                : null,
              h('span', { style: { color: 'var(--dsw-alias-label-primary, #171717)', fontWeight: 500 } }, quickPlan.title),
              h('span', null, `· ${quickPlan.ruleText}${quickPlan.time ? ` ${quickPlan.time}` : ''}`),
              detectedPlan?.parsed
                ? h('button', {
                  type: 'button',
                  className: 'dsh-sw-nl-chip',
                  onClick: () => setIgnoreNl(v => !v),
                  title: ignoreNl ? '重新开启智能识别输入中的日期/时间' : '取消智能识别，保留完整原文并放到当前选中日期',
                }, ignoreNl
                  ? '恢复识别'
                  : `× 保留原文放到${formatShortDateLabel(anchorDate, todayKey)}`)
                : null,
            )
            : null,
        )
      }

      // -----------------------------------------------------------------------
      // Shared Microsoft To Do-Inspired Auto-Save Reminder Detail Inspector
      // -----------------------------------------------------------------------
      function ReminderDetailEditor({
        item,
        occurrenceDate = '',
        completed = false,
        todayKey,
        categories,
        dark = false,
        showBack = true,
        backLabel = '返回列表',
        menuPlacement = 'down',
        onBack,
        onToggleComplete,
        onPatch,
        onDelete,
      }) {
        const catList = Array.isArray(categories) && categories.length > 0 ? categories : DEFAULT_CATEGORIES
        const [title, setTitle] = useState(item?.title || '')
        const [note, setNote] = useState(item?.note || '')
        const [openMenu, setOpenMenu] = useState(null) // null | 'date' | 'time' | 'repeat'
        const [savedPulse, setSavedPulse] = useState(false)
        const [deleteArmed, setDeleteArmed] = useState(false)
        const [busy, setBusy] = useState(false)
        const wrapRef = useRef(null)
        const savedTimerRef = useRef(null)
        const delTimerRef = useRef(null)

        useEffect(() => {
          setTitle(item?.title || '')
          setNote(item?.note || '')
          setOpenMenu(null)
          setDeleteArmed(false)
        }, [item?.id, item?.updatedAt])

        useEffect(() => {
          if (!openMenu) return
          const onDown = (e) => {
            if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpenMenu(null)
          }
          const onKey = (e) => {
            if (e.key === 'Escape') { e.stopPropagation(); setOpenMenu(null) }
          }
          document.addEventListener('pointerdown', onDown)
          document.addEventListener('keydown', onKey, true)
          return () => {
            document.removeEventListener('pointerdown', onDown)
            document.removeEventListener('keydown', onKey, true)
          }
        }, [openMenu])

        useEffect(() => () => {
          if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
          if (delTimerRef.current) clearTimeout(delTimerRef.current)
        }, [])

        if (!item) return null

        const anchorDate = item.type === 'once'
          ? (item.date || occurrenceDate || todayKey)
          : (occurrenceDate || item.nextDate || todayKey)

        const flashSaved = () => {
          setSavedPulse(true)
          if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
          savedTimerRef.current = setTimeout(() => setSavedPulse(false), 1600)
        }

        const commitPatch = async (overrides) => {
          const nextTitle = (overrides.title !== undefined ? overrides.title : title).trim()
          if (!nextTitle) { setTitle(item.title || ''); return }
          const nextType = overrides.type ?? item.type
          const ap = parseAnchorParts(overrides.date || anchorDate || todayKey)
          const payload = {
            id: item.id,
            title: nextTitle,
            category: overrides.category !== undefined ? overrides.category : item.category,
            tag: overrides.tag !== undefined ? String(overrides.tag).trim() : (item.tag || ''),
            type: nextType,
            date: nextType === 'once' ? (overrides.date ?? item.date ?? anchorDate) : undefined,
            dayOfMonth: nextType === 'monthly' ? (overrides.dayOfMonth ?? item.dayOfMonth ?? ap.day) : undefined,
            daysOfWeek: nextType === 'weekly'
              ? (overrides.daysOfWeek ?? (Array.isArray(item.daysOfWeek) && item.daysOfWeek.length > 0 ? item.daysOfWeek : [ap.dow]))
              : undefined,
            month: nextType === 'yearly' ? (overrides.month ?? item.month ?? ap.month) : undefined,
            day: nextType === 'yearly' ? (overrides.day ?? item.day ?? ap.day) : undefined,
            time: overrides.time !== undefined ? overrides.time : (item.time || ''),
            leadDays: overrides.leadDays !== undefined ? overrides.leadDays : Number(item.leadDays || 0),
            note: (overrides.note !== undefined ? overrides.note : note).trim(),
            enabled: overrides.enabled !== undefined ? overrides.enabled : item.enabled !== false,
          }
          setBusy(true)
          try {
            await onPatch(payload)
            flashSaved()
          } finally {
            setBusy(false)
          }
        }

        const handleDatePick = (dk) => {
          if (!dk) return
          const p = parseAnchorParts(dk)
          if (item.type === 'monthly') {
            void commitPatch({ type: 'monthly', dayOfMonth: p.day })
          } else if (item.type === 'yearly') {
            void commitPatch({ type: 'yearly', month: p.month, day: p.day })
          } else {
            void commitPatch({ type: 'once', date: dk })
          }
        }

        const handleTimePick = (hhmm, overrideDate) => {
          if (overrideDate && item.type === 'once') {
            void commitPatch({ time: hhmm, date: overrideDate })
          } else {
            void commitPatch({ time: hhmm })
          }
        }

        const handleRepeatPick = (rep) => {
          if (!rep || rep.type === 'once') {
            void commitPatch({ type: 'once', date: anchorDate })
            return
          }
          const ap = parseAnchorParts(anchorDate)
          if (rep.type === 'daily') void commitPatch({ type: 'daily' })
          else if (rep.type === 'monthly') void commitPatch({ type: 'monthly', dayOfMonth: rep.dayOfMonth || ap.day })
          else if (rep.type === 'yearly') void commitPatch({ type: 'yearly', month: rep.month || ap.month, day: rep.day || ap.day })
          else if (rep.type === 'weekly') {
            const dows = Array.isArray(rep.daysOfWeek) && rep.daysOfWeek.length > 0 ? rep.daysOfWeek : [ap.dow]
            void commitPatch({ type: 'weekly', daysOfWeek: dows })
          }
        }

        const currentRepeatObj = item.type !== 'once'
          ? { type: item.type, dayOfMonth: item.dayOfMonth, daysOfWeek: item.daysOfWeek, month: item.month, day: item.day }
          : null

        const dateDisplay = item.type === 'once'
          ? formatShortDateLabel(item.date || anchorDate, todayKey)
          : item.type === 'monthly'
            ? `每月 ${item.dayOfMonth} 日`
            : item.type === 'yearly'
              ? `每年 ${item.month} 月 ${item.day} 日`
              : (item.nextDate ? `下次 ${formatShortDateLabel(item.nextDate, todayKey)}` : '按周期触发')

        const repeatDisplay = formatRepeatSummary(currentRepeatObj, anchorDate)

        const handleDeleteClick = () => {
          if (!deleteArmed) {
            setDeleteArmed(true)
            if (delTimerRef.current) clearTimeout(delTimerRef.current)
            delTimerRef.current = setTimeout(() => setDeleteArmed(false), 3200)
            return
          }
          if (delTimerRef.current) clearTimeout(delTimerRef.current)
          setDeleteArmed(false)
          if (onDelete) void onDelete(item.id)
        }

        return h('div', { ref: wrapRef, className: 'dsh-sw-detail' },
          // Top bar: Back + auto-saved indicator + close
          h('div', { className: 'dsh-sw-detail-top' },
            showBack && onBack
              ? h('button', { type: 'button', className: 'dsh-sw-detail-back', onClick: onBack }, `‹ ${backLabel}`)
              : h('span', { className: 'dsh-sw-muted', style: { fontWeight: 500 } }, '提醒详情'),
            h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
              savedPulse ? h('span', { className: 'dsh-sw-detail-saved' }, '已自动保存') : null,
              !showBack && onBack
                ? h('button', { type: 'button', className: 'dsh-sw-detail-action-clear', title: '关闭详情', onClick: onBack }, '×')
                : null,
            ),
          ),

          // Title + Completion checkbox
          h('div', { className: 'dsh-sw-detail-title-row' },
            onToggleComplete && occurrenceDate
              ? h('button', {
                type: 'button',
                className: `dsh-sw-rem-check${completed ? ' is-done' : ''}`,
                title: completed ? '取消完成' : '标记已完成',
                onClick: onToggleComplete,
              }, completed ? '✓' : null)
              : null,
            h('input', {
              type: 'text',
              className: `dsh-sw-detail-title-input${completed ? ' is-done' : ''}`,
              value: title,
              placeholder: '输入提醒标题…',
              onChange: e => setTitle(e.target.value),
              onBlur: () => { if (title.trim() !== (item.title || '')) void commitPatch({ title }) },
              onKeyDown: e => {
                if (e.key === 'Enter') { e.currentTarget.blur() }
                if (e.key === 'Escape') { setTitle(item.title || ''); e.currentTarget.blur() }
              },
            }),
          ),

          // 3 To Do-style clickable action rows (reuse exact same ScheduleFlyoutMenu!)
          h('div', { className: 'dsh-sw-detail-actions' },
            // 1) Date row
            h('div', { className: `dsh-sw-detail-action is-set${openMenu === 'date' ? ' is-open' : ''}` },
              h('button', {
                type: 'button',
                className: 'dsh-sw-detail-action-btn',
                onClick: () => setOpenMenu(prev => (prev === 'date' ? null : 'date')),
              },
                h(QuickCalendarIcon, { size: 14 }),
                h('span', null, dateDisplay),
                h('span', { className: 'dsh-sw-detail-action-key' }, item.type === 'once' ? '调整日期' : '改锚定日'),
              ),
              openMenu === 'date'
                ? h(ScheduleFlyoutMenu, {
                  kind: 'date',
                  anchorDate,
                  todayKey,
                  currentDate: item.type === 'once' ? (item.date || '') : '',
                  placement: menuPlacement,
                  allowClearDate: false,
                  onPickDate: handleDatePick,
                  onClose: () => setOpenMenu(null),
                })
                : null,
            ),

            // 2) Reminder Time row
            h('div', { className: `dsh-sw-detail-action${item.time ? ' is-set' : ''}${openMenu === 'time' ? ' is-open' : ''}` },
              h('button', {
                type: 'button',
                className: 'dsh-sw-detail-action-btn',
                onClick: () => setOpenMenu(prev => (prev === 'time' ? null : 'time')),
              },
                h(QuickClockIcon, { size: 14 }),
                h('span', null, item.time ? `提醒时间 · ${item.time}` : '添加提醒时间'),
              ),
              item.time
                ? h('button', {
                  type: 'button',
                  className: 'dsh-sw-detail-action-clear',
                  title: '清除提醒时间',
                  onClick: () => void commitPatch({ time: '' }),
                }, '×')
                : null,
              openMenu === 'time'
                ? h(ScheduleFlyoutMenu, {
                  kind: 'time',
                  anchorDate,
                  todayKey,
                  currentDate: item.type === 'once' ? (item.date || '') : '',
                  currentTime: item.time || '',
                  placement: menuPlacement,
                  onPickTime: handleTimePick,
                  onClose: () => setOpenMenu(null),
                })
                : null,
            ),

            // 3) Repeat row
            h('div', { className: `dsh-sw-detail-action${repeatDisplay ? ' is-set' : ''}${openMenu === 'repeat' ? ' is-open' : ''}` },
              h('button', {
                type: 'button',
                className: 'dsh-sw-detail-action-btn',
                onClick: () => setOpenMenu(prev => (prev === 'repeat' ? null : 'repeat')),
              },
                h(QuickRepeatIcon, { size: 14 }),
                h('span', null, repeatDisplay ? `重复 · ${repeatDisplay}` : '设置重复周期'),
              ),
              repeatDisplay
                ? h('button', {
                  type: 'button',
                  className: 'dsh-sw-detail-action-clear',
                  title: '取消重复（改为单次）',
                  onClick: () => handleRepeatPick(null),
                }, '×')
                : null,
              openMenu === 'repeat'
                ? h(ScheduleFlyoutMenu, {
                  kind: 'repeat',
                  anchorDate,
                  todayKey,
                  currentRepeat: currentRepeatObj,
                  placement: menuPlacement,
                  onPickRepeat: handleRepeatPick,
                  onClose: () => setOpenMenu(null),
                })
                : null,
            ),
          ),

          // Unified first-class category pills (all built-in & custom tags equal, instant save)
          h('div', { className: 'dsh-sw-detail-section' },
            h('div', { className: 'dsh-sw-cat-filters' },
              catList.map(cat => {
                const c = dark ? cat.darkColor : cat.color
                return h('button', {
                  key: cat.id,
                  type: 'button',
                  className: `dsh-sw-cat-filter${item.category === cat.id ? ' is-on' : ''}`,
                  style: { '--cat-color': c },
                  onClick: () => { if (item.category !== cat.id || item.tag) void commitPatch({ category: cat.id, tag: '' }) },
                },
                  h('span', { className: 'dsh-sw-cat-dot', style: { '--cat-color': c } }),
                  cat.label,
                )
              }),
            ),
          ),

          // Advance lead days (instant save)
          h('div', { className: 'dsh-sw-row', style: { justifyContent: 'space-between' } },
            h('span', { className: 'dsh-sw-muted' }, '提前提醒'),
            h('div', { className: 'dsh-sw-seg' },
              [
                { v: 0, l: '当天' },
                { v: 1, l: '1天' },
                { v: 3, l: '3天' },
                { v: 7, l: '7天' },
              ].map(opt => h('button', {
                key: opt.v,
                type: 'button',
                className: Number(item.leadDays || 0) === opt.v ? 'is-on' : '',
                onClick: () => { if (Number(item.leadDays || 0) !== opt.v) void commitPatch({ leadDays: opt.v }) },
              }, opt.l)),
            ),
          ),

          // Note input (ALWAYS visible in both Popover & Panel, auto-saves on blur / Ctrl+Enter)
          h('div', { className: 'dsh-sw-detail-note-wrap' },
            h(NoteIcon, { size: 13 }),
            h('textarea', {
              className: 'dsh-sw-detail-note',
              rows: 2,
              placeholder: '添加备注…（失焦自动保存）',
              value: note,
              onChange: e => setNote(e.target.value),
              onBlur: () => { if (note.trim() !== (item.note || '')) void commitPatch({ note }) },
              onKeyDown: e => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') e.currentTarget.blur()
              },
            }),
          ),

          // Footer: metadata + enabled switch + 2-step safe delete
          h('div', { className: 'dsh-sw-detail-foot' },
            h('div', { className: 'dsh-sw-row', style: { gap: '8px' } },
              h('button', {
                type: 'button',
                role: 'switch',
                className: 'dsh-sw-switch',
                'aria-checked': item.enabled !== false ? 'true' : 'false',
                title: item.enabled !== false ? '已启用（点击暂停）' : '已暂停（点击启用）',
                onClick: () => void commitPatch({ enabled: item.enabled === false }),
              }, h('span', { className: 'dsh-sw-switch-knob' })),
              h('span', { className: 'dsh-sw-muted', style: { fontSize: '10.5px' } },
                `${item.source === 'ai' ? 'AI · ' : ''}${item.createdAt ? `创建于 ${formatMetaTime(item.createdAt)}` : (item.enabled !== false ? '已启用' : '已暂停')}`,
              ),
            ),
            onDelete
              ? h('button', {
                type: 'button',
                className: `dsh-sw-del-btn${deleteArmed ? ' is-armed' : ''}`,
                disabled: busy,
                onClick: handleDeleteClick,
                title: deleteArmed ? '再次点击确认删除' : '删除此提醒',
              },
                h(TrashIcon, { size: 12.5 }),
                deleteArmed ? '确认删除？' : '删除',
              )
              : null,
          ),
        )
      }

      // -----------------------------------------------------------------------
      // Shared Overdue Recovery Banner + Pending/Completed Split Agenda List
      // -----------------------------------------------------------------------
      function OverdueBanner({ overdueItems, todayKey, year, month, dark, onNotice }) {
        const [expanded, setExpanded] = useState(false)
        const [busy, setBusy] = useState(false)
        if (!Array.isArray(overdueItems) || overdueItems.length === 0) return null

        const moveAllToday = async () => {
          setBusy(true)
          try {
            await mutateReminderApi({ action: 'reschedule_overdue', targetDate: todayKey, year, month })
            if (onNotice) onNotice(`已将 ${overdueItems.length} 项逾期提醒顺延至今天`)
          } finally {
            setBusy(false)
          }
        }

        const moveOneToday = async (item) => {
          setBusy(true)
          try {
            await mutateReminderApi({ action: 'reschedule_overdue', ids: [item.id], targetDate: todayKey, year, month })
            if (onNotice) onNotice(`已将「${item.title}」顺延至今天`)
          } finally {
            setBusy(false)
          }
        }

        return h('div', { className: 'dsh-sw-overdue-bar' },
          h('div', { className: 'dsh-sw-overdue-head' },
            h('button', {
              type: 'button',
              className: 'dsh-sw-overdue-toggle',
              onClick: () => setExpanded(v => !v),
            },
              h('span', null, `已逾期 ${overdueItems.length} 项未完成`),
              h('span', { style: { fontSize: '10px', opacity: 0.78 } }, expanded ? '▴' : '▾'),
            ),
            h('button', {
              type: 'button',
              className: 'dsh-sw-overdue-act',
              disabled: busy,
              onClick: () => void moveAllToday(),
            }, busy ? '处理中…' : '全部顺延至今天'),
          ),
          expanded
            ? h('div', { className: 'dsh-sw-overdue-list' },
              overdueItems.map(item => h('div', { key: `ov-${item.id}`, className: 'dsh-sw-overdue-row' },
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-rem-check',
                  title: '标记已完成',
                  onClick: () => {
                    void mutateReminderApi({ action: 'complete', id: item.id, targetDate: item.dateKey, completed: true, year, month })
                  },
                }),
                h(CategoryPill, { item, dark }),
                h('span', { className: 'dsh-sw-overdue-title', title: item.title }, item.title),
                h('span', { className: 'dsh-sw-overdue-age' }, `逾期${item.daysOverdue}天`),
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-overdue-act',
                  disabled: busy,
                  onClick: () => void moveOneToday(item),
                }, '→ 今天'),
              )),
            )
            : null,
        )
      }

      function AgendaOccurrenceList({
        occurrences,
        selectedDate,
        year,
        month,
        dark,
        listClassName = 'dsh-sw-rem-list',
        emptyPrimary = '暂无提醒',
        emptySecondary = '',
        onSelectOcc,
      }) {
        const [showCompleted, setShowCompleted] = useState(false)
        const pending = occurrences.filter(o => !o.completed)
        const done = occurrences.filter(o => o.completed)

        if (occurrences.length === 0) {
          return h('div', { className: listClassName },
            emptySecondary
              ? h('div', { className: 'dsh-sw-rem-side-empty' },
                h('span', null, emptyPrimary),
                h('span', { style: { fontSize: '11px', opacity: 0.78 } }, emptySecondary),
              )
              : h('div', { className: 'dsh-sw-muted', style: { padding: '12px 4px', textAlign: 'center' } }, emptyPrimary),
          )
        }

        const renderRow = (occ) => h('div', { key: `${occ.id}-${occ.dateKey}`, className: 'dsh-sw-rem-row' },
          h('button', {
            type: 'button',
            className: `dsh-sw-rem-check${occ.completed ? ' is-done' : ''}`,
            title: occ.completed ? '取消完成' : '标记已完成',
            onClick: () => {
              void mutateReminderApi({
                action: 'complete',
                id: occ.id,
                targetDate: occ.dateKey,
                year,
                month,
              })
            },
          }, occ.completed ? '✓' : null),
          h('div', {
            className: 'dsh-sw-rem-body',
            onClick: () => onSelectOcc({ id: occ.id, dateKey: occ.dateKey }),
            title: '点击调整日期、时间、重复与备注',
          },
            h('div', { className: 'dsh-sw-row', style: { gap: '5px', flexWrap: 'nowrap' } },
              h(CategoryPill, { item: occ, dark }),
              h('div', { className: `dsh-sw-rem-name${occ.completed ? ' is-done' : ''}` }, occ.title),
            ),
            h('div', { className: 'dsh-sw-rem-sub' },
              !selectedDate ? h('span', null, occ.dateKey.slice(5)) : null,
              occ.time ? h('span', null, occ.time) : null,
              h('span', null, occ.ruleLabel),
              occ.note ? h('span', { style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '110px' } }, occ.note) : null,
              occ.source === 'ai' ? h('span', null, 'AI') : null,
            ),
          ),
          h('span', { className: 'dsh-sw-rem-chevron' }, '›'),
        )

        return h('div', { className: listClassName },
          pending.map(renderRow),
          done.length > 0
            ? h(React.Fragment, null,
              h('button', {
                type: 'button',
                className: 'dsh-sw-done-toggle',
                onClick: () => setShowCompleted(v => !v),
              }, `已完成 (${done.length}) ${showCompleted ? '▴' : '▾'}`),
              showCompleted ? done.map(renderRow) : null,
            )
            : null,
        )
      }

      // -----------------------------------------------------------------------
      // Monthly Reminders Overview Popover (Single click on top-bar reminder)
      // -----------------------------------------------------------------------
      function ReminderMonthPopover({ remindersData, weatherData, solarTerms = [], caldavData, tagColorPalette, dark = false, onOpenSettingsTab }) {
        const overview = remindersData?.monthOverview
        const allItems = remindersData?.items || []
        const overdueItems = remindersData?.overdueItems || []
        const categories = remindersData?.categories || DEFAULT_CATEGORIES
        const todayKey = remindersData?.todayKey || ''
        const weatherByDate = useMemo(() => buildWeatherDateMap(weatherData), [weatherData])

        const [selectedDate, setSelectedDate] = useState('')
        const [activeCategory, setActiveCategory] = useState('')
        const [editingTarget, setEditingTarget] = useState(null) // null | { id, dateKey }
        const [syncBusy, setSyncBusy] = useState(false)

        useEffect(() => {
          if (activeCategory && !categories.some(c => c.id === activeCategory)) {
            setActiveCategory('')
          }
        }, [categories, activeCategory])

        const byDate = overview?.byDate || {}
        const occurrences = Array.isArray(overview?.occurrences) ? overview.occurrences : []

        const filteredByDate = useMemo(() => {
          if (!activeCategory) return byDate
          const next = {}
          for (const [dk, list] of Object.entries(byDate)) {
            const matched = list.filter(x => x.category === activeCategory)
            if (matched.length > 0) next[dk] = matched
          }
          return next
        }, [byDate, activeCategory])

        const filteredAllMonth = useMemo(() => (
          activeCategory ? occurrences.filter(x => x.category === activeCategory) : occurrences
        ), [occurrences, activeCategory])

        if (!overview) return null

        const { year, month, totalDays, firstDayOfWeek } = overview
        const shiftMonth = (delta) => {
          let ny = year
          let nm = month + delta
          if (nm < 1) { nm = 12; ny -= 1 }
          if (nm > 12) { nm = 1; ny += 1 }
          setSelectedDate('')
          setEditingTarget(null)
          void fetchRemindersMonth(ny, nm)
        }

        const visibleOccurrences = selectedDate
          ? (filteredByDate[selectedDate] || [])
          : filteredAllMonth

        const editingItem = editingTarget ? allItems.find(x => x.id === editingTarget.id) : null
        const editingCompleted = Boolean(
          editingItem && editingTarget?.dateKey && Array.isArray(editingItem.completedDates) &&
          editingItem.completedDates.includes(editingTarget.dateKey),
        )

        return h('div', { className: 'dsh-sw-popover dsh-sw-rem-pop', role: 'dialog', 'aria-label': '当月事项提醒总览' },
          // Month switcher header
          h('div', { className: 'dsh-sw-cal-head' },
            h('div', { className: 'dsh-sw-row', style: { gap: '4px' } },
              h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: () => shiftMonth(-1), title: '上个月' }, '‹'),
              h('span', { className: 'dsh-sw-cal-month' }, `${year}年${month}月`),
              h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: () => shiftMonth(1), title: '下个月' }, '›'),
            ),
            h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
              selectedDate
                ? h('button', { type: 'button', className: 'dsh-sw-btn ghost', style: { padding: '2px 6px', fontSize: '11px' }, onClick: () => { setSelectedDate(''); setEditingTarget(null) } }, '全月')
                : null,
              h('span', { className: 'dsh-sw-subtle-pill' },
                selectedDate ? `${selectedDate.slice(5)} · ${visibleOccurrences.length} 项` : `本月待办 ${overview.pendingCount}/${overview.totalCount}`,
              ),
            ),
          ),

          // Category filter bar (with unified TagManagerPopover)
          h(CategoryFilterBar, {
            categories,
            activeCategory,
            onChange: setActiveCategory,
            dark,
            allItems,
            tagColorPalette,
            year,
            month,
          }),

          // Overdue recovery banner (when past-7-day once items were missed)
          !editingItem
            ? h(OverdueBanner, { overdueItems, todayKey, year, month, dark })
            : null,

          // Tag-based 7-column calendar with 24 solar terms + date weather icons + hover preview
          h(MonthCalendarGrid, {
            year,
            month,
            totalDays,
            firstDayOfWeek,
            todayKey,
            byDate: filteredByDate,
            weatherByDate,
            solarTerms,
            selectedDate,
            onSelectDate: (dk) => { setSelectedDate(prev => (prev === dk ? '' : dk)); setEditingTarget(null) },
            dark,
            large: false,
          }),

          // Either Auto-Save Detail Inspector OR Occurrences List + Quick-Add Composer
          editingItem
            ? h(ReminderDetailEditor, {
              item: editingItem,
              occurrenceDate: editingTarget?.dateKey || '',
              completed: editingCompleted,
              todayKey,
              categories,
              dark,
              showBack: true,
              menuPlacement: 'up',
              backLabel: selectedDate ? `返回 ${selectedDate.slice(5)} 列表` : '返回列表',
              onBack: () => setEditingTarget(null),
              onToggleComplete: () => {
                if (!editingTarget?.dateKey) return
                void mutateReminderApi({
                  action: 'complete',
                  id: editingItem.id,
                  targetDate: editingTarget.dateKey,
                  year,
                  month,
                })
              },
              onPatch: async (payload) => {
                await mutateReminderApi({ action: 'update', ...payload, year, month })
                if (payload.type === 'once' && payload.date && editingTarget) {
                  setEditingTarget({ id: editingItem.id, dateKey: payload.date })
                }
              },
              onDelete: async (id) => {
                await mutateReminderApi({ action: 'delete', id, year, month })
                setEditingTarget(null)
              },
            })
            : h(React.Fragment, null,
              h(AgendaOccurrenceList, {
                occurrences: visibleOccurrences,
                selectedDate,
                year,
                month,
                dark,
                listClassName: 'dsh-sw-rem-list',
                emptyPrimary: selectedDate
                  ? `${selectedDate} 暂无提醒，下方可直接输入添加`
                  : '本月暂无符合条件的提醒事项，可在下方快速添加或让 AI 帮你记',
                onSelectOcc: setEditingTarget,
              }),

              // Quick-add composer at bottom (Date / Time / Repeat icons + Circular Right-Arrow Submit)
              h(QuickReminderComposer, {
                selectedDate,
                todayKey,
                categories,
                activeCategory,
                year,
                month,
                dark,
                onAdded: (plan, created) => {
                  if (activeCategory && created?.category && created.category !== activeCategory) {
                    setActiveCategory('')
                  }
                  if (selectedDate && plan.type === 'once' && plan.date && plan.date !== selectedDate) {
                    const prefixYm = `${year}-${String(month).padStart(2, '0')}-`
                    setSelectedDate(plan.date.startsWith(prefixYm) ? plan.date : '')
                  }
                },
              }),
            ),

          // Footer
          h('div', { className: 'dsh-sw-pop-foot' },
            h('span', { className: 'dsh-sw-muted' }, '悬停日期预览 · 点击事项即时调整'),
            h('div', { className: 'dsh-sw-row', style: { gap: '4px' } },
              caldavData?.enabled
                ? h('button', {
                  type: 'button',
                  className: 'dsh-sw-btn ghost',
                  disabled: syncBusy || caldavData.syncing,
                  title: caldavData.lastSyncError || '立即与云端 CalDAV 日历双向同步',
                  onClick: async () => {
                    setSyncBusy(true)
                    try { await fetchState('/caldav/sync', { method: 'POST' }) } finally { setSyncBusy(false) }
                  },
                }, syncBusy || caldavData.syncing ? '同步中…' : '同步日历')
                : null,
              h('button', {
                type: 'button',
                className: 'dsh-sw-btn ghost',
                onClick: onOpenSettingsTab,
              }, '管理与同步'),
            ),
          ),
        )
      }

      // -----------------------------------------------------------------------
      // Top-Bar Reminder Ticker (Golden Bell + Vertical Flip Cross-Fade:
      // outgoing glides downward fading out, incoming glides in from top fading in)
      // -----------------------------------------------------------------------
      const REMINDER_TICKER_INTERVAL_MS = 30000
      const REMINDER_FLIP_MS = 500

      function TopBarReminderTrigger({
        remindersData,
        dark,
        reducedMotion,
        rotateSeconds = 30,
        expanded,
        hasDuePulse = false,
        onQuickComplete,
        onToggle,
      }) {
        const [idx, setIdx] = useState(0)
        const [leaving, setLeaving] = useState(null) // { key, prefix, title }
        const [seq, setSeq] = useState(0)
        const [paused, setPaused] = useState(false)

        const remTop = remindersData?.topBar || null
        const overdueCount = (remindersData?.overdueItems || []).length
        const pendingToday = useMemo(
          () => (remindersData?.todayItems || []).filter(i => !i.completed),
          [remindersData?.todayItems],
        )
        const upcoming = useMemo(
          () => (remindersData?.upcomingItems || []).filter(i => !i.completed),
          [remindersData?.upcomingItems],
        )

        const queue = useMemo(() => {
          if (pendingToday.length > 0) {
            return pendingToday.map(item => ({
              key: `today-${item.id}-${item.dateKey}`,
              item,
              isToday: true,
              urgent: true,
              dayTag: '今日',
              timeText: item.time || '',
              title: item.title,
            }))
          }
          if (upcoming.length > 0) {
            return upcoming.map(item => ({
              key: `up-${item.id}-${item.dateKey}`,
              item,
              isToday: false,
              urgent: item.daysUntil === 1,
              dayTag: item.daysUntil === 1 ? '明日' : `${item.daysUntil}天后`,
              timeText: item.time || '',
              title: item.title,
            }))
          }
          return []
        }, [pendingToday, upcoming])

        const queueRef = useRef(queue)
        queueRef.current = queue
        const idxRef = useRef(idx)
        idxRef.current = idx

        useEffect(() => {
          setIdx(prev => (queue.length > 0 ? prev % queue.length : 0))
          setLeaving(null)
        }, [queue.length])

        const effectiveMs = Number(rotateSeconds) > 0 ? Number(rotateSeconds) * 1000 : 0

        useEffect(() => {
          if (queue.length <= 1 || paused || expanded || effectiveMs <= 0) return
          let clearTimer = null
          const timer = setInterval(() => {
            if (typeof document !== 'undefined' && document.hidden) return
            const list = queueRef.current
            if (list.length <= 1) return
            const curIdx = idxRef.current % list.length
            const nextIdx = (curIdx + 1) % list.length
            if (reducedMotion) {
              setIdx(nextIdx)
              return
            }
            const curItem = list[curIdx]
            setLeaving({ key: `${curItem.key}-out-${Date.now()}`, timeText: curItem.timeText, title: curItem.title })
            setIdx(nextIdx)
            setSeq(s => s + 1)
            if (clearTimer) clearTimeout(clearTimer)
            clearTimer = setTimeout(() => { setLeaving(null) }, REMINDER_FLIP_MS)
          }, effectiveMs)
          return () => {
            clearInterval(timer)
            if (clearTimer) clearTimeout(clearTimer)
          }
        }, [queue.length, paused, expanded, effectiveMs, reducedMotion])

        if (!remTop) return null

        const active = queue.length > 0 ? queue[idx % queue.length] : null
        const isQuiet = !active && overdueCount === 0 && (remTop.kind === 'empty' || remTop.kind === 'month')
        const staticDayTag = active ? active.dayTag : (overdueCount > 0 ? '逾期' : remTop.prefix)
        const timeText = active ? active.timeText : ''
        const title = active ? active.title : (overdueCount > 0 ? `${overdueCount} 项未完成` : remTop.title)
        const isTransitioning = Boolean(leaving) && !reducedMotion

        return h('div', {
          role: 'button',
          tabIndex: 0,
          className: `dsh-sw-rem-trigger${isQuiet ? ' is-quiet' : ''}`,
          'aria-expanded': expanded ? 'true' : 'false',
          onClick: onToggle,
          onKeyDown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle() } },
          onMouseEnter: () => setPaused(true),
          onMouseLeave: () => setPaused(false),
          title: queue.length > 1
            ? `共 ${queue.length} 项待办提醒（${effectiveMs > 0 ? `每 ${rotateSeconds} 秒上下翻页渐变切换` : '自动轮播已关闭'}，悬停暂停 · 单击展开月历总览）`
            : '单击展开当月事项提醒总览（点击事项行可直接编辑）',
        },
          h('span', { className: hasDuePulse && !reducedMotion ? 'dsh-sw-bell-due' : undefined, style: { display: 'inline-flex', flex: 'none' } },
            h(BellIcon, { size: 13, active: Boolean(active) || overdueCount > 0 || hasDuePulse, dark }),
          ),
          // Day label (今日 / 明日 / 2天后 / 逾期) stays static — never flips!
          staticDayTag ? h('span', { className: 'dsh-sw-rem-prefix' }, staticDayTag) : null,
          h('span', {
            className: `dsh-sw-rem-stage${isTransitioning ? ' is-transitioning' : ''}`,
          },
            leaving && !reducedMotion
              ? h('span', { key: leaving.key, className: 'dsh-sw-rem-slide is-leave-down', 'aria-hidden': true },
                leaving.timeText ? h('span', { className: 'dsh-sw-rem-prefix' }, leaving.timeText) : null,
                h('span', { className: 'dsh-sw-rem-title' }, leaving.title),
              )
              : null,
            h('span', {
              key: active ? `${active.key}-in-${seq}` : 'static',
              className: `dsh-sw-rem-slide${isTransitioning ? ' is-enter-top' : ''}`,
            },
              timeText ? h('span', { className: 'dsh-sw-rem-prefix' }, timeText) : null,
              h('span', { className: 'dsh-sw-rem-title' }, title),
            ),
          ),
          active && active.isToday && onQuickComplete
            ? h('button', {
              type: 'button',
              className: 'dsh-sw-rem-quick-done',
              title: `一键打卡完成「${active.title}」`,
              'aria-label': `完成提醒 ${active.title}`,
              onClick: (e) => {
                e.stopPropagation()
                onQuickComplete(active.item)
              },
            }, '✓')
            : null,
          queue.length > 1
            ? h('span', { className: 'dsh-sw-rem-more' }, `${(idx % queue.length) + 1}/${queue.length}`)
            : null,
        )
      }

      // -----------------------------------------------------------------------
      // Due-Time Non-Blocking Floating Toast Stack (Done / Snooze 15m / Tomorrow)
      // -----------------------------------------------------------------------
      function DueReminderToastStack({ alerts, dark, onDone, onSnooze, onTomorrow, onDismiss }) {
        if (!Array.isArray(alerts) || alerts.length === 0) return null
        return h('div', { className: 'dsh-sw-due-stack', role: 'status', 'aria-live': 'polite' },
          alerts.map(item => h('div', { key: item.alertKey, className: 'dsh-sw-due-toast' },
            h('div', { className: 'dsh-sw-due-head' },
              h('div', { style: { minWidth: 0, flex: 1 } },
                h('div', { className: 'dsh-sw-row', style: { gap: '6px', flexWrap: 'nowrap' } },
                  h(BellIcon, { size: 13, active: true, dark }),
                  h(CategoryPill, { item, dark }),
                  h('span', { className: 'dsh-sw-muted', style: { fontVariantNumeric: 'tabular-nums' } },
                    item.snoozed ? '稍后提醒' : `到点 · ${item.time}`,
                  ),
                ),
                h('div', { className: 'dsh-sw-due-title', style: { marginTop: '4px' } }, item.title),
                item.note ? h('div', { className: 'dsh-sw-due-meta' }, item.note) : null,
              ),
              h('button', {
                type: 'button',
                className: 'dsh-sw-detail-action-clear',
                title: '暂不处理',
                onClick: () => onDismiss(item.alertKey),
              }, '×'),
            ),
            h('div', { className: 'dsh-sw-due-actions' },
              h('button', {
                type: 'button',
                className: 'dsh-sw-btn solid',
                onClick: () => onDone(item),
              }, '✓ 完成'),
              h('button', {
                type: 'button',
                className: 'dsh-sw-btn',
                onClick: () => onSnooze(item, 15),
              }, '推迟 15 分'),
              item.type === 'once'
                ? h('button', {
                  type: 'button',
                  className: 'dsh-sw-btn ghost',
                  onClick: () => onTomorrow(item),
                }, '移到明天')
                : null,
            ),
          )),
        )
      }

      // -----------------------------------------------------------------------
      // Top-of-Window Embedded Banner (`shell.overlay`)
      // -----------------------------------------------------------------------
      function TopBannerOverlay() {
        ensureStyles()
        const snap = useSolarWeatherStore()
        const [activePop, setActivePop] = useState(null) // null | 'weather' | 'reminders'
        const [modalState, setModalState] = useState({ open: false, tab: 'reminders' })
        const [dueAlerts, setDueAlerts] = useState([])
        const overlayRootRef = useRef(null)
        const barRef = useRef(null)
        const popRef = useRef(null)
        const firedAlertsRef = useRef(new Set())
        const snoozeTimersRef = useRef(new Map())
        const dataRef = useRef(snap.data)
        dataRef.current = snap.data

        useEffect(() => {
          if (!activePop && !modalState.open) return
          const onDocDown = (e) => {
            if (
              activePop &&
              !(popRef.current && popRef.current.contains(e.target)) &&
              !(barRef.current && barRef.current.contains(e.target))
            ) {
              setActivePop(null)
            }
          }
          const onKey = (e) => {
            if (e.key === 'Escape') {
              if (document.querySelector('.dsh-sw-qa-menu, .dsh-sw-tag-mgr')) return
              setActivePop(null)
              setModalState(s => ({ ...s, open: false }))
            }
          }
          document.addEventListener('pointerdown', onDocDown)
          document.addEventListener('keydown', onKey)
          return () => {
            document.removeEventListener('pointerdown', onDocDown)
            document.removeEventListener('keydown', onKey)
          }
        }, [activePop, modalState.open])

        // Midnight rollover auto-refresh so overnight sessions flip Today/Tomorrow seamlessly
        useEffect(() => {
          let timer = null
          const scheduleMidnight = () => {
            const now = new Date()
            const nextMid = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 5)
            const delay = Math.max(5000, nextMid.getTime() - now.getTime())
            timer = setTimeout(() => {
              firedAlertsRef.current.clear()
              void fetchState('/state')
              scheduleMidnight()
            }, delay)
          }
          scheduleMidnight()
          return () => { if (timer) clearTimeout(timer) }
        }, [])

        // Due-time reminder engine: checks every 15s for pending timed reminders reaching HH:MM
        const fireDesktopNotify = useCallback((item, isSnoozed = false) => {
          try {
            const cfgNow = dataRef.current?.config
            if (cfgNow?.desktopNotification === false) return
            if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return
            const n = new Notification(`窗台 · ${isSnoozed ? '稍后提醒' : item.time}`, {
              body: `[${item.categoryLabel || '提醒'}] ${item.title}${item.note ? ` — ${item.note}` : ''}`,
              tag: `chuangtai-due-${item.id}-${item.dateKey}`,
            })
            n.onclick = () => { try { window.focus() } catch {} }
          } catch { /* OS notification unavailable */ }
        }, [])

        useEffect(() => {
          const checkDue = () => {
            const cur = dataRef.current
            const todayList = cur?.reminders?.todayItems
            if (!Array.isArray(todayList) || todayList.length === 0) return
            const now = new Date()
            const nowMin = now.getHours() * 60 + now.getMinutes()
            const newlyDue = []
            for (const item of todayList) {
              if (item.completed || !item.time) continue
              const m = /^(\d{2}):(\d{2})$/.exec(item.time)
              if (!m) continue
              const dueMin = Number(m[1]) * 60 + Number(m[2])
              const diff = nowMin - dueMin
              if (diff >= 0 && diff <= 2) {
                const alertKey = `${item.id}:${item.dateKey}:${item.time}`
                if (!firedAlertsRef.current.has(alertKey)) {
                  firedAlertsRef.current.add(alertKey)
                  newlyDue.push({ ...item, alertKey, snoozed: false })
                  fireDesktopNotify(item, false)
                }
              }
            }
            if (newlyDue.length > 0) {
              setDueAlerts(prev => {
                const existing = new Set(prev.map(x => x.alertKey))
                return [...prev, ...newlyDue.filter(x => !existing.has(x.alertKey))]
              })
            }
          }
          checkDue()
          const iv = setInterval(checkDue, 15000)
          return () => clearInterval(iv)
        }, [fireDesktopNotify])

        // Prune any due toast if the reminder gets completed/deleted elsewhere (e.g., AI or CalDAV)
        useEffect(() => {
          const todayPendingIds = new Set(
            (snap.data?.reminders?.todayItems || []).filter(i => !i.completed).map(i => i.id),
          )
          setDueAlerts(prev => {
            if (prev.length === 0) return prev
            const next = prev.filter(a => todayPendingIds.has(a.id))
            return next.length === prev.length ? prev : next
          })
        }, [snap.data?.reminders?.todayItems])

        useEffect(() => () => {
          for (const t of snoozeTimersRef.current.values()) clearTimeout(t)
          snoozeTimersRef.current.clear()
        }, [])

        const dismissAlert = useCallback((alertKey) => {
          setDueAlerts(prev => prev.filter(a => a.alertKey !== alertKey))
        }, [])

        const handleDueDone = useCallback((item) => {
          dismissAlert(item.alertKey)
          void mutateReminderApi({
            action: 'complete',
            id: item.id,
            targetDate: item.dateKey,
            completed: true,
          })
        }, [dismissAlert])

        const handleDueSnooze = useCallback((item, minutes = 15) => {
          dismissAlert(item.alertKey)
          const prevTimer = snoozeTimersRef.current.get(item.id)
          if (prevTimer) clearTimeout(prevTimer)
          const t = setTimeout(() => {
            snoozeTimersRef.current.delete(item.id)
            const freshToday = dataRef.current?.reminders?.todayItems || []
            const stillPending = freshToday.find(x => x.id === item.id && !x.completed)
            if (!stillPending) return
            const snoozeKey = `${item.id}:${item.dateKey}:snooze-${Date.now()}`
            setDueAlerts(prev => [...prev, { ...stillPending, alertKey: snoozeKey, snoozed: true }])
            fireDesktopNotify(stillPending, true)
          }, minutes * 60 * 1000)
          snoozeTimersRef.current.set(item.id, t)
        }, [dismissAlert, fireDesktopNotify])

        const handleDueTomorrow = useCallback((item) => {
          dismissAlert(item.alertKey)
          const tomorrowKey = shiftDateKeyDays(item.dateKey, 1)
          void mutateReminderApi({
            action: 'update',
            id: item.id,
            date: tomorrowKey,
          })
        }, [dismissAlert])

        const handleTopQuickComplete = useCallback((item) => {
          if (!item?.id) return
          void mutateReminderApi({
            action: 'complete',
            id: item.id,
            targetDate: item.dateKey,
            completed: true,
          })
        }, [])

        const data = snap.data
        const cfg = data?.config
        const isLeftAlignActive = Boolean(data && cfg && cfg.enabled !== false && cfg.pillPosition === 'left')

        // Dynamically track titlebar leading controls (`应用 编辑`) & sidebar edge when align-left is active
        useEffect(() => {
          if (!isLeftAlignActive || typeof window === 'undefined' || typeof document === 'undefined') return
          const rootEl = overlayRootRef.current
          if (!rootEl) return

          let rafId = 0
          let ro = null
          let moRoot = null
          let moFrame = null
          let moBody = null
          let trackedSideEl = null
          let trackedMenuEl = null
          let trackedFrameEl = null

          const applyClearance = () => {
            const px = measureLeftTitlebarClearance(rootEl)
            rootEl.style.setProperty('--dsh-sw-left-clearance', `${px}px`)
          }

          const syncObservers = () => {
            const probe = detectDockedSidebar(rootEl)
            const menuEl = document.querySelector('[data-windows-menu]')
            if (ro) {
              if (trackedSideEl && trackedSideEl !== probe.sidebarEl) {
                try { ro.unobserve(trackedSideEl) } catch {}
                trackedSideEl = null
              }
              if (probe.sidebarEl && trackedSideEl !== probe.sidebarEl) {
                try { ro.observe(probe.sidebarEl) } catch {}
                trackedSideEl = probe.sidebarEl
              }
              if (trackedMenuEl && trackedMenuEl !== menuEl) {
                try { ro.unobserve(trackedMenuEl) } catch {}
                trackedMenuEl = null
              }
              if (menuEl && trackedMenuEl !== menuEl) {
                try { ro.observe(menuEl) } catch {}
                trackedMenuEl = menuEl
              }
            }
            if (probe.frame && probe.frame !== trackedFrameEl && typeof MutationObserver !== 'undefined') {
              if (moFrame) moFrame.disconnect()
              trackedFrameEl = probe.frame
              moFrame = new MutationObserver(() => {
                syncObservers()
                applyClearance()
                if (
                  trackedFrameEl?.hasAttribute('data-animating') ||
                  trackedFrameEl?.hasAttribute('data-dragging')
                ) {
                  scheduleFollow()
                }
              })
              moFrame.observe(trackedFrameEl, {
                attributes: true,
                attributeFilter: [
                  'data-sidebar-collapsed',
                  'data-sidebar-drawer',
                  'data-rightbar-fullscreen',
                  'data-animating',
                  'data-dragging',
                ],
              })
            }
          }

          const scheduleFollow = () => {
            if (rafId) return
            let frames = 0
            const step = () => {
              rafId = 0
              applyClearance()
              frames += 1
              const activeAnim = Boolean(
                trackedFrameEl &&
                (trackedFrameEl.hasAttribute('data-animating') || trackedFrameEl.hasAttribute('data-dragging')),
              )
              if (activeAnim || frames < 18) {
                rafId = window.requestAnimationFrame(step)
              }
            }
            rafId = window.requestAnimationFrame(step)
          }

          if (typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(() => { applyClearance() })
          }

          if (typeof MutationObserver !== 'undefined') {
            moRoot = new MutationObserver(() => {
              syncObservers()
              applyClearance()
              scheduleFollow()
            })
            moRoot.observe(document.documentElement, {
              attributes: true,
              attributeFilter: [
                'data-windows-titlebar',
                'data-windows-sidebar-collapsed',
                'data-fullscreen',
                'data-platform',
                'lang',
              ],
            })
            if (document.body) {
              moBody = new MutationObserver(() => {
                const menuEl = document.querySelector('[data-windows-menu]')
                if (menuEl !== trackedMenuEl) {
                  syncObservers()
                  applyClearance()
                }
              })
              moBody.observe(document.body, { childList: true })
            }
          }

          const onResize = () => {
            syncObservers()
            applyClearance()
          }
          window.addEventListener('resize', onResize, { passive: true })

          syncObservers()
          applyClearance()
          // Re-measure once after next frame in case preload menu mounts asynchronously
          const settleTimer = setTimeout(() => {
            syncObservers()
            applyClearance()
          }, 120)

          return () => {
            clearTimeout(settleTimer)
            if (rafId) window.cancelAnimationFrame(rafId)
            window.removeEventListener('resize', onResize)
            if (ro) ro.disconnect()
            if (moRoot) moRoot.disconnect()
            if (moFrame) moFrame.disconnect()
            if (moBody) moBody.disconnect()
          }
        }, [isLeftAlignActive, snap.collapsed])

        const todayKey = data?.solar?.todayKey || data?.reminders?.todayKey || ''
        const fiveDayForecast = useMemo(() => {
          const raw = Array.isArray(data?.weather?.daily) ? data.weather.daily : []
          if (raw.length === 0) return []
          const idx = todayKey ? raw.findIndex(d => d.dateKey >= todayKey) : 0
          return raw.slice(idx >= 0 ? idx : 0, (idx >= 0 ? idx : 0) + 5)
        }, [data?.weather?.daily, todayKey])

        if (!data || !cfg || cfg.enabled === false) return null

        const scene = data.activeScene
        if (!scene) return null

        const heightMap = { compact: 56, standard: 78, immersive: 112 }
        const heightPx = heightMap[cfg.bannerHeight] || 112
        const isSolar = scene.kind === 'solar-term'
        const displaySolar = isSolar ? scene : (!data.preview ? data.solarBanner : null)
        const timeline = Array.isArray(data.timeline) ? data.timeline.slice(0, 2) : []
        const todaySlot = timeline[0] || null
        const tomorrowSlot = timeline[1] || null

        const triggerPreview = (payload) => {
          void fetchState('/preview', { method: 'POST', body: JSON.stringify(payload) })
        }

        const clearPreview = (e) => {
          if (e) e.stopPropagation()
          if (storeState.labAtmos) setStore({ labAtmos: null })
          if (data.preview) {
            void fetchState('/preview', { method: 'POST', body: JSON.stringify({ clear: true }) })
          }
        }

        const alignClass = cfg.pillPosition === 'left' ? ' align-left' : ''

        // Inline weather text for Today & Tomorrow directly visible without switching!
        const todayW = todaySlot?.weatherScene
        const tomorrowW = tomorrowSlot?.weatherScene
        const previewingTomorrowWeather =
          data.preview?.kind === 'weather' && Number(data.preview.dayOffset) === 1
        const previewingTodayWeather =
          data.preview?.kind === 'weather' && Number(data.preview.dayOffset) === 0

        const shownTodayLabel = previewingTodayWeather ? scene.weatherLabel : todayW?.weatherLabel
        const shownTodayIcon = previewingTodayWeather ? scene.icon : todayW?.icon
        const shownTodayTemp = previewingTodayWeather
          ? (scene.temp !== null && scene.temp !== undefined ? `${scene.temp}°` : (scene.tempRange || ''))
          : (todayW?.temp !== null && todayW?.temp !== undefined ? `${todayW.temp}°` : (todayW?.tempRange || ''))

        const shownTomorrowLabel = previewingTomorrowWeather ? scene.weatherLabel : tomorrowW?.weatherLabel
        const shownTomorrowIcon = previewingTomorrowWeather ? scene.icon : tomorrowW?.icon
        const shownTomorrowTemp = previewingTomorrowWeather
          ? (scene.tempRange || '')
          : (tomorrowW?.tempRange || '')

        const previewCare = (sc, realCare) => {
          const isPrecip = /rain|drizzle|thunder|snow/.test(sc.scene || '')
          return {
            needUmbrella: isPrecip,
            needScarf: Boolean(realCare?.needScarf),
            umbrellaTip: isPrecip ? `${sc.weatherLabel}，记得带伞` : '',
            scarfTip: realCare?.scarfTip || '',
          }
        }
        const shownTodayCare = previewingTodayWeather ? previewCare(scene, todaySlot?.care) : todaySlot?.care
        const shownTomorrowCare = previewingTomorrowWeather ? previewCare(scene, tomorrowSlot?.care) : tomorrowSlot?.care
        const remTop = data.reminders?.topBar || null
        const showRemSegment = cfg.showReminders !== false && remTop !== null

        if (snap.collapsed) {
          return h('div', { ref: overlayRootRef, className: 'dsh-sw-overlay-root', style: { pointerEvents: 'none' } },
            h('div', { className: `dsh-sw-bar-anchor${alignClass}` },
              h('button', {
                type: 'button',
                className: 'dsh-sw-collapsed-btn',
                onClick: () => setStore({ collapsed: false }),
                title: '展开窗台',
              },
                isSolar ? h(SolarTermEmblem, { termId: scene.termId, size: 15, dark: snap.dark })
                  : h(WeatherIcon, { type: scene.icon, size: 13 }),
                h('span', null, isSolar ? scene.headline : `${cfg.cityName} · ${shownTodayLabel || scene.title}`),
              ),
            ),
            h(DueReminderToastStack, {
              alerts: dueAlerts,
              dark: snap.dark,
              onDone: handleDueDone,
              onSnooze: handleDueSnooze,
              onTomorrow: handleDueTomorrow,
              onDismiss: dismissAlert,
            }),
          )
        }

        return h('div', { ref: overlayRootRef, className: 'dsh-sw-overlay-root', style: { pointerEvents: 'none' } },
          h(CanopyRenderer, {
            theme: cfg.canopyTheme || 'classic',
            intensity: cfg.canopyIntensity || 'balanced',
            windowFacing: cfg.windowFacing || 'south',
            atmos: snap.labAtmos || data.atmos || null,
            isLabActive: Boolean(snap.labAtmos),
            scene,
            heightPx,
            opacity: cfg.opacity ?? 0.90,
            dark: snap.dark,
            reducedMotion: Boolean(cfg.reducedMotion),
            sidebarCanopy: cfg.sidebarCanopy !== false,
          }),

          // Embedded ambient titlebar readout (Solar-Term + Weather locked in place; Reminders expand strictly rightward!)
          h('div', { className: `dsh-sw-bar-anchor${alignClass}` },
            h('div', { ref: barRef, className: 'dsh-sw-bar-grid' },
              h('div', { className: 'dsh-sw-bar-center' },
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-ambient',
                  'aria-expanded': activePop === 'weather' ? 'true' : 'false',
                  onClick: () => setActivePop(p => (p === 'weather' ? null : 'weather')),
                  title: '点击查看天气与节气详情',
                },
                  // 1) Solar Term block — seasonal emblem on the left + clean「今日 · 大雪节气」
                  displaySolar
                    ? h(React.Fragment, null,
                      h('span', { className: 'dsh-sw-ambient-solar' },
                        h(SolarTermEmblem, { termId: displaySolar.termId, size: 17, dark: snap.dark }),
                        h('span', { className: 'dsh-sw-term-title' },
                          displaySolar.dayOffset === 0
                            ? `今日 · ${displaySolar.termName}节气`
                            : displaySolar.dayOffset === 1
                              ? `明日 · ${displaySolar.termName}节气`
                              : `${displaySolar.termName}节气`,
                        ),
                      ),
                      cfg.showSecondaryInfo && (shownTodayLabel || shownTomorrowLabel)
                        ? h('span', { className: 'dsh-sw-hairline' })
                        : null,
                    )
                    : null,

                  // 2) City + Today & Tomorrow Weather directly embedded inline!
                  (!displaySolar || cfg.showSecondaryInfo) && (shownTodayLabel || shownTomorrowLabel)
                    ? h(React.Fragment, null,
                      h('span', { className: 'dsh-sw-city' }, cfg.cityName),
                      shownTodayLabel
                        ? h('span', {
                          className: `dsh-sw-day-inline${!isSolar && scene.dayOffset === 0 ? ' is-primary' : ''}`,
                        },
                          h('span', { className: 'dsh-sw-day-prefix' }, '今'),
                          h(WeatherIcon, { type: shownTodayIcon, size: 13 }),
                          h('span', null, shownTodayLabel),
                          shownTodayTemp ? h('span', { className: 'dsh-sw-day-temp' }, shownTodayTemp) : null,
                          h(CareBadges, { care: shownTodayCare, dark: snap.dark, size: 14 }),
                        )
                        : null,
                      shownTodayLabel && shownTomorrowLabel
                        ? h('span', { className: 'dsh-sw-dot-sep' }, '·')
                        : null,
                      shownTomorrowLabel
                        ? h('span', {
                          className: `dsh-sw-day-inline${!isSolar && scene.dayOffset === 1 ? ' is-primary' : ''}`,
                        },
                          h('span', { className: 'dsh-sw-day-prefix' }, '明'),
                          h(WeatherIcon, { type: shownTomorrowIcon, size: 13 }),
                          h('span', null, shownTomorrowLabel),
                          shownTomorrowTemp ? h('span', { className: 'dsh-sw-day-temp' }, shownTomorrowTemp) : null,
                          h(CareBadges, { care: shownTomorrowCare, dark: snap.dark, size: 14 }),
                        )
                        : null,
                    )
                    : null,
                ),
              ),

              // 3) Reminders & preview-reset sit in the right grid track — growing strictly rightward!
              (showRemSegment || data.preview || snap.labAtmos)
                ? h('div', { className: 'dsh-sw-bar-right' },
                  showRemSegment
                    ? h(React.Fragment, null,
                      h('span', { className: 'dsh-sw-hairline' }),
                      h(TopBarReminderTrigger, {
                        remindersData: data.reminders,
                        dark: snap.dark,
                        reducedMotion: Boolean(cfg.reducedMotion),
                        rotateSeconds: cfg.reminderRotateSeconds ?? 30,
                        expanded: activePop === 'reminders',
                        hasDuePulse: dueAlerts.length > 0,
                        onQuickComplete: handleTopQuickComplete,
                        onToggle: () => setActivePop(p => (p === 'reminders' ? null : 'reminders')),
                      }),
                    )
                    : null,
                  (data.preview || snap.labAtmos)
                    ? h('button', {
                      type: 'button',
                      className: 'dsh-sw-preview-reset',
                      onClick: clearPreview,
                      title: '退出预览/实验室，恢复实况模式',
                    }, '恢复自动')
                    : null,
                )
                : null,
            ),
          ),

          // Weather & Solar-Term Popover
          activePop === 'weather'
            ? h('div', { className: `dsh-sw-pop-wrap${alignClass}`, ref: popRef },
              h('div', { className: 'dsh-sw-popover', role: 'dialog', 'aria-label': '节气与天气详情' },
                h('div', { className: 'dsh-sw-pop-head' },
                  h('div', { style: { minWidth: 0 } },
                    h('div', { className: `dsh-sw-pop-headline ${isSolar ? 'is-solar' : ''}` },
                      isSolar ? h(SolarTermEmblem, { termId: scene.termId, size: 19, dark: snap.dark })
                        : h(WeatherIcon, { type: scene.icon, size: 15 }),
                      h('span', null, scene.headline),
                    ),
                    h('div', { className: 'dsh-sw-pop-meta' },
                      (isSolar
                        ? `${scene.subtitle}${scene.timeText ? ` · 交节 ${scene.dateKey.slice(5)} ${scene.timeText}` : ''}${scene.pentads ? ` · ${scene.pentads}` : ''}`
                        : `${cfg.cityName} · ${scene.reason}${scene.tempRange ? ` · ${scene.tempRange}` : ''}${scene.humidity !== null ? ` · 湿度 ${scene.humidity}%` : ''}`) +
                      (data.weather?.sourceLabel ? ` · ${data.weather.sourceLabel}` : '') +
                      (data.weather?.current?.aqi ? ` · AQI ${data.weather.current.aqi}${data.weather.current.aqiName ? ` ${data.weather.current.aqiName}` : ''}` : ''),
                    ),
                  ),
                  h('span', { className: 'dsh-sw-subtle-pill' },
                    scene.isPreview
                      ? (isSolar ? '预览中 · 节气' : '预览中 · 天气')
                      : (isSolar ? '节气景象' : '天气景象'),
                  ),
                ),

                // 2-Day Grid: 今天 / 明天 ONLY
                h('div', { className: 'dsh-sw-2day' },
                  timeline.map(day => h('div', { key: day.dateKey, className: 'dsh-sw-day-card' },
                    h('div', { className: 'dsh-sw-day-top' },
                      h('b', null, day.dayLabel),
                      h('span', null, day.dateKey.slice(5)),
                    ),
                    day.solarScene
                      ? h('button', {
                        type: 'button',
                        className: 'dsh-sw-day-chip is-solar',
                        onClick: () => triggerPreview({ kind: 'day', dayOffset: day.offset, prefer: 'solar-term' }),
                      },
                        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                          h(SolarTermEmblem, { termId: day.solarTerm.id, size: 14, dark: snap.dark }),
                          `${day.solarTerm.name}节气`,
                        ),
                      )
                      : null,
                    day.weatherScene
                      ? h('button', {
                        type: 'button',
                        className: 'dsh-sw-day-chip',
                        onClick: () => triggerPreview({ kind: 'day', dayOffset: day.offset, prefer: 'weather' }),
                      },
                        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                          h(WeatherIcon, { type: day.weatherScene.icon, size: 13 }),
                          day.weatherScene.weatherLabel,
                        ),
                        h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '3px' } },
                          h('span', { className: 'dsh-sw-muted', style: { fontVariantNumeric: 'tabular-nums' } },
                            day.weatherScene.tempRange || (day.weatherScene.temp !== null ? `${day.weatherScene.temp}°` : ''),
                          ),
                          h(CareBadges, { care: day.care, dark: snap.dark, size: 13 }),
                        ),
                      )
                      : h('span', { className: 'dsh-sw-muted' }, '加载中…'),
                  )),
                ),

                // 5-Day Forecast Micro-Strip (uses already-fetched 14-day data, zero extra network calls)
                fiveDayForecast.length > 0
                  ? h('div', { className: 'dsh-sw-5day', 'aria-label': '未来五日天气预报' },
                    fiveDayForecast.map((day, idx) => {
                      const parts = parseAnchorParts(day.dateKey)
                      const labelDow = idx === 0 && day.dateKey === todayKey
                        ? '今天'
                        : idx === 1 && day.dateKey === shiftDateKeyDays(todayKey, 1)
                          ? '明天'
                          : `周${WEEKDAYS_ZH[parts.dow]}`
                      return h('div', {
                        key: day.dateKey,
                        className: `dsh-sw-5day-item${day.dateKey === todayKey ? ' is-today' : ''}`,
                        title: `${day.dateKey} · ${day.label}${day.nightLabel && day.nightLabel !== day.label ? `转${day.nightLabel}` : ''} ${day.tempRange || ''}`,
                      },
                        h('span', { className: 'dsh-sw-5day-dow' }, labelDow),
                        h('span', {
                          style: {
                            color: snap.dark ? (day.accentDark || 'currentColor') : (day.accentLight || 'currentColor'),
                            display: 'inline-flex',
                          },
                        }, h(WeatherIcon, { type: day.icon, size: 14 })),
                        h('span', { className: 'dsh-sw-5day-lbl' }, day.label),
                        h('span', { className: 'dsh-sw-5day-temp' }, day.tempRange || '--'),
                      )
                    }),
                  )
                  : null,

                h('div', { className: 'dsh-sw-pop-foot' },
                  h('div', { className: 'dsh-sw-row', style: { gap: '4px' } },
                    h('button', {
                      type: 'button',
                      className: 'dsh-sw-btn ghost',
                      disabled: snap.loading,
                      onClick: () => { void fetchState('/refresh', { method: 'POST' }) },
                    }, snap.loading ? '刷新中…' : '刷新'),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sw-btn ghost',
                      onClick: () => { setActivePop(null); setModalState({ open: true, tab: 'weather' }) },
                    }, '换城市'),
                    h('button', {
                      type: 'button',
                      className: 'dsh-sw-btn ghost',
                      onClick: () => { setActivePop(null); setStore({ collapsed: true }) },
                    }, '收起'),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn solid',
                    onClick: () => { setActivePop(null); setModalState({ open: true, tab: 'weather' }) },
                  }, '画廊与设置'),
                ),
              ),
            )
            : null,

          // Monthly Reminders Overview Popover (Single click on top-bar reminder!)
          activePop === 'reminders'
            ? h('div', { className: `dsh-sw-pop-wrap${alignClass}`, ref: popRef },
              h(ReminderMonthPopover, {
                remindersData: data.reminders,
                weatherData: data.weather,
                solarTerms: data.solar?.yearTerms || [],
                caldavData: data.caldav,
                tagColorPalette: data.tagColorPalette,
                dark: snap.dark,
                onOpenSettingsTab: () => {
                  setActivePop(null)
                  setModalState({ open: true, tab: 'reminders' })
                },
              }),
            )
            : null,

          // Due-Time Non-Blocking Floating Toast Stack
          h(DueReminderToastStack, {
            alerts: dueAlerts,
            dark: snap.dark,
            onDone: handleDueDone,
            onSnooze: handleDueSnooze,
            onTomorrow: handleDueTomorrow,
            onDismiss: dismissAlert,
          }),

          // Full Settings & Gallery Modal (supports jumping straight to Weather or Reminders tab!)
          modalState.open
            ? h('div', {
              className: 'dsh-sw-modal-mask',
              onClick: (e) => { if (e.target === e.currentTarget) setModalState(s => ({ ...s, open: false })) },
            },
              h('div', { className: 'dsh-sw-modal-box', role: 'dialog', 'aria-label': '窗台 · 看天气 留便条' },
                h('div', { className: 'dsh-sw-modal-bar' },
                  h('div', { className: 'dsh-sw-modal-brand' },
                    h('span', { className: 'dsh-sw-modal-title' }, '窗台'),
                    h('span', { className: 'dsh-sw-modal-sub' }, '看天气 留便条'),
                  ),
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn ghost',
                    onClick: () => setModalState(s => ({ ...s, open: false })),
                  }, '关闭'),
                ),
                h('div', { className: 'dsh-sw-modal-body' }, h(ControlPanel, { initialTab: modalState.tab, inModal: true })),
              ),
            )
            : null,
        )
      }

      // -----------------------------------------------------------------------
      // Universal CalDAV Calendar Sync Settings Card (QQ / 钉钉 / 飞书 / iCloud / 自定义)
      // -----------------------------------------------------------------------
      function CalDavSyncCard({ caldavData, onNotice }) {
        const providers = Array.isArray(caldavData?.providers) && caldavData.providers.length > 0
          ? caldavData.providers
          : [
            { id: 'qq', name: 'QQ 邮箱日历', serverUrl: 'https://dav.qq.com/', usernamePlaceholder: '例如 123456@qq.com', passwordLabel: '16 位授权码', guide: '' },
            { id: 'dingtalk', name: '钉钉日历', serverUrl: 'https://calendar.dingtalk.com/', usernamePlaceholder: '钉钉 CalDAV 专属用户名', passwordLabel: '专属同步密码', guide: '' },
            { id: 'feishu', name: '飞书日历', serverUrl: 'https://caldav.feishu.cn/', usernamePlaceholder: '飞书 CalDAV 专用账号', passwordLabel: '设备专用密码', guide: '' },
            { id: 'icloud', name: 'Apple iCloud', serverUrl: 'https://caldav.icloud.com/', usernamePlaceholder: 'Apple ID 邮箱', passwordLabel: 'App 专用密码', guide: '' },
            { id: 'custom', name: '自定义 CalDAV', serverUrl: '', usernamePlaceholder: 'CalDAV 用户名', passwordLabel: '密码 / 授权码', guide: '' },
          ]

        const [provider, setProvider] = useState(caldavData?.provider || 'qq')
        const [serverUrl, setServerUrl] = useState(caldavData?.serverUrl || 'https://dav.qq.com/')
        const [username, setUsername] = useState(caldavData?.username || '')
        const [password, setPassword] = useState('')
        const [calendarUrl, setCalendarUrl] = useState(caldavData?.calendarUrl || '')
        const [calendarName, setCalendarName] = useState(caldavData?.calendarName || '')
        const [calendars, setCalendars] = useState(caldavData?.discoveredCalendars || [])
        const [enabled, setEnabled] = useState(Boolean(caldavData?.enabled))
        const [syncScope, setSyncScope] = useState(caldavData?.syncScope === 'all' ? 'all' : 'dsh-only')
        const [autoSyncMinutes, setAutoSyncMinutes] = useState(Number(caldavData?.autoSyncMinutes ?? 5))
        const [discovering, setDiscovering] = useState(false)
        const [saving, setSaving] = useState(false)
        const [syncing, setSyncing] = useState(false)
        const [localErr, setLocalErr] = useState('')
        const [localMsg, setLocalMsg] = useState('')
        const [expanded, setExpanded] = useState(false)

        useEffect(() => {
          if (!caldavData) return
          if (Array.isArray(caldavData.discoveredCalendars) && caldavData.discoveredCalendars.length > 0 && calendars.length === 0) {
            setCalendars(caldavData.discoveredCalendars)
          }
        }, [caldavData?.discoveredCalendars])

        const activePreset = providers.find(p => p.id === provider) || providers[0]
        const hasSavedPwd = Boolean(caldavData?.hasPassword)

        const selectProvider = (nextId) => {
          setProvider(nextId)
          setLocalErr('')
          setLocalMsg('')
          const preset = providers.find(p => p.id === nextId)
          if (preset && preset.serverUrl) {
            setServerUrl(preset.serverUrl)
          }
          setCalendarUrl('')
          setCalendarName('')
          setCalendars([])
        }

        const doDiscover = async () => {
          setLocalErr('')
          setLocalMsg('')
          if (!serverUrl.trim()) { setLocalErr('请先填写服务器地址'); return }
          if (!username.trim()) { setLocalErr('请先填写用户名'); return }
          if (!password.trim() && !hasSavedPwd) { setLocalErr(`请填写${activePreset?.passwordLabel || '密码'}`); return }
          setDiscovering(true)
          try {
            const res = await callApi('/caldav/discover', {
              method: 'POST',
              body: JSON.stringify({
                serverUrl: serverUrl.trim(),
                username: username.trim(),
                password: password.trim() || undefined,
              }),
            })
            const found = Array.isArray(res?.calendars) ? res.calendars : []
            setCalendars(found)
            if (found.length > 0) {
              const keep = found.find(c => c.url === calendarUrl) || found[0]
              setCalendarUrl(keep.url)
              setCalendarName(keep.name)
              setLocalMsg(`连接成功！发现 ${found.length} 个日历，已选中「${keep.name}」`)
            }
          } catch (err) {
            setLocalErr(err instanceof Error ? err.message : String(err))
          } finally {
            setDiscovering(false)
          }
        }

        const doSave = async (syncNow = false) => {
          setLocalErr('')
          setLocalMsg('')
          setSaving(true)
          try {
            const picked = calendars.find(c => c.url === calendarUrl)
            const res = await callApi('/caldav/config', {
              method: 'POST',
              body: JSON.stringify({
                enabled: syncNow ? true : enabled,
                provider,
                serverUrl: serverUrl.trim(),
                username: username.trim(),
                password: password.trim() || undefined,
                calendarUrl: calendarUrl.trim(),
                calendarName: (picked?.name || calendarName || '').trim(),
                syncScope,
                autoSyncMinutes,
                syncNow,
              }),
            })
            if (syncNow) setEnabled(true)
            setPassword('')
            await fetchState('/state')
            if (res?.syncError) {
              setLocalErr(`配置已保存，但同步出错：${res.syncError}`)
            } else {
              const msg = syncNow ? 'CalDAV 配置已保存并完成双向同步' : 'CalDAV 同步配置已保存'
              setLocalMsg(msg)
              if (onNotice) onNotice(msg)
            }
          } catch (err) {
            setLocalErr(err instanceof Error ? err.message : String(err))
          } finally {
            setSaving(false)
          }
        }

        const doSyncNow = async () => {
          setLocalErr('')
          setLocalMsg('')
          setSyncing(true)
          try {
            const res = await fetchState('/caldav/sync', { method: 'POST' })
            const st = res?.syncStats
            const detail = st
              ? `上传 ${st.pushed} · 拉取 ${st.pulled}${st.merged ? ` · 合并 ${st.merged}` : ''}${st.deletedRemote + st.deletedLocal ? ` · 删除 ${st.deletedRemote + st.deletedLocal}` : ''}`
              : '已完成同步'
            setLocalMsg(`同步完成（${detail}）`)
            if (onNotice) onNotice(`CalDAV 日历同步完成：${detail}`)
          } catch (err) {
            setLocalErr(err instanceof Error ? err.message : String(err))
          } finally {
            setSyncing(false)
          }
        }

        const formatLastSync = (ts) => {
          if (!ts) return '尚未同步'
          const d = new Date(ts)
          const p = n => String(n).padStart(2, '0')
          return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
        }

        return h('div', { className: 'dsh-sw-card' },
          h('div', { className: 'dsh-sw-card-head' },
            h('div', { className: 'dsh-sw-row', style: { gap: '8px' } },
              h('span', null, '多端日历同步（通用 CalDAV）'),
              h('span', { className: 'dsh-sw-subtle-pill' },
                caldavData?.enabled
                  ? (caldavData?.syncing ? '同步中…' : `已开启 · ${formatLastSync(caldavData?.lastSyncAt)}`)
                  : '零服务器 · 多电脑与手机日历互通',
              ),
            ),
            h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
              caldavData?.enabled
                ? h('button', {
                  type: 'button',
                  className: 'dsh-sw-btn',
                  disabled: syncing || caldavData?.syncing,
                  onClick: doSyncNow,
                }, syncing || caldavData?.syncing ? '同步中…' : '立即同步')
                : null,
              h('button', {
                type: 'button',
                className: 'dsh-sw-btn ghost',
                onClick: () => setExpanded(v => !v),
              }, expanded ? '收起配置 ▴' : (caldavData?.enabled || caldavData?.username ? '展开配置 ▾' : '配置同步 ▾')),
            ),
          ),

          !expanded
            ? h('div', { className: 'dsh-sw-muted', style: { lineHeight: 1.55 } },
              caldavData?.lastSyncError
                ? h('span', { style: { color: 'var(--dsw-alias-state-error-primary, #c84b31)' } }, `上次同步错误：${caldavData.lastSyncError}`)
                : caldavData?.enabled
                  ? `已连接 ${activePreset?.name || 'CalDAV'}${caldavData?.calendarName ? ` · 日历「${caldavData.calendarName}」` : ''}${Number(caldavData?.autoSyncMinutes) > 0 ? ` · 每 ${caldavData.autoSyncMinutes} 分钟自动双向同步` : ' · 手动同步'}`
                  : '支持 QQ 邮箱日历、钉钉日历、飞书日历、Apple iCloud 与任意标准 CalDAV 服务；无需自建服务器，多台电脑与手机系统日历自动双向同步。',
            )
            : h(React.Fragment, null,
              // Provider preset pills
              h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
                providers.map(p => h('button', {
                  key: p.id,
                  type: 'button',
                  className: `dsh-sw-btn${provider === p.id ? ' active' : ''}`,
                  onClick: () => selectProvider(p.id),
                }, p.name)),
              ),

              activePreset?.guide
                ? h('div', { className: 'dsh-sw-ai-hint' }, activePreset.guide)
                : null,

              // Connection inputs
              h('div', { className: 'dsh-sw-row' },
                h('input', {
                  type: 'text',
                  className: 'dsh-sw-input',
                  style: { flex: '1 1 220px' },
                  placeholder: 'CalDAV 服务器地址（如 https://dav.qq.com/）',
                  value: serverUrl,
                  onChange: e => setServerUrl(e.target.value),
                }),
              ),
              h('div', { className: 'dsh-sw-row' },
                h('input', {
                  type: 'text',
                  className: 'dsh-sw-input',
                  style: { flex: '1 1 180px' },
                  placeholder: activePreset?.usernamePlaceholder || '用户名',
                  value: username,
                  onChange: e => setUsername(e.target.value),
                }),
                h('input', {
                  type: 'password',
                  className: 'dsh-sw-input',
                  style: { flex: '1 1 180px' },
                  placeholder: hasSavedPwd
                    ? `已保存${activePreset?.passwordLabel || '密码'}（留空保持不变）`
                    : (activePreset?.passwordLabel || '密码 / 授权码'),
                  value: password,
                  onChange: e => setPassword(e.target.value),
                }),
                h('button', {
                  type: 'button',
                  className: 'dsh-sw-btn',
                  disabled: discovering,
                  onClick: doDiscover,
                }, discovering ? '连接中…' : '测试连接并获取日历'),
              ),

              // Discovered calendar picker
              calendars.length > 0 || calendarUrl
                ? h('div', { className: 'dsh-sw-row' },
                  h('span', { className: 'dsh-sw-muted' }, '同步日历'),
                  calendars.length > 0
                    ? h('select', {
                      className: 'dsh-sw-input',
                      style: { flex: '1 1 220px' },
                      value: calendarUrl,
                      onChange: e => {
                        const u = e.target.value
                        setCalendarUrl(u)
                        const hit = calendars.find(c => c.url === u)
                        if (hit) setCalendarName(hit.name)
                      },
                    }, calendars.map(c => h('option', { key: c.url, value: c.url }, `${c.name} (${c.url})`)))
                    : h('input', {
                      type: 'text',
                      className: 'dsh-sw-input',
                      style: { flex: '1 1 220px' },
                      value: calendarUrl,
                      onChange: e => setCalendarUrl(e.target.value),
                      placeholder: '日历集合 URL（留空将在首次同步时自动选择主日历）',
                    }),
                )
                : null,

              // Sync switches & frequency
              h('div', { className: 'dsh-sw-setting-list' },
                h('div', { className: 'dsh-sw-setting-row' },
                  h('span', null, '启用 CalDAV 自动双向同步（凭证仅保存在本机）'),
                  h('button', {
                    type: 'button',
                    role: 'switch',
                    className: 'dsh-sw-switch',
                    'aria-checked': enabled ? 'true' : 'false',
                    onClick: () => setEnabled(v => !v),
                  }, h('span', { className: 'dsh-sw-switch-knob' })),
                ),
                h('div', { className: 'dsh-sw-setting-row' },
                  h('span', null, '同步范围'),
                  h('div', { className: 'dsh-sw-seg' },
                    [
                      { id: 'dsh-only', label: '仅同步本插件提醒' },
                      { id: 'all', label: '双向导入日历全部日程' },
                    ].map(opt => h('button', {
                      key: opt.id,
                      type: 'button',
                      className: syncScope === opt.id ? 'is-on' : '',
                      onClick: () => setSyncScope(opt.id),
                    }, opt.label)),
                  ),
                ),
                h('div', { className: 'dsh-sw-setting-row' },
                  h('span', null, '后台自动拉取间隔'),
                  h('div', { className: 'dsh-sw-seg' },
                    [
                      { v: 0, l: '仅手动' },
                      { v: 5, l: '5 分钟' },
                      { v: 15, l: '15 分钟' },
                      { v: 30, l: '30 分钟' },
                    ].map(opt => h('button', {
                      key: opt.v,
                      type: 'button',
                      className: autoSyncMinutes === opt.v ? 'is-on' : '',
                      onClick: () => setAutoSyncMinutes(opt.v),
                    }, opt.l)),
                  ),
                ),
              ),

              localErr || caldavData?.lastSyncError
                ? h('div', { className: 'dsh-sw-muted', style: { color: 'var(--dsw-alias-state-error-primary, #c84b31)' } },
                  localErr || `上次同步错误：${caldavData.lastSyncError}`,
                )
                : null,
              localMsg
                ? h('div', { className: 'dsh-sw-muted', style: { color: 'var(--dsw-alias-state-success-primary, #2e7d55)' } }, localMsg)
                : null,

              h('div', { className: 'dsh-sw-row', style: { justifyContent: 'space-between' } },
                h('span', { className: 'dsh-sw-muted' },
                  caldavData?.lastSyncAt ? `上次同步：${formatLastSync(caldavData.lastSyncAt)}` : '两台电脑登录同一日历账号即可自动互通',
                ),
                h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn',
                    disabled: saving,
                    onClick: () => { void doSave(false) },
                  }, saving ? '保存中…' : '仅保存配置'),
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn solid',
                    disabled: saving || syncing,
                    onClick: () => { void doSave(true) },
                  }, saving ? '同步中…' : '保存并立即同步'),
                ),
              ),
            ),
        )
      }

      // -----------------------------------------------------------------------
      // Reminders Management Tab (Master-Detail Split Workspace inside ControlPanel)
      // -----------------------------------------------------------------------
      function RemindersTab({ remindersData, weatherData, solarTerms = [], caldavData, tagColorPalette, dark = false, onNotice }) {
        const overview = remindersData?.monthOverview
        const items = remindersData?.items || []
        const overdueItems = remindersData?.overdueItems || []
        const categories = remindersData?.categories || DEFAULT_CATEGORIES
        const todayKey = remindersData?.todayKey || ''
        const todayParts = parseAnchorParts(todayKey)
        const weatherByDate = useMemo(() => buildWeatherDateMap(weatherData), [weatherData])

        const [viewMode, setViewMode] = useState('month') // 'month' | 'all'
        const [selectedDate, setSelectedDate] = useState('')
        const [activeCategory, setActiveCategory] = useState('')
        const [searchQuery, setSearchQuery] = useState('')
        const [editingTarget, setEditingTarget] = useState(null) // null | { id, dateKey }

        useEffect(() => {
          if (activeCategory && !categories.some(c => c.id === activeCategory)) {
            setActiveCategory('')
          }
        }, [categories, activeCategory])

        const year = overview?.year || new Date().getFullYear()
        const month = overview?.month || (new Date().getMonth() + 1)
        const totalDays = overview?.totalDays || 30
        const firstDow = overview?.firstDayOfWeek || 0
        const byDate = overview?.byDate || {}
        const occurrences = overview?.occurrences || []
        const isCurrentMonth = year === todayParts.year && month === todayParts.month

        const shiftMonth = (delta) => {
          let ny = year
          let nm = month + delta
          if (nm < 1) { nm = 12; ny -= 1 }
          if (nm > 12) { nm = 1; ny += 1 }
          setSelectedDate('')
          setEditingTarget(null)
          void fetchRemindersMonth(ny, nm)
        }

        const jumpToday = () => {
          setEditingTarget(null)
          setSelectedDate(todayKey)
          if (!isCurrentMonth) void fetchRemindersMonth(todayParts.year, todayParts.month)
        }

        const filteredByDate = useMemo(() => {
          if (!activeCategory) return byDate
          const next = {}
          for (const [dk, list] of Object.entries(byDate || {})) {
            const matched = list.filter(x => x.category === activeCategory)
            if (matched.length > 0) next[dk] = matched
          }
          return next
        }, [byDate, activeCategory])

        const filteredMonthOccs = useMemo(() => (
          activeCategory ? occurrences.filter(x => x.category === activeCategory) : occurrences
        ), [occurrences, activeCategory])

        const filteredOccs = selectedDate ? (filteredByDate[selectedDate] || []) : filteredMonthOccs
        const filteredItems = useMemo(() => {
          const byCat = activeCategory ? items.filter(x => x.category === activeCategory) : items
          const q = searchQuery.trim().toLowerCase()
          if (!q) return byCat
          return byCat.filter(x =>
            String(x.title || '').toLowerCase().includes(q) ||
            String(x.note || '').toLowerCase().includes(q) ||
            String(x.categoryLabel || '').toLowerCase().includes(q),
          )
        }, [items, activeCategory, searchQuery])

        const editingItem = editingTarget ? items.find(x => x.id === editingTarget.id) : null
        const editingCompleted = Boolean(
          editingItem && editingTarget?.dateKey && Array.isArray(editingItem.completedDates) &&
          editingItem.completedDates.includes(editingTarget.dateKey),
        )
        const selectedDateParts = selectedDate ? parseAnchorParts(selectedDate) : null
        const selectedDateWeather = selectedDate ? (weatherByDate?.[selectedDate] || null) : null

        return h(React.Fragment, null,
          // Unified Master-Detail Workspace Card
          h('div', { className: 'dsh-sw-rem-workspace' },
            // Compact Top Toolbar
            h('div', { className: 'dsh-sw-rem-toolbar' },
              h('div', { className: 'dsh-sw-row', style: { gap: '8px' } },
                h('div', { className: 'dsh-sw-seg' },
                  [
                    { id: 'month', label: '月历视图' },
                    { id: 'all', label: `全部规则 (${items.length})` },
                  ].map(opt => h('button', {
                    key: opt.id,
                    type: 'button',
                    className: viewMode === opt.id ? 'is-on' : '',
                    onClick: () => { setViewMode(opt.id); setEditingTarget(null) },
                  }, opt.label)),
                ),
                viewMode === 'month'
                  ? h('div', { className: 'dsh-sw-row', style: { gap: '2px' } },
                    h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: () => shiftMonth(-1), title: '上个月' }, '‹'),
                    h('span', { className: 'dsh-sw-cal-month' }, `${year}年${month}月`),
                    h('button', { type: 'button', className: 'dsh-sw-btn ghost', onClick: () => shiftMonth(1), title: '下个月' }, '›'),
                    (!isCurrentMonth || (selectedDate && selectedDate !== todayKey))
                      ? h('button', { type: 'button', className: 'dsh-sw-btn ghost', style: { padding: '2px 7px', fontSize: '11px' }, onClick: jumpToday }, '今天')
                      : null,
                  )
                  : (items.length > 6
                    ? h('input', {
                      type: 'search',
                      className: 'dsh-sw-rem-search',
                      placeholder: '搜索提醒或备注…',
                      value: searchQuery,
                      onChange: e => setSearchQuery(e.target.value),
                    })
                    : null),
              ),
              h('span', { className: 'dsh-sw-muted', style: { fontSize: '11px' } }, '支持聊天输入 /提醒 或自然语言直接记录'),
            ),

            // Category Filter Strip (with unified TagManagerPopover)
            h(CategoryFilterBar, {
              categories,
              activeCategory,
              onChange: setActiveCategory,
              dark,
              allItems: items,
              tagColorPalette,
              year,
              month,
              onNotice,
            }),

            // Master-Detail Split Body
            viewMode === 'month'
              ? h('div', { className: 'dsh-sw-rem-split' },
                // Left: Month Calendar Grid (always stays visible!)
                h('div', { style: { minWidth: 0 } },
                  h(MonthCalendarGrid, {
                    year,
                    month,
                    totalDays,
                    firstDayOfWeek: firstDow,
                    todayKey,
                    byDate: filteredByDate,
                    weatherByDate,
                    solarTerms,
                    selectedDate,
                    onSelectDate: (dk) => { setSelectedDate(prev => (prev === dk ? '' : dk)); setEditingTarget(null) },
                    dark,
                    large: true,
                  }),
                ),

                // Right: Matched-Height Agenda + Quick-Add / Auto-Save Inspector
                h('div', { className: 'dsh-sw-rem-side' },
                  editingItem
                    ? h(ReminderDetailEditor, {
                      item: editingItem,
                      occurrenceDate: editingTarget?.dateKey || '',
                      completed: editingCompleted,
                      todayKey,
                      categories,
                      dark,
                      showBack: true,
                      backLabel: selectedDate ? `返回 ${selectedDate.slice(5)}` : '返回日程列表',
                      onBack: () => setEditingTarget(null),
                      onToggleComplete: () => {
                        if (!editingTarget?.dateKey) return
                        void mutateReminderApi({
                          action: 'complete',
                          id: editingItem.id,
                          targetDate: editingTarget.dateKey,
                          year,
                          month,
                        })
                      },
                      onPatch: async (payload) => {
                        await mutateReminderApi({ action: 'update', ...payload, year, month })
                        if (payload.type === 'once' && payload.date && editingTarget) {
                          setEditingTarget({ id: editingItem.id, dateKey: payload.date })
                        }
                      },
                      onDelete: async (id) => {
                        const titleText = editingItem.title
                        await mutateReminderApi({ action: 'delete', id, year, month })
                        setEditingTarget(null)
                        onNotice(`已删除提醒「${titleText}」`)
                      },
                    })
                    : h(React.Fragment, null,
                      // Side Pane Header
                      h('div', { className: 'dsh-sw-rem-side-head' },
                        h('div', { className: 'dsh-sw-rem-side-title' },
                          selectedDate && selectedDateParts
                            ? h(React.Fragment, null,
                              h('span', null, `${selectedDateParts.month}月${selectedDateParts.day}日 周${WEEKDAYS_ZH[selectedDateParts.dow]}`),
                              selectedDate === todayKey ? h('span', { className: 'dsh-sw-subtle-pill' }, '今日') : null,
                              selectedDateWeather
                                ? h('span', {
                                  style: {
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '3px',
                                    fontSize: '11px',
                                    fontWeight: 400,
                                    color: dark ? (selectedDateWeather.accentDark || 'inherit') : (selectedDateWeather.accentLight || 'inherit'),
                                  },
                                },
                                  h(WeatherIcon, { type: selectedDateWeather.icon, size: 12 }),
                                  selectedDateWeather.tempRange || selectedDateWeather.label,
                                )
                                : null,
                            )
                            : h(React.Fragment, null,
                              h('span', null, `${month}月日程`),
                              h('span', { className: 'dsh-sw-subtle-pill' }, `待办 ${overview?.pendingCount ?? 0}/${overview?.totalCount ?? 0}`),
                            ),
                        ),
                        selectedDate
                          ? h('button', {
                            type: 'button',
                            className: 'dsh-sw-btn ghost',
                            style: { padding: '2px 7px', fontSize: '11px' },
                            onClick: () => setSelectedDate(''),
                          }, '全月')
                          : null,
                      ),

                      // Overdue recovery banner (past 7 days missed once-items)
                      h(OverdueBanner, { overdueItems, todayKey, year, month, dark, onNotice }),

                      // Side Pane Agenda List (Pending on top, Completed gently collapsible)
                      h(AgendaOccurrenceList, {
                        occurrences: filteredOccs,
                        selectedDate,
                        year,
                        month,
                        dark,
                        listClassName: 'dsh-sw-rem-side-list',
                        emptyPrimary: selectedDate ? `${selectedDate.slice(5)} 暂无提醒` : `${year}年${month}月暂无符合条件的提醒`,
                        emptySecondary: '在下方直接输入即可快速添加',
                        onSelectOcc: setEditingTarget,
                      }),

                      // Pinned Quick-Add Composer at bottom of Right Pane
                      h(QuickReminderComposer, {
                        selectedDate,
                        todayKey,
                        categories,
                        activeCategory,
                        year,
                        month,
                        dark,
                        onAdded: (plan, created) => {
                          if (activeCategory && created?.category && created.category !== activeCategory) {
                            setActiveCategory('')
                          }
                          onNotice(plan.newCategoryLabel
                            ? `已新建标签「${plan.newCategoryLabel}」并添加提醒「${plan.title}」`
                            : `已添加提醒「${plan.title}」`)
                          if (selectedDate && plan.type === 'once' && plan.date && plan.date !== selectedDate) {
                            const prefixYm = `${year}-${String(month).padStart(2, '0')}-`
                            setSelectedDate(plan.date.startsWith(prefixYm) ? plan.date : '')
                          }
                        },
                      }),
                    ),
                ),
              )
              : h('div', { className: 'dsh-sw-rem-split' },
                // All Rules View — Left: Rules List + Quick-Add
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0 } },
                  h('div', { className: 'dsh-sw-rem-side-list', style: { maxHeight: '360px' } },
                    filteredItems.length === 0
                      ? h('div', { className: 'dsh-sw-rem-side-empty' },
                        h('span', null, '暂无符合条件的提醒规则'),
                        h('span', { style: { fontSize: '11px', opacity: 0.78 } }, '在下方输入或对话中使用 /提醒 即可创建'),
                      )
                      : filteredItems.map(item => h('div', {
                        key: item.id,
                        className: `dsh-sw-rem-row${editingItem?.id === item.id ? ' is-selected' : ''}`,
                      },
                        h('button', {
                          type: 'button',
                          role: 'switch',
                          className: 'dsh-sw-switch',
                          'aria-checked': item.enabled ? 'true' : 'false',
                          title: item.enabled ? '点击暂停' : '点击启用',
                          onClick: () => { void mutateReminderApi({ action: 'toggle', id: item.id, year, month }) },
                        }, h('span', { className: 'dsh-sw-switch-knob' })),
                        h('div', {
                          className: 'dsh-sw-rem-body',
                          onClick: () => setEditingTarget({ id: item.id, dateKey: item.date || item.nextDate || todayKey }),
                        },
                          h('div', { className: 'dsh-sw-row', style: { gap: '5px', flexWrap: 'nowrap' } },
                            h(CategoryPill, { item, dark }),
                            h('div', { className: 'dsh-sw-rem-name', style: item.enabled ? undefined : { opacity: 0.5 } }, item.title),
                          ),
                          h('div', { className: 'dsh-sw-rem-sub' },
                            h('span', null, item.ruleLabel),
                            item.time ? h('span', null, item.time) : null,
                            item.leadDays > 0 ? h('span', null, `提前 ${item.leadDays} 天`) : null,
                            item.nextDate ? h('span', null, `下次 ${item.nextDate}`) : h('span', null, '已过期'),
                            item.source === 'ai' ? h('span', null, 'AI') : null,
                          ),
                        ),
                        h('span', { className: 'dsh-sw-rem-chevron' }, '›'),
                      )),
                  ),
                  h(QuickReminderComposer, {
                    selectedDate: todayKey,
                    todayKey,
                    categories,
                    activeCategory,
                    year,
                    month,
                    dark,
                    onAdded: (plan, created) => {
                      if (activeCategory && created?.category && created.category !== activeCategory) {
                        setActiveCategory('')
                      }
                      onNotice(plan.newCategoryLabel
                        ? `已新建标签「${plan.newCategoryLabel}」并添加提醒「${plan.title}」`
                        : `已添加提醒「${plan.title}」`)
                    },
                  }),
                ),

                // All Rules View — Right: Live Detail Inspector
                h('div', { className: 'dsh-sw-rem-side' },
                  editingItem
                    ? h(ReminderDetailEditor, {
                      item: editingItem,
                      occurrenceDate: editingTarget?.dateKey || '',
                      completed: editingCompleted,
                      todayKey,
                      categories,
                      dark,
                      showBack: false,
                      onBack: () => setEditingTarget(null),
                      onPatch: async (payload) => {
                        await mutateReminderApi({ action: 'update', ...payload, year, month })
                      },
                      onDelete: async (id) => {
                        const titleText = editingItem.title
                        await mutateReminderApi({ action: 'delete', id, year, month })
                        setEditingTarget(null)
                        onNotice(`已删除提醒「${titleText}」`)
                      },
                    })
                    : h('div', { className: 'dsh-sw-rem-side-empty' },
                      h('span', null, '点击左侧任意提醒规则'),
                      h('span', { style: { fontSize: '11px', opacity: 0.78 } }, '可在此即时调整日期、时间、重复周期、分类与备注'),
                    ),
                ),
              ),
          ),

          // Universal CalDAV Multi-Device Sync Card (compact collapsible footer card)
          h(CalDavSyncCard, { caldavData, onNotice }),
        )
      }

      // -----------------------------------------------------------------------
      // Weather Lab Panel — continuous physics tuner for 「临窗」
      // -----------------------------------------------------------------------
      const LAB_WIND_DIRS = [
        { deg: 0, label: '北风' },
        { deg: 45, label: '东北风' },
        { deg: 90, label: '东风' },
        { deg: 135, label: '东南风' },
        { deg: 180, label: '南风' },
        { deg: 225, label: '西南风' },
        { deg: 270, label: '西风' },
        { deg: 315, label: '西北风' },
      ]

      function formatRainGrade(r) {
        if (r <= 0.05) return '无雨'
        if (r < 0.8) return `${r.toFixed(1)} mm/h · 毛毛雨`
        if (r < 2.6) return `${r.toFixed(1)} mm/h · 小雨`
        if (r < 8.1) return `${r.toFixed(1)} mm/h · 中雨`
        if (r < 16) return `${r.toFixed(1)} mm/h · 大雨`
        return `${r.toFixed(0)} mm/h · 暴雨`
      }

      function formatSunAltLabel(alt) {
        if (alt < -6) return `${Math.round(alt)}° · 夜晚`
        if (alt < 10) return `${Math.round(alt)}° · 晨昏琥珀`
        if (alt < 32) return `${Math.round(alt)}° · 斜阳暖光`
        return `${Math.round(alt)}° · 朗日高照`
      }

      function formatSunAzLabel(az) {
        if (az < 145) return `${Math.round(az)}° · 东偏南（左照）`
        if (az > 215) return `${Math.round(az)}° · 西偏南（右照）`
        return `${Math.round(az)}° · 正南（顶照）`
      }

      function msToBeaufortClient(ms) {
        const v = Number(ms)
        if (!Number.isFinite(v) || v <= 0) return 0
        return Math.max(0, Math.min(12, Math.pow(v / 0.836, 2 / 3)))
      }

      function beaufortToMsClient(b) {
        const lv = Math.max(0, Math.min(12, Number(b) || 0))
        return Math.round(0.836 * Math.pow(lv, 1.5) * 10) / 10
      }

      function WeatherLabPanel({ baseAtmos, labAtmos, theme, onApplyLab, onResetLab }) {
        const active = labAtmos || baseAtmos || LINCHUANG_LAB_PRESETS[0].atmos
        const rainRate = Number(active.rainRate ?? 0)
        const windSpeed = Number(active.windSpeed ?? 2.2)
        const beaufort = Math.round(msToBeaufortClient(windSpeed))
        const windDir = Number(active.windDir ?? 90)
        const windDirLabel = LAB_WIND_DIRS[Math.round((((windDir % 360) + 360) % 360) / 45) % 8]?.label || `${Math.round(windDir)}°`
        const sunAlt = Number(active.sun?.altitude ?? 26)
        const sunAz = Number(active.sun?.azimuth ?? 135)
        const cloudCover = Number(active.cloudCover ?? 20)

        const patchLab = (patch) => {
          const next = {
            ...active,
            ...patch,
            sun: { ...(active.sun || { altitude: 26, azimuth: 135 }), ...(patch.sun || {}) },
            moon: { ...(active.moon || { phase: 0.25, illumination: 0.5 }), ...(patch.moon || {}) },
          }
          onApplyLab(next)
        }

        return h('div', { className: 'dsh-sw-lab' },
          h('div', { className: 'dsh-sw-lab-head' },
            h('span', { className: 'dsh-sw-muted' },
              labAtmos
                ? '实验室实时调试中 · 拖动滑杆即刻观察物理变化'
                : (theme === 'linchuang'
                  ? '选择下方场景样片或拖动滑杆，体验连续物理天幕'
                  : '点选样片或拖动滑杆将自动切换至「临窗」主题试看'),
            ),
            labAtmos
              ? h('button', {
                type: 'button',
                className: 'dsh-sw-btn',
                onClick: onResetLab,
              }, '恢复实况天气')
              : null,
          ),
          h('div', { className: 'dsh-sw-lab-presets' },
            LINCHUANG_LAB_PRESETS.map(p => {
              const isMatch = Boolean(labAtmos) &&
                Math.abs((labAtmos.rainRate || 0) - p.atmos.rainRate) < 0.25 &&
                Math.abs((labAtmos.windSpeed || 0) - p.atmos.windSpeed) < 0.6 &&
                Math.abs((labAtmos.sun?.altitude ?? 0) - p.atmos.sun.altitude) < 3
              return h('button', {
                key: p.id,
                type: 'button',
                className: `dsh-sw-lab-chip${isMatch ? ' is-active' : ''}`,
                onClick: () => onApplyLab({ ...p.atmos, sun: { ...p.atmos.sun }, moon: { ...p.atmos.moon } }),
              }, p.label)
            }),
          ),
          h('div', { className: 'dsh-sw-lab-grid' },
            h('div', { className: 'dsh-sw-lab-ctrl' },
              h('div', { className: 'dsh-sw-lab-ctrl-top' },
                h('span', null, '降水率'),
                h('span', { className: 'dsh-sw-lab-ctrl-val' }, formatRainGrade(rainRate)),
              ),
              h('input', {
                type: 'range',
                className: 'dsh-sw-lab-range',
                min: '0',
                max: '35',
                step: '0.5',
                value: String(Math.min(35, rainRate)),
                onChange: e => {
                  const r = Number(e.target.value)
                  patchLab({
                    rainRate: r,
                    snowRate: 0,
                    cloudCover: r > 0 ? Math.max(cloudCover, 88) : Math.min(cloudCover, 18),
                    visibility: r >= 16 ? 2400 : r >= 8 ? 5500 : r > 0 ? 10000 : 18000,
                    thunder: r >= 22,
                  })
                },
              }),
            ),
            h('div', { className: 'dsh-sw-lab-ctrl' },
              h('div', { className: 'dsh-sw-lab-ctrl-top' },
                h('span', null, '风力等级'),
                h('span', { className: 'dsh-sw-lab-ctrl-val' }, `${beaufort} 级 · ${windSpeed.toFixed(1)} m/s`),
              ),
              h('input', {
                type: 'range',
                className: 'dsh-sw-lab-range',
                min: '0',
                max: '12',
                step: '1',
                value: String(beaufort),
                onChange: e => {
                  const b = Number(e.target.value)
                  const ms = beaufortToMsClient(b)
                  patchLab({ windSpeed: ms, windGust: Math.round(ms * 1.45 * 10) / 10 })
                },
              }),
            ),
            h('div', { className: 'dsh-sw-lab-ctrl' },
              h('div', { className: 'dsh-sw-lab-ctrl-top' },
                h('span', null, '风向（来风）'),
                h('span', { className: 'dsh-sw-lab-ctrl-val' }, `${windDirLabel} (${Math.round(windDir)}°)`),
              ),
              h('input', {
                type: 'range',
                className: 'dsh-sw-lab-range',
                min: '0',
                max: '315',
                step: '45',
                value: String(Math.round((((windDir % 360) + 360) % 360) / 45) * 45 % 360),
                onChange: e => patchLab({ windDir: Number(e.target.value) }),
              }),
            ),
            h('div', { className: 'dsh-sw-lab-ctrl' },
              h('div', { className: 'dsh-sw-lab-ctrl-top' },
                h('span', null, '云量'),
                h('span', { className: 'dsh-sw-lab-ctrl-val' }, `${Math.round(cloudCover)}%`),
              ),
              h('input', {
                type: 'range',
                className: 'dsh-sw-lab-range',
                min: '0',
                max: '100',
                step: '5',
                value: String(Math.round(cloudCover)),
                onChange: e => patchLab({ cloudCover: Number(e.target.value) }),
              }),
            ),
            h('div', { className: 'dsh-sw-lab-ctrl' },
              h('div', { className: 'dsh-sw-lab-ctrl-top' },
                h('span', null, '太阳高度'),
                h('span', { className: 'dsh-sw-lab-ctrl-val' }, formatSunAltLabel(sunAlt)),
              ),
              h('input', {
                type: 'range',
                className: 'dsh-sw-lab-range',
                min: '-15',
                max: '65',
                step: '1',
                value: String(Math.max(-15, Math.min(65, Math.round(sunAlt)))),
                onChange: e => patchLab({ sun: { altitude: Number(e.target.value) } }),
              }),
            ),
            h('div', { className: 'dsh-sw-lab-ctrl' },
              h('div', { className: 'dsh-sw-lab-ctrl-top' },
                h('span', null, '太阳方位'),
                h('span', { className: 'dsh-sw-lab-ctrl-val' }, formatSunAzLabel(sunAz)),
              ),
              h('input', {
                type: 'range',
                className: 'dsh-sw-lab-range',
                min: '95',
                max: '265',
                step: '5',
                value: String(Math.max(95, Math.min(265, Math.round(sunAz)))),
                onChange: e => patchLab({ sun: { azimuth: Number(e.target.value) } }),
              }),
            ),
          ),
        )
      }

      // -----------------------------------------------------------------------
      // Minimalist Control Panel (Sidebar main & Modal) with Tabs
      // -----------------------------------------------------------------------
      function ControlPanel({ initialTab = 'reminders', inModal = false } = {}) {
        ensureStyles()
        const snap = useSolarWeatherStore()
        const [activeTab, setActiveTab] = useState(initialTab === 'weather' ? 'weather' : 'reminders')
        const [cityQuery, setCityQuery] = useState('')
        const [cityResults, setCityResults] = useState(null)
        const [searching, setSearching] = useState(false)
        const [locating, setLocating] = useState(false)
        const [notice, setNotice] = useState('')
        const [galleryOpen, setGalleryOpen] = useState(false)
        const [galleryTab, setGalleryTab] = useState('solar') // 'solar' | 'weather'

        useEffect(() => {
          if (initialTab === 'reminders' || initialTab === 'weather') {
            setActiveTab(initialTab)
          }
        }, [initialTab])

        const data = snap.data
        const cfg = data?.config
        const scene = data?.activeScene
        const weatherDayOffset = cfg?.weatherPreviewDay === 1 ? 1 : 0

        const updateConfig = useCallback(async (patch, msg) => {
          setNotice('')
          const res = await fetchState('/config', {
            method: 'POST',
            body: JSON.stringify(patch),
          })
          if (res && msg) setNotice(msg)
        }, [])

        const runPreview = useCallback(async (payload) => {
          setNotice('')
          await fetchState('/preview', {
            method: 'POST',
            body: JSON.stringify(payload),
          })
        }, [])

        const doSearchCity = useCallback(async (e) => {
          if (e) e.preventDefault()
          setSearching(true)
          try {
            const res = await callApi(`/cities?q=${encodeURIComponent(cityQuery.trim())}`)
            setCityResults(res.cities || [])
          } catch (err) {
            setNotice(`搜索失败：${err instanceof Error ? err.message : String(err)}`)
          } finally {
            setSearching(false)
          }
        }, [cityQuery])

        const doAutoLocate = useCallback(async () => {
          setLocating(true)
          setNotice('')
          try {
            const res = await fetchState('/locate', { method: 'POST', body: '{}' })
            if (res && res.located) setNotice(`已定位至 ${res.located.name}`)
          } finally {
            setLocating(false)
          }
        }, [])

        if (!data || !cfg) {
          return h('div', { className: 'dsh-sw-panel' },
            h('div', { className: 'dsh-sw-panel-inner' },
              !inModal
                ? h('div', { className: 'dsh-sw-panel-head' },
                  h('div', { className: 'dsh-sw-panel-brand' },
                    h('h1', { className: 'dsh-sw-panel-title' }, '窗台'),
                    h('p', { className: 'dsh-sw-panel-sub' }, '看天气 留便条'),
                  ),
                )
                : null,
              h('p', { className: 'dsh-sw-muted' }, snap.error ? `加载失败：${snap.error}` : '正在读取状态…'),
            ),
          )
        }

        const isSolar = scene?.kind === 'solar-term'
        const yearTerms = data.solar?.yearTerms || []
        const weatherScenes = data.allWeatherScenes || []
        const displayCities = cityResults || data.presetCities || []

        return h('div', { className: 'dsh-sw-panel' },
          h('div', { className: 'dsh-sw-panel-inner' },
            !inModal
              ? h('div', { className: 'dsh-sw-panel-head' },
                h('div', { className: 'dsh-sw-panel-brand' },
                  h('h1', { className: 'dsh-sw-panel-title' }, '窗台'),
                  h('p', { className: 'dsh-sw-panel-sub' }, '看天气 留便条'),
                ),
              )
              : null,
            // Clean single top bar: Tabs on left + utility actions on right
            h('div', { className: 'dsh-sw-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
              h('div', { className: 'dsh-sw-tabs', role: 'tablist', style: { flex: 1, marginBottom: 0 } },
                h('button', {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': activeTab === 'reminders' ? 'true' : 'false',
                  className: `dsh-sw-tab-btn${activeTab === 'reminders' ? ' is-active' : ''}`,
                  onClick: () => setActiveTab('reminders'),
                },
                  '事项提醒',
                  (data.reminders?.monthOverview?.pendingCount || 0) > 0
                    ? h('span', { className: 'dsh-sw-tab-count' }, data.reminders.monthOverview.pendingCount)
                    : null,
                ),
                h('button', {
                  type: 'button',
                  role: 'tab',
                  'aria-selected': activeTab === 'weather' ? 'true' : 'false',
                  className: `dsh-sw-tab-btn${activeTab === 'weather' ? ' is-active' : ''}`,
                  onClick: () => setActiveTab('weather'),
                }, '天时与天气'),
              ),
              h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
                activeTab === 'weather'
                  ? h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn',
                    disabled: snap.loading,
                    onClick: () => { void fetchState('/refresh', { method: 'POST' }) },
                  }, snap.loading ? '刷新中…' : '刷新天气')
                  : null,
                data.preview
                  ? h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn solid',
                    onClick: () => { void runPreview({ clear: true }) },
                  }, '恢复自动模式')
                  : null,
              ),
            ),

            notice ? h('div', { className: 'dsh-sw-muted', style: { color: 'var(--dsw-alias-state-success-primary)' } }, notice) : null,

            activeTab === 'reminders'
              ? h(RemindersTab, {
                remindersData: data.reminders,
                weatherData: data.weather,
                solarTerms: yearTerms,
                caldavData: data.caldav,
                tagColorPalette: data.tagColorPalette,
                dark: snap.dark,
                onNotice: setNotice,
              })
              : h(React.Fragment, null,
            // Current Status (clean, zero dev-only demo clutter)
            h('div', { className: 'dsh-sw-card' },
              h('div', { className: 'dsh-sw-card-head' },
                h('span', null, '当前顶部景象'),
                h('span', { className: 'dsh-sw-subtle-pill' },
                  scene?.isPreview
                    ? (isSolar ? '预览中 · 节气' : '预览中 · 天气')
                    : (isSolar ? '节气景象' : '天气景象'),
                ),
              ),
              scene
                ? h('div', { className: 'dsh-sw-row', style: { justifyContent: 'space-between' } },
                  h('div', null,
                    h('div', { style: { fontSize: '14.5px', fontWeight: 500, display: 'flex', alignItems: 'center', gap: '7px' } },
                      isSolar ? h(SolarTermEmblem, { termId: scene.termId, size: 19, dark: snap.dark }) : h(WeatherIcon, { type: scene.icon, size: 15 }),
                      scene.headline,
                      scene.subtitle ? h('span', { className: 'dsh-sw-muted' }, scene.subtitle) : null,
                    ),
                    h('div', { className: 'dsh-sw-muted', style: { marginTop: '4px' } }, scene.reason),
                  ),
                  data.solar?.nextTerm
                    ? h('span', { className: 'dsh-sw-subtle-pill', style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                      h(SolarTermEmblem, { termId: data.solar.nextTerm.id, size: 13, dark: snap.dark }),
                      `下一节气 · ${data.solar.nextTerm.name}（${data.solar.nextTerm.dateKey.slice(5)} ${data.solar.nextTerm.timeText}）`,
                    )
                    : null,
                )
                : null,
            ),

            // City Selection
            h('div', { className: 'dsh-sw-card' },
              h('div', { className: 'dsh-sw-card-head' },
                h('span', null, `城市 · ${cfg.cityName}`),
                h('span', { className: 'dsh-sw-muted' },
                  data.weather?.current
                    ? `实况 ${data.weather.current.label} ${data.weather.current.temp ?? '--'}°C · 湿度 ${data.weather.current.humidity ?? '--'}%` +
                      (data.weather.current.aqi ? ` · AQI ${data.weather.current.aqi}${data.weather.current.aqiName ? ` ${data.weather.current.aqiName}` : ''}` : '') +
                      (data.weather.sourceLabel ? ` · ${data.weather.sourceLabel}` : '')
                    : `${cfg.latitude.toFixed(2)}, ${cfg.longitude.toFixed(2)}`,
                ),
              ),
              h('form', { className: 'dsh-sw-row', onSubmit: doSearchCity },
                h('input', {
                  type: 'text',
                  className: 'dsh-sw-input',
                  style: { flex: '1 1 200px' },
                  placeholder: '搜索城市名（如：上海、杭州、哈尔滨）…',
                  value: cityQuery,
                  onChange: e => setCityQuery(e.target.value),
                }),
                h('button', { type: 'submit', className: 'dsh-sw-btn', disabled: searching }, searching ? '搜索中…' : '搜索'),
                h('button', { type: 'button', className: 'dsh-sw-btn', disabled: locating, onClick: doAutoLocate }, locating ? '定位中…' : 'IP 定位'),
              ),
              h('div', { className: 'dsh-sw-city-chips' },
                displayCities.map(c => h('button', {
                  key: `${c.name}-${c.latitude}`,
                  type: 'button',
                  className: `dsh-sw-btn${cfg.cityName === c.name ? ' active' : ''}`,
                  onClick: () => {
                    void updateConfig({
                      cityMode: 'preset',
                      cityName: c.name,
                      province: c.province || '',
                      latitude: c.latitude,
                      longitude: c.longitude,
                      timezone: c.timezone || 'auto',
                    }, `已切换城市至 ${c.name}`)
                  },
                  title: c.region,
                }, c.name)),
              ),
            ),

            // Settings (Compact 2-Column Bento Grid + Master Header Switch + 3-in-1 Switch Strip)
            h('div', { className: 'dsh-sw-card' },
              h('div', { className: 'dsh-sw-card-head' },
                h('span', null, '外观与调度'),
                h('div', { className: 'dsh-sw-row', style: { gap: '8px' } },
                  h('span', { className: 'dsh-sw-muted' }, cfg.enabled ? '顶部天幕已开启' : '顶部天幕已关闭'),
                  h('button', {
                    type: 'button',
                    role: 'switch',
                    className: 'dsh-sw-switch',
                    'aria-checked': cfg.enabled ? 'true' : 'false',
                    'aria-label': '启用顶部窗台天幕',
                    onClick: () => { void updateConfig({ enabled: !cfg.enabled }) },
                  }, h('span', { className: 'dsh-sw-switch-knob' })),
                ),
              ),
              h('div', { className: `dsh-sw-pref-body${cfg.enabled ? '' : ' is-dimmed'}` },
                h('div', { className: 'dsh-sw-pref-grid' },
                  h('div', { className: 'dsh-sw-pref-tile' },
                    h('span', { className: 'dsh-sw-pref-label' }, '天幕主题'),
                    h('div', { className: 'dsh-sw-seg' },
                      [
                        { id: 'classic', label: '经典' },
                        { id: 'linchuang', label: '临窗' },
                      ].map(opt => h('button', {
                        key: opt.id,
                        type: 'button',
                        className: (cfg.canopyTheme || 'classic') === opt.id ? 'is-on' : '',
                        onClick: () => { void updateConfig({ canopyTheme: opt.id }, `天幕主题已切换为「${opt.label}」`) },
                      }, opt.label)),
                    ),
                  ),
                  h('div', { className: 'dsh-sw-pref-tile' },
                    h('span', { className: 'dsh-sw-pref-label' }, '氛围强度'),
                    h('div', { className: 'dsh-sw-seg' },
                      [
                        { id: 'subtle', label: '含蓄' },
                        { id: 'balanced', label: '适中' },
                        { id: 'rich', label: '浓郁' },
                      ].map(opt => h('button', {
                        key: opt.id,
                        type: 'button',
                        className: (cfg.canopyIntensity || 'balanced') === opt.id ? 'is-on' : '',
                        onClick: () => { void updateConfig({ canopyIntensity: opt.id }) },
                      }, opt.label)),
                    ),
                  ),
                  (cfg.canopyTheme === 'linchuang')
                    ? h('div', { className: 'dsh-sw-pref-tile is-full' },
                      h('span', { className: 'dsh-sw-pref-label-stack' },
                        h('span', { className: 'dsh-sw-pref-label' }, '窗户朝向'),
                        h('span', { className: 'dsh-sw-pref-subhint' }, '默认朝南 · 决定日光来向与斜风方向'),
                      ),
                      h('div', { className: 'dsh-sw-seg' },
                        [
                          { id: 'east', label: '东' },
                          { id: 'south', label: '南' },
                          { id: 'west', label: '西' },
                          { id: 'north', label: '北' },
                        ].map(opt => h('button', {
                          key: opt.id,
                          type: 'button',
                          className: (cfg.windowFacing || 'south') === opt.id ? 'is-on' : '',
                          onClick: () => { void updateConfig({ windowFacing: opt.id }) },
                        }, opt.label)),
                      ),
                    )
                    : null,
                  h('div', { className: 'dsh-sw-pref-tile' },
                    h('span', { className: 'dsh-sw-pref-label' }, '天幕范围'),
                    h('div', { className: 'dsh-sw-seg' },
                      [
                        { id: 'compact', label: '轻盈' },
                        { id: 'standard', label: '标准' },
                        { id: 'immersive', label: '舒展' },
                      ].map(opt => h('button', {
                        key: opt.id,
                        type: 'button',
                        className: cfg.bannerHeight === opt.id ? 'is-on' : '',
                        onClick: () => { void updateConfig({ bannerHeight: opt.id }) },
                      }, opt.label)),
                    ),
                  ),
                  h('div', { className: 'dsh-sw-pref-tile' },
                    h('span', { className: 'dsh-sw-pref-label' }, '顶部文字对齐'),
                    h('div', { className: 'dsh-sw-seg' },
                      [
                        { id: 'center', label: '居中' },
                        { id: 'left', label: '靠左' },
                      ].map(opt => h('button', {
                        key: opt.id,
                        type: 'button',
                        className: cfg.pillPosition === opt.id ? 'is-on' : '',
                        onClick: () => { void updateConfig({ pillPosition: opt.id }) },
                      }, opt.label)),
                    ),
                  ),
                  h('div', { className: 'dsh-sw-pref-tile' },
                    h('span', { className: 'dsh-sw-pref-label' }, '节气显示时机'),
                    h('div', { className: 'dsh-sw-seg' },
                      [
                        { val: 0, label: '仅当天' },
                        { val: 1, label: '提前 1 天' },
                      ].map(opt => h('button', {
                        key: opt.val,
                        type: 'button',
                        className: Number(cfg.solarTermLeadDays) === opt.val ? 'is-on' : '',
                        onClick: () => { void updateConfig({ solarTermLeadDays: opt.val }) },
                      }, opt.label)),
                    ),
                  ),
                  h('div', { className: 'dsh-sw-pref-tile' },
                    h('span', { className: 'dsh-sw-pref-label' },
                      '天幕浓度',
                      h('span', { className: 'dsh-sw-pref-val' }, `${Math.round((cfg.opacity ?? 0.90) * 100)}%`),
                    ),
                    h('input', {
                      type: 'range',
                      className: 'dsh-sw-pref-range',
                      min: '0.3',
                      max: '1',
                      step: '0.05',
                      value: String(cfg.opacity ?? 0.90),
                      onChange: e => { void updateConfig({ opacity: Number(e.target.value) }) },
                    }),
                  ),
                  h('div', { className: 'dsh-sw-pref-tile is-full' },
                    h('span', { className: 'dsh-sw-pref-label-stack' },
                      h('span', { className: 'dsh-sw-pref-label' }, '天幕延伸至左侧边栏'),
                      h('span', { className: 'dsh-sw-pref-subhint' }, '轻盈覆盖侧栏，不遮挡聊天区'),
                    ),
                    h('button', {
                      type: 'button',
                      role: 'switch',
                      className: 'dsh-sw-switch',
                      'aria-checked': cfg.sidebarCanopy !== false ? 'true' : 'false',
                      'aria-label': '天幕延伸至左侧边栏',
                      onClick: () => { void updateConfig({ sidebarCanopy: cfg.sidebarCanopy === false }) },
                    }, h('span', { className: 'dsh-sw-switch-knob' })),
                  ),
                  h('div', { className: 'dsh-sw-pref-tile is-full' },
                    h('span', { className: 'dsh-sw-pref-label' }, '多条提醒轮播间隔'),
                    h('div', { className: 'dsh-sw-seg' },
                      [
                        { val: 0, label: '关闭' },
                        { val: 10, label: '10 秒' },
                        { val: 15, label: '15 秒' },
                        { val: 30, label: '30 秒' },
                        { val: 60, label: '60 秒' },
                      ].map(opt => h('button', {
                        key: opt.val,
                        type: 'button',
                        className: Number(cfg.reminderRotateSeconds ?? 30) === opt.val ? 'is-on' : '',
                        onClick: () => { void updateConfig({ reminderRotateSeconds: opt.val }) },
                      }, opt.label)),
                    ),
                  ),
                ),
                h('div', { className: 'dsh-sw-pref-toggles' },
                  h('div', { className: 'dsh-sw-pref-toggle-item' },
                    h('span', null, '节气显示今明天气'),
                    h('button', {
                      type: 'button',
                      role: 'switch',
                      className: 'dsh-sw-switch',
                      'aria-checked': cfg.showSecondaryInfo ? 'true' : 'false',
                      onClick: () => { void updateConfig({ showSecondaryInfo: !cfg.showSecondaryInfo }) },
                    }, h('span', { className: 'dsh-sw-switch-knob' })),
                  ),
                  h('div', { className: 'dsh-sw-pref-toggle-item' },
                    h('span', null, '顶栏显示事项提醒'),
                    h('button', {
                      type: 'button',
                      role: 'switch',
                      className: 'dsh-sw-switch',
                      'aria-checked': cfg.showReminders !== false ? 'true' : 'false',
                      onClick: () => { void updateConfig({ showReminders: cfg.showReminders === false }) },
                    }, h('span', { className: 'dsh-sw-switch-knob' })),
                  ),
                  h('div', { className: 'dsh-sw-pref-toggle-item' },
                    h('span', null, '到点系统通知'),
                    h('button', {
                      type: 'button',
                      role: 'switch',
                      className: 'dsh-sw-switch',
                      'aria-checked': cfg.desktopNotification !== false ? 'true' : 'false',
                      onClick: () => {
                        const nextVal = cfg.desktopNotification === false
                        if (nextVal && typeof Notification !== 'undefined' && Notification.permission === 'default') {
                          try { void Notification.requestPermission() } catch {}
                        }
                        void updateConfig({ desktopNotification: nextVal })
                      },
                    }, h('span', { className: 'dsh-sw-switch-knob' })),
                  ),
                  h('div', { className: 'dsh-sw-pref-toggle-item' },
                    h('span', null, '减弱动态（静态）'),
                    h('button', {
                      type: 'button',
                      role: 'switch',
                      className: 'dsh-sw-switch',
                      'aria-checked': cfg.reducedMotion ? 'true' : 'false',
                      onClick: () => { void updateConfig({ reducedMotion: !cfg.reducedMotion }) },
                    }, h('span', { className: 'dsh-sw-switch-knob' })),
                  ),
                ),
              ),
            ),

            // Unified Collapsible Scene Preview Gallery (24 Solar Terms | Weather Scenes | Weather Lab)
            h('div', { className: 'dsh-sw-card' },
              h('div', { className: 'dsh-sw-card-head' },
                h('div', { className: 'dsh-sw-row', style: { gap: '8px' } },
                  h('span', null, '景象预览画廊'),
                  (galleryOpen || Boolean(data.preview) || Boolean(snap.labAtmos))
                    ? h('div', { className: 'dsh-sw-seg' },
                      [
                        { id: 'solar', label: `二十四节气 (${yearTerms.length || 24})` },
                        { id: 'weather', label: `天气景象 (${weatherScenes.length})` },
                        { id: 'lab', label: '天气实验室' },
                      ].map(opt => h('button', {
                        key: opt.id,
                        type: 'button',
                        className: galleryTab === opt.id ? 'is-on' : '',
                        onClick: () => setGalleryTab(opt.id),
                      }, opt.label)),
                    )
                    : h('span', { className: 'dsh-sw-muted' }, `${yearTerms[0]?.year || ''} 年二十四节气、${weatherScenes.length} 种天气与临窗物理实验室`),
                ),
                h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
                  (galleryOpen || Boolean(data.preview) || Boolean(snap.labAtmos)) && galleryTab === 'weather'
                    ? h('div', { className: 'dsh-sw-seg' },
                      [
                        { off: 0, text: '今日' },
                        { off: 1, text: '明日' },
                      ].map(opt => h('button', {
                        key: opt.off,
                        type: 'button',
                        className: weatherDayOffset === opt.off ? 'is-on' : '',
                        onClick: () => {
                          void (async () => {
                            await updateConfig({ weatherPreviewDay: opt.off })
                            if (data.preview?.kind === 'weather') {
                              await runPreview({
                                ...data.preview,
                                dayOffset: opt.off,
                                reason: `手动预览 · ${opt.off === 0 ? '今日' : '明日'}天气景象（仅试看天幕，温度保留实况）`,
                              })
                            }
                          })()
                        },
                      }, opt.text)),
                    )
                    : null,
                  h('button', {
                    type: 'button',
                    className: 'dsh-sw-btn ghost',
                    onClick: () => setGalleryOpen(v => !v),
                  }, (galleryOpen || Boolean(data.preview) || Boolean(snap.labAtmos)) ? '收起画廊 ▴' : '展开试看 ▾'),
                ),
              ),
              (galleryOpen || Boolean(data.preview) || Boolean(snap.labAtmos))
                ? (galleryTab === 'lab'
                  ? h(WeatherLabPanel, {
                    baseAtmos: data.atmos || null,
                    labAtmos: snap.labAtmos || null,
                    theme: cfg.canopyTheme || 'classic',
                    onApplyLab: (nextAtmos) => {
                      setStore({ labAtmos: nextAtmos })
                      if ((cfg.canopyTheme || 'classic') !== 'linchuang') {
                        void updateConfig({ canopyTheme: 'linchuang' }, '已切换至「临窗」主题实时试看')
                      }
                    },
                    onResetLab: () => {
                      setStore({ labAtmos: null })
                    },
                  })
                  : galleryTab === 'solar'
                    ? h('div', { className: 'dsh-sw-grid-terms' },
                    yearTerms.map(term => {
                      const isActive = scene?.kind === 'solar-term' && scene?.termId === term.id
                      const isNear = term.dateKey === data.solar?.todayKey || term.dateKey === data.solar?.tomorrowKey
                      return h('button', {
                        key: term.id,
                        type: 'button',
                        className: `dsh-sw-term-btn${isActive ? ' is-active' : ''}`,
                        onClick: () => {
                          const offset = term.dateKey === data.solar?.todayKey ? 0
                            : term.dateKey === data.solar?.tomorrowKey ? 1 : null
                          void runPreview({
                            kind: 'solar-term',
                            termId: term.id,
                            dayOffset: offset,
                            reason: `${term.name}节气景象（${term.dateKey.slice(5)} ${term.timeText}）`,
                          })
                        },
                      },
                        h('div', { className: 'dsh-sw-term-top' },
                          h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px' } },
                            h(SolarTermEmblem, { termId: term.id, size: 15, dark: snap.dark }),
                            h('span', { className: 'dsh-sw-term-name' }, term.name),
                          ),
                          h('span', {
                            className: 'dsh-sw-term-date',
                            style: isNear ? { color: '#a64232', fontWeight: 500 } : undefined,
                          }, `${String(term.month).padStart(2, '0')}/${String(term.day).padStart(2, '0')}`),
                        ),
                        h('span', { className: 'dsh-sw-term-poetic' }, term.poetic),
                      )
                    }),
                  )
                  : h('div', { className: 'dsh-sw-grid-weather' },
                    weatherScenes.map(ws => {
                      const isActive = scene?.kind === 'weather' && scene?.scene === ws.id
                      return h('button', {
                        key: ws.id,
                        type: 'button',
                        className: `dsh-sw-weather-btn${isActive ? ' is-active' : ''}`,
                        onClick: () => {
                          void runPreview({
                            kind: 'weather',
                            sceneId: ws.id,
                            dayOffset: weatherDayOffset,
                            label: ws.label,
                            reason: `手动预览 · ${weatherDayOffset === 0 ? '今日' : '明日'}天气景象（仅试看天幕，温度保留实况）`,
                          })
                        },
                      },
                        h(WeatherIcon, { type: ws.icon, size: 14 }),
                        h('span', null, ws.label),
                      )
                    }),
                  ))
                : null,
            ),
              ),
          ),
        )
      }

      function BundleConfigView({ view } = {}) {
        const snap = useSolarWeatherStore()
        const scene = snap.data?.activeScene
        if (view === 'summary') {
          return h('span', null, scene ? `窗台 · ${scene.headline}` : '窗台 · 看天气 留便条')
        }
        return h(ControlPanel)
      }

      return {
        inject: ['slots'],
        apply(ctx) {
          ensureStyles()

          ctx.slots.inject('shell.overlay', () => ctx.slots.register({
            name: 'shell.overlay',
            id: 'dsh-solar-weather-top-banner',
            order: 15,
          }, TopBannerOverlay))

          ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
            name: 'sidebar.panellist',
            id: PANEL_ID,
            order: 45,
            label: '窗台',
          }, SidebarIcon))

          ctx.slots.inject('main', () => ctx.slots.register({
            name: 'main',
            key: PANEL_ID,
          }, ControlPanel))

          ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({
            name: 'plugins.bundle.config',
            key: '@local/dsh-solar-weather',
          }, BundleConfigView))

          // Register native Chinese `/提醒` slash trigger in DSH's chat input composer
          // Calls plugin HTTP `/solar-weather/remind-command` directly — zero LLM tokens,
          // no dependency on remote.commands, works under ANY model or proxy!
          if (typeof ctx.inject === 'function') {
            ctx.inject(['inputTriggers'], (cmdCtx) => {
              const inputTriggers = cmdCtx.get?.('inputTriggers') ?? cmdCtx.inputTriggers
              if (!inputTriggers || typeof inputTriggers.registerSource !== 'function') return

              const HINT = '如：明天早上6点起床看书 #生活 | 列表 | 完成 关键词 | 删除 关键词'
              const makeClaim = () => ({
                name: '提醒',
                token: '/提醒 ',
                hint: HINT,
                submit: async (args) => {
                  const res = await callApi('/remind-command', {
                    method: 'POST',
                    body: JSON.stringify({ rawInput: String(args || '').trim() }),
                  })
                  void fetchState('/state')
                  return {
                    kind: res?.kind === 'error' ? 'error' : 'success',
                    text: res?.text || '已记录到窗台',
                  }
                },
              })

              const matchesQuery = (q) => {
                const s = String(q || '').trim().toLowerCase()
                if (!s) return true
                return ['提醒', '提', '醒', '窗台', '便条', 'chuangtai', 'ct', 'biantiao', '日历', 'tixing', 'tx', 'remind', 'rili'].some(k => k.includes(s))
              }

              cmdCtx.effect(() => inputTriggers.registerSource({
                trigger: '/',
                name: 'chuangtai-remind',
                order: -1,
                candidates(_session, req) {
                  if (req?.position !== 'leading') return []
                  if (!matchesQuery(req?.query)) return []
                  return [{
                    name: '提醒',
                    label: '提醒',
                    description: '窗台（看天气 留便条）· 快速添加/查看/完成/删除提醒（零消耗，任意模型可用）',
                    hint: HINT,
                  }]
                },
                onPick(pick) {
                  if (pick?.candidate?.name !== '提醒') return undefined
                  return { claim: makeClaim() }
                },
                matchSpace(_session, token) {
                  if (token !== '/提醒') return undefined
                  return { claim: makeClaim() }
                },
                matchClaim(_session, token) {
                  if (token !== '/提醒') return undefined
                  return makeClaim()
                },
                matchEnter(_session, line) {
                  const trimmed = String(line || '').trim()
                  if (!trimmed.startsWith('/提醒')) return undefined
                  return { claim: makeClaim() }
                },
              }), 'solar-weather: chinese /提醒 slash trigger')
            })
          }
        },
      }
    },
  })
})()
