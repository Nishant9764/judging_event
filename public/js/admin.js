// admin.js — the admin dashboard
import {
  $, $$, html, paint, api, act, poll, toast, openDialog, confirmDialog, formDialog,
  icon, avatar, ring, toneOf, TONES, countUp, timeAgo, roomLabel, percent, bar, downloadCsv, copyText, bubbles, chime, refreshAnnouncements,
} from "/js/common.js";

const ADMIN = "/api/admin";
let dash = null; // rooms, judges, totals, help requests and alerts
let students = [];
let events = [];
let board = [];
let rankBy = "total";

const same = (a, b) => (a || "").trim().toLowerCase() === (b || "").trim().toLowerCase();
const unique = (list) =>
  [...new Set(list.filter(Boolean))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
const emptyCard = (title, text) => html`<div class="card empty"><b>${title}</b>${text}</div>`;

/** Neighbouring events get different colours; rooms use the colour of their event. */
const eventTone = (name) => {
  const at = events.findIndex((e) => same(e.name, name));
  return at < 0 ? toneOf(name) : TONES[(at + 1) % TONES.length];
};

/** Fill a <select> without losing what was chosen. */
function fillSelect(select, options) {
  const chosen = select.value;
  if (!paint(select, html`${options.map(([value, label]) => html`<option value="${value}">${label}</option>`)}`)) return;
  if (options.some(([value]) => String(value) === chosen)) select.value = chosen;
}

// ── Loading ──────────────────────────────────────────────────────────────────
const refreshDash = poll(async () => {
  try {
    const next = await api("GET", "/admin/dashboard-data");
    const waiting = (d) => d.help.filter((h) => h.status === "pending").length;
    if (dash && waiting(next) > waiting(dash)) {
      chime();
      toast("A judge is asking for help.", "info");
    }
    dash = next;
    $("#live").className = "live";
    $("#live").textContent = "Live";
    renderDash();
  } catch (err) {
    $("#live").className = "live off";
    $("#live").textContent = "Offline";
    if (!dash) paint($("#tiles"), html`<div class="note pink">${err.message}</div>`);
  }
}, 10000);

async function loadStudents() {
  students = await api("GET", `${ADMIN}/students`);
  renderStudents();
  renderOverviewExtras();
}
async function loadEvents() {
  events = await api("GET", `${ADMIN}/events`);
  renderEvents();
  if (dash) renderRooms(); // their colours follow the events
  renderOverviewExtras();
}

/** After any change: reload everything that could be affected. */
const reload = () => Promise.all([refreshDash(), loadStudents(), loadEvents()]).catch((err) => toast(err.message, "bad"));

// ── Navigation ───────────────────────────────────────────────────────────────
function showView() {
  const id = $(`[data-view="${CSS.escape(location.hash.slice(1))}"]`) ? location.hash.slice(1) : "overview";
  $$("[data-view]").forEach((v) => (v.hidden = v.dataset.view !== id));
  $$(".tabs.main a").forEach((a) => {
    if (a.hash === `#${id}`) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
  document.title = `${$(".tabs.main [aria-current]").title} | Nandotsav Judging Portal`;
  renderBulk();
  scrollTo({ top: 0, behavior: "instant" });
  if (id === "leaderboard") loadBoard();
  if (id === "messages") refreshChat();
  if (id === "students") loadStudents().catch((err) => toast(err.message, "bad"));
}
addEventListener("hashchange", showView);
const isView = (id) => !$(`[data-view="${id}"]`).hidden;

// ── Overview ─────────────────────────────────────────────────────────────────
function renderDash() {
  const { totals: t, help, alerts } = dash;
  const tiles = [
    ["students", "pink", "students", "Present", t.present, t.students],
    ["rooms", "teal", "lock", "Rooms closed", t.closedRooms, t.rooms],
    ["rooms", "amber", "bell", "Ready to close", t.readyRooms],
    ["judges", "coral", "judges", "Judges finished", t.completedJudges, t.assignedJudges],
  ];
  const lead = html`<a class="tile lead blue" href="#leaderboard">${ring(t.scored, t.students)}
    <div><h2>${t.scored} of ${t.students} students scored</h2><p>${t.scored ? "See the results so far" : "Results appear with the first saved score"}</p></div></a>`;
  const changed = paint($("#tiles"), html`${lead}${tiles.map(([to, tone, name, label, n, of]) => html`<a class="tile ${tone}" href="#${to}"><span>${label}${icon(name)}</span>
    <b class="num"><i style="font-style:normal" data-count="${label}">${n}</i>${of !== undefined && html`<small> / ${of}</small>`}</b></a>`)}`);
  if (changed) countUp($("#tiles"));

  paint($("#help"), help.length
    ? html`<div class="card stack"><h2>Judges asking for help</h2>${help.map((h) => html`<div class="row between help">
        <div class="person grow">${avatar(h.judge_name)}<div class="grow"><b>${h.message}</b><span class="sub">${h.judge_name}, ${h.room_number ? roomLabel(h.room_number) : "no room"}, ${timeAgo(h.created_at)}</span></div></div>
        <div class="row">${h.status === "pending" ? html`<button class="btn sm" data-help="${h.id}" data-status="acknowledged">On my way</button>` : html`<span class="badge blue">Someone is on it</span>`}
        <button class="btn sm primary" data-help="${h.id}" data-status="resolved">Resolved</button></div></div>`)}</div>`
    : "");
  $("#help").hidden = !help.length;

  const looks = { ready: ["teal", "bell"], warn: ["amber", "alert"], done: ["blue", "check"] };
  paint($("#alerts"), alerts.length
    ? html`${alerts.map((a) => html`<div class="note ${looks[a.type][0]}">${icon(looks[a.type][1])}<span>${a.message}</span></div>`)}`
    : html`<div class="empty"><b>All good</b>Nothing needs your attention.</div>`);

  // Progress per event, added up from the rooms
  const perEvent = new Map();
  dash.rooms.forEach((r) => {
    const e = perEvent.get(r.event_name.toLowerCase()) || { name: r.event_name, total: 0, scored: 0 };
    e.total += r.totalStudents;
    e.scored += r.scoredStudents;
    perEvent.set(r.event_name.toLowerCase(), e);
  });
  paint($("#chart-events"), perEvent.size
    ? html`${[...perEvent.values()].map((e) => html`<div title="${e.name}: ${e.scored} of ${e.total} students scored (${percent(e.scored, e.total)}%)"><span class="name">${e.name}</span><span class="num">${e.scored} of ${e.total}</span>${bar(e.scored, e.total)}</div>`)}`
    : html`<div class="empty">Create rooms to see progress here.</div>`);

  renderOverviewExtras();
  renderRooms();
  renderJudges();
  fillSelect($("#chat-with"), [["", "Everyone (broadcast)"], ...dash.judges.map((j) => [j.id, `${j.name}${j.room_number ? ` · ${roomLabel(j.room_number)}` : ""}`])]);
}

function renderOverviewExtras() {
  if (!dash) return;
  const { totals: t, rooms } = dash;
  const used = events.filter((e) => e.students > 0);
  const steps = [
    ["students", t.students > 0, "Import the student list"],
    ["events", used.length > 0 && used.every((e) => e.criteria.length), "Add scoring criteria for every event"],
    ["rooms", rooms.length > 0, "Create rooms"],
    ["students", t.students > 0 && t.unroomed === 0, "Put every student in a room"],
    ["judges", rooms.length > 0 && rooms.every((r) => r.judges.length), "Give every room a judge"],
    ["students", t.present > 0, "Mark who is present"],
  ];
  const done = steps.filter((s) => s[1]).length;
  paint($("#setup"), html`<header><h2>${done === steps.length ? "All set up" : "Get ready"}</h2><span class="badge teal num">${done} of ${steps.length}</span></header>
    <ul class="checklist">${steps.map(([to, ok, label], n) => html`<li><a class="amber ${ok && "done"}" href="#${to}"><i>${ok ? icon("check") : n + 1}</i>${label}${icon("arrow")}</a></li>`)}</ul>`);

  const perSchool = new Map();
  students.forEach((s) => perSchool.set(s.school || "No school", (perSchool.get(s.school || "No school") || 0) + 1));
  const top = [...perSchool].sort((a, b) => b[1] - a[1]);
  const shown = top.slice(0, 8);
  paint($("#chart-schools"), top.length
    ? html`${shown.map(([name, n]) => html`<div title="${name}: ${n} students"><span class="name">${name}</span><span class="num">${n}</span>${bar(n, shown[0][1])}</div>`)}
        ${top.length > 8 && html`<p class="small muted">and ${top.length - 8} more schools</p>`}`
    : html`<div class="empty">Import students to see schools here.</div>`);
}

// ── Students ─────────────────────────────────────────────────────────────────
const PAGE = 50;
let page = 0;
const selected = new Set();
const filterForm = $("#student-filters");
const chestOf = (s) => (/^[A-Z]{2}\d+$/.test(s.unique_id || "") ? s.unique_id : "");

function filteredStudents() {
  const f = Object.fromEntries(new FormData(filterForm));
  const q = f.q.trim().toLowerCase();
  return students.filter(
    (s) =>
      (!q || [s.name, s.school, s.unique_id].some((v) => (v || "").toLowerCase().includes(q))) &&
      (!f.event || s.event === f.event) &&
      (!f.school || s.school === f.school) &&
      (!f.group || s.group_id === f.group) &&
      (!f.room || (f.room === "-" ? !s.room : s.room === f.room)) &&
      (!f.present || String(s.present) === f.present)
  );
}

function renderStudents() {
  const options = (label, key) => [["", label], ...unique(students.map((s) => s[key])).map((v) => [v, v])];
  fillSelect(filterForm.elements.event, options("All events", "event"));
  fillSelect(filterForm.elements.school, options("All schools", "school"));
  fillSelect(filterForm.elements.group, options("All groups", "group_id"));
  fillSelect(filterForm.elements.room, [["", "All rooms"], ["-", "No room yet"], ...unique(students.map((s) => s.room)).map((v) => [v, v])]);

  const ids = new Set(students.map((s) => s.id));
  selected.forEach((id) => ids.has(id) || selected.delete(id));
  const rows = filteredStudents();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE));
  page = Math.min(page, pages - 1);
  const shown = rows.slice(page * PAGE, (page + 1) * PAGE);
  $("#student-count").textContent =
    rows.length === students.length ? `${students.length} students` : `${rows.length} of ${students.length} students`;
  renderBulk(rows);

  if (!students.length) {
    paint($("#student-table"), emptyCard("No students yet", "Import a CSV file to get started."));
    return;
  }
  paint($("#student-table"), html`<div class="table-wrap"><table>
    <thead><tr><th><input type="checkbox" id="check-all" aria-label="Select everyone in this list" /></th><th>Student</th><th>No.</th><th class="hide-sm">Event</th><th class="hide-sm">Room</th><th>Present</th></tr></thead>
    <tbody>${shown.map((s) => html`<tr>
      <td><input type="checkbox" data-check="${s.id}" aria-label="Select ${s.name}" /></td>
      <td><div class="person"><span class="hide-sm">${avatar(s.name)}</span><div class="grow"><b>${s.name}</b><span class="sub">${[s.school, s.class && `Class ${s.class}${s.sec ? `-${s.sec}` : ""}`].filter(Boolean).join(", ")}</span><span class="sub show-sm">${s.event}, ${s.room || "no room"}</span></div></div></td>
      <td class="num"><b>${chestOf(s) || "–"}</b></td>
      <td class="hide-sm">${s.event}<span class="sub">${s.group_id && `Group ${s.group_id}`}</span></td>
      <td class="hide-sm">${s.room || html`<span class="muted">–</span>`}</td>
      <td><span class="switch"><input type="checkbox" role="switch" data-present="${s.id}" aria-label="${s.name} is present" /><i></i></span></td>
    </tr>`)}</tbody></table></div>
    ${!rows.length && html`<div class="empty"><b>No matches</b>Try other filters.</div>`}
    ${pages > 1 && html`<div class="row" style="justify-content:center;margin-top:16px"><button class="btn icon" data-page="-1" ${page === 0 && "disabled"} aria-label="Previous page">${icon("back")}</button>
      <span class="small muted num">Page ${page + 1} of ${pages}</span><button class="btn icon" data-page="1" ${page === pages - 1 && "disabled"} aria-label="Next page">${icon("arrow")}</button></div>`}`);
  syncChecks(rows);
}

/** Ticks and switches are set as properties, since clicking them never changes the HTML. */
function syncChecks(rows = filteredStudents()) {
  const byId = new Map(students.map((s) => [s.id, s]));
  $$("[data-check]").forEach((c) => (c.checked = selected.has(Number(c.dataset.check))));
  $$("[data-present]").forEach((c) => (c.checked = !!byId.get(Number(c.dataset.present))?.present));
  const all = $("#check-all");
  if (!all) return;
  const count = rows.filter((r) => selected.has(r.id)).length;
  all.checked = rows.length > 0 && count === rows.length;
  all.indeterminate = count > 0 && count < rows.length;
}

function renderBulk(rows = filteredStudents()) {
  $("#bulk").hidden = !selected.size || !isView("students");
  if ($("#bulk").hidden) return;
  const chosen = students.filter((s) => selected.has(s.id));
  const chosenEvents = unique(chosen.map((s) => (s.event || "").trim().toLowerCase()));
  const rooms = (dash?.rooms || []).filter((r) => r.status !== "closed" && chosenEvents.length === 1 && same(r.event_name, chosenEvents[0]));
  const hidden = chosen.length - rows.filter((r) => selected.has(r.id)).length;
  let label = "Move to room…";
  if (chosenEvents.length > 1) label = "Select one event to set rooms";
  else if (!rooms.length) label = "No open room for this event";
  paint($("#bulk"), html`<b class="num">${chosen.length} selected</b>${hidden > 0 && html`<span class="small">(${hidden} not shown)</span>`}
    <select class="input" id="bulk-room" aria-label="Move selected students to a room"><option value="">${label}</option>${rooms.map((r) => html`<option value="${r.room_number}">${r.room_number}</option>`)}<option value="-">Remove from room</option></select>
    <button class="btn sm" data-bulk="1">Mark present</button><button class="btn sm" data-bulk="0">Mark absent</button>
    <button class="btn sm ghost" data-bulk="clear">Clear</button>`);
}

async function setAttendance(ids, present) {
  const result = await api("PUT", `${ADMIN}/students/attendance`, { ids, present });
  const changed = new Map(result.students.map((s) => [s.id, s]));
  students.forEach((s) => Object.assign(s, changed.get(s.id)));
  renderStudents();
  refreshDash();
  return result.students;
}

filterForm.addEventListener("submit", (e) => e.preventDefault());
filterForm.addEventListener("input", () => {
  page = 0;
  renderStudents();
});
$("#student-table").addEventListener("click", (e) => {
  const step = e.target.closest("[data-page]");
  if (!step) return;
  page += Number(step.dataset.page);
  renderStudents();
  scrollTo({ top: 0 });
});
$("#student-table").addEventListener("change", async (e) => {
  const t = e.target;
  if (t.id === "check-all") {
    filteredStudents().forEach((s) => (t.checked ? selected.add(s.id) : selected.delete(s.id)));
  } else if (t.dataset.check) {
    const id = Number(t.dataset.check);
    if (t.checked) selected.add(id);
    else selected.delete(id);
  } else if (t.dataset.present) {
    const present = t.checked;
    await act(t, async () => {
      const [s] = await setAttendance([Number(t.dataset.present)], present);
      return { message: present ? `Present. Number: ${s.unique_id}` : "Marked absent." };
    });
  }
  renderBulk();
  syncChecks();
});
$("#bulk").addEventListener("click", (e) => {
  const button = e.target.closest("[data-bulk]");
  if (!button) return;
  if (button.dataset.bulk === "clear") {
    selected.clear();
    renderBulk();
    syncChecks();
    return;
  }
  const present = button.dataset.bulk === "1";
  act(button, async () => {
    const done = await setAttendance([...selected], present);
    return { message: `${done.length} student(s) marked ${present ? "present" : "absent"}.` };
  });
});
$("#bulk").addEventListener("change", async (e) => {
  const value = e.target.value;
  if (!value) return;
  const result = await act(e.target, () => api("PUT", `${ADMIN}/students/room`, { ids: [...selected], room: value === "-" ? "" : value }));
  e.target.value = "";
  if (!result) return;
  selected.clear();
  reload();
});

$("#student-export").addEventListener("click", () =>
  downloadCsv("students.csv", [
    ["NUMBER", "NAME", "SCHOOL", "EVENT", "GROUP_ID", "CLASS", "SEC", "ROOM", "PRESENT"],
    ...filteredStudents().map((s) => [chestOf(s), s.name, s.school, s.event, s.group_id, s.class, s.sec, s.room, s.present ? "Yes" : "No"]),
  ])
);

$("#student-import").addEventListener("click", () => {
  const dialog = openDialog(html`<h2>Import students</h2>
    <p class="muted" style="margin-bottom:16px">A CSV file with the columns SCHOOL, GROUP_ID, EVENT, CLASS, SEC and NAME. Students already in the list are skipped. <a href="/students-template.csv" download>Download a template</a></p>
    <label class="drop pink"><input type="file" accept=".csv,text/csv" />${icon("upload")}<b>Choose a CSV file</b><span class="muted small">or drop it here (up to 4 MB)</span></label>
    <div id="import-result" style="margin-top:12px"></div>
    <footer><button class="btn" data-close>Close</button></footer>`);
  const drop = $(".drop", dialog);
  const input = $("input", dialog);
  const out = $("#import-result", dialog);
  const send = async (file) => {
    if (!file) return;
    const body = new FormData();
    body.append("csvFile", file);
    paint(out, html`<p class="note blue">Importing ${file.name}…</p>`);
    input.disabled = true;
    try {
      const r = await api("POST", `${ADMIN}/students/import`, body);
      paint(out, html`<div class="note ${r.skipped ? "amber" : "teal"}"><span><b>${r.message}</b>${r.errors.map((x) => html`<br />${x}`)}</span></div>`);
      reload();
    } catch (err) {
      paint(out, html`<p class="note pink">${err.message}</p>`);
    }
    input.disabled = false;
    input.value = "";
  };
  input.addEventListener("change", () => send(input.files[0]));
  ["dragenter", "dragover", "dragleave", "drop"].forEach((type) =>
    drop.addEventListener(type, (e) => {
      e.preventDefault();
      drop.classList.toggle("over", type === "dragenter" || type === "dragover");
      if (type === "drop" && !input.disabled) send(e.dataTransfer.files[0]);
    })
  );
});

// ── Events and criteria ──────────────────────────────────────────────────────
function renderEvents() {
  const names = events.map((e) => e.name);
  paint($("#event-names"), html`${names.map((n) => html`<option value="${n}"></option>`)}`);
  paint($("#event-cards"), events.length
    ? html`${events.map((e) => {
        const max = e.criteria.reduce((n, c) => n + c.max, 0);
        const sources = events.filter((x) => x !== e && x.criteria.length);
        return html`<div class="card event ${eventTone(e.name)}" data-event="${e.name}"><header><div><h3>${e.name}</h3><span class="small">${e.students} students</span></div>
          ${e.criteria.length ? html`<span class="badge num">${max} points</span>` : html`<span class="badge amber">${icon("alert")}No criteria</span>`}</header>
          ${e.criteria.map((c) => html`<div class="criterion"><span class="grow">${c.name}</span><span class="muted num">${c.max}</span>
            <button class="btn sm ghost icon" data-edit="${c.id}" aria-label="Edit ${c.name}">${icon("edit")}</button>
            ${!e.scoring && html`<button class="btn sm ghost icon danger" data-remove="${c.id}" aria-label="Remove ${c.name}">${icon("close")}</button>`}</div>`)}
          ${e.scoring
            ? html`<p class="small muted" style="margin-top:12px">Scoring has started, so criteria can't be added or removed.</p>`
            : html`<form class="row" style="margin-top:12px;flex-wrap:nowrap" data-add><input class="input grow" name="name" maxlength="100" required placeholder="Criterion" aria-label="Criterion name" />
                <input class="input" style="width:76px" name="max" type="number" min="1" max="1000" value="10" required aria-label="Maximum points" /><button class="btn" aria-label="Add criterion">Add</button></form>
              ${!e.criteria.length && sources.length > 0 && html`<select class="input" style="margin-top:9px" data-copy aria-label="Copy criteria from another event"><option value="">Or copy from another event…</option>${sources.map((x) => html`<option>${x.name}</option>`)}</select>`}`}
        </div>`;
      })}`
    : emptyCard("No events yet", "Add one above, or import students and their events appear here."));
}
const eventOf = (el) => el.closest("[data-event]").dataset.event;
const afterEvents = (result) => result && loadEvents().catch((err) => toast(err.message, "bad"));

$("#event-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  if (await act($("button", form), () => api("POST", `${ADMIN}/events`, { name: form.elements.name.value }))) {
    form.reset();
    loadEvents();
  }
});
$("#event-cards").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const event = eventOf(form);
  const body = { event, name: form.elements.name.value, max: Number(form.elements.max.value) };
  if (!(await act($("button", form), () => api("POST", `${ADMIN}/criteria`, body)))) return;
  await afterEvents(true);
  $(`[data-event="${CSS.escape(event)}"] [name="name"]`)?.focus();
});
$("#event-cards").addEventListener("change", async (e) => {
  if (!e.target.matches("[data-copy]") || !e.target.value) return;
  afterEvents(await act(e.target, () => api("POST", `${ADMIN}/criteria/copy`, { from: e.target.value, to: eventOf(e.target) })));
});
$("#event-cards").addEventListener("click", async (e) => {
  const edit = e.target.closest("[data-edit]");
  const remove = e.target.closest("[data-remove]");
  if (remove) afterEvents(await act(remove, () => api("DELETE", `${ADMIN}/criteria/${remove.dataset.remove}`)));
  if (!edit) return;
  const c = events.flatMap((x) => x.criteria).find((x) => x.id === Number(edit.dataset.edit));
  formDialog({
    title: "Edit criterion",
    body: html`<label class="field">Name<input class="input" name="name" maxlength="100" required value="${c.name}" /></label>
      <label class="field">Maximum points<input class="input" name="max" type="number" min="1" max="1000" required value="${c.max}" /></label>`,
    submit: async (v) => {
      const result = await api("PUT", `${ADMIN}/criteria/${c.id}`, { name: v.name, max: Number(v.max) });
      afterEvents(true);
      return result;
    },
  });
});

