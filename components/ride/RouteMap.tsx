'use client'
import { useEffect, useRef, useState } from 'react'
import type { Map as LMap, CircleMarker, LatLngBounds, Polyline } from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { HighlightMarker } from '@/lib/ride/graph-math'
import { HIGHLIGHT_MARKER_COLOR, ACTIVE_HIGHLIGHT_COLOR } from '@/lib/ride/graph-math'

const FOCUS_ZOOM = 16   // fallback when a focus request resolves to a single point

export interface FocusRequest {
  points: [number, number][]   // the highlight's full extent; 2+ points fit-bounds, 1 point falls back to FOCUS_ZOOM
  seq: number   // increments per request, so re-focusing the same point still re-triggers
}

interface Props {
  latlng: [number, number][]
  cursorIndex: number
  highlightMarkers?: HighlightMarker[]
  onMarkerTap?: (arrayIndex: number) => void
  focusRequest?: FocusRequest | null
  activeArrayIndex?: number | null
  activeSegmentPoints?: [number, number][] | null
}

// Leaflet touches `window`, so this component must only ever render client-side.
// The parent imports it via next/dynamic({ ssr: false }). We use circleMarker +
// polyline (no image marker assets, avoiding bundler icon-path issues).
export default function RouteMap({ latlng, cursorIndex, highlightMarkers = [], onMarkerTap, focusRequest, activeArrayIndex, activeSegmentPoints }: Props) {
  const elRef = useRef<HTMLDivElement>(null)
  const mapRef = useRef<LMap | null>(null)
  const markerRef = useRef<CircleMarker | null>(null)
  const boundsRef = useRef<LatLngBounds | null>(null)
  // Persists highlight markers by arrayIndex beyond the init effect's own
  // closure, so a separate effect (below) can update an individual marker's
  // stroke on activation without touching the init effect at all.
  const highlightMarkerRefs = useRef(new Map<number, CircleMarker>())
  const segmentLineRef = useRef<Polyline | null>(null)
  const [isFocused, setIsFocused] = useState(false)
  // TEMPORARY diagnostic: why the route isn't drawn.
  const [initError, setInitError] = useState<string | null>(null)
  const debug = (() => {
    const bad = latlng.filter(p => !Array.isArray(p) || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))
    const ok = latlng.filter(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    const lats = ok.map(p => p[0]); const lngs = ok.map(p => p[1])
    const r = (n: number) => n.toFixed(4)
    return `pts ${latlng.length}, invalid ${bad.length}, first ${JSON.stringify(latlng[0])}, ` +
      (ok.length ? `lat ${r(Math.min(...lats))}..${r(Math.max(...lats))}, lng ${r(Math.min(...lngs))}..${r(Math.max(...lngs))}` : 'no valid pts') +
      (initError ? `, ERR ${initError}` : '')
  })()
  // Track the latest cursor so the marker starts at the right place even if the
  // user scrubbed during the async Leaflet load (the init effect only deps on latlng).
  const cursorRef = useRef(cursorIndex)
  useEffect(() => { cursorRef.current = cursorIndex }, [cursorIndex])
  // Same deferred-prop pattern as cursorRef: onMarkerTap may change identity across
  // renders without the init effect (deps: [latlng, highlightMarkers]) re-running.
  const onMarkerTapRef = useRef(onMarkerTap)
  useEffect(() => { onMarkerTapRef.current = onMarkerTap }, [onMarkerTap])

  useEffect(() => {
    let cancelled = false
    let ro: ResizeObserver | null = null
    let timer: ReturnType<typeof setTimeout> | null = null
    const highlightMarkerInstances: CircleMarker[] = []
    setIsFocused(false)
    setInitError(null)
    import('leaflet').then(L => {
      if (cancelled || !elRef.current || mapRef.current || latlng.length === 0) return
      const map = L.map(elRef.current, { zoomControl: false })
      mapRef.current = map
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '© OpenStreetMap contributors', maxZoom: 19,
      }).addTo(map)
      const line: Polyline = L.polyline(latlng, { color: '#2563eb', weight: 4 }).addTo(map)
      const bounds = line.getBounds()
      boundsRef.current = bounds
      map.fitBounds(bounds, { padding: [20, 20] })
      markerRef.current = L.circleMarker(latlng[cursorRef.current] ?? latlng[0], {
        radius: 7, color: '#fff', weight: 2, fillColor: '#ef4444', fillOpacity: 1,
      }).addTo(map)
      for (const m of highlightMarkers) {
        const pt = latlng[m.streamIndex]
        if (!pt) continue
        const marker = L.circleMarker(pt, {
          radius: 9, color: '#fff', weight: 2, fillColor: HIGHLIGHT_MARKER_COLOR[m.kind], fillOpacity: 1,
        }).addTo(map)
        marker.on('click', () => onMarkerTapRef.current?.(m.arrayIndex))
        highlightMarkerInstances.push(marker)
        highlightMarkerRefs.current.set(m.arrayIndex, marker)
      }
      // import('leaflet') resolves from the module cache as a microtask — before
      // the browser has done a layout pass — so the container may have 0 dimensions
      // when L.map() runs (especially on desktop where the modal is h-auto / flex-1).
      // Defer a remeasure + refitBounds so we get the settled container size.
      timer = setTimeout(() => {
        if (mapRef.current) {
          mapRef.current.invalidateSize()
          mapRef.current.fitBounds(bounds, { padding: [20, 20] })
        }
      }, 100)
      if (elRef.current) {
        ro = new ResizeObserver(() => { mapRef.current?.invalidateSize() })
        ro.observe(elRef.current)
      }
    }).catch((e: unknown) => { if (!cancelled) setInitError(e instanceof Error ? e.message : String(e)) })
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
      ro?.disconnect()
      highlightMarkerInstances.forEach(m => m.remove())
      highlightMarkerRefs.current.clear()
      if (mapRef.current) { mapRef.current.remove(); mapRef.current = null; markerRef.current = null }
    }
  }, [latlng, highlightMarkers])

  useEffect(() => {
    const pt = latlng[cursorIndex]
    if (markerRef.current && pt) markerRef.current.setLatLng(pt)
  }, [cursorIndex, latlng])

  // Updates only the previously- and newly-active markers' stroke (never their
  // fillColor, which stays kind-coloured) — deliberately independent of the
  // init effect above, so activating a highlight never tears down and
  // rebuilds the whole map.
  useEffect(() => {
    highlightMarkerRefs.current.forEach((marker, arrayIndex) => {
      const isActive = arrayIndex === activeArrayIndex
      marker.setStyle({ color: isActive ? ACTIVE_HIGHLIGHT_COLOR : '#fff', weight: isActive ? 4 : 2 })
    })
  }, [activeArrayIndex])

  // Draws a red overlay polyline over the currently-selected highlight's exact
  // stretch (its full start-to-end extent, computed once in RideMapGraph and
  // reused here) — persists until a different highlight is selected, unlike
  // the marker's blue outline above, which flashes and clears. Needs its own
  // Leaflet import since L isn't otherwise in scope in this effect; resolves
  // instantly from the module cache after the map's own init effect has
  // already loaded it once. Deliberately independent of the init effect
  // above, so selecting a highlight never tears down and rebuilds the map.
  useEffect(() => {
    if (!mapRef.current) return
    let cancelled = false
    import('leaflet').then(L => {
      if (cancelled || !mapRef.current) return
      segmentLineRef.current?.remove()
      segmentLineRef.current = activeSegmentPoints && activeSegmentPoints.length >= 2
        ? L.polyline(activeSegmentPoints, { color: '#dc2626', weight: 6 }).addTo(mapRef.current)
        : null
      // Keeps the dots visible on top of the thicker segment line.
      highlightMarkerRefs.current.forEach(m => m.bringToFront())
    })
    return () => {
      cancelled = true
      segmentLineRef.current?.remove()
      segmentLineRef.current = null
    }
  }, [activeSegmentPoints])

  // Pans/zooms to a highlight's full extent when its card is clicked (see
  // RideMapGraph.handleCardClick). Keyed on the whole focusRequest object
  // (including `seq`) so re-clicking the same highlight after manually panning
  // away still re-triggers the focus, even though the points didn't change.
  // 2+ points fit the map to the highlight's whole stretch; a single point
  // (or a highlight with no resolvable extent) falls back to a fixed zoom
  // rather than fitBounds zooming in on an effectively-zero-width box.
  useEffect(() => {
    if (!focusRequest || !mapRef.current || focusRequest.points.length === 0) return
    if (focusRequest.points.length >= 2) {
      mapRef.current.fitBounds(focusRequest.points, { padding: [40, 40] })
    } else {
      mapRef.current.setView(focusRequest.points[0], FOCUS_ZOOM)
    }
    setIsFocused(true)
  }, [focusRequest])

  function handleFitRoute() {
    if (mapRef.current && boundsRef.current) {
      mapRef.current.fitBounds(boundsRef.current, { padding: [20, 20] })
    }
    setIsFocused(false)
  }

  return (
    <>
      <div ref={elRef} className="absolute inset-0" />
      <div className="absolute bottom-6 left-1 right-1 z-[1000] text-[10px] leading-tight bg-white/90 text-slate-700 p-1 rounded break-words pointer-events-none">{debug}</div>
      {isFocused && (
        <button
          onClick={handleFitRoute}
          className="absolute top-2 right-2 z-[1000] text-xs font-medium px-3 min-h-[44px] inline-flex items-center rounded-full bg-white shadow border border-gray-200 text-gray-700"
        >
          Fit route
        </button>
      )}
    </>
  )
}
