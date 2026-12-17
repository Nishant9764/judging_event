// common.js — helpers shared by the admin and judge pages
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// ── Safe HTML ────────────────────────────────────────────────────────────────
// html`<b>${name}</b>` escapes every value, so names can never inject markup.
class Safe {
  constructor(s) {
    this.s = s;
  }
  toString() {
    return this.s;
  }
}
const ENTITIES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
function render(v) {
  if (v instanceof Safe) return v.s;
  if (Array.isArray(v)) return v.map(render).join("");
  if (v === null || v === undefined || v === false) return "";
  return String(v).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
export const html = (strings, ...values) =>
  new Safe(strings.reduce((out, s, i) => out + s + (i < values.length ? render(values[i]) : ""), ""));

const painted = new WeakMap();
/** Update an element only when its content changed, so polling never disturbs the page. */
export function paint(el, content) {
  const next = String(content);
  if (painted.get(el) === next) return false;
  el.innerHTML = next;
  painted.set(el, next);
  return true;
}

// ── Server calls ─────────────────────────────────────────────────────────────
export async function api(method, url, body) {
  const isForm = body instanceof FormData;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body && !isForm ? { "Content-Type": "application/json" } : {},
      body: isForm ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("No connection. Check your internet and try again.");
  }
  if (res.status === 401) {
    location.href = "/login";
    throw new Error("Your session has expired. Please sign in again.");
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || data === null) throw new Error(data?.error || `The server answered with an error (${res.status}).`);
  return data;
}

/** Run an action from a button: blocks double clicks, shows the result or the error. */
export async function act(button, fn) {
  if (button?.disabled) return undefined;
  if (button) button.disabled = true;
  try {
    const result = (await fn()) || {};
    if (result.message) toast(result.message);
    return result;
  } catch (err) {
    toast(err.message, "bad");
    return undefined;
  } finally {
    if (button) button.disabled = false;
  }
}

/**
 * Repeat fn while the tab is visible, never overlapping.
 * Returns a "run now" function; asked during a run, it runs once more afterwards.
 */
export function poll(fn, ms) {
  let timer;
  let running = null;
  let again = false;
  const loop = async () => {
    do {
      again = false;
      await Promise.resolve().then(fn).catch(() => {});
    } while (again);
    running = null;
    clearTimeout(timer);
    timer = setTimeout(() => !document.hidden && run(), ms);
  };
  const run = () => {
    clearTimeout(timer);
    if (running) again = true;
    else running = loop();
    return running;
  };
  document.addEventListener("visibilitychange", () => !document.hidden && run());
  run();
  return run;
}

// ── Messages on screen ───────────────────────────────────────────────────────
export function toast(message, kind = "good") {
  let box = $("#toasts");
  if (!box) {
    box = document.createElement("div");
    box.id = "toasts";
    box.setAttribute("role", "status");
    if (box.showPopover) box.popover = "manual";
    document.body.append(box);
  }
  if (box.showPopover) {
    // Opening it again puts it above any dialog that was opened meanwhile.
    if (box.matches(":popover-open")) box.hidePopover();
    box.showPopover();
  }
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), kind === "bad" ? 7000 : 4000);
}

/** Opens a <dialog> with the given content and removes it once closed. */
export function openDialog(content, { wide = false, onClose } = {}) {
  const dialog = document.createElement("dialog");
  if (wide) dialog.className = "wide";
  dialog.innerHTML = String(content);
  document.body.append(dialog);
  dialog.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) dialog.close();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    onClose?.(dialog.returnValue);
  });
  dialog.showModal();
  return dialog;
}

export const confirmDialog = ({ title, text, yes = "Continue", danger = false }) =>
  new Promise((resolve) => {
    openDialog(
      html`<form method="dialog"><h2>${title}</h2><p class="muted">${text}</p>
        <footer><button class="btn" value="" type="button" data-close>Cancel</button>
        <button class="btn ${danger ? "danger" : "primary"}" value="yes" autofocus>${yes}</button></footer></form>`,
      { onClose: (value) => resolve(value === "yes") }
    );
  });

/** Dialog with a form. When submit(values) fails, the dialog stays open. */
export function formDialog({ title, body, yes = "Save", submit }) {
  const dialog = openDialog(
    html`<form><h2>${title}</h2><div class="stack">${body}</div>
      <footer><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">${yes}</button></footer></form>`
  );
  $("form", dialog).addEventListener("submit", async (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(e.target));
    if (await act($("footer .primary", dialog), () => submit(values))) dialog.close();
  });
  return dialog;
}

// ── Formatting ───────────────────────────────────────────────────────────────
export function timeAgo(value) {
  const minutes = Math.floor((Date.now() - new Date(value)) / 60000);
  if (!Number.isFinite(minutes)) return "";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return new Date(value).toLocaleDateString();
}
/** "101" reads better as "Room 101", while "Hall-A" stays as it is. */
export const roomLabel = (name) => (/^\d/.test(name) ? `Room ${name}` : name);
export const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

// ── Small building blocks ────────────────────────────────────────────────────
export const icon = (name, cls = "") => html`<svg class="i ${cls}" aria-hidden="true"><use href="/icons.svg#${name}"></use></svg>`;

