import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { setVehicles } from "./map.js";

const { FeedMessage, Alert, TripDescriptor, TripUpdate, VehiclePosition } = GtfsRealtimeBindings.transit_realtime;

const RT_BASE = "https://rt.gtfs.zone/columbia-county";
const POLL_MS = 30_000;
const TIMEZONE = "America/New_York";

// Dev builds accept ?rt=<base url> to read fixture feeds instead of the live server
const base = (import.meta.env.DEV && new URLSearchParams(location.search).get("rt")) || RT_BASE;

const cards = [...document.querySelectorAll("article.route[data-route]")].map((el) => {
  const data = JSON.parse(el.querySelector(".route-data").textContent);
  return { el, routeId: el.dataset.route, trips: data.rt.trips, stops: data.rt.stops };
});
const cardByRoute = new Map(cards.map((c) => [c.routeId, c]));
const cardByTrip = new Map(cards.flatMap((c) => Object.keys(c.trips).map((t) => [t, c])));

function num(v) {
  if (v == null) return null;
  return typeof v === "number" ? v : typeof v.toNumber === "function" ? v.toNumber() : Number(v);
}

// Seconds after local midnight in the agency time zone, for an epoch in seconds (or now)
function secondsOfDay(epoch = Date.now() / 1000) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: TIMEZONE,
    hourCycle: "h23",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(epoch * 1000));
  const get = (type) => Number(parts.find((p) => p.type === type).value);
  return get("hour") * 3600 + get("minute") * 60 + get("second");
}

