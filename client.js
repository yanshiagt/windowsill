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
  -webkit-mask-image: linear-gradient(to bottom, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.72) 42%, rgba(0,0,0,0.18) 76%, transparent 100%);
  mask-image: linear-gradient(to bottom, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.72) 42%, rgba(0,0,0,0.18) 76%, transparent 100%);
}

/* On Windows custom titlebar, cleanly yield right 148px to native Minimize/Maximize/Close buttons */
html[data-windows-titlebar] .dsh-sw-canopy {
  right: 148px;
  -webkit-mask-image:
    linear-gradient(to bottom, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.72) 42%, rgba(0,0,0,0.18) 76%, transparent 100%),
    linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,1) calc(100% - 96px), transparent 100%);
  -webkit-mask-composite: source-in;
  mask-image:
    linear-gradient(to bottom, rgba(0,0,0,0.96) 0%, rgba(0,0,0,0.72) 42%, rgba(0,0,0,0.18) 76%, transparent 100%),
    linear-gradient(to right, rgba(0,0,0,1) 0%, rgba(0,0,0,1) calc(100% - 96px), transparent 100%);
  mask-composite: intersect;
}

.dsh-sw-canopy canvas {
  display: block;
  width: 100%;
  height: 100%;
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

.dsh-sw-bar-anchor.align-left {
  justify-content: flex-start;
  padding-left: 280px;
}
@media (max-width: 1024px) {
  .dsh-sw-bar-anchor.align-left {
    padding-left: 72px;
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
.dsh-sw-pop-wrap.align-left {
  left: 280px;
  transform: none;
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
       * - 'coat' (长袖保暖外套 + 降温向下箭头): sudden cooling (>=3°C drop vs previous day)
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
        // Warm winter coat / jacket (clearly reads as "加衣服保暖"), with subtle icy ↓ arrow on sudden cooling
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
          h('svg', svgProps,
            h('path', {
              d: 'M9 4.2L4.6 7.2L2.6 13.8L5.8 14.9L7.4 10.4V19.6H16.6V10.4L18.2 14.9L21.4 13.8L19.4 7.2L15 4.2C13.8 5.8 10.2 5.8 9 4.2Z',
              fill: warm,
              fillOpacity: 0.22,
              stroke: warm,
              strokeWidth: 1.65,
            }),
            h('path', { d: 'M12 5.5V19.6', stroke: warm, strokeWidth: 1.3 }),
            h('path', { d: 'M9.3 4.8L12 8.2L14.7 4.8', stroke: warm, strokeWidth: 1.3 }),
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

          // ---- Weather scenes (crisp modern meteorology, zero traditional motifs) ----
          case 'weather-heavy-snow':
            return {
              mode: 'snow',
              count: 74,
              speedY: [0.85, 1.9],
              windX: 1.05,
              size: [1.0, 2.6],
              crystals: false,
              plumPetals: 0,
              moonGlow: false,
              windStreaks: true,
              color: dark ? '220, 236, 252' : '92, 128, 168',
            }
          case 'weather-light-snow':
            return {
              mode: 'snow',
              count: 34,
              speedY: [0.45, 1.05],
              windX: 0.35,
              size: [0.9, 2.1],
              crystals: false,
              plumPetals: 0,
              moonGlow: false,
              color: dark ? '214, 232, 248' : '104, 138, 174',
            }
          case 'weather-thunderstorm':
            return {
              mode: 'rain',
              count: 70,
              speedY: [5.0, 7.8],
              windX: -1.8,
              length: [13, 22],
              color: dark ? '176, 204, 242' : '74, 102, 146',
              lightning: true,
            }
          case 'weather-heavy-rain':
            return {
              mode: 'rain',
              count: 66,
              speedY: [4.6, 7.2],
              windX: -1.35,
              length: [12, 20],
              color: dark ? '158, 202, 238' : '66, 114, 158',
            }
          case 'weather-rain':
            return {
              mode: 'rain',
              count: 40,
              speedY: [3.2, 5.2],
              windX: -0.8,
              length: [9, 15],
              color: dark ? '160, 206, 236' : '74, 126, 166',
            }
          case 'weather-drizzle':
            return {
              mode: 'rain',
              count: 30,
              speedY: [2.0, 3.3],
              windX: -0.35,
              length: [6, 10],
              color: dark ? '168, 212, 228' : '86, 138, 158',
            }
          case 'weather-fog':
            return {
              mode: 'fog',
              count: 8,
              color: dark ? '178, 188, 202' : '134, 144, 156',
            }
          case 'weather-clear-day':
            return {
              mode: 'sun',
              count: 14,
              rays: 3,
              color: dark ? '238, 204, 118' : '212, 158, 72',
            }
          case 'weather-clear-night':
            return {
              mode: 'stars',
              count: 42,
              color: dark ? '216, 226, 248' : '102, 116, 172',
            }
          case 'weather-cloudy':
          case 'weather-overcast':
          default:
            return {
              mode: 'clouds',
              count: sceneKey === 'weather-overcast' ? 9 : 6,
              color: dark ? '180, 194, 212' : '124, 138, 156',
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
          ctx.moveTo(0, 0)
          ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r)
        }
        ctx.stroke()
        ctx.restore()
      }

      function drawPetal(ctx, x, y, r, rot, color, alpha) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(rot)
        ctx.globalAlpha = alpha
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.ellipse(0, 0, r * 1.1, r * 0.56, 0, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()
      }

      function drawLeaf(ctx, x, y, r, rot, color, alpha) {
        ctx.save()
        ctx.translate(x, y)
        ctx.rotate(rot)
        ctx.globalAlpha = alpha
        ctx.fillStyle = color
        ctx.beginPath()
        ctx.moveTo(-r, 0)
        ctx.quadraticCurveTo(0, -r * 0.72, r, 0)
        ctx.quadraticCurveTo(0, r * 0.72, -r, 0)
        ctx.fill()
        ctx.restore()
      }

      function SkyCanvas({ scene, heightPx, opacity, dark, reducedMotion }) {
        const canvasRef = useRef(null)

        useEffect(() => {
          const canvas = canvasRef.current
          if (!canvas || !scene) return
          const ctx = canvas.getContext('2d')
          if (!ctx) return

          const spec = scenePresetSpec(scene.scene, dark)
          const skyStops = dark
            ? (scene.skyDark || ['rgba(34, 52, 80, 0.36)', 'rgba(24, 34, 54, 0.10)'])
            : (scene.skyLight || ['rgba(186, 206, 228, 0.30)', 'rgba(218, 228, 240, 0.09)'])

          const prefersReduced = reducedMotion ||
            (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)

          let width = 0
          let height = heightPx
          let dpr = Math.min(window.devicePixelRatio || 1, 2)
          let particles = []
          let extras = []
          let flashAlpha = 0
          let nextFlashAt = performance.now() + 3400 + Math.random() * 5600
          let shootingStar = null
          let nextShootAt = performance.now() + 5500 + Math.random() * 7500

          const rand = (a, b) => a + Math.random() * (b - a)

          function seed() {
            particles = []
            extras = []
            const count = Math.max(10, Math.round((spec.count || 28) * Math.min(1.3, Math.max(0.7, width / 1200))))

            if (spec.mode === 'snow') {
              for (let i = 0; i < count; i++) {
                particles.push({
                  x: rand(0, width),
                  y: rand(-height * 0.2, height),
                  r: rand(spec.size[0], spec.size[1]),
                  vy: rand(spec.speedY[0], spec.speedY[1]),
                  vx: spec.windX + rand(-0.2, 0.25),
                  phase: rand(0, Math.PI * 2),
                  sway: rand(0.18, 0.6),
                  rot: rand(0, Math.PI * 2),
                  vrot: rand(-0.02, 0.02),
                  alpha: rand(0.24, 0.68),
                  isCrystal: spec.crystals && Math.random() < 0.3,
                })
              }
              if (spec.plumPetals) {
                for (let i = 0; i < spec.plumPetals; i++) {
                  extras.push({
                    x: rand(0, width),
                    y: rand(-16, height),
                    r: rand(2.1, 3.4),
                    vy: rand(0.28, 0.64),
                    vx: rand(0.2, 0.55),
                    rot: rand(0, Math.PI * 2),
                    vrot: rand(-0.03, 0.03),
                    phase: rand(0, Math.PI * 2),
                    color: i % 2 === 0 ? '#bd6264' : '#d28688',
                    alpha: rand(0.32, 0.56),
                  })
                }
              }
            } else if (spec.mode === 'rain') {
              for (let i = 0; i < count; i++) {
                particles.push({
                  x: rand(-30, width + 50),
                  y: rand(-height, height),
                  len: rand(spec.length[0], spec.length[1]),
                  vy: rand(spec.speedY[0], spec.speedY[1]),
                  vx: spec.windX + rand(-0.18, 0.18),
                  alpha: rand(0.18, 0.46),
                })
              }
              if (spec.softPetals) {
                for (let i = 0; i < spec.softPetals; i++) {
                  extras.push({
                    x: rand(0, width),
                    y: rand(-10, height),
                    r: rand(2.0, 3.0),
                    vy: rand(0.24, 0.54),
                    vx: rand(-0.3, 0.2),
                    rot: rand(0, Math.PI * 2),
                    vrot: rand(-0.025, 0.025),
                    phase: rand(0, Math.PI * 2),
                    color: i % 2 === 0 ? '#d8a0ae' : '#9cc8b2',
                    alpha: rand(0.28, 0.50),
                  })
                }
              }
            } else if (spec.mode === 'petals' || spec.mode === 'leaves') {
              for (let i = 0; i < count; i++) {
                particles.push({
                  x: rand(0, width),
                  y: rand(-16, height),
                  r: spec.osmanthus ? rand(1.4, 2.4) : rand(2.4, 4.6),
                  vy: rand(0.26, 0.72),
                  vx: rand(0.2, 0.65),
                  phase: rand(0, Math.PI * 2),
                  rot: rand(0, Math.PI * 2),
                  vrot: rand(-0.035, 0.035),
                  color: spec.colors[i % spec.colors.length],
                  alpha: rand(0.30, 0.60),
                })
              }
            } else if (spec.mode === 'frost' || spec.mode === 'fireflies' || spec.mode === 'sun' || spec.mode === 'stars') {
              for (let i = 0; i < count; i++) {
                particles.push({
                  x: rand(0, width),
                  y: rand(3, height * 0.88),
                  r: spec.mode === 'stars' ? rand(0.6, 1.5) : rand(1.0, 2.2),
                  vx: spec.mode === 'stars' ? 0 : rand(-0.16, 0.28),
                  vy: spec.mode === 'sun' ? rand(-0.16, -0.04) : spec.mode === 'frost' ? rand(0.10, 0.32) : rand(-0.12, 0.12),
                  phase: rand(0, Math.PI * 2),
                  twinkle: rand(0.012, 0.034),
                  alpha: rand(0.24, 0.64),
                })
              }
            } else {
              for (let i = 0; i < (spec.count || 7); i++) {
                particles.push({
                  x: rand(-120, width + 120),
                  y: rand(4, height * 0.6),
                  rx: rand(90, 210),
                  ry: rand(14, 34),
                  vx: rand(0.08, 0.24) * (i % 2 === 0 ? 1 : 0.65),
                  alpha: rand(0.08, 0.18),
                })
              }
            }
          }

          function resize() {
            const rect = canvas.getBoundingClientRect()
            width = Math.max(240, Math.round(rect.width || window.innerWidth))
            height = heightPx
            dpr = Math.min(window.devicePixelRatio || 1, 2)
            canvas.width = Math.round(width * dpr)
            canvas.height = Math.round(height * dpr)
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            seed()
          }

          function drawFrame(now, step) {
            ctx.clearRect(0, 0, width, height)

            // 1. Subtle desaturated sky wash
            const grad = ctx.createLinearGradient(0, 0, 0, height)
            grad.addColorStop(0, skyStops[0])
            grad.addColorStop(0.55, skyStops[1])
            grad.addColorStop(1, 'rgba(0, 0, 0, 0)')
            ctx.fillStyle = grad
            ctx.fillRect(0, 0, width, height)

            // 2. Delicate atmospheric glows
            if (spec.moonGlow) {
              const mx = width * 0.22
              const mg = ctx.createRadialGradient(mx, 10, 2, mx, 10, height * 1.1)
              mg.addColorStop(0, dark ? 'rgba(216, 232, 250, 0.12)' : 'rgba(255, 255, 255, 0.26)')
              mg.addColorStop(1, 'rgba(216, 232, 250, 0)')
              ctx.fillStyle = mg
              ctx.fillRect(0, 0, width, height)
            }
            if (spec.lanternGlow) {
              const lx = width * 0.78
              const lg = ctx.createRadialGradient(lx, 10, 2, lx, 10, height * 1.15)
              lg.addColorStop(0, dark ? 'rgba(236, 174, 92, 0.14)' : 'rgba(220, 152, 68, 0.12)')
              lg.addColorStop(1, 'rgba(236, 174, 92, 0)')
              ctx.fillStyle = lg
              ctx.fillRect(0, 0, width, height)
            }
            if (spec.mode === 'sun' || spec.sunbeams) {
              const rays = spec.rays || 3
              const pulse = 0.88 + 0.12 * Math.sin(now * 0.001)
              for (let i = 0; i < rays; i++) {
                const bx = width * (0.20 + i * (0.60 / Math.max(1, rays - 1)))
                const rg = ctx.createLinearGradient(bx, 0, bx + 42, height)
                rg.addColorStop(0, `rgba(${spec.color}, ${(dark ? 0.09 : 0.12) * pulse})`)
                rg.addColorStop(1, `rgba(${spec.color}, 0)`)
                ctx.fillStyle = rg
                ctx.beginPath()
                ctx.moveTo(bx - 16, 0)
                ctx.lineTo(bx + 22, 0)
                ctx.lineTo(bx + 72, height)
                ctx.lineTo(bx + 10, height)
                ctx.closePath()
                ctx.fill()
              }
            }

            if (spec.lightning && step) {
              if (now >= nextFlashAt) {
                flashAlpha = 0.22
                nextFlashAt = now + 4400 + Math.random() * 7000
              }
              if (flashAlpha > 0.008) {
                ctx.fillStyle = `rgba(216, 230, 250, ${flashAlpha})`
                ctx.fillRect(0, 0, width, height)
                flashAlpha *= 0.84
              }
            }

            // 3. Delicate micro-particles
            if (spec.mode === 'snow') {
              if (spec.windStreaks) {
                ctx.strokeStyle = `rgba(${spec.color}, ${dark ? 0.08 : 0.09})`
                ctx.lineWidth = 0.8
                const offset = (now * 0.06) % 260
                ctx.beginPath()
                for (let sx = -100 + offset; sx < width + 100; sx += 260) {
                  ctx.moveTo(sx, 7)
                  ctx.lineTo(sx + 48, 18)
                }
                ctx.stroke()
              }
              for (const p of particles) {
                if (step) {
                  p.phase += 0.018
                  p.x += p.vx + Math.sin(p.phase) * p.sway * 0.4
                  p.y += p.vy
                  p.rot += p.vrot
                  if (p.y > height + 6) { p.y = -4; p.x = rand(-15, width + 15) }
                  if (p.x > width + 10) p.x = -8
                  if (p.x < -12) p.x = width + 8
                }
                if (p.isCrystal) {
                  ctx.strokeStyle = `rgba(${spec.color}, ${p.alpha})`
                  ctx.lineWidth = 0.72
                  drawSnowCrystal(ctx, p.x, p.y, p.r, p.rot)
                } else {
                  ctx.fillStyle = `rgba(${spec.color}, ${p.alpha})`
                  ctx.beginPath()
                  ctx.arc(p.x, p.y, p.r * 0.56, 0, Math.PI * 2)
                  ctx.fill()
                }
              }
              for (const ep of extras) {
                if (step) {
                  ep.phase += 0.022
                  ep.x += ep.vx + Math.sin(ep.phase) * 0.4
                  ep.y += ep.vy
                  ep.rot += ep.vrot
                  if (ep.y > height + 8) { ep.y = -6; ep.x = rand(0, width) }
                  if (ep.x > width + 10) ep.x = -8
                }
                drawPetal(ctx, ep.x, ep.y, ep.r, ep.rot, ep.color, ep.alpha)
              }
            } else if (spec.mode === 'rain') {
              ctx.lineWidth = 0.8
              ctx.lineCap = 'round'
              for (const p of particles) {
                if (step) {
                  p.x += p.vx
                  p.y += p.vy
                  if (p.y > height + 10) { p.y = -p.len; p.x = rand(-15, width + 60) }
                  if (p.x < -20) p.x = width + 20
                }
                ctx.strokeStyle = `rgba(${spec.color}, ${p.alpha})`
                ctx.beginPath()
                ctx.moveTo(p.x, p.y)
                ctx.lineTo(p.x + p.vx * 1.4, p.y + p.len)
                ctx.stroke()
              }
              for (const ep of extras) {
                if (step) {
                  ep.phase += 0.024
                  ep.x += ep.vx + Math.sin(ep.phase) * 0.3
                  ep.y += ep.vy
                  ep.rot += ep.vrot
                  if (ep.y > height + 8) { ep.y = -6; ep.x = rand(0, width) }
                }
                drawPetal(ctx, ep.x, ep.y, ep.r, ep.rot, ep.color, ep.alpha)
              }
            } else if (spec.mode === 'petals' || spec.mode === 'leaves') {
              for (const p of particles) {
                if (step) {
                  p.phase += 0.022
                  p.x += p.vx + Math.sin(p.phase) * 0.48
                  p.y += p.vy
                  p.rot += p.vrot
                  if (p.y > height + 8) { p.y = -6; p.x = rand(-15, width) }
                  if (p.x > width + 12) p.x = -10
                }
                if (spec.mode === 'leaves' && !spec.osmanthus) {
                  drawLeaf(ctx, p.x, p.y, p.r, p.rot, p.color, p.alpha)
                } else {
                  drawPetal(ctx, p.x, p.y, p.r, p.rot, p.color, p.alpha)
                }
              }
            } else if (spec.mode === 'frost' || spec.mode === 'fireflies' || spec.mode === 'sun' || spec.mode === 'stars') {
              for (const p of particles) {
                if (step) {
                  p.phase += p.twinkle
                  p.x += p.vx
                  p.y += p.vy
                  if (p.y > height + 5) { p.y = -3; p.x = rand(0, width) }
                  if (p.y < -5) { p.y = height - 3; p.x = rand(0, width) }
                  if (p.x > width + 5) p.x = -3
                  if (p.x < -5) p.x = width + 3
                }
                const pulse = 0.4 + 0.6 * Math.sin(p.phase)
                const a = p.alpha * pulse
                ctx.fillStyle = `rgba(${spec.color}, ${a})`
                ctx.beginPath()
                ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
                ctx.fill()
                if (spec.mode === 'fireflies' || spec.mode === 'frost') {
                  ctx.fillStyle = `rgba(${spec.color}, ${a * 0.22})`
                  ctx.beginPath()
                  ctx.arc(p.x, p.y, p.r * 2.4, 0, Math.PI * 2)
                  ctx.fill()
                }
              }
              if (spec.mode === 'stars' && step) {
                if (!shootingStar && now >= nextShootAt) {
                  shootingStar = { x: rand(width * 0.25, width * 0.85), y: rand(5, 18), vx: -5.2, vy: 1.7, life: 1 }
                  nextShootAt = now + 8000 + Math.random() * 9000
                }
                if (shootingStar) {
                  ctx.strokeStyle = `rgba(${spec.color}, ${shootingStar.life * 0.65})`
                  ctx.lineWidth = 1.0
                  ctx.beginPath()
                  ctx.moveTo(shootingStar.x, shootingStar.y)
                  ctx.lineTo(shootingStar.x - shootingStar.vx * 4.5, shootingStar.y - shootingStar.vy * 4.5)
                  ctx.stroke()
                  shootingStar.x += shootingStar.vx
                  shootingStar.y += shootingStar.vy
                  shootingStar.life -= 0.045
                  if (shootingStar.life <= 0) shootingStar = null
                }
              }
            } else {
              for (const c of particles) {
                if (step) {
                  c.x += c.vx
                  if (c.x - c.rx > width + 30) c.x = -c.rx - 15
                }
                const cg = ctx.createRadialGradient(c.x, c.y, 4, c.x, c.y, c.rx)
                cg.addColorStop(0, `rgba(${spec.color}, ${c.alpha})`)
                cg.addColorStop(1, `rgba(${spec.color}, 0)`)
                ctx.fillStyle = cg
                ctx.beginPath()
                ctx.ellipse(c.x, c.y, c.rx, c.ry, 0, 0, Math.PI * 2)
                ctx.fill()
              }
            }
          }

          resize()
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
            if (rafId !== null) cancelAnimationFrame(rafId)
            window.removeEventListener('resize', onResize)
          }
        }, [scene?.scene, heightPx, dark, reducedMotion])

        return h('div', {
          className: 'dsh-sw-canopy',
          style: { height: `${heightPx}px`, opacity },
          'aria-hidden': true,
        }, h('canvas', { ref: canvasRef }))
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
        const heightPx = heightMap[cfg.bannerHeight] || 78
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
          void fetchState('/preview', { method: 'POST', body: JSON.stringify({ clear: true }) })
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
          ? (scene.temp !== null ? `${scene.temp}°` : scene.tempRange)
          : (todayW?.temp !== null && todayW?.temp !== undefined ? `${todayW.temp}°` : (todayW?.tempRange || ''))

        const shownTomorrowLabel = previewingTomorrowWeather ? scene.weatherLabel : tomorrowW?.weatherLabel
        const shownTomorrowIcon = previewingTomorrowWeather ? scene.icon : tomorrowW?.icon
        const shownTomorrowTemp = previewingTomorrowWeather
          ? (scene.tempRange || '')
          : (tomorrowW?.tempRange || '')

        const previewCare = (sc) => {
          const isPrecip = /rain|drizzle|thunder|snow/.test(sc.scene || '')
          return {
            needUmbrella: isPrecip,
            needScarf: false,
            umbrellaTip: isPrecip ? `${sc.weatherLabel}，记得带伞` : '',
            scarfTip: '',
          }
        }
        const shownTodayCare = previewingTodayWeather ? previewCare(scene) : todaySlot?.care
        const shownTomorrowCare = previewingTomorrowWeather ? previewCare(scene) : tomorrowSlot?.care
        const remTop = data.reminders?.topBar || null
        const showRemSegment = cfg.showReminders !== false && remTop !== null

        if (snap.collapsed) {
          return h('div', { className: 'dsh-sw-overlay-root', style: { pointerEvents: 'none' } },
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

        return h('div', { className: 'dsh-sw-overlay-root', style: { pointerEvents: 'none' } },
          h(SkyCanvas, {
            scene,
            heightPx,
            opacity: cfg.opacity ?? 0.90,
            dark: snap.dark,
            reducedMotion: Boolean(cfg.reducedMotion),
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
              (showRemSegment || data.preview)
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
                  data.preview
                    ? h('button', {
                      type: 'button',
                      className: 'dsh-sw-preview-reset',
                      onClick: clearPreview,
                      title: '退出预览，恢复自动模式',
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
                  h('span', { className: 'dsh-sw-subtle-pill' }, isSolar ? '节气景象' : '天气景象'),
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
                h('span', { className: 'dsh-sw-subtle-pill' }, isSolar ? '节气景象' : '天气景象'),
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

            // Unified Collapsible Scene Preview Gallery (24 Solar Terms | Weather Scenes)
            h('div', { className: 'dsh-sw-card' },
              h('div', { className: 'dsh-sw-card-head' },
                h('div', { className: 'dsh-sw-row', style: { gap: '8px' } },
                  h('span', null, '景象预览画廊'),
                  (galleryOpen || Boolean(data.preview))
                    ? h('div', { className: 'dsh-sw-seg' },
                      [
                        { id: 'solar', label: `二十四节气 (${yearTerms.length || 24})` },
                        { id: 'weather', label: `天气景象 (${weatherScenes.length})` },
                      ].map(opt => h('button', {
                        key: opt.id,
                        type: 'button',
                        className: galleryTab === opt.id ? 'is-on' : '',
                        onClick: () => setGalleryTab(opt.id),
                      }, opt.label)),
                    )
                    : h('span', { className: 'dsh-sw-muted' }, `${yearTerms[0]?.year || ''} 年二十四节气与 ${weatherScenes.length} 种天气天幕实时试看`),
                ),
                h('div', { className: 'dsh-sw-row', style: { gap: '6px' } },
                  (galleryOpen || Boolean(data.preview)) && galleryTab === 'weather'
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
                                reason: `${opt.off === 0 ? '今日实况' : '明日预报'}天气景象`,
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
                  }, (galleryOpen || Boolean(data.preview)) ? '收起画廊 ▴' : '展开试看 ▾'),
                ),
              ),
              (galleryOpen || Boolean(data.preview))
                ? (galleryTab === 'solar'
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
                            reason: `${weatherDayOffset === 0 ? '今日实况' : '明日预报'}天气景象`,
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
