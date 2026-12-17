// judge.js — the judge's room, student list and score sheet
import {
  $, $$, html, paint, api, act, poll, toast, openDialog, confirmDialog, formDialog,
  icon, ring, toneOf, bubbles, roomLabel, chime, refreshAnnouncements,
} from "/js/common.js";

const app = $("#app");
let data = null; // last answer of /api/judge/room
let version = 0; // raised to throw away answers that are out of date
let currentId = null;
let frameKey = "";
let sheetKey = "";
let search = "";
let filter = "todo";
const SHEET_TONES = ["pink", "amber", "teal", "coral", "blue"];

// Scores being entered are kept per student, so switching or reloading loses nothing.
const DRAFTS = `drafts-${document.body.dataset.user}`;
const drafts = JSON.parse(sessionStorage.getItem(DRAFTS) || "{}");
const saveDrafts = () => sessionStorage.setItem(DRAFTS, JSON.stringify(drafts));

const current = () => data.students.find((s) => s.id === currentId);
const scoresOf = (s) => drafts[s.id]?.scores || s.scores;
const commentOf = (s) => drafts[s.id]?.comment ?? s.comment;
const present = () => data.students.filter((s) => s.present);
const maxTotal = () => data.criteria.reduce((n, c) => n + c.max, 0);
const sum = (scores) => data.criteria.reduce((n, c) => n + (scores[c.id] ?? 0), 0);
const chestOf = (s) => (/^[A-Z]{2}\d+$/.test(s.unique_id || "") ? s.unique_id : "–");

function editDraft(student, change) {
  drafts[student.id] ??= { scores: { ...student.scores }, comment: student.comment };
  change(drafts[student.id]);
  saveDrafts();
}

// ── Page frame ───────────────────────────────────────────────────────────────
const historyCard = (history) =>
  history.length > 0 &&
  html`<section class="card"><header><h3>Rooms you judged before</h3></header>
    <div class="row">${history.map((h) => html`<span class="badge ${toneOf(h.event)}">${h.event}, ${h.room || "no room"}: ${h.scored} scored</span>`)}</div></section>`;

function renderFrame() {
  const { room, history, criteria } = data;
  const key = JSON.stringify([room?.id, room?.room_number, room?.event_name, criteria.length > 0, history]);
  if (key === frameKey) return;
  frameKey = key;
  sheetKey = "";
  if (!room) {
    app.innerHTML = String(html`<section class="card empty"><b>You're not in a room yet</b>The admin will assign you soon. This page updates by itself.</section>${historyCard(history)}`);
    return;
  }
  const chips = [["todo", "To score"], ["scored", "Scored"], ["all", "All"]];
  app.innerHTML = String(html`
    <section class="room-head blue"><div id="ring"></div>
      <div class="grow"><h1>${roomLabel(room.room_number)}</h1><p>${room.event_name}: <span id="progress"></span></p></div>
      <button class="btn" id="finish">I'm done with this room</button>
    </section>
    ${!criteria.length && html`<p class="note amber">This event has no scoring criteria yet. Please ask the admin to add them.</p>`}
    <div class="judge" id="split">
      <section class="card list-card stack">
        <span class="search">${icon("search")}<input class="input" id="search" type="search" placeholder="Number, name or school" aria-label="Find a student" value="${search}" /></span>
        <div class="segmented" role="group" aria-label="Show">
          ${chips.map(([id, label]) => html`<button type="button" data-filter="${id}" aria-pressed="${String(filter === id)}">${label}</button>`)}
        </div>
        <div class="student-list" id="list"></div>
      </section>
      <section class="card sheet" id="sheet"></section>
    </div>
    ${historyCard(history)}`);
}

function renderProgress() {
  const here = present();
  const done = here.filter((s) => s.scored).length;
  paint($("#ring"), ring(done, here.length));
  paint($("#progress"), html`<b class="num">${done} of ${here.length}</b> present students scored`);
}

