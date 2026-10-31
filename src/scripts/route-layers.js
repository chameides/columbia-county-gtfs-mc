// Route layers, crowded-stop detection and inset maps, shared by the site and brochure maps.
// Functions that build MapLibre objects take the library as an argument, so each page loads it its own way.

export const STYLE = "https://tiles.openfreemap.org/styles/positron";

const isStop = ["==", ["get", "kind"], "stop"];
const isLine = ["==", ["get", "kind"], "line"];

export function routeBounds(maplibregl, coords) {
  const b = new maplibregl.LngLatBounds();
  for (const c of coords) b.extend(c);
  return b;
}

// Every coordinate in the route GeoJSON: shape points and stops
export function allCoords(geojson) {
  return geojson.features.flatMap((f) => (f.geometry.type === "Point" ? [f.geometry.coordinates] : f.geometry.coordinates));
}

// size: { radius, stroke, text, line, lineOpacity?, casing? } in CSS pixels
export function addRouteLayers(map, geojson, color, size) {
  map.addSource("route", { type: "geojson", data: geojson });
  const lineLayout = { "line-join": "round", "line-cap": "round" };
  if (size.casing) {
    map.addLayer({
      id: "casing",
      type: "line",
      source: "route",
      filter: isLine,
      layout: lineLayout,
      paint: { "line-color": "#ffffff", "line-width": size.casing },
    });
  }
  map.addLayer({
    id: "line",
    type: "line",
    source: "route",
    filter: isLine,
    layout: lineLayout,
    paint: { "line-color": color, "line-width": size.line, "line-opacity": size.lineOpacity ?? 1 },
  });
  map.addLayer({
    id: "stops",
    type: "circle",
    source: "route",
    filter: isStop,
    paint: {
      "circle-radius": size.radius,
      "circle-color": "#ffffff",
      "circle-stroke-color": color,
      "circle-stroke-width": size.stroke,
    },
  });
  map.addLayer({
    id: "stop-nums",
    type: "symbol",
    source: "route",
    filter: isStop,
    layout: {
      "text-field": ["to-string", ["get", "num"]],
      "text-font": ["Noto Sans Bold"],
      "text-size": size.text,
      "text-allow-overlap": true,
      "text-ignore-placement": true,
    },
    paint: { "text-color": color },
  });
}

function stopPoints(map, geojson) {
  return geojson.features
    .filter((f) => f.properties.kind === "stop")
    .map((f) => ({ id: f.properties.id, coords: f.geometry.coordinates, p: map.project(f.geometry.coordinates) }));
}

// Pixel box around points, grown by pad on every side
function pixelBox(points, pad) {
  const xs = points.map((s) => s.p.x);
  const ys = points.map((s) => s.p.y);
  return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad };
}
const intersects = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

// Groups of stops whose circles sit close enough to hide each other's numbers; groups that nearly
// touch merge into one. Returns [{ ids, coords }], one per inset.
export function findClusters(map, geojson, radius) {
  const stops = stopPoints(map, geojson);
  const parent = stops.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < stops.length; i++) {
    for (let j = i + 1; j < stops.length; j++) {
      const d = Math.hypot(stops[i].p.x - stops[j].p.x, stops[i].p.y - stops[j].p.y);
      if (d < radius * 1.1) parent[find(j)] = find(i);
    }
  }
  const byRoot = new Map();
  stops.forEach((s, i) => {
    const r = find(i);
    if (!byRoot.has(r)) byRoot.set(r, []);
    byRoot.get(r).push(s);
  });

  const pad = radius * 2;
  let groups = [...byRoot.values()].filter((g) => g.length > 1);
  for (let merged = true; merged; ) {
    merged = false;
    outer: for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        if (intersects(pixelBox(groups[i], pad), pixelBox(groups[j], pad))) {
          groups[i] = groups[i].concat(groups[j]);
          groups.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  return groups.map((g) => ({ ids: g.map((s) => s.id), coords: g.map((s) => s.coords) }));
}

const RANK = { city: 0, town: 1, village: 2 };

// Name for an inset map: the largest city, town or village shown on it (nearest the middle of coords
// on ties), or the nearest one anywhere in the loaded tiles if none is in view
export function placeName(map, coords) {
  const cx = coords.reduce((a, c) => a + c[0], 0) / coords.length;
  const cy = coords.reduce((a, c) => a + c[1], 0) / coords.length;
  const kx = Math.cos((cy * Math.PI) / 180);
  const view = map.getBounds();
  const places = map
    .querySourceFeatures("openmaptiles", { sourceLayer: "place" })
    .filter((f) => f.properties.class in RANK && f.geometry.type === "Point")
    .map((f) => {
      const [x, y] = f.geometry.coordinates;
      return {
        name: f.properties["name:en"] || f.properties.name,
        rank: RANK[f.properties.class],
        dist: Math.hypot((x - cx) * kx, y - cy),
        inView: view.contains([x, y]),
      };
    });
  const inView = places.filter((p) => p.inView).sort((a, b) => a.rank - b.rank || a.dist - b.dist);
  const nearest = places.sort((a, b) => a.dist - b.dist);
  return (inView[0] ?? nearest[0])?.name ?? "";
}

// Hides the numbers of clustered stops on the main map and outlines each cluster's area
export function markClusters(map, geojson, clusters, radius) {
  const ids = clusters.flatMap((c) => c.ids);
  map.setFilter("stop-nums", ["all", isStop, ["!", ["in", ["get", "id"], ["literal", ids]]]]);
  const stops = stopPoints(map, geojson);
  const boxes = clusters.map((c) => {
    const b = pixelBox(stops.filter((s) => c.ids.includes(s.id)), radius + 3);
    const ring = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1], [b.x0, b.y0]].map((p) => map.unproject(p).toArray());
    return { type: "Feature", properties: {}, geometry: { type: "LineString", coordinates: ring } };
  });
  map.addSource("inset-boxes", { type: "geojson", data: { type: "FeatureCollection", features: boxes } });
  map.addLayer({ id: "inset-boxes", type: "line", source: "inset-boxes", paint: { "line-color": "#444", "line-width": 1 } });
}

// One inset map per cluster, appended to container and titled with the nearest place once its tiles load.
// prepare(map) runs on load before the route layers are added, ready(map) after.
// Returns a promise per inset that resolves once it has rendered and has its title.
export function buildInsets(maplibregl, container, { geojson, color, size, clusters, mapOptions, prepare, ready }) {
  // All insets go into the layout before any map is created, so each map fits its bounds at its final size
  const figs = clusters.map(() => {
    const fig = document.createElement("figure");
    fig.className = "route-inset";
    const cap = document.createElement("figcaption");
    cap.textContent = " ";
    const div = document.createElement("div");
    div.className = "route-inset-map";
    fig.append(cap, div);
    container.append(fig);
    return { cap, div };
  });
  return clusters.map((c, i) => {
    const { cap, div } = figs[i];
    const map = new maplibregl.Map({
      container: div,
      style: STYLE,
      bounds: routeBounds(maplibregl, c.coords),
      fitBoundsOptions: { padding: size.radius * 3, maxZoom: 16 },
      ...mapOptions,
    });
    return new Promise((resolve) => {
      map.once("error", resolve);
      map.on("load", () => {
        prepare?.(map);
        addRouteLayers(map, geojson, color, size);
        ready?.(map);
        map.once("idle", () => {
          cap.textContent = placeName(map, c.coords) || " ";
          resolve();
        });
      });
    });
  });
}