// ── Rooms ────────────────────────────────────────────────────────────────────
function roomState(r) {
  if (r.status === "closed") return html`<span class="badge grey">${icon("lock")}Closed</span>`;
  if (r.judge_done) return html`<span class="badge amber">${icon("bell")}Ready to close</span>`;
  return html`<span class="badge teal">Open</span>`;
}

function renderRooms() {
  const { rooms } = dash;
  paint($("#room-cards"), rooms.length
    ? html`${rooms.map((r) => html`<div class="card room ${eventTone(r.event_name)}" data-room="${r.id}"><header><div class="grow"><h3>${r.room_number}</h3><span class="muted">${r.event_name}</span></div>${roomState(r)}</header>
        <div class="person">${ring(r.scoredStudents, r.totalStudents)}<span><b class="num">${r.scoredStudents} of ${r.totalStudents}</b><span class="sub">students scored</span></span></div>
        <p class="small muted" style="margin:13px 0 6px">Judges (${r.judges.length} of ${r.capacity})</p>
        <div class="row">${r.judges.length ? r.judges.map((j) => html`<span class="badge ${j.assignment_status === "completed" ? "teal" : "grey"}">${j.assignment_status === "completed" && icon("check")}${j.name}</span>`) : html`<span class="small muted">None yet</span>`}</div>
        <div class="row" style="margin-top:15px">
          ${r.status === "closed"
            ? html`<button class="btn sm" data-do="reopen">Reopen</button>`
            : html`<button class="btn sm ${r.judge_done && "primary"}" data-do="close">Close room</button>`}
          ${!r.judges.length && !r.totalStudents && html`<button class="btn sm ghost danger" data-do="delete">Delete</button>`}
        </div></div>`)}`
    : emptyCard("No rooms yet", "Create the first room above."));
  fillSelect($("#judge-form").elements.roomNumber, [
    ["", rooms.length ? "Choose a room" : "Create a room first"],
    ...rooms.filter((r) => r.status !== "closed" && r.judges.length < r.capacity).map((r) => [r.room_number, `${r.room_number} · ${r.event_name} (${r.judges.length}/${r.capacity})`]),
  ]);
}