function renderList() {
  const q = search.trim().toLowerCase();
  const rows = data.students.filter(
    (s) =>
      (filter === "all" || (filter === "scored") === s.scored) &&
      (!q || [s.unique_id, s.name, s.school].some((v) => (v || "").toLowerCase().includes(q)))
  );
  if (!rows.length) {
    let text = html`<b>No matches</b>Try another search or filter.`;
    if (!data.students.length) text = html`<b>No students yet</b>The admin hasn't put students in this room.`;
    else if (filter === "todo" && !q) text = html`<b>All scored</b>Press "I'm done with this room" once you've checked everything.`;
    paint($("#list"), html`<div class="empty">${text}</div>`);
    return;
  }
  paint($("#list"), html`${rows.map((s) => {
    let state = !s.present && html`<span class="badge grey">Absent</span>`;
    if (s.scored) state = html`<span class="badge teal num">${sum(s.scores)}/${maxTotal()}</span>`;
    if (drafts[s.id]) state = html`<span class="badge amber">Not saved</span>`;
    return html`<button type="button" class="student" data-student="${s.id}" aria-current="${String(s.id === currentId)}">
      <span class="chest">${chestOf(s)}</span>
      <span class="grow"><b>${s.name}</b><span class="sub">${s.school}${s.group_id && `, group ${s.group_id}`}</span></span>${state}</button>`;
  })}`);
}

// ── Score sheet ──────────────────────────────────────────────────────────────
function renderSheet() {
  const s = current();
  const sheet = $("#sheet");
  $("#split").classList.toggle("scoring", !!s);
  // Redrawn only when the student or the criteria change, never while typing.
  const key = s ? JSON.stringify([s.id, s.present, s.unique_id, data.criteria]) : `none-${present().some((x) => !x.scored)}`;
  if (key === sheetKey) return;
  sheetKey = key;
  if (!s) {
    const waiting = present().some((x) => !x.scored);
    sheet.innerHTML = waiting || !present().length
      ? `<div class="empty"><b>Choose a student</b>Pick someone from the list to start scoring.</div>`
      : `<div class="empty"><b>Everyone present is scored</b>You can still open a student to change their scores.</div>`;
    return;
  }
  const scores = scoresOf(s);
  const about = [s.school, s.class && `Class ${s.class}${s.sec ? `-${s.sec}` : ""}`, s.group_id && `Group ${s.group_id}`];
  sheet.innerHTML = String(html`
    <button type="button" class="btn sm only-small" data-back style="margin-bottom:16px">${icon("back")}All students</button>
    <div class="person"><div class="grow"><h1>${s.name}</h1><span class="muted">${about.filter(Boolean).join(", ")}</span></div>
      <span class="chest amber">${chestOf(s)}</span></div>
    ${!s.present && html`<p class="note amber" style="margin-top:14px">This student is marked absent. Please check before scoring.</p>`}
    <form novalidate>
      <div class="scores">${data.criteria.map((c, n) => {
        const v = scores[c.id];
        return html`<div class="score ${SHEET_TONES[n % SHEET_TONES.length]} ${v === undefined && "unset"}" data-criterion="${c.id}" data-max="${c.max}">
          <div class="head"><label for="n${c.id}">${c.name} <span class="sub">out of ${c.max}</span></label>
            <span class="stepper"><button type="button" class="btn" data-step="-1" aria-label="${c.name}: one less">−</button>
              <input class="input num" id="n${c.id}" type="number" inputmode="numeric" min="0" max="${c.max}" step="1" placeholder="–" value="${v}" />
              <button type="button" class="btn" data-step="1" aria-label="${c.name}: one more">+</button></span></div>
          ${c.max <= 10
            ? html`<div class="dots" role="group" aria-label="${c.name}">${Array.from({ length: c.max + 1 }, (_, p) => html`<button type="button" class="num" data-points="${p}" aria-pressed="${String(v === p)}">${p}</button>`)}</div>`
            : html`<input type="range" min="0" max="${c.max}" step="1" value="${v ?? 0}" style="--fill:${((v ?? 0) / c.max) * 100}%" aria-label="${c.name} slider" />`}
        </div>`;
      })}</div>
      <label class="field">Comment (optional, only the admin sees it)
        <textarea class="input" id="comment" maxlength="2000">${commentOf(s)}</textarea></label>
      <div class="sheet-foot"><span class="grow"><b class="num" id="total"></b></span>
        <button type="button" class="btn ghost" data-skip>Skip</button>
        <button class="btn tone amber save" ${!data.criteria.length && "disabled"}>${s.scored ? "Update scores" : "Save and next"}</button>
      </div>
    </form>`);
  sheet.classList.remove("sheet-in");
  void sheet.offsetWidth; // restarts the entrance animation
  sheet.classList.add("sheet-in");
  renderTotal();
}

