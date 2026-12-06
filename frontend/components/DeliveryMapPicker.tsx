"use client";

import "leaflet/dist/leaflet.css";

import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import type {
  Control,
  LatLngExpression,
  LeafletMouseEvent,
  Map as LeafletMap,
  Marker as LeafletMarker,
} from "leaflet";
import { copy } from "@/lib/i18n";

export interface DeliveryMapValue {
  address: string;
  lat: number | null;
  lng: number | null;
}

export type DeliveryMapCopy = (typeof copy)["EN"]["checkout"]["map"];

interface DeliveryMapPickerProps {
  value: DeliveryMapValue;
  onChange: (value: DeliveryMapValue) => void;
  /** Id for the address search input, so an outside <label> can name it. */
  inputId?: string;
  labels?: DeliveryMapCopy;
  invalid?: boolean;
  describedBy?: string;
}

type LeafletModule = typeof import("leaflet");

const TASHKENT_CENTER: LatLngExpression = [41.311081, 69.240562];

function hasDeliveryPoint(value: DeliveryMapValue): value is DeliveryMapValue & {
  lat: number;
  lng: number;
} {
  return value.lat !== null && value.lng !== null;
}

export default function DeliveryMapPicker({
  value,
  onChange,
  inputId,
  labels = copy.EN.checkout.map,
  invalid = false,
  describedBy,
}: DeliveryMapPickerProps) {
  const mapElementRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<LeafletMap | null>(null);
  const markerRef = useRef<LeafletMarker | null>(null);
  const leafletRef = useRef<LeafletModule | null>(null);
  const zoomControlRef = useRef<Control.Zoom | null>(null);
  const initialValueRef = useRef(value);
  const queryRef = useRef(value.address);
  const valueRef = useRef(value);
  const onChangeRef = useRef(onChange);
  const labelsRef = useRef(labels);
  /** The address search in flight; a newer search, a map click or unmount replaces it. */
  const searchRef = useRef<{ term: string; controller: AbortController } | null>(null);
  const placeMarkerRef = useRef<(lat: number, lng: number) => void>(() => {});
  const [query, setQuery] = useState(value.address);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState("");
  const cancelSearch = useCallback(() => {
    searchRef.current?.controller.abort();
    searchRef.current = null;
    setSearching(false);
  }, []);
  const noticeId = inputId ? `${inputId}-map-status` : undefined;

  useEffect(() => {
    onChangeRef.current = onChange;
    labelsRef.current = labels;
    valueRef.current = value;
  }, [onChange, labels, value]);

  useEffect(() => {
    queryRef.current = query;
  }, [query]);

  // Leaflet writes the zoom titles once, when the map is built. A language
  // change afterwards renames the buttons in place instead of rebuilding the map.
  useEffect(() => {
    const container = zoomControlRef.current?.getContainer();
    if (!container) return;
    const titles = [
      [".leaflet-control-zoom-in", labels.zoomIn],
      [".leaflet-control-zoom-out", labels.zoomOut],
    ] as const;
    for (const [selector, title] of titles) {
      const button = container.querySelector<HTMLElement>(selector);
      if (!button) continue;
      button.title = title;
      button.setAttribute("aria-label", title);
    }
  }, [labels.zoomIn, labels.zoomOut]);

  useEffect(() => {
    let cancelled = false;

    async function initMap() {
      if (!mapElementRef.current || mapRef.current) return;

      const L = await import("leaflet");
      if (cancelled || !mapElementRef.current) return;

      leafletRef.current = L;
      const initialValue = initialValueRef.current;
      const initialCenter = hasDeliveryPoint(initialValue)
        ? ([initialValue.lat, initialValue.lng] as LatLngExpression)
        : TASHKENT_CENTER;
      const map = L.map(mapElementRef.current, {
        scrollWheelZoom: false,
        // Added below with titles in the interface language instead of Leaflet's English.
        zoomControl: false,
      }).setView(initialCenter, hasDeliveryPoint(initialValue) ? 15 : 12);

      zoomControlRef.current = L.control
        .zoom({
          zoomInTitle: labelsRef.current.zoomIn,
          zoomOutTitle: labelsRef.current.zoomOut,
        })
        .addTo(map);

      L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap contributors",
      }).addTo(map);

      const markerIcon = L.divIcon({
        className: "",
        html: '<span style="display:block;width:22px;height:22px;border-radius:9999px;background:var(--color-pine);border:4px solid var(--color-card);box-shadow:0 6px 16px rgba(36,40,35,.3)"></span>',
        iconSize: [22, 22],
        iconAnchor: [11, 11],
      });

      function placeMarker(lat: number, lng: number) {
        if (markerRef.current) {
          markerRef.current.setLatLng([lat, lng]);
        } else {
          markerRef.current = L.marker([lat, lng], { icon: markerIcon }).addTo(map);
        }
      }

      placeMarkerRef.current = placeMarker;
      if (hasDeliveryPoint(initialValue)) {
        placeMarker(initialValue.lat, initialValue.lng);
      }

      map.on("click", (event: LeafletMouseEvent) => {
        const lat = Number(event.latlng.lat.toFixed(6));
        const lng = Number(event.latlng.lng.toFixed(6));
        const address = queryRef.current.trim() || labelsRef.current.mapPoint;
        // The pin the shopper placed wins over a search result still on its way.
        cancelSearch();
        placeMarker(lat, lng);
        queryRef.current = address;
        setQuery(address);
        setNotice(labelsRef.current.pointSelected);
        onChangeRef.current({ address, lat, lng });
      });

      mapRef.current = map;
      window.setTimeout(() => map.invalidateSize(), 0);
    }

    void initMap();

    return () => {
      cancelled = true;
      cancelSearch();
      mapRef.current?.remove();
      mapRef.current = null;
      markerRef.current = null;
      zoomControlRef.current = null;
      leafletRef.current = null;
    };
  }, [cancelSearch]);

  async function searchAddress() {
    const term = queryRef.current.trim();
    if (!term) {
      setNotice(labels.typeOrClick);
      return;
    }
    // Enter and the Find button can both start the same search before a re-render.
    if (searchRef.current?.term === term) return;
    searchRef.current?.controller.abort();
    const search = { term, controller: new AbortController() };
    searchRef.current = search;
    // A result applies only while it answers what the box still says: the
    // shopper may have kept typing, searched again, dropped a pin or left the
    // map (unmounting it) while Nominatim was answering.
    const stillWanted = () => searchRef.current === search && queryRef.current.trim() === term;

    setSearching(true);
    setNotice("");
    try {
      const response = await fetch(
        `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(
          term,
        )}`,
        { signal: search.controller.signal },
      );
      if (!response.ok) throw new Error("Address search failed.");

      const results = (await response.json()) as Array<{
        lat: string;
        lon: string;
        display_name: string;
      }>;
      if (!stillWanted()) return;
      const result = results[0];

      if (!result) {
        onChangeRef.current({ ...valueRef.current, address: term });
        setNotice(labelsRef.current.savedAsTyped);
        return;
      }

      const lat = Number(Number.parseFloat(result.lat).toFixed(6));
      const lng = Number(Number.parseFloat(result.lon).toFixed(6));
      queryRef.current = result.display_name;
      setQuery(result.display_name);
      placeMarkerRef.current(lat, lng);
      mapRef.current?.setView([lat, lng], 15);
      onChangeRef.current({ address: result.display_name, lat, lng });
      setNotice(labelsRef.current.found);
    } catch {
      if (!stillWanted()) return;
      onChangeRef.current({ ...valueRef.current, address: term });
      setNotice(labelsRef.current.searchFailed);
    } finally {
      if (searchRef.current === search) {
        searchRef.current = null;
        setSearching(false);
      }
    }
  }

  function onSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    // Enter here means "search", never "submit the checkout form around me".
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    void searchAddress();
  }

  const status = hasDeliveryPoint(value)
    ? [
        notice,
        labels.pinnedAt.replace("{coords}", `${value.lat.toFixed(6)}, ${value.lng.toFixed(6)}`),
      ]
        .filter(Boolean)
        .join(" ")
    : notice || labels.clickToPlace;

  return (
    <div className="grid gap-2">
      <div className="flex gap-2">
        <input
          id={inputId}
          type="text"
          enterKeyHint="search"
          autoComplete="street-address"
          value={query}
          onChange={(event) => {
            const address = event.target.value;
            queryRef.current = address;
            setQuery(address);
            onChange({ ...value, address });
          }}
          onKeyDown={onSearchKeyDown}
          placeholder={labels.searchPlaceholder}
          aria-invalid={invalid || undefined}
          aria-describedby={[describedBy, noticeId].filter(Boolean).join(" ") || undefined}
          className="block min-h-11 w-full min-w-0 flex-1 rounded-sm border border-line bg-card px-3 py-2 text-base text-ink transition-colors placeholder:text-stone hover:border-stone focus:border-pine aria-[invalid=true]:border-berry sm:text-sm"
        />
        <button
          type="button"
          onClick={() => void searchAddress()}
          disabled={searching}
          className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-sm border border-pine px-4 text-sm font-semibold text-pine transition-colors hover:bg-pine hover:text-white disabled:cursor-wait disabled:opacity-60"
        >
          {searching ? labels.searching : labels.find}
        </button>
      </div>
      <div
        ref={mapElementRef}
        role="region"
        aria-label={labels.mapLabel}
        className="h-56 overflow-hidden rounded-sm border border-line bg-skywash"
      />
      <p id={noticeId} aria-live="polite" className="min-h-5 text-xs leading-relaxed text-stone">
        {status}
      </p>
    </div>
  );
}