function formatSeconds(sec) {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h % 24 >= 12 ? "PM" : "AM"}`;
}

function formatDelay(delay) {
  const min = Math.round(delay / 60);
  if (min === 0) return "on time";
  return min > 0 ? `${min} min late` : `${-min} min early`;
}

function translated(text) {
  const list = text?.translation ?? [];
  return (list.find((t) => !t.language || t.language.startsWith("en")) ?? list[0])?.text ?? "";
}

function cardForTrip(trip) {
  return cardByTrip.get(trip?.tripId) ?? cardByRoute.get(trip?.routeId);
}

function cellsOf(card, tripId) {
  return card.el.querySelectorAll(`[data-trip="${CSS.escape(tripId)}"]`);
}

async function fetchFeed(name) {
  const res = await fetch(`${base}/${name}.pb`, { cache: "no-store" });
  if (!res.ok) throw new Error(`${name}: HTTP ${res.status}`);
  return FeedMessage.decode(new Uint8Array(await res.arrayBuffer()));
}

// Service alerts: route- or trip-scoped ones go on their cards, the rest at the top of the page
function renderAlerts(feed) {
  const now = Date.now() / 1000;
  const targets = new Map([[null, []], ...cards.map((c) => [c, []])]);
  for (const entity of feed?.entity ?? []) {
    const alert = entity.alert;
    if (!alert) continue;
    const periods = alert.activePeriod ?? [];
    const active =
      !periods.length ||
      periods.some((p) => (num(p.start) || 0) <= now && (!num(p.end) || num(p.end) >= now));
    if (!active) continue;
    const scoped = new Set(
      (alert.informedEntity ?? [])
        .map((e) => cardByRoute.get(e.routeId) ?? cardForTrip(e.trip))
        .filter(Boolean),
    );
    for (const target of scoped.size ? scoped : [null]) targets.get(target).push(alert);
  }
  for (const [card, alerts] of targets) {
    const box = card ? card.el.querySelector(".rt-alerts") : document.getElementById("rt-alerts-global");
    box.replaceChildren(...alerts.map(alertElement));
    box.hidden = !alerts.length;
    if (card) card.el.querySelector(".rt-flag-alert").hidden = !alerts.length;
  }
}

function alertElement(alert) {
  const el = document.createElement("div");
  el.className = "alert";
  el.dataset.severity = Alert.SeverityLevel[alert.severityLevel] ?? "UNKNOWN_SEVERITY";
  el.setAttribute("role", "status");
  const title = document.createElement("strong");
  title.textContent = translated(alert.headerText) || "Service alert";
  el.append(title);
  const description = translated(alert.descriptionText);
  if (description) {
    const p = document.createElement("p");
    p.textContent = description;
    el.append(p);
  }
  const url = translated(alert.url);
  if (url && /^https?:\/\//.test(url)) {
    const a = document.createElement("a");
    a.href = url;
    a.textContent = "More information";
    a.target = "_blank";
    a.rel = "noopener";
    el.append(a);
  }
  return el;
}

// Works out the predicted time at each scheduled stop of a trip, carrying the last known delay forward
function predictions(card, tripUpdate) {
  const scheduled = card.trips[tripUpdate.trip.tripId];
  if (!scheduled) return [];
  const updates = tripUpdate.stopTimeUpdate ?? [];
  const result = [];
  let delay = null;
  for (const [stopId, seq, sched] of scheduled) {
    const u = updates.find((x) => (Object.hasOwn(x, "stopSequence") ? x.stopSequence === seq : x.stopId === stopId));
    let skipped = false;
    if (u) {
      const rel = u.scheduleRelationship;
      if (rel === TripUpdate.StopTimeUpdate.ScheduleRelationship.SKIPPED) skipped = true;
      else if (rel === TripUpdate.StopTimeUpdate.ScheduleRelationship.NO_DATA) delay = null;
      else {
        const event = u.departure ?? u.arrival;
        if (event && Object.hasOwn(event, "delay")) delay = event.delay;
        else if (event && Object.hasOwn(event, "time")) delay = secondsOfDay(num(event.time)) - sched;
      }
    }
    result.push({ stopId, seq, sched, skipped, delay, predicted: delay == null ? null : sched + delay });
  }
  return result;
}

function clearTrip(card, tripId) {
  for (const el of cellsOf(card, tripId)) {
    el.classList.remove("live", "canceled");
    el.querySelector(".rt")?.remove();
  }
}

// Trip updates: highlights running trips and adds predicted times; returns running trips per card
function renderTripUpdates(feed) {
  for (const card of cards) for (const tripId of Object.keys(card.trips)) clearTrip(card, tripId);
  const running = new Map();
  const now = secondsOfDay();
  for (const entity of feed?.entity ?? []) {
    const tu = entity.tripUpdate;
    const card = tu && cardForTrip(tu.trip);
    if (!card || !card.trips[tu.trip.tripId]) continue;
    const tripId = tu.trip.tripId;
    const cells = cellsOf(card, tripId);

    if (tu.trip.scheduleRelationship === TripDescriptor.ScheduleRelationship.CANCELED) {
      for (const el of cells) el.classList.add("canceled");
      continue;
    }
    const preds = predictions(card, tu);
    const upcoming = preds.filter((p) => p.predicted != null && p.predicted >= now - 60);
    for (const el of cells) el.classList.add("live");
    for (const p of upcoming.concat(preds.filter((x) => x.skipped))) {
      const td = card.el.querySelector(
        `td[data-trip="${CSS.escape(tripId)}"][data-seq="${p.seq}"]`,
      );
      if (!td) continue;
      const tag = document.createElement("small");
      tag.className = "rt";
      if (p.skipped) {
        tag.textContent = "skipped";
        tag.dataset.state = "skipped";
      } else {
        const late = Math.round(p.delay / 60);
        tag.textContent = late === 0 ? "on time" : `${formatSeconds(p.predicted)} (${late > 0 ? "+" : ""}${late})`;
        tag.dataset.state = late > 1 ? "late" : late < -1 ? "early" : "ontime";
      }
      td.append(tag);
    }
    const next = upcoming.find((p) => !p.skipped);
    if (!running.has(card)) running.set(card, new Map());
    running.get(card).set(tripId, { delay: next?.delay ?? null, nextStop: next ? card.stops[next.stopId] : null });
  }
  return running;
}

// Vehicle positions: markers on maps, and next-stop info merged into the running trips
function renderVehicles(feed, running) {
  const byCard = new Map(cards.map((c) => [c, []]));
  for (const entity of feed?.entity ?? []) {
    const vp = entity.vehicle;
    const pos = vp?.position;
    const card = vp && cardForTrip(vp.trip);
    if (!pos || !card) continue;
    const tripId = vp.trip?.tripId;
    const status = vp.currentStatus;
    const stopName = card.stops[vp.stopId];
    let where = "";
    if (stopName) {
      where = status === VehiclePosition.VehicleStopStatus.STOPPED_AT ? `at ${stopName}` : `next stop ${stopName}`;
    }
    const name = vp.vehicle?.label ? `Bus ${vp.vehicle.label}` : "Bus";
    byCard.get(card).push({
      id: vp.vehicle?.id || entity.id,
      lat: pos.latitude,
      lon: pos.longitude,
      bearing: Object.hasOwn(pos, "bearing") ? pos.bearing : null,
      label: [name, where].filter(Boolean).join(", "),
    });
    if (!running.has(card)) running.set(card, new Map());
    const trips = running.get(card);
    const key = tripId || entity.id;
    const info = trips.get(key) ?? { delay: null, nextStop: null };
    if (stopName) info.where = where;
    trips.set(key, info);
  }
  for (const [card, vehicles] of byCard) setVehicles(card.el, vehicles);
}

function renderStatus(running, updatedAt) {
  for (const card of cards) {
    const el = card.el.querySelector(".rt-status");
    const trips = [...(running.get(card)?.values() ?? [])];
    el.hidden = !trips.length;
    card.el.querySelector(".rt-flag-live").hidden = !trips.length;
    if (!trips.length) {
      el.textContent = "";
      continue;
    }
    const lines = trips.map((t) =>
      ["Bus running now", t.delay != null && formatDelay(t.delay), t.where || (t.nextStop && `next stop ${t.nextStop}`)]
        .filter(Boolean)
        .join(", "),
    );
    el.replaceChildren();
    const live = document.createElement("span");
    live.className = "live-dot";
    live.textContent = "Live";
    el.append(live, ` ${lines.join("; ")}. `);
    const time = document.createElement("small");
    time.textContent = `Updated ${formatSeconds(secondsOfDay(updatedAt))}`;
    el.append(time);
  }
}

async function poll() {
  const [alerts, trips, vehicles] = await Promise.allSettled(
    ["service_alerts", "trip_updates", "vehicle_positions"].map(fetchFeed),
  );
  const value = (r) => (r.status === "fulfilled" ? r.value : null);
  for (const r of [alerts, trips, vehicles]) if (r.status === "rejected") console.warn("GTFS-RT", r.reason);

  renderAlerts(value(alerts));
  const running = renderTripUpdates(value(trips));
  renderVehicles(value(vehicles), running);
  const stamps = [trips, vehicles].map((r) => num(value(r)?.header?.timestamp)).filter(Boolean);
  renderStatus(running, stamps.length ? Math.max(...stamps) : Date.now() / 1000);
}

let timer = null;
function start() {
  if (timer) return;
  poll();
  timer = setInterval(poll, POLL_MS);
}
function stop() {
  clearInterval(timer);
  timer = null;
}
document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
if (!document.hidden) start();
