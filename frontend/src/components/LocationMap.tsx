import React, { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

interface Props {
  lat: number;
  lon: number;
  accuracy: number;
  live: boolean;
  visible: boolean;
}

export const LocationMap: React.FC<Props> = ({ lat, lon, accuracy, live, visible }) => {
  const elRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markerRef = useRef<L.Marker | null>(null);
  const circleRef = useRef<L.Circle | null>(null);

  useEffect(() => {
    if (!elRef.current || mapRef.current) return;
    const map = L.map(elRef.current, {
      center: [lat, lon],
      zoom: 17,
      zoomControl: false,
      attributionControl: true,
    });
    L.control.zoom({ position: "bottomright" }).addTo(map);
    L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(map);
    circleRef.current = L.circle([lat, lon], {
      radius: accuracy,
      color: "#b6465f",
      weight: 1,
      fillColor: "#ebb9df",
      fillOpacity: 0.28,
    }).addTo(map);
    markerRef.current = L.marker([lat, lon], {
      icon: L.divIcon({ className: "", html: "", iconSize: [22, 22] }),
      keyboard: false,
    }).addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    markerRef.current?.setLatLng([lat, lon]);
    markerRef.current?.setIcon(
      L.divIcon({ className: "", html: `<div class="map-dot ${live ? "" : "is-default"}" style="width:22px;height:22px"></div>`, iconSize: [22, 22], iconAnchor: [11, 11] })
    );
    circleRef.current?.setLatLng([lat, lon]);
    circleRef.current?.setRadius(Math.max(accuracy, 5));
    map.setView([lat, lon], map.getZoom(), { animate: true });
  }, [lat, lon, accuracy, live]);

  // Leaflet measures its container on init; re-measure when the tab is shown.
  useEffect(() => {
    if (visible && mapRef.current) {
      const t = window.setTimeout(() => {
        mapRef.current?.invalidateSize();
        mapRef.current?.setView([lat, lon], mapRef.current.getZoom());
      }, 30);
      return () => window.clearTimeout(t);
    }
  }, [visible, lat, lon]);

  return <div ref={elRef} className="map-canvas" role="img" aria-label={`Map showing this device near ${lat.toFixed(4)}, ${lon.toFixed(4)}`} />;
};
