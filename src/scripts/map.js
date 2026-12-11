import { openRoute } from "./accordion.js";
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

// Creates each card's map the first time its section is opened
for (const card of document.querySelectorAll("article.route[data-route]")) {
  const details = card.querySelector("details");
  const open = () => {
    if (!details.open) return;
    details.removeEventListener("toggle", open);
    initMap(card);
  };
  details.addEventListener("toggle", open);
  open();
}

// Overview map of every route's lines; a click opens the route's section, or lists the routes
// under the pointer when lines overlap
function routesAt(map, point, pad) {
  const box = [
    [point.x - pad, point.y - pad],
    [point.x + pad, point.y + pad],
  ];
  return [...new Set(map.queryRenderedFeatures(box, { layers: ["overview-lines"] }).map((f) => f.properties.route))];
}

// Links to these routes, each the badge from the route card's heading, for a popup
function routeList(ids) {
  const ul = document.createElement("ul");
  ul.className = "overview-popup";
  for (const id of ids) {
    const card = document.querySelector(`article.route[data-route="${CSS.escape(id)}"]`);
    if (!card) continue;
    const heading = card.querySelector("summary h3");
    const li = document.createElement("li");
    li.style.cssText = card.style.cssText;
    const a = document.createElement("a");
    a.href = `#${card.id}`;
    a.title = heading.textContent.trim().replace(/\s+/g, " ");
    a.append(heading.querySelector(".badge").cloneNode(true));
    li.append(a);
    ul.append(li);
  }
  return ul;
}

async function initOverview(container) {
  await loadMapLibre();
  const cards = [...document.querySelectorAll("article.route[data-route]")];
  // First card's route drawn on top
  const features = cards.reverse().flatMap((card) => {
    const { color, geojson } = routeData(card);
    return geojson.features
      .filter((f) => f.properties.kind === "line")
      .map((f) => ({ ...f, properties: { route: card.dataset.route, color } }));
  });
  const bounds = routeBounds(maplibregl, features.flatMap((f) => f.geometry.coordinates));
  const fit = { padding: { top: 30, bottom: 40, left: 30, right: 30 }, duration: 0 };
  const map = new maplibregl.Map({
    container,
    style: STYLE,
    bounds,
    fitBoundsOptions: fit,
    cooperativeGestures: true,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

  map.on("load", () => {
    // Refit at the container's final size, which can change after the map is created
    map.resize();
    map.fitBounds(bounds, fit);
    map.addSource("overview", { type: "geojson", data: { type: "FeatureCollection", features } });
    const layout = { "line-join": "round", "line-cap": "round" };
    map.addLayer({ id: "overview-casing", type: "line", source: "overview", layout, paint: { "line-color": "#fff", "line-width": 7 } });
    map.addLayer({
      id: "overview-lines",
      type: "line",
      source: "overview",
      layout,
      paint: { "line-color": ["get", "color"], "line-width": 4 },
    });
    map.addLayer({
      id: "overview-hover",
      type: "line",
      source: "overview",
      layout,
      filter: ["==", ["get", "route"], ""],
      paint: { "line-color": ["get", "color"], "line-width": 7 },
    });
  });

  let popup;
  map.on("mousemove", (e) => {
    const ids = routesAt(map, e.point, 4);
    map.getCanvas().style.cursor = ids.length ? "pointer" : "";
    map.setFilter("overview-hover", ["in", ["get", "route"], ["literal", ids.slice(0, 1)]]);
  });
  map.on("click", (e) => {
    popup?.remove();
    const ids = routesAt(map, e.point, 8);
    if (ids.length === 1) openRoute(ids[0]);
    else if (ids.length > 1) {
      const list = routeList(ids);
      list.addEventListener("click", () => popup.remove());
      popup = new maplibregl.Popup({ offset: 8, closeButton: false }).setLngLat(e.lngLat).setDOMContent(list).addTo(map);
    }
  });
}

const overview = document.querySelector(".overview-map");
if (overview) {
  const seen = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      initOverview(overview);
    },
    { rootMargin: "300px" },
  );
  seen.observe(overview);
}