function renderTotal() {
  const scores = scoresOf(current());
  const started = data.criteria.some((c) => scores[c.id] !== undefined);
  $("#total").textContent = `${started ? sum(scores) : "–"} / ${maxTotal()}`;
}

function setScore(box, raw) {
  const id = box.dataset.criterion;
  const value = raw === "" ? undefined : Math.min(Number(box.dataset.max), Math.max(0, Math.round(Number(raw) || 0)));
  editDraft(current(), (d) => {
    if (value === undefined) delete d.scores[id];
    else d.scores[id] = value;
  });
  const number = $("input[type=number]", box);
  if (number.value !== String(value ?? "")) number.value = value ?? "";
  const range = $("input[type=range]", box);
  if (range) {
    range.value = value ?? 0;
    range.style.setProperty("--fill", `${((value ?? 0) / range.max) * 100}%`);
  }
  $$("[data-points]", box).forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.points) === value)));
  box.classList.toggle("unset", value === undefined);
  box.classList.remove("missing");
  renderTotal();
  renderList();
}

function selectStudent(id) {
  currentId = id;
  sheetKey = "";
  renderList();
  renderSheet();
  if (matchMedia("(max-width: 980px)").matches) scrollTo({ top: 0 });
  else if (id) $("#sheet input[type=number]")?.focus({ preventScroll: true });
}

function selectNext(afterId) {
  const at = data.students.findIndex((s) => s.id === afterId);
  const inOrder = [...data.students.slice(at + 1), ...data.students.slice(0, Math.max(at, 0))];
  const next = inOrder.find((s) => s.present && !s.scored);
  selectStudent(next?.id ?? null);
  if (!next) toast("No other present students are waiting for a score.", "info");
}

async function saveScores(button) {
  const s = current();
  const given = scoresOf(s);
  const missing = $$(".score").filter((box) => given[box.dataset.criterion] === undefined);
  missing.forEach((box) => box.classList.add("missing"));
  if (missing.length) {
    $("input[type=number]", missing[0]).focus();
    toast("Please give a score for every criterion.", "bad");
    return;
  }
  // Only current criteria: an old draft may still hold one that was removed.
  const scores = Object.fromEntries(data.criteria.map((c) => [c.id, given[c.id]]));
  const comment = commentOf(s);
  await act(button, async () => {
    await api("POST", "/api/judge/scores", { studentId: s.id, scores, comment });
    version++; // a refresh that started before this save is now out of date
    delete drafts[s.id];
    saveDrafts();
    const row = data.students.find((x) => x.id === s.id);
    if (row) Object.assign(row, { scores, comment, scored: true });
    renderProgress();
    if (currentId === s.id) selectNext(s.id);
    refresh();
    return { message: `${s.name}: scores saved.` };
  });
}

// ── Keeping up with the server ───────────────────────────────────────────────
async function load() {
  const mine = ++version;
  let next;
  try {
    next = await api("GET", "/api/judge/room");
  } catch (err) {
    if (!data) app.innerHTML = String(html`<div class="note pink">${err.message}</div>`);
    throw err;
  }
  if (mine !== version) return;
  const { room } = next;
  if (room && (room.status === "closed" || room.my_status === "completed")) {
    location.href = "/judge/room-closed";
    return;
  }
  if (data && room?.id !== data.room?.id) {
    toast(room ? `You're now in ${roomLabel(room.room_number)}.` : "You're no longer assigned to a room.", "info");
    currentId = null;
  }
  data = next;
  renderFrame();
  if (!room) return;
  if (!current()) currentId = null;
  renderProgress();
  renderList();
  renderSheet();
}
const refresh = poll(load, 15000);