$("#room-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const result = await act($("button", form), () => api("POST", `${ADMIN}/rooms`, Object.fromEntries(new FormData(form))));
  if (!result) return;
  form.elements.roomNumber.value = "";
  form.elements.roomNumber.focus();
  reload();
});
$("#room-cards").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-do]");
  if (!button) return;
  const r = dash.rooms.find((x) => x.id === Number(button.closest("[data-room]").dataset.room));
  const pending = r.judges.filter((j) => j.assignment_status !== "completed").map((j) => j.name);
  const ask = {
    close: {
      title: `Close ${roomLabel(r.room_number)}?`,
      text: pending.length
        ? `${pending.join(", ")} has not finished yet. Closing locks all scores now.`
        : "Scores will be locked. You can reopen the room later.",
      yes: "Close room",
      danger: pending.length > 0,
    },
    reopen: { title: `Reopen ${roomLabel(r.room_number)}?`, text: "Judges can change scores again and must finish again.", yes: "Reopen" },
    delete: { title: `Delete ${roomLabel(r.room_number)}?`, text: "The room is empty, so no data is lost.", yes: "Delete", danger: true },
  }[button.dataset.do];
  if (!(await confirmDialog(ask))) return;
  const call = () =>
    button.dataset.do === "delete"
      ? api("DELETE", `${ADMIN}/rooms/${r.id}`)
      : api("POST", `${ADMIN}/rooms/${r.id}/${button.dataset.do}`);
  if (await act(button, call)) reload();
});

