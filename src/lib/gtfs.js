import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import Papa from "papaparse";
import Holidays from "date-holidays";

// Resolved from the project root, where astro build runs
const FEED_PATH = resolve("columbia_county_gtfs.zip");
const TIMEZONE = "America/New_York";
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

// Reads every .txt in the zip into arrays of row objects, keyed by file name without extension
function readFeed(path) {
  const files = unzipSync(readFileSync(path));
  const tables = {};
  for (const [name, bytes] of Object.entries(files)) {
    tables[name.replace(/\.txt$/, "")] = Papa.parse(strFromU8(bytes).replace(/^﻿/, ""), {
      header: true,
      skipEmptyLines: true,
    }).data;
  }
  return tables;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const row of rows) {
    const k = typeof key === "function" ? key(row) : row[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(row);
  }
  return map;
}

// "13:05:00" -> seconds after midnight
function toSeconds(time) {
  const [h, m, s] = time.split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
}

// seconds after midnight -> "1:05 PM"
export function formatSeconds(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h % 24 >= 12 ? "PM" : "AM"}`;
}

// "20270101" -> Date at UTC midnight
function parseDate(date) {
  return new Date(Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)));
}

function formatDate(date, opts = { weekday: "long", month: "long", day: "numeric", year: "numeric" }) {
  return parseDate(date).toLocaleDateString("en-US", { ...opts, timeZone: "UTC" });
}

// Today in the agency time zone as "YYYYMMDD"
function todayInZone() {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: TIMEZONE }).format(new Date());
  return parts.replaceAll("-", "");
}

// Holiday names for "YYYYMMDD" dates: federal names first, then New York ones
const holidaySets = [new Holidays("US"), new Holidays("US", "NY")];
const HOLIDAY_RENAMES = {
  "Washington's Birthday": "Presidents' Day",
  "Easter Sunday": "Easter",
  "Thanksgiving Day": "Thanksgiving",
  "Christmas Day": "Christmas",
};
function holidayName(date) {
  const iso = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
  for (const set of holidaySets) {
    const match = set.getHolidays(+date.slice(0, 4)).find((h) => h.date.startsWith(iso));
    if (match) return HOLIDAY_RENAMES[match.name] ?? match.name.replace(" (substitute day)", " (observed)");
  }
  return "";
}

function addMonths(date, months) {
  const d = parseDate(date);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10).replaceAll("-", "");
}

// Drops shape points closer than ~40 m to the previous kept point, always keeping the last one
function thin(coords, minDeg = 0.0004) {
  const kept = [coords[0]];
  for (const c of coords.slice(1, -1)) {
    const last = kept.at(-1);
    if (Math.hypot(c[0] - last[0], c[1] - last[1]) >= minDeg) kept.push(c);
  }
  if (coords.length > 1) kept.push(coords.at(-1));
  return kept;
}

// Day flags (Mon..Sun) -> "Monday to Friday", "Tuesday and Friday", "Every day"
function describeDays(days) {
  const on = DAY_NAMES.filter((_, i) => days[i]);
  if (on.length === 7) return "Every day";
  if (on.length === 5 && days.slice(0, 5).every(Boolean)) return "Monday to Friday";
  if (on.length === 1) return on[0];
  return `${on.slice(0, -1).join(", ")} and ${on.at(-1)}`;
}

function money(amount) {
  return `$${Number(amount).toFixed(2)}`;
}

// Lays out trips as rows of stops: the longest trip sets the order, and each other trip matches its stops
// to later rows in sequence, inserting a new row where no later row has that stop (loops get repeat rows)
function alignRows(trips) {
  const sorted = [...trips].sort((a, b) => b.stopTimes.length - a.stopTimes.length);
  const rows = [];
  for (const trip of sorted) {
    let pos = -1;
    for (const st of trip.stopTimes) {
      let idx = rows.findIndex((r, i) => i > pos && r.stopId === st.stop_id && !r.cells.has(trip.trip_id));
      if (idx === -1) {
        idx = pos + 1;
        rows.splice(idx, 0, { stopId: st.stop_id, cells: new Map() });
      }
      rows[idx].cells.set(trip.trip_id, st);
      pos = idx;
    }
  }
  return rows;
}

// Share of the smaller trip's stops that the two trips have in common
function overlap(a, b) {
  const ids = (t) => new Set(t.stopTimes.map((st) => st.stop_id));
  const sa = ids(a);
  const sb = ids(b);
  const shared = [...sb].filter((k) => sa.has(k)).length;
  return shared / Math.min(sa.size, sb.size);
}

function cellFor(st) {
  const arr = toSeconds(st.arrival_time);
  const dep = toSeconds(st.departure_time);
  return {
    stopId: st.stop_id,
    seq: Number(st.stop_sequence),
    sched: dep,
    text: arr === dep ? formatSeconds(dep) : `${formatSeconds(arr)} - ${formatSeconds(dep)}`,
    approx: st.timepoint === "0",
    dropOffOnly: st.pickup_type === "1",
    pickupOnly: st.drop_off_type === "1",
  };
}

export function loadFeed() {
  const feed = readFeed(FEED_PATH);
  const today = todayInZone();

  const stops = new Map(feed.stops.map((s) => [s.stop_id, s]));
  const calendars = new Map(feed.calendar.map((c) => [c.service_id, c]));
  const removedDates = groupBy(
    (feed.calendar_dates ?? []).filter((d) => d.exception_type === "2"),
    "service_id",
  );
  const stopTimes = groupBy(feed.stop_times, "trip_id");
  for (const list of stopTimes.values()) list.sort((a, b) => a.stop_sequence - b.stop_sequence);
  const tripsByRoute = groupBy(feed.trips, "route_id");
  const shapes = groupBy(feed.shapes ?? [], "shape_id");
  const products = new Map((feed.fare_products ?? []).map((p) => [p.fare_product_id, p]));
  const areas = new Map((feed.areas ?? []).map((a) => [a.area_id, a.area_name]));
  const networkOf = new Map((feed.route_networks ?? []).map((r) => [r.route_id, r.network_id]));
  const stopName = (id) => stops.get(id)?.stop_name ?? id;

  // Fares per network: a flat amount, or a list of area pairs
  function faresFor(networkId) {
    const rules = (feed.fare_leg_rules ?? []).filter((r) => r.network_id === networkId);
    const flat = rules.find((r) => !r.from_area_id && !r.to_area_id);
    if (flat) return { flat: money(products.get(flat.fare_product_id).amount), pairs: [] };
    const seen = new Set();
    const pairs = [];
    for (const r of rules) {
      const key = [r.from_area_id, r.to_area_id].sort().join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({
        from: areas.get(r.from_area_id) ?? r.from_area_id,
        to: areas.get(r.to_area_id) ?? r.to_area_id,
        amount: money(products.get(r.fare_product_id).amount),
      });
    }
    return pairs.length ? { flat: null, pairs } : null;
  }

  const routes = feed.routes.map((route) => {
    const trips = (tripsByRoute.get(route.route_id) ?? [])
      .map((trip) => {
        const sts = stopTimes.get(trip.trip_id) ?? [];
        return { ...trip, stopTimes: sts, start: toSeconds(sts[0].departure_time) };
      })
      .sort((a, b) => a.start - b.start);

    // One schedule per service, in Monday-first order of the service's first day
    const byService = [...groupBy(trips, "service_id")].sort(([a], [b]) => {
      const first = (id) => DAYS.findIndex((d) => calendars.get(id)?.[d] === "1");
      return first(a) - first(b);
    });

    // Grid layout when trips share most of their stops; otherwise each trip is listed as a leg of the day
    const gridable = byService.every(([, list]) =>
      [...groupBy(list, "direction_id").values()].every((group) =>
        group.every((t) => overlap(group[0], t) >= 0.6),
      ),
    );

    const schedules = byService.map(([serviceId, list]) => {
      const cal = calendars.get(serviceId);
      const days = DAYS.map((d) => cal?.[d] === "1");
      const base = { serviceId, label: describeDays(days), days };

      if (!gridable) {
        return {
          ...base,
          layout: "legs",
          legs: list.map((t) => ({
            tripId: t.trip_id,
            name: t.trip_short_name,
            stops: t.stopTimes.map((st) => ({ name: stopName(st.stop_id), ...cellFor(st) })),
          })),
        };
      }

      // Directions in the order their first trip leaves
      const directions = [...groupBy(list, "direction_id")].sort(([, a], [, b]) => a[0].start - b[0].start);
      return {
        ...base,
        layout: "grid",
        tables: directions.map(([, group]) => {
          const viaOf = (t) => (t.trip_short_name.match(/\bvia (.+)$/) ?? [])[1] ?? "";
          return {
            title: directions.length > 1 ? `To ${group[0].trip_short_name.replace(/\s+via .+$/, "")}` : "",
            trips: group.map((t) => ({ tripId: t.trip_id, via: viaOf(t) })),
            rows: alignRows(group).map((row) => ({
              stopId: row.stopId,
              name: stopName(row.stopId),
              cells: group.map((t) => (row.cells.has(t.trip_id) ? cellFor(row.cells.get(t.trip_id)) : null)),
            })),
          };
        }),
      };
    });

    // Numbers stops 1..N in the order they first appear across the route's timetables
    const stopNum = new Map();
    const numbered = schedules.flatMap((s) => (s.layout === "grid" ? s.tables.flatMap((t) => t.rows) : s.legs.flatMap((l) => l.stops)));
    for (const item of numbered) {
      if (!stopNum.has(item.stopId)) stopNum.set(item.stopId, stopNum.size + 1);
      item.num = stopNum.get(item.stopId);
    }

    // Days served across all services, and whether holidays are removed from any of them
    const allDays = DAYS.map((d) => trips.some((t) => calendars.get(t.service_id)?.[d] === "1"));
    const exceptHolidays = trips.some((t) => removedDates.has(t.service_id));

    const geojson = { type: "FeatureCollection", features: [] };
    for (const shapeId of new Set(trips.map((t) => t.shape_id).filter(Boolean))) {
      const pts = (shapes.get(shapeId) ?? []).sort((a, b) => a.shape_pt_sequence - b.shape_pt_sequence);
      if (!pts.length) continue;
      geojson.features.push({
        type: "Feature",
        properties: { kind: "line" },
        geometry: {
          type: "LineString",
          coordinates: thin(pts.map((p) => [+(+p.shape_pt_lon).toFixed(5), +(+p.shape_pt_lat).toFixed(5)])),
        },
      });
    }
    const stopTimesAt = groupBy(trips.flatMap((t) => t.stopTimes), "stop_id");
    const byNum = [...stopTimesAt].sort(([a], [b]) => stopNum.get(a) - stopNum.get(b));
    for (const [stopId, sts] of byNum) {
      const stop = stops.get(stopId);
      const times = [...new Set(sts.map((st) => toSeconds(st.departure_time)))].sort((a, b) => a - b);
      geojson.features.push({
        type: "Feature",
        properties: {
          kind: "stop",
          id: stopId,
          num: stopNum.get(stopId),
          name: stop.stop_name,
          times: times.map(formatSeconds).join(", "),
        },
        geometry: { type: "Point", coordinates: [+stop.stop_lon, +stop.stop_lat] },
      });
    }

    // Scheduled stop times per trip for the realtime script: [stop_id, stop_sequence, seconds]
    const rtTrips = Object.fromEntries(
      trips.map((t) => [t.trip_id, t.stopTimes.map((st) => [st.stop_id, Number(st.stop_sequence), toSeconds(st.departure_time)])]),
    );
    const rtStops = Object.fromEntries([...stopTimesAt.keys()].map((id) => [id, stopName(id)]));

    return {
      id: route.route_id,
      shortName: route.route_short_name,
      name: route.route_long_name,
      description: route.route_desc,
      url: route.route_url,
      color: `#${route.route_color || "333333"}`,
      textColor: `#${route.route_text_color || "FFFFFF"}`,
      service: describeDays(allDays) + (exceptHolidays ? ", except holidays" : ""),
      fares: faresFor(networkOf.get(route.route_id)),
      schedules,
      geojson,
      rt: { trips: rtTrips, stops: rtStops },
    };
  });

  // Holidays: dates removed from every service, from today through the next 12 months
  const serviceIds = [...calendars.keys()];
  const horizon = addMonths(today, 12);
  const holidayDates = [...new Set((feed.calendar_dates ?? []).map((d) => d.date))]
    .filter((date) => date >= today && date <= horizon)
    .filter((date) => serviceIds.every((id) => (removedDates.get(id) ?? []).some((d) => d.date === date)))
    .sort()
    .map((date) => ({
      iso: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
      label: formatDate(date),
      short: formatDate(date, { weekday: "short", month: "short", day: "numeric", year: "numeric" }),
      name: holidayName(date),
    }));

  // Operators: "Name (detail)" split apart, attribution_address lines split on "; "
  const operators = (feed.attributions ?? [])
    .filter((a) => a.is_operator === "1")
    .map((a) => {
      const [, name, detail] = a.organization_name.match(/^(.*?)(?: \((.*)\))?$/);
      return {
        id: a.attribution_id,
        name,
        detail,
        phone: a.attribution_phone,
        address: (a.attribution_address ?? "").split(";").map((l) => l.trim()).filter(Boolean),
      };
    });

  return {
    today: formatDate(today, { month: "long", day: "numeric", year: "numeric" }),
    agency: feed.agency[0],
    attributions: feed.attributions ?? [],
    operators,
    routes,
    holidays: holidayDates,
    networks: (feed.networks ?? []).map((n) => ({
      name: n.network_name,
      fares: faresFor(n.network_id),
      routes: routes.filter((r) => networkOf.get(r.id) === n.network_id).map((r) => r.name),
    })),
  };
}