export const TONES = ["blue", "pink", "amber", "teal", "coral"];
/** The same name always gets the same colour. */
export const toneOf = (name) => TONES[[...String(name || "")].reduce((n, c) => (n * 31 + c.codePointAt(0)) % 9973, 7) % TONES.length];
export const avatar = (name) => {
  const initials = String(name || "?").trim().split(/[\s_]+/).slice(0, 2).map((w) => [...w][0]).join("").toUpperCase();
  return html`<span class="avatar ${toneOf(name)}" aria-hidden="true">${initials}</span>`;
};
export const ring = (part, whole) => {
  const p = Math.min(100, percent(part, whole));
  return html`<svg class="ring" viewBox="0 0 100 100" role="img" aria-label="${p}%"><circle cx="50" cy="50" r="43" />${p > 0 && html`<circle cx="50" cy="50" r="43" pathLength="100" style="stroke-dashoffset:${100 - p}" />`}<text x="50" y="${p === 100 ? 58 : 59.5}" class="${p === 100 && "full"}">${p}%</text></svg>`;
};

const counted = new Map();
/** Numbers marked data-count="key" run up to their value when it changes. */
export function countUp(root) {
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  $$("[data-count]", root).forEach((el) => {
    const to = Number(el.textContent);
    const from = counted.get(el.dataset.count) ?? 0;
    counted.set(el.dataset.count, to);
    if (calm || from === to || document.hidden) return;
    const start = performance.now();
    const step = (now) => {
      const t = Math.min(1, (now - start) / 700);
      el.textContent = Math.round(from + (to - from) * (1 - (1 - t) ** 3));
      if (t < 1) requestAnimationFrame(step);
    };
    el.textContent = from;
    requestAnimationFrame(step);
  });
}

/** Cross-fade a change where the browser supports it. */
export const smoothly = (change) => (document.startViewTransition ? document.startViewTransition(change) : change());

export const bar = (part, whole) =>
  html`<div class="bar" role="img" aria-label="${percent(part, whole)}%"><i style="width:${percent(part, whole)}%"></i></div>`;

export function downloadCsv(filename, rows) {
  const cell = (v) => {
    let s = String(v ?? "");
    // The quote stops spreadsheets from running text such as "=1+1" as a formula.
    if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const text = rows.map((r) => r.map(cell).join(",")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob(["\uFEFF" + text], { type: "text/csv;charset=utf-8" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Copied.");
  } catch {
    toast("Could not copy. Please select the text yourself.", "bad");
  }
}

/** Short chime. Browsers only allow sound after the first click on the page. */
export function chime() {
  try {
    if (navigator.userActivation && !navigator.userActivation.hasBeenActive) return;
    const ctx = new AudioContext();
    [660, 880].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      const at = ctx.currentTime + i * 0.16;
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.12, at);
      gain.gain.exponentialRampToValueAtTime(0.001, at + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(at);
      osc.stop(at + 0.36);
    });
    setTimeout(() => ctx.close(), 1500);
  } catch {
    /* sound is optional */
  }
}

// ── Theme button and announcement banner, present on both panels ─────────────
$("#theme")?.addEventListener("click", () => {
  const theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  smoothly(() => (document.documentElement.dataset.theme = theme));
  localStorage.setItem("theme", theme);
});

const dismissed = new Set(JSON.parse(sessionStorage.getItem("dismissed") || "[]"));
let announcements = [];
let lastAnnounced = null;
export async function refreshAnnouncements() {
  announcements = await api("GET", "/api/announcements");
  const newest = announcements[0]?.id || 0;
  if (lastAnnounced !== null && newest > lastAnnounced) chime();
  lastAnnounced = newest;
  showBanner();
  return announcements;
}
function showBanner() {
  const a = announcements.find((x) => !dismissed.has(x.id));
  const content = a
    ? html`<div class="banner ${a.priority === "urgent" ? "pink" : "amber"}" role="alert">${icon("megaphone")}
        <div class="grow">${a.priority === "urgent" && html`<b>Urgent: </b>`}${a.message}</div>
        <button type="button" data-dismiss="${a.id}" aria-label="Dismiss announcement">${icon("close")}</button></div>`
    : "";
  paint($("#banner"), content);
}
$("#banner")?.addEventListener("click", (e) => {
  const id = Number(e.target.closest("[data-dismiss]")?.dataset.dismiss);
  if (!id) return;
  dismissed.add(id);
  sessionStorage.setItem("dismissed", JSON.stringify([...dismissed]));
  showBanner();
});

/** Chat bubbles, used by both panels. */
export const bubbles = (messages, myRole) =>
  messages.length
    ? html`${messages.map((m) => {
        const mine = m.from_role === myRole;
        const to = m.from_role === "Administrator" ? ` → ${m.to_name || "everyone"}` : "";
        return html`<div class="bubble ${mine && "mine"}"><small>${mine ? "You" : m.from_name}${to} · ${timeAgo(m.created_at)}</small>${m.body}</div>`;
      })}`
    : html`<div class="empty"><b>No messages yet</b>Messages from the last 24 hours appear here.</div>`;