// ── Judges ───────────────────────────────────────────────────────────────────
function renderJudges() {
  paint($("#judge-table"), dash.judges.length
    ? html`<div class="table-wrap"><table><thead><tr><th>Judge</th><th>Room</th><th class="hide-sm">Status</th><th class="right">Actions</th></tr></thead>
        <tbody>${dash.judges.map((j) => html`<tr data-judge="${j.id}"><td><div class="person"><span class="hide-sm">${avatar(j.name)}</span><div class="grow"><b>${j.name}</b><span class="sub">${j.email}</span></div></div></td>
          <td>${j.room_number ? html`${j.room_number}<span class="sub">${j.event_name}</span>` : html`<span class="muted">–</span>`}</td>
          <td class="hide-sm">${!j.room_number ? html`<span class="badge grey">No room</span>` : j.assignment_status === "completed" ? html`<span class="badge teal">${icon("check")}Finished</span>` : html`<span class="badge blue">Scoring</span>`}</td>
          <td><div class="row end"><button class="btn sm" data-judge-do="move">Move</button><button class="btn sm" data-judge-do="reset-password">New password</button>
            ${j.room_number && html`<button class="btn sm danger" data-judge-do="unassign">Remove</button>`}</div></td></tr>`)}</tbody></table></div>`
    : emptyCard("No judges yet", "Add the first judge above."));
}

