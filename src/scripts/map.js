import { STYLE, addRouteLayers, allCoords, buildInsets, findClusters, markClusters, routeBounds } from "./route-layers.js";

// MapLibre and its CSS load on demand, when the first map comes near the viewport
let maplibregl;
const loadMapLibre = () =>
  Promise.all([
    import("maplibre-gl"),
    import("maplibre-gl/dist/maplibre-gl-worker.mjs?url"),
    import("maplibre-gl/dist/maplibre-gl.css"),
  ]).then(([lib, worker]) => {
    // The bundle moves MapLibre away from its worker file, so point it at the emitted copy
    lib.setWorkerUrl(worker.default);
    maplibregl = lib;
  });

const SIZE = { radius: 8, stroke: 2, text: 10, line: 4, lineOpacity: 0.85 };

// Per card: { map, markers: Map(vehicleId -> Marker), vehicles } once created
const state = new WeakMap();

function routeData(card) {
  return JSON.parse(card.querySelector(".route-data").textContent);
}

function stopPopup(props) {
  const root = document.createElement("div");
  const name = document.createElement("strong");
  name.textContent = `${props.num}. ${props.name}`;
  const times = document.createElement("p");
  times.textContent = props.times;
  root.append(name, times);
  return root;
}

function vehicleElement(color) {
  const el = document.createElement("div");
  el.className = "vehicle-marker";
  el.style.setProperty("--route", color);
  el.innerHTML = '<span class="arrow"></span><span class="dot"></span>';
  return el;
}

function drawVehicles(card) {
  const s = state.get(card);
  if (!s?.map) return;
  const seen = new Set();
  for (const v of s.vehicles ?? []) {
    seen.add(v.id);
    let marker = s.markers.get(v.id);
    if (!marker) {
      marker = new maplibregl.Marker({ element: vehicleElement(s.color) })
        .setLngLat([v.lon, v.lat])
        .setPopup(new maplibregl.Popup({ offset: 14 }))
        .addTo(s.map);
      s.markers.set(v.id, marker);
    }
    marker.setLngLat([v.lon, v.lat]);
    marker.getPopup().setText(v.label);
    const el = marker.getElement();
    el.classList.toggle("has-bearing", v.bearing != null);
    el.style.setProperty("--bearing", `${v.bearing ?? 0}deg`);
  }
  for (const [id, marker] of s.markers) {
    if (!seen.has(id)) {
      marker.remove();
      s.markers.delete(id);
    }
  }
}

// Called by realtime.js with [{ id, lat, lon, bearing, label }] for this card's route
export function setVehicles(card, vehicles) {
  const s = state.get(card) ?? { markers: new Map() };
  s.vehicles = vehicles;
  state.set(card, s);
  drawVehicles(card);
}

// Adds stop popups and the pointer cursor to a map with route layers
function stopHandlers(map) {
  map.on("click", "stops", (e) => {
    const f = e.features[0];
    new maplibregl.Popup({ offset: 8 }).setLngLat(f.geometry.coordinates).setDOMContent(stopPopup(f.properties)).addTo(map);
  });
  map.on("mouseenter", "stops", () => (map.getCanvas().style.cursor = "pointer"));
  map.on("mouseleave", "stops", () => (map.getCanvas().style.cursor = ""));
}

// Zoomed-in maps of stops too close together to read on the main map, shown beside it
function addInsets(card, map, geojson, color) {
  const clusters = findClusters(map, geojson, SIZE.radius);
  if (!clusters.length) return;
  card.querySelector(".route-maps").classList.add("has-insets");
  map.resize();
  map.fitBounds(routeBounds(maplibregl, allCoords(geojson)), { padding: 30, duration: 0 });
  markClusters(map, geojson, clusters, SIZE.radius);
  buildInsets(maplibregl, card.querySelector(".route-insets"), {
    geojson,
    color,
    size: SIZE,
    clusters,
    mapOptions: { cooperativeGestures: true, attributionControl: false },
    ready: stopHandlers,
  });
}

async function initMap(card) {
  await loadMapLibre();
  const container = card.querySelector(".route-map");
  const { color, geojson } = routeData(card);
  const map = new maplibregl.Map({
    container,
    style: STYLE,
    bounds: routeBounds(maplibregl, allCoords(geojson)),
    fitBoundsOptions: { padding: 30 },
    cooperativeGestures: true,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

  map.on("load", () => {
    addRouteLayers(map, geojson, color, SIZE);
    stopHandlers(map);
    map.once("idle", () => addInsets(card, map, geojson, color));

    const s = state.get(card) ?? { markers: new Map() };
    Object.assign(s, { map, color });
    state.set(card, s);
    drawVehicles(card);
  });
}

// Creates each card's map the first time it comes near the viewport
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      observer.unobserve(entry.target);
      initMap(entry.target);
    }
  },
  { rootMargin: "300px" },
);
for (const card of document.querySelectorAll("article.route[data-route]")) observer.observe(card);