// ── Events on the page ───────────────────────────────────────────────────────
app.addEventListener("click", (e) => {
  const on = (sel) => e.target.closest(sel);
  let el;
  if ((el = on("[data-student]"))) selectStudent(Number(el.dataset.student));
  else if ((el = on("[data-step]"))) {
    const box = el.closest(".score");
    const now = $("input[type=number]", box).value;
    setScore(box, Number(now) + Number(el.dataset.step));
  } else if ((el = on("[data-points]"))) {
    setScore(el.closest(".score"), el.dataset.points);
  } else if ((el = on("[data-filter]"))) {
    filter = el.dataset.filter;
    $$("[data-filter]").forEach((b) => b.setAttribute("aria-pressed", String(b === el)));
    renderList();
  } else if (on("[data-back]")) selectStudent(null);
  else if (on("[data-skip]")) selectNext(currentId);
  else if ((el = on("input[type=range]"))) setScore(el.closest(".score"), el.value); // a tap on 0 counts as 0
  else if ((el = on("#finish"))) finish(el);
});

app.addEventListener("input", (e) => {
  const t = e.target;
  if (t.id === "search") {
    search = t.value;
    renderList();
  } else if (t.id === "comment") {
    editDraft(current(), (d) => (d.comment = t.value));
    renderList();
  } else if (t.closest(".score")) {
    setScore(t.closest(".score"), t.value);
  }
});

app.addEventListener("submit", (e) => {
  e.preventDefault();
  saveScores($(".save", e.target));
});

async function finish(button) {
  const unsaved = data.students.filter((s) => drafts[s.id]).map((s) => s.name);
  if (unsaved.length) {
    toast(`Scores not saved yet for: ${unsaved.slice(0, 3).join(", ")}. Open them and press Save.`, "bad");
    return;
  }
  const left = present().filter((s) => !s.scored).length;
  const sure = await confirmDialog({
    title: left ? `${left} present student(s) not scored` : "Finished with this room?",
    text: left
      ? "If you finish now, these students will have no score from you."
      : "The admin will be told you're done. You can come back until the room is closed.",
    yes: left ? "Finish anyway" : "Yes, I'm done",
    danger: left > 0,
  });
  if (!sure) return;
  act(button, async () => {
    location.href = (await api("POST", "/api/judge/finish")).redirect;
  });
}

// ── Help and messages ────────────────────────────────────────────────────────
const QUICK = ["Need water", "Student is missing", "Technical problem", "Question about scoring"];
$("#help").addEventListener("click", () => {
  const dialog = formDialog({
    title: "Ask the admin for help",
    body: html`<div class="row">${QUICK.map((t) => html`<button type="button" class="btn sm" data-quick>${t}</button>`)}</div>
      <label class="field">What do you need?<textarea class="input" name="message" maxlength="500" required></textarea></label>`,
    yes: "Send request",
    submit: async (values) => {
      await api("POST", "/api/help-request", values);
      return { message: "Sent. The admin has been notified." };
    },
  });
  dialog.addEventListener("click", (e) => {
    if (e.target.matches("[data-quick]")) $("textarea", dialog).value = e.target.textContent;
  });
});

let chat = null;
let lastUnread = 0;
const refreshMessages = poll(async () => {
  if (chat) {
    const messages = await api("GET", "/api/messages");
    const box = chat && $(".bubbles", chat);
    if (box && paint(box, bubbles(messages, "Judge"))) box.scrollTop = box.scrollHeight;
    await api("PUT", "/api/messages/read");
  }
  const { unread } = await api("GET", "/api/messages/unread");
  $("#unread").hidden = !unread;
  $("#unread").textContent = unread;
  if (unread > lastUnread) chime();
  lastUnread = unread;
}, 12000);

$("#messages").addEventListener("click", () => {
  chat = openDialog(
    html`<div class="row between"><h2>Messages with the admin</h2><button class="btn ghost icon" data-close aria-label="Close">${icon("close")}</button></div>
      <div class="chat"><div class="bubbles" aria-live="polite"></div>
      <form><input class="input" name="body" maxlength="1000" placeholder="Write a message" aria-label="Message" autocomplete="off" required /><button class="btn primary icon" aria-label="Send">${icon("arrow")}</button></form></div>`,
    { wide: true, onClose: () => (chat = null) }
  );
  $("form", chat).addEventListener("submit", (e) => {
    e.preventDefault();
    const form = e.target;
    act($("button", form), async () => {
      await api("POST", "/api/messages", { body: form.elements.body.value });
      form.reset();
      refreshMessages();
    });
  });
  refreshMessages();
});

poll(refreshAnnouncements, 20000);