function showCredentials({ username, password, emailed }) {
  const link = `${location.origin}/login?role=Judge`;
  const dialog = openDialog(html`<h2>Login for ${username}</h2>
    <p class="note ${emailed ? "teal" : "amber"}">${emailed ? "Also sent by email." : "No email was sent. Please give these details to the judge yourself."} This password is shown only once.</p>
    <div class="stack amber" style="margin-top:16px"><div><span class="small muted">Username</span><div class="secret">${username}</div></div>
      <div><span class="small muted">Password</span><div class="secret">${password}</div></div></div>
    <footer><button class="btn" data-copy-login>Copy login details</button><button class="btn primary" data-close>Done</button></footer>`);
  $("[data-copy-login]", dialog).addEventListener("click", () => copyText(`Login: ${link}\nUsername: ${username}\nPassword: ${password}`));
}

$("#judge-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const result = await act($("button", form), () => api("POST", `${ADMIN}/judges/assign`, Object.fromEntries(new FormData(form))));
  if (!result) return;
  form.reset();
  if (result.credentials) showCredentials(result.credentials);
  reload();
});
$("#judge-table").addEventListener("click", async (e) => {
  const button = e.target.closest("[data-judge-do]");
  if (!button) return;
  const j = dash.judges.find((x) => x.id === Number(button.closest("[data-judge]").dataset.judge));
  const action = button.dataset.judgeDo;
  if (action === "move") {
    const form = $("#judge-form");
    form.elements.judgeName.value = j.name;
    form.elements.judgeEmail.value = j.email || "";
    form.scrollIntoView({ block: "center" });
    form.elements.roomNumber.focus();
    toast("Choose the new room, then press Assign judge.", "info");
    return;
  }
  const ask =
    action === "unassign"
      ? { title: `Remove ${j.name} from ${roomLabel(j.room_number)}?`, text: "Scores already given are kept.", yes: "Remove", danger: true }
      : { title: `New password for ${j.name}?`, text: "The old password stops working.", yes: "Create password" };
  if (!(await confirmDialog(ask))) return;
  const result = await act(button, () => api("POST", `${ADMIN}/judges/${j.id}/${action}`));
  if (result?.credentials) showCredentials(result.credentials);
  if (result) refreshDash();
});

// ── Leaderboard ──────────────────────────────────────────────────────────────
const boardForm = $("#board-filters");
let boardVersion = 0;
async function loadBoard() {
  const mine = ++boardVersion;
  const options = (label, values) => [["", label], ...unique(values).map((v) => [v, v])];
  fillSelect(boardForm.elements.event, options("All events", events.map((e) => e.name)));
  fillSelect(boardForm.elements.group_id, options("All groups", students.map((s) => s.group_id)));
  fillSelect(boardForm.elements.school, options("All schools", students.map((s) => s.school)));
  const query = new URLSearchParams([...new FormData(boardForm), ["by", rankBy]]);
  try {
    const rows = await api("GET", `${ADMIN}/leaderboard?${query}`);
    if (mine !== boardVersion) return; // a newer filter was chosen meanwhile
    board = rows;
    renderBoard();
  } catch (err) {
    toast(err.message, "bad");
  }
}

const PLACES = { 1: "amber", 2: "blue", 3: "coral" };
const points = (r) => (rankBy === "average" ? r.average_score : r.total_score);

function renderBoard() {
  if (!board.length) {
    paint($("#board"), emptyCard("No scores yet", "Results appear here as soon as judges save scores."));
    return;
  }
  const groups = Map.groupBy ? Map.groupBy(board, (r) => r.event_name) : board.reduce((m, r) => m.set(r.event_name, [...(m.get(r.event_name) || []), r]), new Map());
  paint($("#board"), html`${[...groups].map(([event, rows]) => {
    const judgeCounts = new Set(rows.map((r) => r.judge_count));
    // The podium needs one clear student for each of the places 1 to 3.
    const top = [2, 1, 3].map((n) => rows.filter((r) => r.rank === n));
    const podium = groups.size === 1 && top.every((t) => t.length === 1);
    return html`<div class="stack"><h2>${event}</h2>
      ${judgeCounts.size > 1 && rankBy === "total" && html`<p class="note amber">Students here were scored by different numbers of judges (${[...judgeCounts].sort().join(", ")}), so totals are not directly comparable. "Average per judge" is fairer.</p>`}
      ${podium && html`<div class="podium no-print">${top.map(([r]) => html`<button class="${PLACES[r.rank]}" data-detail="${r.id}"><b>${r.student_name}</b><span class="sub">${r.school_name}</span><span class="block"><strong>${r.rank}</strong><span class="num">${points(r)} points</span></span></button>`)}</div>`}
      <div class="table-wrap"><table><thead><tr><th>Rank</th><th>Student</th><th class="hide-sm">Group</th><th class="right hide-sm">Judges</th><th class="right">Average</th><th class="right">Total</th></tr></thead>
        <tbody>${rows.map((r) => html`<tr><td><span class="rank num ${PLACES[r.rank]}">${r.rank}</span></td>
          <td><button class="link" data-detail="${r.id}">${r.student_name}</button><span class="sub">${r.school_name}</span></td>
          <td class="hide-sm">${r.group_id}</td><td class="right num hide-sm">${r.judge_count}</td>
          <td class="right num">${r.average_score}</td><td class="right num">${r.total_score}</td></tr>`)}</tbody></table></div></div>`;
  })}`);
}

boardForm.addEventListener("submit", (e) => e.preventDefault());
boardForm.addEventListener("change", loadBoard);
$("#rank-by").addEventListener("click", (e) => {
  if (!e.target.dataset.by) return;
  rankBy = e.target.dataset.by;
  $$("#rank-by button").forEach((b) => b.setAttribute("aria-pressed", String(b === e.target)));
  loadBoard();
});
$("#board").addEventListener("click", (e) => {
  const button = e.target.closest("[data-detail]");
  if (!button) return;
  act(button, async () => {
    const { student: s, judges } = await api("GET", `${ADMIN}/leaderboard/${button.dataset.detail}`);
    openDialog(html`<div class="row between"><div><h2>${s.name}</h2><p class="muted">${[s.unique_id, s.school, s.event].filter(Boolean).join(", ")}</p></div><button class="btn ghost icon" data-close aria-label="Close">${icon("close")}</button></div>
      <div class="stack" style="margin-top:14px">${judges.map((j) => html`<div class="table-wrap" style="background:var(--sunken)"><table><thead><tr><th>${j.judge}</th><th class="right num">${j.total}</th></tr></thead>
        <tbody>${j.scores.map((x) => html`<tr><td>${x.criterion}</td><td class="right num">${x.score} <span class="muted">/ ${x.max}</span></td></tr>`)}
        ${j.comment && html`<tr><td colspan="2"><i>"${j.comment}"</i></td></tr>`}</tbody></table></div>`)}
        ${s.old_comment && html`<p class="note blue">Earlier comment: ${s.old_comment}</p>`}</div>`, { wide: true });
  });
});
$("#board-export").addEventListener("click", () =>
  downloadCsv("leaderboard.csv", [
    ["RANK", "EVENT", "NUMBER", "NAME", "SCHOOL", "GROUP_ID", "JUDGES", "AVERAGE", "TOTAL"],
    ...board.map((r) => [r.rank, r.event_name, r.unique_id, r.student_name, r.school_name, r.group_id, r.judge_count, r.average_score, r.total_score]),
  ])
);
$("#board-print").addEventListener("click", () => print());
poll(() => isView("leaderboard") && loadBoard(), 15000);

// ── Messages ─────────────────────────────────────────────────────────────────
let lastUnread = 0;
const refreshChat = poll(async () => {
  if (isView("messages")) {
    const judge = $("#chat-with").value;
    const messages = await api("GET", `/api/messages${judge ? `?judge=${judge}` : ""}`);
    if (judge === $("#chat-with").value && paint($("#bubbles"), bubbles(messages, "Administrator"))) {
      $("#bubbles").scrollTop = $("#bubbles").scrollHeight;
    }
    await api("PUT", "/api/messages/read", { judge });
    renderAnnouncements(await refreshAnnouncements());
  }
  const { unread } = await api("GET", "/api/messages/unread");
  $("#unread").hidden = !unread;
  $("#unread").textContent = unread;
  if (unread > lastUnread) chime();
  lastUnread = unread;
}, 12000);

function renderAnnouncements(list) {
  paint($("#announcements"), list.length
    ? html`<div class="stack">${list.map((a) => html`<div class="note ${a.priority === "urgent" ? "pink" : "amber"}"><span>${a.message}<br /><small>${a.created_by}, ${timeAgo(a.created_at)}</small></span></div>`)}
        <button class="btn sm danger" data-clear>Remove from judges' screens</button></div>`
    : "");
}
$("#chat-with").addEventListener("change", refreshChat);
$("#chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  act($("button", form), async () => {
    await api("POST", "/api/messages", { body: form.elements.body.value, to_id: $("#chat-with").value || null });
    form.reset();
    refreshChat();
  });
});
$("#announce-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  act($("button", form), async () => {
    await api("POST", "/api/announcements", Object.fromEntries(new FormData(form)));
    form.reset();
    refreshChat();
    return { message: "Announcement sent." };
  });
});
$("#announcements").addEventListener("click", (e) => {
  if (e.target.matches("[data-clear]")) {
    act(e.target, async () => {
      await api("DELETE", "/api/announcements");
      refreshChat();
    });
  }
});
$("#help").addEventListener("click", async (e) => {
  const { help, status } = e.target.dataset;
  if (help && (await act(e.target, () => api("PUT", `/api/help-requests/${help}`, { status })))) refreshDash();
});

// ── Start ────────────────────────────────────────────────────────────────────
reload().then(() => isView("leaderboard") && loadBoard());
showView();
