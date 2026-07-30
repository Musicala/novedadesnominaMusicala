import { renderRegistrar, prefillRegistrar, buildAutorizacionText, buildCambioHorarioText } from "./permisos.js";
import { renderEquipo } from "./equipo.js";
import { countBy, toCSVVisible, defaultJornadas, isOutsideJornada, ripClassCountKey, ripFinalCategory, ripParticipantCounts } from "./rip.js";
import { NOMINA_COLUMNS, summarizeNovedades, applyRIPExtras, computeDiasTrabajados, computeSalarioTrabajado, num, ARL_RATES, TIPOS_CALCULO_NOMINA, calcularNominaCompleta, calcularPrestaciones } from "./nomina.js";
import {
  fetchFirebaseAttendanceBundle,
  createDocument,
  deleteNovedad,
  createNormalidadAsistencia,
  listNormalidadAsistencia,
  listEquipoFirestore,
  listNovedadesFirestore,
  listSolicitudesRevision,
  saveNominaMes,
  getNominaMes,
  listNominaMeses,
  getProjectToken,
  mergeFirebaseEmployees,
  onMainAuthChanged,
  signInWithGoogle,
  updateNovedad,
  updateSolicitudEstado,
  signOutFirebase
} from "./firebase.js";
import {
  DIAS_LABEL,
  buildAsistenciaReport,
  esFestivo,
  festivosEnSemana,
  jornadaEsperada,
  minutesToTime,
  parseTimeToMinutes,
  parseYmdLocal,
  weekdayKey,
  ymdLocal
} from "./asistencia.js";

const $ = (s, c = document) => c.querySelector(s);
const $$ = (s, c = document) => Array.from(c.querySelectorAll(s));

let CONFIG = null;
let ripVisible = [];
let asistenciaCache = null;
let lastAsistenciaReport = null;
let firebaseBundleCache = null;
let firebaseBundleMonth = "";
let firebaseBundleScope = "";
let normalidadCache = [];
let normalidadCacheMonth = "";
let ripSelectedIds = new Set();
let appStarted = false;
let currentUserRole = "trabajador";
let currentUserEmail = "";

const ROLE_TABS = {
  admin: ["registrar", "solicitudes", "resumen", "rip", "asistencia", "horarios", "nomina", "equipo"],
  contabilidad: ["resumen"],
  trabajador: ["registrar", "solicitudes"],
  // Correo no reconocido en Equipo: solo puede registrar con su documento,
  // sin acceso a la pestaña de Solicitudes.
  externo: ["registrar"]
};

/* =========================
   Toast
========================= */
const toastEl = $("#toast");

function toast(msg) {
  if (!toastEl) return;
  toastEl.textContent = msg;
  toastEl.classList.remove("hidden");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => toastEl.classList.add("hidden"), 2400);
}

/* =========================
   Helpers
========================= */
function escapeHtml(str) {
  return String(str ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

function toNumber(x) {
  const n = Number(String(x ?? "").replace(",", "."));
  return Number.isFinite(n) ? n : 0;
}

function money(n) {
  const val = Number(n || 0);
  return new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0
  }).format(Number.isFinite(val) ? val : 0);
}

function todayMonth() {
  return new Date().toISOString().slice(0, 7);
}

function prevMonth() {
  const d = new Date();
  return `${d.getMonth() === 0 ? d.getFullYear() - 1 : d.getFullYear()}-${String(d.getMonth() === 0 ? 12 : d.getMonth()).padStart(2, "0")}`;
}

function atStartOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function atEndOfDay(d) {
  const x = new Date(d);
  x.setHours(23, 59, 59, 999);
  return x;
}

function filterRIPByDateRange(list, fechaDesdeStr, fechaHastaStr) {
  const hasDesde = !!String(fechaDesdeStr || "").trim();
  const hasHasta = !!String(fechaHastaStr || "").trim();
  if (!hasDesde && !hasHasta) return list;

  const desde = hasDesde ? atStartOfDay(new Date(fechaDesdeStr)) : null;
  const hasta = hasHasta ? atEndOfDay(new Date(fechaHastaStr)) : null;

  return list.filter((item) => {
    if (!(item.fecha instanceof Date) || Number.isNaN(item.fecha.getTime())) return false;
    const f = item.fecha.getTime();
    if (desde && f < desde.getTime()) return false;
    if (hasta && f > hasta.getTime()) return false;
    return true;
  });
}

function empleadosNovedades() {
  return (CONFIG?.empleados || []).filter((e) => e.elegibleNovedades);
}

function empleadosAsistencia() {
  return (CONFIG?.empleados || []).filter((e) => e.elegibleAsistencia);
}

function buscarEmpleadoPorNombre(nombre) {
  const wanted = String(nombre || "").trim().toLowerCase();
  return (CONFIG?.empleados || []).find((e) => String(e.nombre || "").trim().toLowerCase() === wanted);
}

function empleadoEmails(emp) {
  const aliases = Array.isArray(emp?.emailsAlias) ? emp.emailsAlias : [];
  return [emp?.email, emp?.correo, emp?.firebaseEmail, ...aliases]
    .map(normEmail)
    .filter(Boolean);
}

function empleadoActual() {
  const email = normEmail(currentUserEmail);
  if (!email) return null;
  return (CONFIG?.empleados || []).find((e) => empleadoEmails(e).includes(email)) || null;
}

// ¿El correo pertenece a alguien del Equipo? (correo principal o alias)
function isTeamMember(email, config) {
  const wanted = normEmail(email);
  if (!wanted) return false;
  return (config?.empleados || []).some((e) => empleadoEmails(e).includes(wanted));
}

function getEmpleadoOptions(list) {
  return list
    .map((e) => `<option value="${escapeHtml(e.nombre)}">${escapeHtml(e.nombre)}${e.alias ? ` (${escapeHtml(e.alias)})` : ""}</option>`)
    .join("");
}

function setStatus(el, msg, type = "") {
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("ok", "err");
  if (type) el.classList.add(type);
}

function normEmail(email) {
  return String(email || "").trim().toLowerCase();
}

function normKey(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

function roleForEmail(email, config) {
  const wanted = normEmail(email);
  const roles = config?.roles || {};
  if ((roles.admin || []).map(normEmail).includes(wanted)) return "admin";
  if ((roles.contabilidad || []).map(normEmail).includes(wanted)) return "contabilidad";
  // Forzar trabajador por lista explícita (compatibilidad con config.json)
  if ((roles.trabajador || []).map(normEmail).includes(wanted)) return "trabajador";
  // Miembro del Equipo reconocido por su correo (principal o alias) → trabajador
  if (isTeamMember(wanted, config)) return "trabajador";
  // Correo no reconocido: solo puede registrar con su documento
  return "externo";
}

function allowedTabsForRole(role) {
  return ROLE_TABS[role] || ROLE_TABS.trabajador;
}

function canAccessTab(name) {
  return allowedTabsForRole(currentUserRole).includes(name);
}

function applyRoleAccess() {
  const allowed = new Set(allowedTabsForRole(currentUserRole));
  tabBtns.forEach((btn) => {
    const canView = allowed.has(btn.dataset.tab);
    btn.classList.toggle("hidden", !canView);
    btn.disabled = !canView;
  });

  Object.entries(views).forEach(([key, view]) => {
    if (!view) return;
    const canView = allowed.has(key);
    if (!canView) view.classList.add("hidden");
  });

  if (currentUserRole === "contabilidad") {
    if (s.mes && !s.mes.value) s.mes.value = todayMonth();
    if (s.persona) s.persona.closest("label")?.classList.add("hidden");
    if (s.estado) s.estado.closest("label")?.classList.add("hidden");
    if (s.q) s.q.closest("label")?.classList.add("hidden");
    $("#btnClearSummary")?.classList.add("hidden");
  } else {
    if (s.persona) s.persona.closest("label")?.classList.remove("hidden");
    if (s.estado) s.estado.closest("label")?.classList.remove("hidden");
    if (s.q) s.q.closest("label")?.classList.remove("hidden");
    $("#btnClearSummary")?.classList.remove("hidden");
  }
}

/* =========================
   Login Firebase
========================= */
const loginView = $("#loginView");
const appShell = $("#appShell");
const loginForm = $("#loginForm");
const loginStatus = $("#loginStatus");
const authUser = $("#authUser");
const btnLogout = $("#btnLogout");

function clearSensitiveCaches() {
  ripVisible = [];
  asistenciaCache = null;
  lastAsistenciaReport = null;
  firebaseBundleCache = null;
  firebaseBundleMonth = "";
  firebaseBundleScope = "";
  normalidadCache = [];
  normalidadCacheMonth = "";
}

function showLoggedOut() {
  clearSensitiveCaches();
  appStarted = false;
  currentUserRole = "trabajador";
  currentUserEmail = "";
  loginView?.classList.remove("hidden");
  appShell?.classList.add("hidden");
  if (authUser) authUser.textContent = "";
}

async function showLoggedIn(user) {
  loginView?.classList.add("hidden");
  appShell?.classList.remove("hidden");
  currentUserEmail = normEmail(user?.email);
  if (authUser) authUser.textContent = user?.email || "Sesion activa";

  if (!appStarted) {
    appStarted = true;
    await loadConfig();
    currentUserRole = roleForEmail(currentUserEmail, CONFIG);
    if (authUser) authUser.textContent = `${user?.email || "Sesion activa"} · ${currentUserRole}`;
    applyRoleAccess();
    setTab(allowedTabsForRole(currentUserRole)[0]);
    if (views.registrar) renderRegistrar(views.registrar, CONFIG, {
      email: currentUserEmail,
      role: currentUserRole,
      displayName: user?.displayName || user?.email || ""
    });
    if (views.equipo && currentUserRole === "admin") renderEquipo(views.equipo);
  } else {
    currentUserRole = roleForEmail(currentUserEmail, CONFIG);
    if (authUser) authUser.textContent = `${user?.email || "Sesion activa"} · ${currentUserRole}`;
    applyRoleAccess();
    setTab(allowedTabsForRole(currentUserRole)[0]);
  }
}

async function handleLoginBtn(projectKey, btnId, chkId) {
  const btn = $("#" + btnId);
  const chk = $("#" + chkId);
  if (!btn) return;
  btn.disabled = true;
  setStatus(loginStatus, "Abriendo sesión...");
  try {
    await signInWithGoogle(projectKey);
    btn.classList.add("hidden");
    chk?.classList.remove("hidden");
    setStatus(loginStatus, "");
  } catch (err) {
    setStatus(loginStatus, err.message || "No se pudo iniciar sesión", "err");
    btn.disabled = false;
  }
}

$("#btnLoginDocentes")?.addEventListener("click", () => handleLoginBtn("docentes", "btnLoginDocentes", "chkDocentes"));
$("#btnLoginRip")?.addEventListener("click",      () => handleLoginBtn("rip",      "btnLoginRip",      "chkRip"));
$("#btnLoginAdmin")?.addEventListener("click",    () => handleLoginBtn("admin",    "btnLoginAdmin",    "chkAdmin"));

btnLogout?.addEventListener("click", async () => {
  await signOutFirebase();
  showLoggedOut();
});

onMainAuthChanged((user) => {
  if (user) showLoggedIn(user);
  else showLoggedOut();
});

/* =========================
   Tabs
========================= */
const tabBtns = $$(".tab");
const views = {
  registrar: $("#view-registrar"),
  solicitudes: $("#view-solicitudes"),
  resumen: $("#view-resumen"),
  rip: $("#view-rip"),
  asistencia: $("#view-asistencia"),
  horarios: $("#view-horarios"),
  nomina: $("#view-nomina"),
  equipo: $("#view-equipo")
};

function setTab(name) {
  if (!canAccessTab(name)) {
    const fallback = allowedTabsForRole(currentUserRole)[0] || "registrar";
    if (name !== fallback) return setTab(fallback);
  }

  tabBtns.forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  Object.keys(views).forEach((k) => views[k]?.classList.toggle("hidden", k !== name));

  if (name === "resumen") loadSummary();
  if (name === "solicitudes") loadSolicitudes();
  if (name === "rip") loadRIP();
  if (name === "asistencia") initAsistenciaView();
  if (name === "horarios") loadHorarios();
  if (name === "nomina") loadNomina();
}

tabBtns.forEach((btn) => btn.addEventListener("click", () => setTab(btn.dataset.tab)));

/* =========================
   Config
========================= */
async function loadConfig() {
  try {
    const res = await fetch("./config.json", { cache: "no-store" });
    if (!res.ok) throw new Error("No se pudo leer config.json");
    CONFIG = await res.json();
    try {
      const equipo = await listEquipoFirestore();
      if (Array.isArray(equipo) && equipo.length) {
        CONFIG.empleados = equipo.map((e) => ({ ...e, id: e.id || e.documento || e._id }));
      }
    } catch (err) {
      console.warn("No se pudo cargar Equipo desde Firestore:", err.message);
    }
    // No cargamos horarios de docentes/admin al arrancar: eso obligaba a iniciar
    // sesión en docentes-hub (popups). Las pestañas Horarios y Asistencia cargan
    // ese paquete por su cuenta cuando el admin las abre.
    hydrateAsistenciaControls();
    hydrateSummaryPeople();
  } catch (err) {
    console.error(err);
    toast("Error cargando config.json");
  }
}

/* =========================
   Horarios del equipo
========================= */
function renderHorarios() {
  const cont = $("#horariosGrid");
  if (!cont || !CONFIG) return;
  cont.innerHTML = "";

  const dias = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado"];

  CONFIG.empleados.forEach((emp) => {
    const card = document.createElement("div");
    card.className = `horarioCard ${emp.elegibleAsistencia ? "" : "mutedCard"}`;

    const changes = [];
    if (emp.jornadaBase && emp.jornadaConFestivo) {
      Object.keys(emp.jornadaConFestivo).forEach((dia) => {
        const base = emp.jornadaBase?.[dia];
        const fest = emp.jornadaConFestivo?.[dia];
        if (base && fest && (base.inicio !== fest.inicio || base.fin !== fest.fin)) {
          changes.push(`${DIAS_LABEL[dia]} ${fest.inicio}–${fest.fin}`);
        }
      });
    }

    card.innerHTML = `
      <div class="horarioHead">
        <div>
          <h3>${escapeHtml(emp.nombre)}${emp.alias ? ` · ${escapeHtml(emp.alias)}` : ""}</h3>
          <p>${escapeHtml(emp.rol || "Equipo")}${emp.fuenteAsistencia ? ` · ${escapeHtml(emp.fuenteAsistencia)}` : ""}</p>
        </div>
        <span class="badge ${emp.elegibleAsistencia ? "" : "soft"}">${emp.elegibleAsistencia ? "Asistencia" : "Solo novedades"}</span>
      </div>
      <div class="horarioRows">
        ${emp.jornadaBase ? dias.map((dia) => {
          const j = emp.jornadaBase?.[dia];
          return `
            <div class="diaRow">
              <span>${DIAS_LABEL[dia]}</span>
              <b>${j ? `${escapeHtml(j.inicio)}–${escapeHtml(j.fin)}` : "Libre"}</b>
            </div>`;
        }).join("") : `<div class="small">${escapeHtml(emp.nota || "Sin jornada definida")}</div>`}
      </div>
      ${changes.length ? `<div class="horarioFoot"><b>⚡ Semana con festivo:</b> ${escapeHtml(changes.join(" · "))}</div>` : ""}
      ${emp.nota ? `<div class="horarioNote">${escapeHtml(emp.nota)}</div>` : ""}
    `;
    cont.appendChild(card);
  });
}

async function loadHorarios() {
  try {
    await getProjectToken("admin");
    await getProjectToken("docentes");
    const month = aMes?.value || todayMonth();
    if (!firebaseBundleCache || firebaseBundleMonth !== month || firebaseBundleScope !== "horarios") {
      firebaseBundleCache = await fetchFirebaseAttendanceBundle(month, { admin: true, docentes: true, rip: false });
      firebaseBundleMonth = month;
      firebaseBundleScope = "horarios";
    }
    CONFIG = mergeFirebaseEmployees(CONFIG, firebaseBundleCache.employees);
    renderHorarios();
  } catch (err) {
    toast("Error horarios: " + err.message);
    renderHorarios();
  }
}

/* =========================
   Resumen mensual
========================= */
const btnRefresh = $("#btnRefresh");
const btnApplySummary = $("#btnApplySummary");
const btnClearSummary = $("#btnClearSummary");
const s = { mes: $("#sMes"), persona: $("#sPersona"), documento: $("#sDocumento"), estado: $("#sEstado"), q: $("#sQ") };
const kpi = { count: $("#kpiCount"), hours: $("#kpiHours"), people: $("#kpiPeople") };
const summaryList = $("#summaryList");
const summaryTypeKpis = $("#summaryTypeKpis");
const summaryTeacherKpis = $("#summaryTeacherKpis");

function getSummaryFilters() {
  return {
    mes: s.mes?.value.trim() || "",
    persona: s.persona?.value.trim() || "",
    documento: s.documento?.value.trim() || "",
    estado: s.estado?.value.trim() || "",
    q: s.q?.value.trim() || ""
  };
}

function hydrateSummaryPeople() {
  if (!s.persona || !CONFIG) return;
  const current = s.persona.value;
  const options = empleadosNovedades()
    .slice()
    .sort((a, b) => String(a.nombre || "").localeCompare(String(b.nombre || ""), "es"))
    .map((emp) => `<option value="${escapeHtml(emp.nombre || "")}">${escapeHtml(emp.nombre || emp.documento || "")}${emp.documento ? ` · ${escapeHtml(emp.documento)}` : ""}</option>`)
    .join("");
  s.persona.innerHTML = `<option value="">Todas</option>${options}`;
  s.persona.value = current;
}

const TIPO_META = {
  vacaciones:     { label: "Vacaciones", icon: "🏖️", cls: "tRem" },
  movimiento_contrato: { label: "Movimiento de contrato", icon: "📝", cls: "tOtro" },
  incapacidad:    { label: "Incapacidad médica",     icon: "🏥", cls: "tIncap" },
  remunerada:     { label: "Licencia remunerada",    icon: "💼", cls: "tRem" },
  no_remunerada:  { label: "Licencia no remunerada", icon: "📄", cls: "tNoRem" },
  cambio_horario: { label: "Cambio de horario",      icon: "🔄", cls: "tCambio" },
  horas_extras:   { label: "Horas extra",            icon: "⏱️", cls: "tHoras" },
  clases_extra:   { label: "Clases extra",           icon: "🎵", cls: "tClases" },
  bonificaciones: { label: "Bonificación",           icon: "🎁", cls: "tBoni" }
};

function tipoMeta(row) {
  const key = String(row.rawTipo || "").trim();
  return TIPO_META[key] || { label: row.tipo || "Novedad", icon: "•", cls: "tOtro" };
}

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts[1]?.[0] || "")).toUpperCase();
}

function periodoNovedad(r) {
  const fmt = (d) => {
    if (!d) return "";
    // Las fechas de permisos se guardan sin hora (YYYY-MM-DD). new Date() las
    // interpreta como UTC y en Colombia las mostraba un día antes.
    const dateOnly = String(d).match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    const dt = dateOnly
      ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 12)
      : new Date(d);
    return Number.isNaN(dt.getTime()) ? String(d) : dt.toLocaleDateString("es-CO", { day: "2-digit", month: "short", year: "numeric" });
  };
  if (r.fechaInicio) return r.fechaFin && r.fechaFin !== r.fechaInicio ? `${fmt(r.fechaInicio)} → ${fmt(r.fechaFin)}` : fmt(r.fechaInicio);
  if (r.fechaAusencia) return fmt(r.fechaAusencia);
  return r.mes || "";
}

function summaryEstadoClass(estado) {
  const e = normKey(estado);
  if (e === "aprobado" || e === "pagado") return "ok";
  if (e === "denegado" || e === "rechazado") return "danger";
  if (e === "en_proceso") return "warn";
  if (e === "registrado") return "soft";
  return "soft";
}

function daysInNovedad(row, month = "") {
  const explicit = toNumber(row.numeroDias || row.dias || row.dias_novedad || 0);
  const startValue = row.fechaInicio || row.fechaAusencia;
  if (!startValue) return explicit;
  const start = new Date(`${String(startValue).slice(0, 10)}T12:00:00`);
  const end = new Date(`${String(row.fechaFin || startValue).slice(0, 10)}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || end < start) return 0;
  // Si el permiso cruza meses, cada resumen mensual muestra únicamente
  // los días que realmente pertenecen al mes consultado.
  if (month) {
    const [year, monthNumber] = month.split("-").map(Number);
    const monthStart = new Date(year, monthNumber - 1, 1, 12);
    const monthEnd = new Date(year, monthNumber, 0, 12);
    const overlapStart = start > monthStart ? start : monthStart;
    const overlapEnd = end < monthEnd ? end : monthEnd;
    if (overlapEnd < overlapStart) return 0;
    if (start.getTime() === end.getTime() && explicit) return explicit;
    return Math.round((overlapEnd - overlapStart) / 86400000) + 1;
  }
  return explicit || Math.round((end - start) / 86400000) + 1;
}

function formatMetric(value, suffix = "") {
  const rounded = Math.round(value * 100) / 100;
  return `${rounded.toLocaleString("es-CO")}${suffix ? ` ${suffix}` : ""}`;
}

function renderSummaryAnalytics(rows) {
  const selectedMonth = s.mes?.value || "";
  const attendanceBaseline = selectedMonth && CONFIG
    ? buildAsistenciaReport(CONFIG, [], { month: selectedMonth }).summaries
    : [];
  const attendanceByPerson = new Map();
  for (const item of attendanceBaseline) {
    const emp = item.empleado || {};
    [emp.id, emp.documento, emp.nombre].filter(Boolean).forEach((value) => attendanceByPerson.set(normKey(value), item));
  }
  const types = [
    ["incapacidad", "Incapacidades", "días"], ["remunerada", "Licencias remuneradas", "días"],
    ["no_remunerada", "Licencias no remuneradas", "días"], ["horas_extras", "Horas extra", "horas"],
    ["clases_extra", "Clases extra", "clases"], ["bonificaciones", "Bonificaciones", "bonificaciones"]
  ];
  if (summaryTypeKpis) summaryTypeKpis.innerHTML = types.map(([key, label, unit]) => {
    const items = rows.filter((row) => String(row.rawTipo || "").trim() === key);
    let measure = items.length;
    if (["incapacidad", "remunerada", "no_remunerada"].includes(key)) measure = items.reduce((sum, row) => sum + daysInNovedad(row, selectedMonth), 0);
    if (key === "horas_extras") measure = items.reduce((sum, row) => sum + toNumber(row.horas), 0);
    if (key === "clases_extra") measure = items.reduce((sum, row) => sum + toNumber(row.cantidad), 0);
    return `<div class="typeKpi ${TIPO_META[key]?.cls || "tOtro"}"><div class="typeKpiLabel">${escapeHtml(label)}</div><div class="typeKpiValue">${formatMetric(measure, unit)}</div><div class="typeKpiSub">${items.length} ${items.length === 1 ? "registro" : "registros"}</div></div>`;
  }).join("");
  if (!summaryTeacherKpis) return;
  const byPerson = new Map();
  for (const row of rows) {
    const name = String(row.persona || "Sin persona").trim() || "Sin persona";
    const key = String(row.documento || name).trim().toLowerCase();
    if (!byPerson.has(key)) byPerson.set(key, { name, documento: row.documento || "", total: 0, permisos: 0, permisoDays: 0, incapacidad: 0, remunerada: 0, noRemunerada: 0, horas: 0, bonificaciones: 0 });
    const person = byPerson.get(key); const tipo = String(row.rawTipo || "").trim(); person.total += 1;
    if (["incapacidad", "remunerada", "no_remunerada"].includes(tipo)) {
      person.permisos += 1;
      person.permisoDays += daysInNovedad(row, selectedMonth);
    }
    if (tipo === "incapacidad") person.incapacidad += 1;
    if (tipo === "remunerada") person.remunerada += 1;
    if (tipo === "no_remunerada") person.noRemunerada += 1;
    if (tipo === "horas_extras") person.horas += toNumber(row.horas);
    if (tipo === "bonificaciones") person.bonificaciones += 1;
  }
  const people = Array.from(byPerson.values()).sort((a, b) => b.permisos - a.permisos || b.total - a.total || a.name.localeCompare(b.name, "es"));
  summaryTeacherKpis.innerHTML = !people.length ? `<div class="summaryEmpty">Sin novedades para analizar en este periodo.</div>` : people.map((person) => `<div class="teacherKpiRow"><div class="teacherKpiIdentity"><div class="avatar sm">${escapeHtml(initials(person.name))}</div><div><strong>${escapeHtml(person.name)}</strong>${person.documento ? `<span>${escapeHtml(person.documento)}</span>` : ""}</div></div><div class="teacherKpiMetrics"><span><b>${person.permisos}</b> permisos</span><span>${person.incapacidad} incap. · ${person.remunerada} rem. · ${person.noRemunerada} no rem.</span>${person.horas ? `<span>${formatMetric(person.horas, "h extra")}</span>` : ""}${person.bonificaciones ? `<span>${person.bonificaciones} bonif.</span>` : ""}</div><div class="teacherKpiTotal">${person.total}<small>novedades</small></div></div>`).join("");
  if (people.length && selectedMonth) {
    summaryTeacherKpis.innerHTML = people.map((person) => {
      const attendance = attendanceByPerson.get(normKey(person.documento)) || attendanceByPerson.get(normKey(person.name));
      const scheduledDays = attendance ? attendance.expected + attendance.future : 0;
      const rate = scheduledDays ? Math.round((person.permisoDays / scheduledDays) * 1000) / 10 : 0;
      const attendanceMetric = attendance
        ? `<span class="permissionRate"><b>${formatMetric(person.permisoDays, "dias")}</b> permiso · ${rate}% de ${scheduledDays} dias programados (${attendance.future} por trabajar)</span>`
        : "";
      return `<div class="teacherKpiRow"><div class="teacherKpiIdentity"><div class="avatar sm">${escapeHtml(initials(person.name))}</div><div><strong>${escapeHtml(person.name)}</strong>${person.documento ? `<span>${escapeHtml(person.documento)}</span>` : ""}</div></div><div class="teacherKpiMetrics"><span><b>${person.permisos}</b> permisos</span><span>${person.incapacidad} incap. · ${person.remunerada} rem. · ${person.noRemunerada} no rem.</span>${attendanceMetric}${person.horas ? `<span>${formatMetric(person.horas, "h extra")}</span>` : ""}${person.bonificaciones ? `<span>${person.bonificaciones} bonif.</span>` : ""}</div><div class="teacherKpiTotal">${person.total}<small>novedades</small></div></div>`;
    }).join("");
  }
}

function renderSummary(rows) {
  const totalHours = rows.reduce((a, r) => a + toNumber(r.horas), 0);
  const peopleSet = new Set(rows.map((r) => String(r.persona || "").trim()).filter(Boolean));

  if (kpi.count) kpi.count.textContent = String(rows.length);
  if (kpi.hours) kpi.hours.textContent = String(Math.round(totalHours * 100) / 100);
  if (kpi.people) kpi.people.textContent = String(peopleSet.size);
  renderSummaryAnalytics(rows);

  if (!summaryList) return;
  summaryList.innerHTML = "";
  if (!rows.length) {
    summaryList.innerHTML = `<div class="summaryEmpty">Sin novedades con esos filtros.</div>`;
    return;
  }

  // Agrupar por categoría (tipo) → una columna por categoría
  const byTipo = new Map();
  for (const r of rows) {
    const key = String(r.rawTipo || "").trim() || (r.tipo || "otro");
    if (!byTipo.has(key)) byTipo.set(key, []);
    byTipo.get(key).push(r);
  }

  // Orden de columnas: el de TIPO_META primero, luego cualquier extra.
  const orden = Object.keys(TIPO_META);
  const claves = Array.from(byTipo.keys()).sort((a, b) => {
    const ia = orden.indexOf(a); const ib = orden.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const summaryRows = [];
  const board = document.createElement("div");
  board.className = "catBoard";

  for (const clave of claves) {
    const list = byTipo.get(clave);
    const meta = TIPO_META[clave] || { label: list[0]?.tipo || "Otro", icon: "•", cls: "tOtro" };
    const horas = list.reduce((a, r) => a + toNumber(r.horas), 0);

    const cardsHtml = list
      .slice()
      .sort((a, b) => String(b.creadoEn || "").localeCompare(String(a.creadoEn || "")))
      .map((r) => {
        const idx = summaryRows.push(r) - 1;
        const h = toNumber(r.horas);
        const esNoRem = String(r.rawTipo || "") === "no_remunerada";
        const tieneCarta = esNoRem || String(r.rawTipo || "") === "cambio_horario";

        const acciones = [];
        if (r.soporteUrl) acciones.push(`<button class="btn tiny" data-soporte="${idx}">📎 Soporte</button>`);
        if (tieneCarta)   acciones.push(`<button class="btn tiny" data-autorizacion="${idx}">📄 Autorización</button>`);
        if (currentUserRole === "admin") {
          acciones.push(`<button class="btn tiny ghost" data-edit-novedad="${escapeHtml(r.path)}">Modificar</button>`);
          acciones.push(`<button class="btn tiny ghost danger" data-delete-novedad="${escapeHtml(r.path)}">Eliminar</button>`);
        }

        return `
          <div class="catCard">
            <div class="catCardTop">
              <div class="catPersona">
                <div class="avatar sm">${escapeHtml(initials(r.persona))}</div>
                <div class="catPersonaName">${escapeHtml(r.persona || "Sin persona")}</div>
              </div>
              <span class="badge ${summaryEstadoClass(r.estado)}">${escapeHtml(r.estado || "—")}</span>
            </div>
            <div class="novMeta">
              ${periodoNovedad(r) ? `<span>🗓️ ${escapeHtml(periodoNovedad(r))}</span>` : ""}
              ${h ? `<span>⏱️ ${Math.round(h * 100) / 100} h</span>` : ""}
              ${r.documento ? `<span>🆔 ${escapeHtml(r.documento)}</span>` : ""}
            </div>
            ${r.detalle ? `<div class="novDetalle">${escapeHtml(r.detalle)}</div>` : ""}
            ${r.comentarioContabilidad ? `<div class="novDetalle"><b>Contabilidad:</b> ${escapeHtml(r.comentarioContabilidad)}</div>` : ""}
            ${acciones.length ? `<div class="novActions">${acciones.join("")}</div>` : ""}
          </div>`;
      }).join("");

    const column = document.createElement("div");
    column.className = "catColumn";
    column.innerHTML = `
      <div class="catColHead ${meta.cls}">
        <span class="catColIcon">${meta.icon}</span>
        <span class="catColTitle">${escapeHtml(meta.label)}</span>
        <span class="catColCount">${list.length}${horas ? ` · ${Math.round(horas * 100) / 100} h` : ""}</span>
      </div>
      <div class="catColBody">${cardsHtml}</div>`;
    board.appendChild(column);
  }

  summaryList.appendChild(board);

  $$("[data-soporte]", summaryList).forEach((btn) => {
    btn.addEventListener("click", () => verSoporte(summaryRows[Number(btn.dataset.soporte)]));
  });
  $$("[data-autorizacion]", summaryList).forEach((btn) => {
    btn.addEventListener("click", () => verAutorizacion(summaryRows[Number(btn.dataset.autorizacion)]));
  });
  $$("[data-edit-novedad]", summaryList).forEach((btn) => {
    btn.addEventListener("click", () => editNovedad(btn.dataset.editNovedad, rows));
  });
  $$("[data-delete-novedad]", summaryList).forEach((btn) => {
    btn.addEventListener("click", () => removeNovedad(btn.dataset.deleteNovedad));
  });
}

/* ===== Modal genérico (soportes / autorización) ===== */
const modalOverlay = $("#modalOverlay");
const modalTitle = $("#modalTitle");
const modalBody = $("#modalBody");
const modalOpenLink = $("#modalOpenLink");
const modalPrint = $("#modalPrint");

function openModal(title, html, { link = "", printable = false } = {}) {
  if (!modalOverlay) return;
  if (modalTitle) modalTitle.textContent = title;
  if (modalBody) modalBody.innerHTML = html;
  if (modalOpenLink) {
    modalOpenLink.classList.toggle("hidden", !link);
    if (link) modalOpenLink.href = link;
  }
  if (modalPrint) modalPrint.classList.toggle("hidden", !printable);
  modalOverlay.classList.remove("hidden");
}

function closeModal() {
  modalOverlay?.classList.add("hidden");
  if (modalBody) modalBody.innerHTML = "";
}

$("#modalClose")?.addEventListener("click", closeModal);
modalOverlay?.addEventListener("click", (e) => { if (e.target === modalOverlay) closeModal(); });
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });
modalPrint?.addEventListener("click", () => {
  const win = window.open("", "_blank", "width=800,height=900");
  if (!win) return;
  win.document.write(`<html><head><title>Autorización</title><style>body{font-family:Arial,sans-serif;padding:32px;line-height:1.6;color:#111}</style></head><body>${modalBody.innerHTML}</body></html>`);
  win.document.close();
  win.focus();
  win.print();
});

function verSoporte(r) {
  if (!r?.soporteUrl) return;
  const url = r.soporteUrl;
  const tipo = String(r.soporteTipo || "");
  const nombre = r.soporteNombre || "Soporte";
  let body;
  if (/^image\//.test(tipo) || /\.(png|jpe?g|webp|gif)(\?|$)/i.test(url)) {
    body = `<img src="${escapeHtml(url)}" alt="${escapeHtml(nombre)}" class="modalImg"/>`;
  } else if (/pdf/i.test(tipo) || /\.pdf(\?|$)/i.test(url)) {
    body = `<iframe src="${escapeHtml(url)}" class="modalFrame" title="${escapeHtml(nombre)}"></iframe>`;
  } else {
    body = `<p class="small">No se puede previsualizar este archivo (${escapeHtml(tipo || "tipo desconocido")}).</p>`;
  }
  openModal(`Soporte · ${nombre}`, body, { link: url });
}

function verAutorizacion(r) {
  if (String(r.rawTipo || "") === "cambio_horario") {
    const htmlCH = buildCambioHorarioText({
      nombreCompleto: r.persona || r.nombre || "",
      tipoDocumento:  r.tipoDocumento || "CC",
      numeroDocumento: r.numeroDocumento || r.documento || "",
      cargo:          r.cargo || "",
      fechaAfectada:  r.fechaAusencia || r.fechaInicio || "",
      motivoBreve:    r.motivoBreve || r.detalle || "",
      propuesta:      r.propuesta || ""
    });
    openModal("Autorización de cambio de horario", `<div class="authDoc">${htmlCH}</div>`, { printable: true });
    return;
  }
  const html = buildAutorizacionText({
    nombreCompleto: r.persona || r.nombre || "",
    tipoDocumento:  r.tipoDocumento || "CC",
    numeroDocumento: r.numeroDocumento || r.documento || "",
    cargo:          r.cargo || "",
    numeroDias:     r.numeroDias || "",
    fechaAusencia:  r.fechaAusencia || "",
    motivoBreve:    r.motivoBreve || r.detalle || ""
  });
  openModal("Autorización de descuento", `<div class="authDoc">${html}</div>`, { printable: true });
}

async function editNovedad(path, rows) {
  const row = rows.find((r) => r.path === path);
  if (!row) return;
  const fecha = String(row.fechaInicio || row.fechaAusencia || row.fecha || "").slice(0, 10);
  const valor = row.valor_total ?? row.valor ?? row.monto ?? row.total ?? row.cantidad ?? "";
  openModal("Modificar novedad", `
    <form id="editNovedadForm" class="formGrid">
      <label class="wide"><span>Nombre</span><input name="persona" type="text" value="${escapeHtml(row.persona || row.nombre || "")}" required></label>
      <label><span>Fecha</span><input name="fecha" type="date" value="${escapeHtml(fecha)}"></label>
      <label><span>Valor</span><input name="valor" type="number" min="0" step="1" value="${escapeHtml(valor)}"></label>
      <label><span>Estado</span><input name="estado" type="text" value="${escapeHtml(row.estado || "")}"></label>
      <label class="wide"><span>Detalle / observaciones</span><textarea name="detalle" rows="4">${escapeHtml(row.detalle || "")}</textarea></label>
      <label class="wide"><span>Comentario para contabilidad</span><textarea name="comentarioContabilidad" rows="3">${escapeHtml(row.comentarioContabilidad || "")}</textarea></label>
      <div class="wide formActions"><button class="btn" type="submit">Guardar cambios</button></div>
    </form>`);

  $("#editNovedadForm", modalBody)?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const persona = String(form.get("persona") || "").trim();
    const nuevaFecha = String(form.get("fecha") || "").trim();
    const valorTexto = String(form.get("valor") || "").trim();
    const detalle = String(form.get("detalle") || "").trim();
    const data = {
      persona,
      nombre: persona,
      estado: String(form.get("estado") || "").trim(),
      descripcion: detalle,
      observaciones: detalle,
      comentarioContabilidad: String(form.get("comentarioContabilidad") || "").trim(),
      actualizadoPor: currentUserEmail
    };
    if (nuevaFecha) {
      // Conserva el tipo de fecha de la novedad y sincroniza el período para
      // que aparezca en el mes correcto después de editarla.
      if (row.fechaAusencia && !row.fechaInicio) data.fechaAusencia = nuevaFecha;
      else data.fechaInicio = nuevaFecha;
      if (row.fechaFin && row.fechaFin === (row.fechaInicio || row.fechaAusencia)) data.fechaFin = nuevaFecha;
      data.mes = nuevaFecha.slice(0, 7);
    }
    if (valorTexto !== "") {
      const valorNumero = Number(valorTexto);
      if (!Number.isFinite(valorNumero)) return toast("El valor debe ser un número válido");
      data.valor_total = valorNumero;
      // Las bonificaciones automáticas guardan el valor también en cantidad.
      if (String(row.rawTipo || "") === "bonificaciones") data.cantidad = valorNumero;
    }
    try {
      await updateNovedad(path, data);
      closeModal();
      toast("Novedad actualizada");
      await loadSummary();
    } catch (err) {
      toast("Error actualizando novedad: " + err.message);
    }
  });
}

async function removeNovedad(path) {
  if (!confirm("Eliminar esta novedad? Esta accion no se puede deshacer.")) return;
  try {
    await deleteNovedad(path);
    toast("Novedad eliminada");
    loadSummary();
  } catch (err) {
    toast("Error eliminando novedad: " + err.message);
  }
}

async function loadSummary() {
  try {
    toast("Cargando resumen...");
    await getProjectToken("admin");
    const data = await listNovedadesFirestore(getSummaryFilters());
    renderSummary(Array.isArray(data) ? data : []);
    toast("OK");
  } catch (err) {
    toast("Error: " + err.message);
  }
}

btnApplySummary?.addEventListener("click", (e) => { e.preventDefault(); loadSummary(); });
btnClearSummary?.addEventListener("click", (e) => {
  e.preventDefault();
  if (s.mes) s.mes.value = "";
  if (s.persona) s.persona.value = "";
  if (s.documento) s.documento.value = "";
  if (s.estado) s.estado.value = "";
  if (s.q) s.q.value = "";
  loadSummary();
});

/* =========================
   Solicitudes y seguimiento
========================= */
const sol = {
  q: $("#solQ"),
  documento: $("#solDocumento"),
  tipo: $("#solTipo"),
  estado: $("#solEstado"),
  list: $("#solicitudesList"),
  btn: $("#btnLoadSolicitudes"),
  pendientes: $("#solPendientes"),
  proceso: $("#solProceso"),
  aprobadas: $("#solAprobadas"),
  denegadas: $("#solDenegadas"),
  total: $("#solTotal")
};

const SOL_ESTADOS = {
  pendiente: "Pendiente",
  en_proceso: "En proceso",
  aprobado: "Aprobado",
  denegado: "Denegado",
  registrado: "Registrado"
};

// Solicitudes cargadas en pantalla, indexadas por su path de Firestore.
// Sirve para conocer el correo destino al cambiar el estado.
let solicitudesPorPath = {};

// Notifica por correo (Apps Script) el cambio de estado de una solicitud.
// La URL del Web App se configura en config.json → notificaciones.appsScriptUrl.
// Es best-effort: nunca bloquea ni rompe el flujo si falla.
async function notificarCambioEstado(row, estado) {
  const url = CONFIG?.notificaciones?.appsScriptUrl || "";
  if (!url || !row) return;
  const to = normEmail(row.solicitanteEmail || row.creadoPorEmail || row.email || row.correo || "");
  if (!to) return;

  const payload = {
    to,
    persona: row.persona || "",
    documento: row.documento || "",
    tipo: row.tipo || row.rawTipo || "",
    estado,
    estadoLabel: SOL_ESTADOS[estado] || estado,
    detalle: row.detalle || "",
    revisadoPor: currentUserEmail || "",
    soporteUrl: row.soporteUrl || "",
    fecha: new Date().toISOString()
  };

  try {
    // text/plain evita el preflight CORS; no-cors permite el envío aunque
    // Apps Script no devuelva cabeceras CORS (respuesta no legible, no importa).
    await fetch(url, {
      method: "POST",
      mode: "no-cors",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify(payload)
    });
  } catch (err) {
    console.warn("No se pudo enviar el correo de notificación:", err.message);
  }
}

function fmtDateTime(value) {
  const d = new Date(value);
  if (!value || Number.isNaN(d.getTime())) return "";
  return d.toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" });
}

function solicitudEstadoClass(estado) {
  if (estado === "aprobado") return "ok";
  if (estado === "denegado") return "danger";
  if (estado === "en_proceso") return "warn";
  return "soft";
}

function getSolicitudFilters() {
  // Documentos propios del usuario (de su perfil de Equipo) para reconocer
  // las novedades que se registraron por su número de documento.
  const emp = empleadoActual();
  const ownDocumentos = [emp?.documento, emp?._id, emp?.id, emp?.numeroDocumento]
    .map((d) => String(d || "").trim())
    .filter(Boolean);
  return {
    q: sol.q?.value || "",
    documento: sol.documento?.value || "",
    tipo: sol.tipo?.value || "",
    estado: sol.estado?.value || "",
    email: currentUserEmail,
    ownDocumentos: Array.from(new Set(ownDocumentos)),
    includeAll: currentUserRole === "admin"
  };
}

function renderSolicitudes(rows) {
  const counts = rows.reduce((acc, row) => {
    const estado = row.estado || "pendiente";
    acc[estado] = (acc[estado] || 0) + 1;
    return acc;
  }, {});

  if (sol.pendientes) sol.pendientes.textContent = String(counts.pendiente || 0);
  if (sol.proceso) sol.proceso.textContent = String(counts.en_proceso || 0);
  if (sol.aprobadas) sol.aprobadas.textContent = String(counts.aprobado || 0);
  if (sol.denegadas) sol.denegadas.textContent = String(counts.denegado || 0);
  if (sol.total) sol.total.textContent = String(rows.length);

  if (!sol.list) return;
  sol.list.innerHTML = "";
  if (!rows.length) {
    sol.list.innerHTML = `<div class="summaryEmpty">No hay solicitudes con esos filtros.</div>`;
    return;
  }

  // Agrupar por categoría (tipo) → una columna por categoría, igual que el resumen.
  const byTipo = new Map();
  for (const r of rows) {
    const key = String(r.rawTipo || "").trim() || (r.tipo || "otro");
    if (!byTipo.has(key)) byTipo.set(key, []);
    byTipo.get(key).push(r);
  }
  const orden = Object.keys(TIPO_META);
  const claves = Array.from(byTipo.keys()).sort((a, b) => {
    const ia = orden.indexOf(a); const ib = orden.indexOf(b);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  const solViewRows = [];
  const board = document.createElement("div");
  board.className = "catBoard";

  for (const clave of claves) {
    const list = byTipo.get(clave);
    const meta = TIPO_META[clave] || { label: list[0]?.tipo || "Otro", icon: "•", cls: "tOtro" };

    const cardsHtml = list
      .slice()
      .sort((a, b) => String(b.creadoEn || "").localeCompare(String(a.creadoEn || "")))
      .map((row) => {
        const estado = row.estado || "pendiente";
        const idx = solViewRows.push(row) - 1;
        const esNoRem = String(row.rawTipo || "") === "no_remunerada";
        const tieneCarta = esNoRem || String(row.rawTipo || "") === "cambio_horario";

        const acciones = [];
        if (row.soporteUrl) acciones.push(`<button class="btn tiny" data-sol-soporte="${idx}">📎 Soporte</button>`);
        if (tieneCarta)     acciones.push(`<button class="btn tiny" data-sol-autorizacion="${idx}">📄 Autorización</button>`);

        const adminSelect = currentUserRole === "admin" ? `
          <label class="estadoSelect">
            <span>Estado</span>
            <select data-solicitud-estado="${escapeHtml(row.path)}">
              ${Object.entries(SOL_ESTADOS).filter(([key]) => key !== "registrado").map(([key, label]) =>
                `<option value="${key}" ${estado === key ? "selected" : ""}>${label}</option>`
              ).join("")}
            </select>
          </label>` : "";

        return `
          <div class="catCard">
            <div class="catCardTop">
              <div class="catPersona">
                <div class="avatar sm">${escapeHtml(initials(row.persona))}</div>
                <div class="catPersonaName">${escapeHtml(row.persona || "Sin persona")}</div>
              </div>
              <span class="badge ${summaryEstadoClass(estado)}">${escapeHtml(SOL_ESTADOS[estado] || estado)}</span>
            </div>
            <div class="novMeta">
              ${periodoNovedad(row) ? `<span>🗓️ ${escapeHtml(periodoNovedad(row))}</span>` : ""}
              ${row.documento ? `<span>🆔 ${escapeHtml(row.documento)}</span>` : ""}
              <span>📨 ${escapeHtml(fmtDateTime(row.creadoEn) || "—")}</span>
              ${row.revisadoPor ? `<span>👤 ${escapeHtml(row.revisadoPor)}</span>` : ""}
            </div>
            ${row.solicitanteEmail || row.creadoPorEmail ? `<div class="solEmail">${escapeHtml(row.solicitanteEmail || row.creadoPorEmail)}</div>` : ""}
            ${row.detalle ? `<div class="novDetalle">${escapeHtml(row.detalle)}</div>` : ""}
            ${acciones.length || adminSelect ? `<div class="catCardActions">${acciones.join("")}${adminSelect}</div>` : ""}
          </div>`;
      }).join("");

    const column = document.createElement("div");
    column.className = "catColumn";
    column.innerHTML = `
      <div class="catColHead ${meta.cls}">
        <span class="catColIcon">${meta.icon}</span>
        <span class="catColTitle">${escapeHtml(meta.label)}</span>
        <span class="catColCount">${list.length}</span>
      </div>
      <div class="catColBody">${cardsHtml}</div>`;
    board.appendChild(column);
  }

  sol.list.appendChild(board);

  $$("[data-sol-soporte]", sol.list).forEach((btn) => {
    btn.addEventListener("click", () => verSoporte(solViewRows[Number(btn.dataset.solSoporte)]));
  });
  $$("[data-sol-autorizacion]", sol.list).forEach((btn) => {
    btn.addEventListener("click", () => verAutorizacion(solViewRows[Number(btn.dataset.solAutorizacion)]));
  });
  $$("[data-solicitud-estado]", sol.list).forEach((select) => {
    select.addEventListener("change", () => changeSolicitudEstado(select));
  });
}

async function loadSolicitudes() {
  try {
    const filters = getSolicitudFilters();
    // Identificamos al usuario por su correo, su documento de perfil o el
    // documento escrito a mano. Sin ninguno de los tres no podemos mostrar nada.
    const puedeIdentificar = filters.includeAll
      || filters.email
      || filters.ownDocumentos.length
      || String(filters.documento || "").trim();
    if (!puedeIdentificar) {
      if (sol.list) sol.list.innerHTML = `<div class="emptySmall">Ingresa tu número de documento para ver tus solicitudes y novedades subidas.</div>`;
      return;
    }
    toast("Cargando solicitudes...");
    await getProjectToken("admin");
    const rows = await listSolicitudesRevision(filters);
    solicitudesPorPath = {};
    rows.forEach((r) => { if (r.path) solicitudesPorPath[r.path] = r; });
    renderSolicitudes(rows);
    toast("Solicitudes listas");
  } catch (err) {
    toast("Error solicitudes: " + err.message);
    if (sol.list) sol.list.innerHTML = `<div class="small errText">${escapeHtml(err.message)}</div>`;
  }
}

async function changeSolicitudEstado(select) {
  const path = select.dataset.solicitudEstado;
  const estado = select.value;
  select.disabled = true;
  const row = solicitudesPorPath[path];
  try {
    await updateSolicitudEstado(path, estado, currentUserEmail);
    toast("Estado actualizado");
    // Notificar al solicitante por correo (best-effort, no bloquea la recarga).
    notificarCambioEstado(row, estado);
    await loadSolicitudes();
  } catch (err) {
    toast("Error actualizando: " + err.message);
    select.disabled = false;
  }
}

sol.btn?.addEventListener("click", (e) => { e.preventDefault(); loadSolicitudes(); });
sol.q?.addEventListener("input", () => loadSolicitudes());
sol.documento?.addEventListener("input", () => loadSolicitudes());
sol.tipo?.addEventListener("change", () => loadSolicitudes());
sol.estado?.addEventListener("change", () => loadSolicitudes());

/* =========================
   RIP
========================= */
const rMes        = $("#rMes");
const rDocente    = $("#rDocente");
const rSoloFuera  = $("#rSoloFuera");
const rQ          = $("#rQ");
const btnLoadRIP  = $("#btnLoadRIP");
const btnExportCSV = $("#btnExportCSV");
const rKpiCount   = $("#rKpiCount");
const rKpiOut     = $("#rKpiOut");
const rKpiHours   = $("#rKpiHours");
const rByModalidad    = $("#rByModalidad");
const rByClasificacion = $("#rByClasificacion");

const MESES_LABEL = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];
let ripSelectedTeachers = new Set();
const RIP_BONUS_RATES = {
  MS: 21000,
  MV: 21000,
  MH: 25000,
  TRANSPORTE: 3500
};

function jornadasFromConfig() {
  const out = defaultJornadas();
  for (const emp of empleadosAsistencia()) {
    if (!emp.jornadaBase) continue;
    const jornada = {};
    for (const [dia, j] of Object.entries(emp.jornadaBase)) {
      jornada[dia] = j ? [`${j.inicio}-${j.fin}`] : [];
    }
    // El RIP puede traer el nombre legal completo y la configuración el nombre
    // corto. Registramos todos los alias para que ambos usen la misma jornada.
    for (const nombre of [emp.nombre, ...(emp.matchNames || [])]) {
      if (String(nombre || "").trim()) out[nombre] = jornada;
    }
  }
  return out;
}

function renderMini(target, pairs) {
  if (!target) return;
  target.innerHTML = "";
  if (!pairs.length) { target.innerHTML = `<div class="small">(sin datos)</div>`; return; }
  for (const it of pairs) {
    const row = document.createElement("div");
    row.className = "miniRow";
    row.innerHTML = `<span>${escapeHtml(it.k)}</span><b>${it.v}</b>`;
    target.appendChild(row);
  }
}

function renderRIP(list) {
  ripVisible = list;
  const outCount = list.filter((x) => x.fueraJornada === "SI").length;
  const hoursSum = list.reduce((a, x) => a + toNumber(x.horas), 0);
  if (rKpiCount) rKpiCount.textContent = String(list.length);
  if (rKpiOut)   rKpiOut.textContent   = String(outCount);
  if (rKpiHours) rKpiHours.textContent = String(Math.round(hoursSum * 100) / 100);
  renderMini(rByModalidad, countBy(list, "modalidad"));
  renderMini(rByClasificacion, countBy(list, "clasificacion"));
  renderRIPCalendar(list);
}

function ripItemId(it) {
  return String(it.id || it.raw?.id || [
    it.fechaStr,
    it.hora_inicio,
    it.docente,
    it.participante,
    it.modalidad
  ].join("|"));
}

function modalidadBase(modalidad) {
  const m = String(modalidad || "").trim().toUpperCase();
  if (m.startsWith("MH")) return "MH";
  if (m.startsWith("MS")) return "MS";
  if (m.startsWith("MV")) return "MV";
  return "";
}

function valorClaseRIP(it) {
  if (it.fueraJornada !== "SI") return 0;
  const base = modalidadBase(it.modalidad || it.clasificacion);
  return RIP_BONUS_RATES[base] || 0;
}

function transportEligibleClasses(rows) {
  const byTeacherDay = new Map();
  for (const [index, it] of rows.entries()) {
    const key = `${normKey(it.docente)}::${it.fechaStr || ""}`;
    if (!byTeacherDay.has(key)) byTeacherDay.set(key, []);
    byTeacherDay.get(key).push({ it, index });
  }

  const eligible = [];
  for (const dayRows of byTeacherDay.values()) {
    dayRows.sort((a, b) => (a.it.horaInicioMins ?? Infinity) - (b.it.horaInicioMins ?? Infinity) || a.index - b.index);
    for (let i = 0; i < dayRows.length; i += 1) {
      const current = dayRows[i].it;
      if (modalidadBase(current.modalidad || current.clasificacion) !== "MH") continue;

      const estudiante = normKey(current.participante || current.raw?.nombre || "");
      if (!estudiante) continue;
      // Solo cuenta el cambio desde una clase anterior; no se consideran clases
      // simultáneas como un desplazamiento entre estudiantes.
      const anterior = dayRows.slice(0, i).reverse().find(({ it }) =>
        (it.horaInicioMins ?? Infinity) < (current.horaInicioMins ?? Infinity) &&
        normKey(it.participante || it.raw?.nombre || "")
      )?.it;
      if (!anterior) continue;

      const estudianteAnterior = normKey(anterior.participante || anterior.raw?.nombre || "");
      if (estudianteAnterior !== estudiante) {
        eligible.push({
          ...current,
          motivo: `Cambio desde ${anterior.participante || "otro estudiante"}`
        });
      }
    }
  }
  return eligible;
}

function selectedRIPRows() {
  return ripVisible.filter((it) => ripSelectedIds.has(ripItemId(it)));
}

function calculateRIPBonuses(rows, { includeTransport = true } = {}) {
  const byTeacher = new Map();

  for (const it of rows) {
    const docente = String(it.docente || "").trim();
    if (!docente) continue;
    const key = normKey(docente);
    const val = valorClaseRIP(it);
    if (!byTeacher.has(key)) {
      byTeacher.set(key, {
        docente,
        clases: [],
        clasesPagas: [],
        clasesValor: 0,
        transporte: 0,
        total: 0
      });
    }
    const group = byTeacher.get(key);
    group.clases.push(it);
    group.clasesValor += val;
    if (val > 0) group.clasesPagas.push(it);

  }

  for (const clase of rows.filter((it) => includeTransport && it.bonificacionTransporte)) {
    const group = byTeacher.get(normKey(clase.docente));
    if (group) {
      group.transporte += RIP_BONUS_RATES.TRANSPORTE;
      if (!group.transporteDias) group.transporteDias = [];
      group.transporteDias.push({
        fechaStr: clase.fechaStr || "",
        motivo: clase.motivoTransporte || "Cambio de estudiante para MH",
        valor: RIP_BONUS_RATES.TRANSPORTE
      });
    }
  }

  for (const group of byTeacher.values()) {
    group.total = group.clasesValor + group.transporte;
  }

  return Array.from(byTeacher.values()).filter((g) => g.total > 0);
}

function formatRipBonusSummary(groups) {
  const total = groups.reduce((sum, group) => sum + group.total, 0);
  const clases = groups.reduce((sum, group) => sum + group.clases.length, 0);
  const transporte = groups.reduce((sum, group) => sum + (group.transporte || 0), 0);
  return `${clases} clase(s) · Transporte ${money(transporte)} · Total ${money(total)}`;
}

function transportEligibleGroups(rows) {
  return transportEligibleClasses(rows).map((it) => ({
    docente: it.docente || "",
    fechaStr: it.fechaStr || "",
    ripId: ripItemId(it),
    motivo: it.motivo || "Cambio de estudiante para MH",
    valor: RIP_BONUS_RATES.TRANSPORTE
  }));
}

function renderRIPCalendar(list) {
  const cal    = $("#ripCalendar");
  const detail = $("#ripDayDetail");
  if (!cal) return;

  // Agrupar por fecha
  const byDate = new Map();
  for (const it of list) {
    const key = it.fechaStr || it.fechaYmd;
    if (!key) continue;
    if (!byDate.has(key)) byDate.set(key, []);
    byDate.get(key).push(it);
  }

  const month = rMes?.value || todayMonth();
  const [y, m] = month.split("-").map(Number);
  const firstDay  = new Date(y, m - 1, 1);
  const lastDay   = new Date(y, m, 0);
  const startDow  = firstDay.getDay(); // 0=Dom

  const DOW = ["Dom","Lun","Mar","Mié","Jue","Vie","Sáb"];

  let html = `
    <div class="ripCalHead">
      <button class="btn ghost small-btn" id="ripPrevMonth">‹</button>
      <span class="ripCalMonthLabel">${MESES_LABEL[m - 1]} ${y}</span>
      <button class="btn ghost small-btn" id="ripNextMonth">›</button>
    </div>
    <div class="ripCalGrid">
      ${DOW.map((d) => `<div class="ripCalDow">${d}</div>`).join("")}
      ${Array(startDow).fill(`<div class="ripCalCell empty"></div>`).join("")}
  `;

  for (let d = 1; d <= lastDay.getDate(); d++) {
    const dateStr  = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const clases   = byDate.get(dateStr) || [];
    const hasFuera = clases.some((c) => c.fueraJornada === "SI");
    const hasAll   = clases.length > 0;

    html += `
      <div class="ripCalCell${hasAll ? (hasFuera ? " hasFuera" : " hasClases") : ""}" data-date="${dateStr}">
        <span class="ripCalDay">${d}</span>
        ${hasAll ? `<span class="ripCalCount${hasFuera ? " fuera" : ""}">${clases.length}</span>` : ""}
        ${hasFuera ? `<span class="ripCalFuera">â†‘ jornada</span>` : ""}
      </div>`;
  }

  html += `</div>`;

  if (!list.length) {
    html += `<div class="small" style="padding:16px 18px">No hay clases para este mes con los filtros actuales.</div>`;
  }

  cal.innerHTML = html;
  if (detail) showRIPSelectionDetail({
    title: `${MESES_LABEL[m - 1]} ${y}`,
    subtitle: "Clases visibles del mes",
    clases: list
  });

  // Click en día
  cal.querySelectorAll(".ripCalCell[data-date]").forEach((cell) => {
    cell.addEventListener("click", () => {
      const date   = cell.dataset.date;
      const clases = byDate.get(date) || [];
      if (!clases.length) return;
      cal.querySelectorAll(".ripCalCell").forEach((c) => c.classList.remove("active"));
      cell.classList.add("active");
      showRIPDayDetail(date, clases);
    });
  });

  // Navegación de mes
  cal.querySelector("#ripPrevMonth")?.addEventListener("click", () => {
    const prev = new Date(y, m - 2, 1);
    if (rMes) rMes.value = `${prev.getFullYear()}-${String(prev.getMonth() + 1).padStart(2, "0")}`;
    firebaseBundleCache = null;
    firebaseBundleScope = "";
    loadRIP();
  });
  cal.querySelector("#ripNextMonth")?.addEventListener("click", () => {
    const next = new Date(y, m, 1);
    if (rMes) rMes.value = `${next.getFullYear()}-${String(next.getMonth() + 1).padStart(2, "0")}`;
    firebaseBundleCache = null;
    firebaseBundleScope = "";
    loadRIP();
  });
}

function showRIPDayDetail(dateStr, clases) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = DIAS_LABEL[weekdayKey(new Date(y, m - 1, d))] || "";
  showRIPSelectionDetail({
    title: `${dow} ${d}/${m}/${y}`,
    subtitle: "Clases del dia",
    clases
  });
}

function showRIPSelectionDetail({ title, subtitle, clases }) {
  const detail = $("#ripDayDetail");
  if (!detail) return;

  const fueraCount = clases.filter((c) => c.fueraJornada === "SI").length;
  const visibleTransportGroups = transportEligibleGroups(clases);
  const isMonthCompilation = subtitle === "Clases visibles del mes";
  const orderedClases = isMonthCompilation
    ? [...clases].sort((a, b) => String(a.fechaStr || "").localeCompare(String(b.fechaStr || "")) || (a.horaInicioMins ?? Infinity) - (b.horaInicioMins ?? Infinity))
    : clases;

  detail.innerHTML = `
    <div class="ripDayHead">
      <div>
        <strong>${escapeHtml(title)}</strong>
        <span class="ripDayCount">${clases.length} clase(s) · <span id="ripSelCount">0</span> seleccionada(s)</span>
        <div class="small">${escapeHtml(subtitle)} · <span id="ripSelSummary">Sin seleccionadas</span></div>
      </div>
      <div class="ripDetailActions">
        ${fueraCount ? `<span class="badge danger">${fueraCount} fuera de jornada</span>` : `<span class="badge ok">Todas en jornada</span>`}
        <button class="btn tiny" type="button" id="ripSelectVisible">Seleccionar visibles</button>
        <button class="btn tiny ghost" type="button" id="ripClearSelected">Limpiar</button>
        <button class="btn tiny primary" type="button" id="ripSendBonuses" disabled>Mandar novedad</button>
      </div>
    </div>
    ${orderedClases.map((it, index) => {
      const id = ripItemId(it);
      const sel = ripSelectedIds.has(id);
      const previousDate = index ? (orderedClases[index - 1].fechaStr || "") : "";
      const currentDate = it.fechaStr || "";
      const dayHeader = isMonthCompilation && currentDate !== previousDate
        ? `<div class="ripCompilationDay">${escapeHtml(currentDate)}</div>`
        : "";
      return `
      ${dayHeader}
      <div class="ripDayItem${it.fueraJornada === "SI" ? " fueraItem" : ""}${sel ? " selected" : ""}" data-rip-row="${escapeHtml(id)}">
        <div class="ripDayItemTop">
          <label class="ripSelectLine">
            <input type="checkbox" data-rip-select="${escapeHtml(id)}" ${sel ? "checked" : ""}>
            <span class="ripDayDocente">${escapeHtml(it.docente || "-")}</span>
          </label>
          ${it.fueraJornada === "SI" ? `<span class="badge danger">Fuera jornada</span>` : `<span class="badge ok">En jornada</span>`}
        </div>
        <div class="ripDayMeta">
          ${(it.fechaStr || it.fecha) ? `<span>Fecha: ${escapeHtml(it.fechaStr || ymdLocal(it.fecha))}</span>` : ""}
          ${it.participante ? `<span>Participante: ${escapeHtml(it.participante)}</span>` : ""}
          ${it.hora_inicio ? `<span>${escapeHtml(it.hora_inicio)}</span>` : ""}
          ${it.modalidad ? `<span>${escapeHtml(it.modalidad)}</span>` : ""}
          ${valorClaseRIP(it) ? `<span>${money(valorClaseRIP(it))}</span>` : ""}
          ${it.bonificacionTransporte ? `<span class="transportTag">Bonificación transporte</span>` : ""}
          ${it.clasificacion ? `<span>${escapeHtml(it.clasificacion)}</span>` : ""}
          ${it.horas ? `<span>${escapeHtml(String(it.horas))} h</span>` : ""}
        </div>
      </div>`; }).join("")}
    ${visibleTransportGroups.length ? `
      <div class="ripTransportSummary mutedTransport">
        <strong>Transporte visible</strong>
        ${visibleTransportGroups.map((line) => `<div>${escapeHtml(line.docente)} · ${escapeHtml(line.fechaStr)} · ${escapeHtml(line.motivo)} · ${money(line.valor)}</div>`).join("")}
      </div>` : ""}
    <div id="ripTransportSelected"></div>
  `;
  detail.classList.remove("hidden");
  wireRIPSelectionDetail(clases);
  updateRIPSelectionState(clases);
}

// Actualiza SOLO las partes dinámicas (contador, resumen, botón, transporte y
// el resaltado de filas) sin reconstruir todo el panel. Evita el parpadeo.
function updateRIPSelectionState(clases) {
  const detail = $("#ripDayDetail");
  if (!detail) return;

  const selectedCount = clases.filter((it) => ripSelectedIds.has(ripItemId(it))).length;
  const selectedRows = selectedRIPRows();
  const selectedGroups = calculateRIPBonuses(selectedRows);
  const selectedSummary = selectedGroups.length ? formatRipBonusSummary(selectedGroups) : "Sin seleccionadas";
  const selectedTransportLines = selectedGroups
    .flatMap((group) => (group.transporteDias || []).map((d) => `${group.docente} · ${d.fechaStr} · ${d.motivo} · ${money(d.valor)}`));

  const countEl = $("#ripSelCount", detail);
  if (countEl) countEl.textContent = String(selectedCount);
  const summaryEl = $("#ripSelSummary", detail);
  if (summaryEl) summaryEl.textContent = selectedSummary;
  const sendBtn = $("#ripSendBonuses", detail);
  if (sendBtn) sendBtn.disabled = !selectedRows.length;

  const transportZone = $("#ripTransportSelected", detail);
  if (transportZone) {
    transportZone.innerHTML = selectedTransportLines.length ? `
      <div class="ripTransportSummary">
        <strong>Transporte seleccionado</strong>
        ${selectedTransportLines.map((line) => `<div>${escapeHtml(line)}</div>`).join("")}
      </div>` : "";
  }
}

function wireRIPSelectionDetail(clases) {
  const detail = $("#ripDayDetail");
  if (!detail) return;

  $$('[data-rip-select]', detail).forEach((input) => {
    input.addEventListener("change", () => {
      const id = input.dataset.ripSelect;
      if (input.checked) ripSelectedIds.add(id);
      else ripSelectedIds.delete(id);
      detail.querySelector(`.ripDayItem[data-rip-row="${CSS.escape(id)}"]`)?.classList.toggle("selected", input.checked);
      updateRIPSelectionState(clases);
    });
  });

  $("#ripSelectVisible")?.addEventListener("click", () => {
    clases.forEach((it) => ripSelectedIds.add(ripItemId(it)));
    $$('[data-rip-select]', detail).forEach((input) => { input.checked = true; });
    $$('.ripDayItem', detail).forEach((row) => row.classList.add("selected"));
    updateRIPSelectionState(clases);
  });

  $("#ripClearSelected")?.addEventListener("click", () => {
    ripSelectedIds.clear();
    $$('[data-rip-select]', detail).forEach((input) => { input.checked = false; });
    $$('.ripDayItem', detail).forEach((row) => row.classList.remove("selected"));
    updateRIPSelectionState(clases);
  });

  $("#ripSendBonuses")?.addEventListener("click", () => sendSelectedRIPBonuses());
}

async function sendSelectedRIPBonuses() {
  const rows = selectedRIPRows();
  if (!rows.length) return toast("Selecciona al menos una clase");
  const groups = calculateRIPBonuses(rows);
  if (!groups.length) return toast("No hay valores de bonificacion para esas clases");

  const transportTotal = groups.reduce((sum, group) => sum + group.transporte, 0);
  openModal("Enviar novedad de RIP", `
    <div class="formGrid">
      <div class="wide small">Se enviarán las bonificaciones de clases seleccionadas. Puedes decidir si incluir transporte.</div>
      ${transportTotal ? `<label class="wide check-row"><input id="ripIncludeTransport" type="checkbox" checked><span>Incluir bonificación de transporte (${money(transportTotal)})</span></label>` : `<div class="wide small">No hay bonificaciones de transporte aplicables en las clases seleccionadas.</div>`}
      <div class="wide formActions"><button class="btn primary" id="ripConfirmSend" type="button">Enviar novedad</button></div>
    </div>`);
  $("#ripConfirmSend", modalBody)?.addEventListener("click", () => {
    const includeTransport = $("#ripIncludeTransport", modalBody)?.checked ?? false;
    closeModal();
    submitSelectedRIPBonuses(rows, includeTransport);
  });
}

async function submitSelectedRIPBonuses(rows, includeTransport) {
  const groups = calculateRIPBonuses(rows, { includeTransport });
  if (!groups.length) return toast("No hay valores de bonificacion para esas clases");

  try {
    await getProjectToken("admin");
    const docs = groups.flatMap((group) => {
      const base = {
        tipo: "bonificaciones",
        tipoLabel: "Bonificaciones",
        persona: group.docente,
        nombre: group.docente,
        mes: rMes?.value || "",
        valor_unitario: 1,
        estado: "registrado",
        creadoPorEmail: currentUserEmail,
        creadoEn: new Date().toISOString()
      };
      const out = [];
      if (group.clasesValor > 0) {
        out.push({
          ...base,
          tipo_bonificacion: "Clases fuera de jornada",
          cantidad: group.clasesValor,
          valor_total: group.clasesValor,
          detalle: buildRipClassBonusDetail(group),
          registrosRip: group.clasesPagas.map((it) => ripItemId(it))
        });
      }
      if (group.transporte > 0) {
        out.push({
          ...base,
          tipo_bonificacion: "Transporte",
          cantidad: group.transporte,
          valor_total: group.transporte,
          detalle: buildRipTransportDetail(group),
          registrosRip: group.clases.map((it) => ripItemId(it))
        });
      }
      return out;
    });
    await Promise.all(docs.map((doc) => createDocument("admin", "apps/manager-musicala/novedades_nomina", doc)));
    toast(`Novedad enviada: ${formatRipBonusSummary(groups)}`);
    ripSelectedIds.clear();
    renderRIP(ripVisible);
  } catch (err) {
    toast("Error enviando novedad: " + err.message);
  }
}

function buildRipClassBonusDetail(group) {
  const lines = group.clasesPagas.map((it) => `${it.fechaStr || ""} ${it.hora_inicio || ""} · ${it.modalidad || ""} · ${it.participante || "sin participante"} · ${money(valorClaseRIP(it))}`);
  lines.push(`Total clases fuera de jornada: ${money(group.clasesValor)}`);
  return lines.join("\n");
}

function buildRipTransportDetail(group) {
  const lines = [];
  for (const day of group.transporteDias || []) {
    lines.push(`Transporte ${day.fechaStr} (${day.motivo}): ${money(day.valor)}`);
  }
  lines.push(`Total transporte: ${money(group.transporte)}`);
  return lines.join("\n");
}
function hydrateDocentesFromRIP(docentes) {
  if (rDocente) {
    const valid = new Set(docentes.map(normKey));
    ripSelectedTeachers = new Set(Array.from(ripSelectedTeachers).filter((k) => valid.has(k)));
    rDocente.innerHTML = `
      <label class="checkItem ripTeacherAll">
        <input type="checkbox" id="ripTeacherAll" ${ripSelectedTeachers.size ? "" : "checked"}>
        <span>Todos</span>
      </label>
      ${docentes.map((d) => `
        <label class="checkItem">
          <input type="checkbox" class="ripTeacherCheck" value="${escapeHtml(d)}" ${ripSelectedTeachers.has(normKey(d)) ? "checked" : ""}>
          <span>${escapeHtml(d)}</span>
        </label>`).join("")}
    `;
    $("#ripTeacherAll")?.addEventListener("change", (e) => {
      if (e.target.checked) ripSelectedTeachers.clear();
      loadRIP();
    });
    $$(".ripTeacherCheck", rDocente).forEach((chk) => {
      chk.addEventListener("change", () => {
        const key = normKey(chk.value);
        if (chk.checked) ripSelectedTeachers.add(key);
        else ripSelectedTeachers.delete(key);
        loadRIP();
      });
    });
  }
}

async function loadRIP() {
  // Defaults: mes anterior, solo fuera de jornada
  if (rMes && !rMes.value) rMes.value = prevMonth();
  if (rSoloFuera && !rSoloFuera.dataset.init) {
    rSoloFuera.value = "si";
    rSoloFuera.dataset.init = "1";
  }
  try {
    toast("Leyendo RIP...");
    const month = rMes?.value || prevMonth();
    await getProjectToken("rip");
    if (!firebaseBundleCache || firebaseBundleScope !== "rip" || firebaseBundleMonth !== month) {
      firebaseBundleCache = await fetchFirebaseAttendanceBundle(month, { admin: false, rip: true });
      firebaseBundleMonth = month;
      firebaseBundleScope = "rip";
    }
    CONFIG = mergeFirebaseEmployees(CONFIG, firebaseBundleCache.employees);

    const jornadas    = jornadasFromConfig();
    const docenteKeys = new Set(ripSelectedTeachers);
    const tipoFiltro  = rSoloFuera?.value || "si";
    const q           = String(rQ?.value || "").trim().toLowerCase();

    const participantCounts = ripParticipantCounts(firebaseBundleCache.ripClasses);
    let list = firebaseBundleCache.ripClasses.map((it) => {
      const horaInicioMins = parseTimeToMinutes(it.hora_inicio);
      const fuera = isOutsideJornada({ docente: it.docente, fecha: it.fecha, horaInicioMins, jornadas });
      const participantCount = participantCounts.get(ripClassCountKey(it.raw || it)) || 1;
      const modalidadCalculada = ripFinalCategory(it, participantCount);
      return {
        ...it,
        id: ripItemId(it),
        fechaStr:      it.fechaStr || ymdLocal(it.fecha),
        dia:           it.fecha ? weekdayKey(it.fecha) : "",
        horaInicioMins,
        modalidadOriginal: it.modalidad || "",
        modalidad: modalidadCalculada,
        clasificacion: modalidadCalculada || it.clasificacion || it.tipo || it.servicio || "",
        clasificacionOriginal: it.clasificacion || it.tipo || it.servicio || "",
        participantes: participantCount,
        fueraJornada:  fuera === null ? "" : (fuera ? "SI" : "NO")
      };
    });

    // Una clase grupal puede tener una fila por estudiante en RIP. Conservamos
    // una sola fila por clase, mientras `participantes` mantiene el total para
    // su clasificación. Así no se duplica en el calendario ni en los pagos.
    const clasesUnicas = new Map();
    for (const clase of list) {
      const key = ripClassCountKey(clase.raw || clase);
      if (!clasesUnicas.has(key)) clasesUnicas.set(key, clase);
    }
    list = Array.from(clasesUnicas.values());

    // Filtrar al mes activo
    list = list.filter((it) => String(it.fechaStr || "").startsWith(month));

    // Poblar selector de docentes con todos los del mes
    const docentes = Array.from(new Set(list.map((it) => it.docente).filter(Boolean))).sort((a, b) => a.localeCompare(b, "es"));
    hydrateDocentesFromRIP(docentes);

    if (docenteKeys.size) list = list.filter((it) => docenteKeys.has(normKey(it.docente)));

    const transportById = new Map();
    for (const group of transportEligibleGroups(list)) {
      transportById.set(group.ripId, group.motivo);
    }
    list = list.map((it) => ({
      ...it,
      bonificacionTransporte: transportById.has(ripItemId(it)),
      motivoTransporte: transportById.get(ripItemId(it)) || ""
    }));

    if (tipoFiltro === "si") list = list.filter((it) => it.fueraJornada === "SI");
    if (tipoFiltro === "transporte") list = list.filter((it) => it.bonificacionTransporte && it.fueraJornada !== "SI");
    if (q) list = list.filter((it) => [
      it.modalidad,
      it.clasificacion,
      it.servicio,
      it.fechaStr,
      it.hora_inicio,
      it.docente,
      it.participante,
      it.bonificacionTransporte ? "transporte bonificacion" : ""
    ].join(" ").toLowerCase().includes(q));

    const visibleIds = new Set(list.map(ripItemId));
    ripSelectedIds = new Set(Array.from(ripSelectedIds).filter((id) => visibleIds.has(id)));

    renderRIP(list);
    toast("RIP listo");
  } catch (err) {
    toast("Error RIP: " + err.message);
  }
}

btnLoadRIP?.addEventListener("click", (e) => { e.preventDefault(); firebaseBundleCache = null; firebaseBundleScope = ""; loadRIP(); });
rMes?.addEventListener("change", () => { firebaseBundleCache = null; firebaseBundleScope = ""; loadRIP(); });
rSoloFuera?.addEventListener("change", loadRIP);

btnExportCSV?.addEventListener("click", () => {
  const csv = toCSVVisible(ripVisible);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "rip_visible.csv";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  toast("CSV exportado âœ…");
});

/* =========================
   Asistencia
========================= */
const aMes = $("#aMes");
const aFuente = $("#aFuente");
const aEmpleado = $("#aEmpleado");
const btnLoadAsistencia = $("#btnLoadAsistencia");
const btnClearAsistenciaCache = $("#btnClearAsistenciaCache");
const aKpiExpected = $("#aKpiExpected");
const aKpiOk = $("#aKpiOk");
const aKpiAbsent = $("#aKpiAbsent");
const aKpiReview = $("#aKpiReview");
const aKpiFuture = $("#aKpiFuture");
const asistenciaAlerts = $("#asistenciaAlerts");
const asistenciaPeople = $("#asistenciaPeople");

function hydrateAsistenciaControls() {
  if (!CONFIG) return;
  if (aMes && !aMes.value) aMes.value = todayMonth();
  if (aFuente) {
    aFuente.innerHTML = `<option value="todos">Todas las fuentes</option>` +
      (CONFIG.fuentesAsistencia || []).map((f) => `<option value="${escapeHtml(f.id)}">${escapeHtml(f.label)}</option>`).join("");
  }
  hydrateAsistenciaEmployees();
}

function hydrateAsistenciaEmployees() {
  if (!aEmpleado || !CONFIG) return;
  const sourceId = aFuente?.value || "todos";
  const list = empleadosAsistencia().filter((e) => sourceId === "todos" || e.fuenteAsistencia === sourceId);
  aEmpleado.innerHTML = `<option value="todos">Todos los empleados</option>` +
    list.map((e) => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.nombre)}</option>`).join("");
}

aFuente?.addEventListener("change", () => { hydrateAsistenciaEmployees(); loadAsistencia(); });
aEmpleado?.addEventListener("change", () => loadAsistencia());
aMes?.addEventListener("change", () => loadAsistencia());

function initAsistenciaView() {
  hydrateAsistenciaControls();
  if (!lastAsistenciaReport) loadAsistencia();
}

async function loadAsistenciaRaw(force = false) {
  const month = aMes?.value || todayMonth();
  if (asistenciaCache && !force && firebaseBundleMonth === month && firebaseBundleScope === "asistencia") return asistenciaCache;
  if (force || !firebaseBundleCache || firebaseBundleMonth !== month || firebaseBundleScope !== "asistencia") {
    firebaseBundleCache = await fetchFirebaseAttendanceBundle(month, { admin: true, rip: false });
    firebaseBundleMonth = month;
    firebaseBundleScope = "asistencia";
  }
  CONFIG = mergeFirebaseEmployees(CONFIG, firebaseBundleCache.employees);
  hydrateAsistenciaControls();
  asistenciaCache = firebaseBundleCache.records;
  localStorage.setItem("asistencia_last_cache", JSON.stringify({ at: new Date().toISOString(), count: asistenciaCache.length, source: "firebase" }));
  return asistenciaCache;
}

async function loadAsistencia(force = false) {
  if (!CONFIG || !$("#view-asistencia")) return;
  try {
    toast("Leyendo asistencia...");
    await getProjectToken("docentes");
    await getProjectToken("admin");
    const records = await loadAsistenciaRaw(force);
    if (force || normalidadCacheMonth !== (aMes?.value || todayMonth())) {
      normalidadCache = await listNormalidadAsistencia(aMes?.value || todayMonth());
      normalidadCacheMonth = aMes?.value || todayMonth();
    }
    const report = buildAsistenciaReport(CONFIG, records, {
      month: aMes?.value || todayMonth(),
      sourceId: aFuente?.value || "todos",
      employeeId: aEmpleado?.value || "todos",
      normalidades: normalidadCache
    });
    lastAsistenciaReport = report;
    renderAsistencia(report);
    toast("Asistencia lista âœ…");
  } catch (err) {
    console.error(err);
    toast("Error asistencia: " + err.message);
    if (asistenciaAlerts) asistenciaAlerts.innerHTML = `<div class="small errText">${escapeHtml(err.message)}</div>`;
  }
}

btnLoadAsistencia?.addEventListener("click", (e) => { e.preventDefault(); loadAsistencia(true); });
btnClearAsistenciaCache?.addEventListener("click", (e) => {
  e.preventDefault();
  asistenciaCache = null;
  firebaseBundleCache = null;
  firebaseBundleScope = "";
  localStorage.removeItem("asistencia_last_cache");
  toast("Caché de asistencia limpiada");
});

function renderAsistencia(report) {
  const t = report.totals;
  if (aKpiExpected) aKpiExpected.textContent = String(t.expected);
  if (aKpiOk) aKpiOk.textContent = String(t.ok);
  if (aKpiAbsent) aKpiAbsent.textContent = String(t.absent);
  if (aKpiReview) aKpiReview.textContent = String(t.review + t.incomplete);
  if (aKpiFuture) aKpiFuture.textContent = String(t.future || 0);

  renderAsistenciaAlerts(report.alerts);
  renderAsistenciaPeople(report.summaries);
}

function severityBadge(row) {
  if (row.severity === "danger") return "badge danger";
  if (row.severity === "warning") return "badge warn";
  if (row.severity === "neutral") return "badge soft";
  return "badge ok";
}

function renderAsistenciaAlerts(alerts) {
  if (!asistenciaAlerts) return;
  asistenciaAlerts.innerHTML = "";

  if (!alerts.length) {
    asistenciaAlerts.innerHTML = `<div class="emptySmall">Sin alertas en este periodo. Milagro administrativo, archivémoslo en mármol. ✨</div>`;
    return;
  }

  const grouped = new Map();
  for (const row of alerts) {
    const id = row.empleado.id;
    if (!grouped.has(id)) grouped.set(id, []);
    grouped.get(id).push(row);
  }

  for (const [_, rows] of grouped) {
    const emp = rows[0].empleado;
    const card = document.createElement("div");
    card.className = "item alertItem";
    card.innerHTML = `
      <div class="itemTop">
        <div class="blockTitle">${escapeHtml(emp.nombre)}</div>
        <span class="badge danger">${rows.length} por revisar</span>
      </div>
      <div class="tableScroll compactTable">
        <table>
          <thead><tr><th>Fecha</th><th>Día</th><th>Esperado</th><th>Registrado</th><th>Dif.</th><th>Estado</th><th></th></tr></thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td>${escapeHtml(r.fechaYmd)}</td>
                <td>${escapeHtml(DIAS_LABEL[r.dia] || r.dia)}</td>
                <td>${escapeHtml(r.esperado)}</td>
                <td>${escapeHtml(r.registrado)}</td>
                <td>${escapeHtml(r.diferencia)}</td>
                <td><span class="${severityBadge(r)}">${escapeHtml(r.estadoLabel)}</span></td>
                <td>${r.estado === "ausente" ? `
                  <div class="attendanceActions">
                    <button class="btn tiny" data-normalidad-empleado="${escapeHtml(emp.id)}" data-normalidad-nombre="${escapeHtml(emp.nombre)}" data-fecha="${escapeHtml(r.fechaYmd)}">Normalidad</button>
                    <button class="btn tiny" data-prefill-incapacidad="${escapeHtml(emp.nombre)}" data-fecha="${escapeHtml(r.fechaYmd)}">Crear incapacidad</button>
                  </div>` : ""}</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
    asistenciaAlerts.appendChild(card);
  }

  $$('[data-prefill-incapacidad]', asistenciaAlerts).forEach((btn) => {
    btn.addEventListener("click", () => prefillIncapacidad(btn.dataset.prefillIncapacidad, btn.dataset.fecha));
  });

  $$('[data-normalidad-empleado]', asistenciaAlerts).forEach((btn) => {
    btn.addEventListener("click", () => marcarNormalidad(btn));
  });
}

function renderAsistenciaPeople(summaries) {
  if (!asistenciaPeople) return;
  asistenciaPeople.innerHTML = "";

  if (!summaries.length) {
    asistenciaPeople.innerHTML = `<div class="small">No hay empleados con asistencia para este filtro.</div>`;
    return;
  }

  for (const s of summaries) {
    const pct = s.expected ? Math.round((s.ok / s.expected) * 100) : 0;
    const rows = s.rows.filter((r) => r.estado !== "festivo");
    const card = document.createElement("details");
    card.className = "personAttendance";
    card.open = s.absent + s.incomplete + s.review > 0;
    card.innerHTML = `
      <summary>
        <div>
          <strong>${escapeHtml(s.empleado.nombre)}</strong>
          <span>${s.ok}/${s.expected} OK · ${pct}% · ${Math.round(s.workedHours * 10) / 10} h registradas</span>
        </div>
        <span class="badge ${s.absent ? "danger" : s.review || s.incomplete ? "warn" : "ok"}">${s.absent} ausencias · ${s.review + s.incomplete} alertas</span>
      </summary>
      <div class="tableScroll compactTable">
        <table>
          <thead><tr><th>Fecha</th><th>Día</th><th>Esperado</th><th>Registrado</th><th>Diferencia</th><th>Estado</th></tr></thead>
          <tbody>
            ${rows.map((r) => `
              <tr>
                <td>${escapeHtml(r.fechaYmd)}</td>
                <td>${escapeHtml(DIAS_LABEL[r.dia] || r.dia)}</td>
                <td>${escapeHtml(r.esperado)}</td>
                <td>${escapeHtml(r.registrado)}</td>
                <td>${escapeHtml(r.diferencia)}</td>
                <td><span class="${severityBadge(r)}">${escapeHtml(r.estadoLabel)}</span></td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>`;
    asistenciaPeople.appendChild(card);
  }
}

function prefillIncapacidad(nombre, fecha) {
  setTab("registrar");
  if (views.registrar) {
    prefillRegistrar(views.registrar, "incapacidad", { nombre, fechaInicio: fecha, fechaFin: fecha });
    toast("Incapacidad precargada; completa el soporte médico");
  }
}

async function marcarNormalidad(btn) {
  const empleadoId = btn.dataset.normalidadEmpleado;
  const empleadoNombre = btn.dataset.normalidadNombre;
  const fechaYmd = btn.dataset.fecha;
  if (!empleadoId || !fechaYmd) return;
  const empleado = (CONFIG?.empleados || []).find((emp) => emp.id === empleadoId || emp.nombre === empleadoNombre) || {};

  btn.disabled = true;
  try {
    await createNormalidadAsistencia({
      empleadoId,
      empleadoNombre,
      empleadoEmail: empleado.email || empleado.correo || "",
      fuenteAsistencia: empleado.fuenteAsistencia || "administrativos",
      fechaYmd,
      mes: String(fechaYmd).slice(0, 7),
      motivo: "Olvido de marcacion",
      registradoPor: currentUserEmail
    });
    normalidadCacheMonth = "";
    toast("Normalidad guardada");
    await loadAsistencia(false);
  } catch (err) {
    toast("Error guardando normalidad: " + err.message);
    btn.disabled = false;
  }
}

/* =========================
   Nómina Excel render
========================= */
const nXlsx = $("#nXlsx");
const excelWrap = $("#excelWrap");
const btnClearExcel = $("#btnClearExcel");
let nominaCalcState = null;

function clearExcel() {
  if (excelWrap) excelWrap.innerHTML = `<div class="small">Sube el archivo de nómina para verlo aquí.</div>`;
  if (nXlsx) nXlsx.value = "";
}

function renderSheetToTable(ws) {
  const ref = ws["!ref"];
  if (!ref) return `<div class="small">Hoja vacía.</div>`;
  const range = XLSX.utils.decode_range(ref);
  const rows = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const row = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const addr = XLSX.utils.encode_cell({ r, c });
      const cell = ws[addr];
      const v = cell ? (cell.w ?? cell.v ?? "") : "";
      const hasF = !!(cell && cell.f);
      const title = hasF ? `Fórmula: ${cell.f}` : "";
      row.push({ v, hasF, title });
    }
    rows.push(row);
  }

  const thead = rows[0] || [];
  const tbody = rows.slice(1);
  const html = [];
  html.push(`<table class="excelTable"><thead><tr>`);
  for (const cell of thead) html.push(`<th class="${cell.hasF ? "cellFormula" : ""}" title="${escapeHtml(cell.title)}">${escapeHtml(cell.v)}</th>`);
  html.push(`</tr></thead><tbody>`);
  for (const r of tbody) {
    html.push(`<tr>`);
    for (const cell of r) html.push(`<td class="${cell.hasF ? "cellFormula" : ""}" title="${escapeHtml(cell.title)}">${escapeHtml(cell.v)}</td>`);
    html.push(`</tr>`);
  }
  html.push(`</tbody></table>`);
  return html.join("");
}

async function loadExcelFile(file) {
  if (!file) return clearExcel();
  if (!window.XLSX) return toast("No cargó XLSX (SheetJS). Revisa conexión/CDN.");
  try {
    toast("Leyendo Excel...");
    const buf = await file.arrayBuffer();
    const wb = XLSX.read(buf, { cellFormula: true, cellDates: true, cellNF: true });
    const sheetName = wb.SheetNames.includes("Nomina mes") ? "Nomina mes" : wb.SheetNames[0];
    const ws = wb.Sheets[sheetName];
    if (excelWrap) excelWrap.innerHTML = renderSheetToTable(ws);
    toast(`Excel listo âœ… (${sheetName})`);
  } catch (err) {
    toast("No pude leer ese Excel: " + err.message);
  }
}

nXlsx?.addEventListener("change", (e) => loadExcelFile(e.target.files?.[0]));
btnClearExcel?.addEventListener("click", (e) => { e.preventDefault(); clearExcel(); });

function defaultNominaEmpleado(emp) {
  return {
    nombre: emp.nombre || emp.alias || emp.id || "Sin nombre",
    documento: String(emp.documento || emp.doc || emp.id || emp.nombre || ""),
    salario: toNumber(emp.salarioBasico || emp.salario || emp.sueldo || 0),
    fechaIngreso: emp.fechaIngreso || emp.fecha_ingreso || "",
    riesgo: emp.riesgoArl || emp.riesgo || "I",
    estado: emp.estado || "ACTIVO"
  };
}

function mapNovedadToNomina(row) {
  const blob = `${row.tipo || ""} ${row.subtipo || ""} ${row.detalle || ""} ${row.descripcion || ""}`.toLowerCase();
  let tipo = "Adicionales Salariales";
  if (blob.includes("incapacidad")) tipo = "Incapacidad";
  else if (blob.includes("licencia") && blob.includes("no")) tipo = "Licencia No remunerada";
  else if (blob.includes("vacacion")) tipo = "Vacaciones";
  else if (blob.includes("hora") || blob.includes("festivo") || blob.includes("recargo")) tipo = "Horas extras / Festivos";
  else if (blob.includes("transporte") || blob.includes("rendimiento") || blob.includes("bonific")) tipo = "Adicionales no Salariales";
  else if (blob.includes("retencion") || blob.includes("retención")) tipo = "Retencion en la fuente";
  else if (blob.includes("prestamo") || blob.includes("anticipo") || blob.includes("descuento")) tipo = "Descuento prestamos / anticipos";
  else if (blob.includes("prima")) tipo = "Prima";
  else if (blob.includes("cesantia")) tipo = "Intereses cesantias";
  else if (blob.includes("liquidacion")) tipo = "Liquidacion";

  // Días: usa el valor explícito; si no, los deriva del rango de fechas
  // (incapacidad/licencia/vacaciones) o del número de días (no remunerada).
  let dias = toNumber(row.dias || row.tiempo || row.dias_novedad || row.numeroDias || 0);
  if (!dias && ["Incapacidad", "Licencia No remunerada", "Vacaciones"].includes(tipo)) {
    dias = diasEntreFechas(row.fechaInicio, row.fechaFin || row.fechaAusencia);
  }

  return {
    documento: String(row.documento || row.doc || row.empleadoId || row.persona || ""),
    persona: row.persona || row.nombre || "",
    tipo,
    dias,
    valor: toNumber(row.valor || row.monto || row.total || row.valor_total || 0),
    afectaDias: ["Incapacidad", "Licencia No remunerada"].includes(tipo),
    comentarioContabilidad: row.comentarioContabilidad || ""
  };
}

// Días entre dos fechas (inclusivo). Para derivar días de incapacidad/ausencia.
function diasEntreFechas(ini, fin) {
  if (!ini) return 0;
  const a = new Date(ini);
  const b = new Date(fin || ini);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return 0;
  return Math.max(0, Math.round((b - a) / 86400000) + 1);
}

function ensureNominaCalcState() {
  if (nominaCalcState) return nominaCalcState;
  nominaCalcState = {
    parametros: {
      periodo: todayMonth(),
      salarioMinimo: 1750905,      // SMMLV 2026 (Ingreso personas!D3)
      auxilioTransporte: 249095,   // Aux. transporte 2026 (Ingreso personas!D4)
      diasMes: 30
    },
    empleados: (CONFIG?.empleados || []).filter((emp) => emp.elegibleNovedades !== false).map(defaultNominaEmpleado),
    novedades: []
  };
  return nominaCalcState;
}

function renderNominaCalculator() {
  const host = $("#nominaCalculator");
  if (!host) return;
  const state = ensureNominaCalcState();
  const calculo = calcularNominaCompleta(state.empleados, state.novedades, state.parametros);

  // Prestaciones sociales por persona (según fecha de ingreso y días trabajados)
  const prestaciones = state.empleados.map((emp) => {
    const diasAfectados = state.novedades
      .filter((n) => n.documento === emp.documento && n.afectaDias)
      .reduce((sum, n) => sum + toNumber(n.dias), 0);
    return { emp, p: calcularPrestaciones(emp, state.parametros, diasAfectados) };
  });
  const totPrest = prestaciones.reduce((a, x) => ({
    aux:   a.aux   + x.p.auxTransporte,
    prima: a.prima + x.p.prima,
    ces:   a.ces   + x.p.cesantias,
    int:   a.int   + x.p.interesesCesantias,
    vac:   a.vac   + x.p.vacaciones,
    total: a.total + x.p.totalPrestaciones
  }), { aux: 0, prima: 0, ces: 0, int: 0, vac: 0, total: 0 });

  host.innerHTML = `
    <div class="cardHead">
      <h2>Crear y calcular nomina</h2>
      <div class="hint">Calcula devengado, deducciones, planilla social, prestaciones y costo empresa con los empleados y novedades del mes.</div>
    </div>

    <div class="grid">
      <label>
        <span>Periodo</span>
        <input id="nomCalcPeriodo" type="month" value="${escapeHtml(state.parametros.periodo)}" />
      </label>
      <label>
        <span>Salario minimo</span>
        <input id="nomCalcSalarioMinimo" type="number" min="0" step="1000" value="${state.parametros.salarioMinimo}" />
      </label>
      <label>
        <span>Auxilio transporte</span>
        <input id="nomCalcAuxilio" type="number" min="0" step="1000" value="${state.parametros.auxilioTransporte}" />
      </label>
      <label>
        <span>Dias nomina</span>
        <input id="nomCalcDias" type="number" min="1" max="31" value="${state.parametros.diasMes}" />
      </label>
      <div class="wide rowActions">
        <button id="btnNominaGuardarMes" class="btn primary" type="button">💾 Guardar mes</button>
        <button id="btnNominaCargarNovedades" class="btn" type="button">Traer novedades del mes</button>
        <button id="btnNominaAcumulado" class="btn" type="button">📊 Acumulado del año</button>
        <button id="btnNominaAgregarEmpleado" class="btn ghost" type="button">Agregar persona</button>
        <button id="btnNominaAgregarNovedad" class="btn ghost" type="button">Agregar novedad</button>
        <span id="nominaStatus" class="small status"></span>
      </div>
    </div>

    <div id="nominaAcumulado"></div>

    <div class="summaryBar">
      <div class="kpi"><div class="kpiLabel">Devengado</div><div class="kpiValue">${money(calculo.resumen.totalDevengado)}</div></div>
      <div class="kpi"><div class="kpiLabel">Neto a pagar</div><div class="kpiValue">${money(calculo.resumen.totalNeto)}</div></div>
      <div class="kpi"><div class="kpiLabel">Planilla social</div><div class="kpiValue">${money(calculo.resumen.totalPlanilla)}</div></div>
      <div class="kpi"><div class="kpiLabel">Prestaciones mes</div><div class="kpiValue">${money(totPrest.total)}</div></div>
      <div class="kpi"><div class="kpiLabel">Costo empresa</div><div class="kpiValue">${money(calculo.resumen.costoEmpresa)}</div></div>
    </div>

    <div class="split nominaCalcSplit">
      <div class="panel">
        <div class="panelHead"><div class="panelTitle">Equipo</div></div>
        <div class="tableScroll compactTable">
          <table>
            <thead><tr><th>Nombre</th><th>Documento</th><th>Salario</th><th>Ingreso</th><th>Riesgo</th><th>Estado</th><th></th></tr></thead>
            <tbody>${state.empleados.map((emp, index) => `
              <tr>
                <td><input data-nom-empleado="${index}" data-field="nombre" value="${escapeHtml(emp.nombre)}" /></td>
                <td><input data-nom-empleado="${index}" data-field="documento" value="${escapeHtml(emp.documento)}" /></td>
                <td><input data-nom-empleado="${index}" data-field="salario" type="number" min="0" step="1000" value="${emp.salario}" /></td>
                <td><input data-nom-empleado="${index}" data-field="fechaIngreso" type="date" value="${escapeHtml(emp.fechaIngreso || "")}" /></td>
                <td><select data-nom-empleado="${index}" data-field="riesgo">${Object.keys(ARL_RATES).map((r) => `<option value="${r}" ${emp.riesgo === r ? "selected" : ""}>${r}</option>`).join("")}</select></td>
                <td><select data-nom-empleado="${index}" data-field="estado">${["ACTIVO", "INACTIVO", "RETIRADO"].map((e) => `<option value="${e}" ${emp.estado === e ? "selected" : ""}>${e}</option>`).join("")}</select></td>
                <td><button class="btn tiny ghost" data-nom-remove-empleado="${index}" type="button">Quitar</button></td>
              </tr>`).join("")}</tbody>
          </table>
        </div>
      </div>

      <div class="panel">
        <div class="panelHead"><div class="panelTitle">Novedades</div></div>
        <div class="tableScroll compactTable">
          <table>
            <thead><tr><th>Empleado</th><th>Tipo</th><th>Dias</th><th>Valor</th><th>Afecta dias</th><th>Comentario para contabilidad</th><th></th></tr></thead>
            <tbody>${state.novedades.map((nov, index) => `
              <tr>
                <td><select data-nom-novedad="${index}" data-field="documento">${state.empleados.map((emp) => `<option value="${escapeHtml(emp.documento)}" ${nov.documento === emp.documento ? "selected" : ""}>${escapeHtml(emp.nombre)}</option>`).join("")}</select></td>
                <td><select data-nom-novedad="${index}" data-field="tipo">${TIPOS_CALCULO_NOMINA.map((tipo) => `<option value="${escapeHtml(tipo)}" ${nov.tipo === tipo ? "selected" : ""}>${escapeHtml(tipo)}</option>`).join("")}</select></td>
                <td><input data-nom-novedad="${index}" data-field="dias" type="number" min="0" step="1" value="${nov.dias}" /></td>
                <td><input data-nom-novedad="${index}" data-field="valor" type="number" min="0" step="1000" value="${nov.valor}" /></td>
                <td><input data-nom-novedad="${index}" data-field="afectaDias" type="checkbox" ${nov.afectaDias ? "checked" : ""} /></td>
                <td><textarea data-nom-novedad="${index}" data-field="comentarioContabilidad" rows="2" placeholder="Sin comentario">${escapeHtml(nov.comentarioContabilidad || "")}</textarea></td>
                <td><button class="btn tiny ghost" data-nom-remove-novedad="${index}" type="button">Quitar</button></td>
              </tr>`).join("")}</tbody>
          </table>
        </div>
      </div>
    </div>

    <div class="panel">
      <div class="panelHead"><div class="panelTitle">Resultado por persona</div></div>
      <div class="tableScroll compactTable">
        <table>
          <thead><tr><th>Empleado</th><th>Dias</th><th>Devengado</th><th>Deducciones</th><th>Neto</th><th>Aportes empresa</th><th>Prestaciones</th><th>Costo total</th></tr></thead>
          <tbody>${calculo.rows.map((row) => `
            <tr>
              <td>${escapeHtml(row.empleado.nombre)}</td>
              <td>${row.diasTrabajados}</td>
              <td>${money(row.totalDevengado)}</td>
              <td>${money(row.totalDeducciones)}</td>
              <td><b>${money(row.neto)}</b></td>
              <td>${money(row.aportesEmpresa)}</td>
              <td>${money(row.prestaciones)}</td>
              <td><b>${money(row.costo)}</b></td>
            </tr>`).join("")}</tbody>
        </table>
      </div>
    </div>

    <div class="panel">
      <div class="panelHead">
        <div class="panelTitle">Prestaciones sociales del mes</div>
        <div class="hint">Provisión por días trabajados (prorrateado por fecha de ingreso). Aux. transporte si salario ≤ 2 SMMLV.</div>
      </div>
      <div class="tableScroll compactTable">
        <table>
          <thead><tr>
            <th>Empleado</th><th>Ingreso</th><th>Días trab.</th><th>Antigüedad (días)</th>
            <th>Aux. transporte</th><th>Prima</th><th>Cesantías</th><th>Int. cesantías</th><th>Vacaciones</th><th>Total</th>
          </tr></thead>
          <tbody>${prestaciones.map(({ emp, p }) => `
            <tr>
              <td>${escapeHtml(emp.nombre)}</td>
              <td>${escapeHtml(emp.fechaIngreso || "—")}</td>
              <td>${p.diasTrabajados}</td>
              <td>${p.diasAcumulados}</td>
              <td>${money(p.auxTransporte)}</td>
              <td>${money(p.prima)}</td>
              <td>${money(p.cesantias)}</td>
              <td>${money(p.interesesCesantias)}</td>
              <td>${money(p.vacaciones)}</td>
              <td><b>${money(p.totalPrestaciones)}</b></td>
            </tr>`).join("")}</tbody>
          <tfoot><tr>
            <td colspan="4"><b>Totales</b></td>
            <td><b>${money(totPrest.aux)}</b></td>
            <td><b>${money(totPrest.prima)}</b></td>
            <td><b>${money(totPrest.ces)}</b></td>
            <td><b>${money(totPrest.int)}</b></td>
            <td><b>${money(totPrest.vac)}</b></td>
            <td><b>${money(totPrest.total)}</b></td>
          </tr></tfoot>
        </table>
      </div>
    </div>
  `;

  bindNominaCalculatorEvents(host);
}

function bindNominaCalculatorEvents(host) {
  const state = ensureNominaCalcState();
  $("#nomCalcPeriodo", host)?.addEventListener("change", (e) => { cargarNominaMes(e.target.value); });
  $("#btnNominaGuardarMes", host)?.addEventListener("click", () => guardarNominaMes());
  $("#btnNominaAcumulado", host)?.addEventListener("click", () => renderNominaAcumulado());
  $("#nomCalcSalarioMinimo", host)?.addEventListener("input", (e) => { state.parametros.salarioMinimo = toNumber(e.target.value); renderNominaCalculator(); });
  $("#nomCalcAuxilio", host)?.addEventListener("input", (e) => { state.parametros.auxilioTransporte = toNumber(e.target.value); renderNominaCalculator(); });
  $("#nomCalcDias", host)?.addEventListener("input", (e) => { state.parametros.diasMes = toNumber(e.target.value) || 30; renderNominaCalculator(); });

  $$("[data-nom-empleado]", host).forEach((el) => el.addEventListener("input", () => {
    const item = state.empleados[Number(el.dataset.nomEmpleado)];
    item[el.dataset.field] = el.type === "number" ? toNumber(el.value) : el.value;
    renderNominaCalculator();
  }));
  $$("[data-nom-novedad]", host).forEach((el) => el.addEventListener("input", () => {
    const item = state.novedades[Number(el.dataset.nomNovedad)];
    item[el.dataset.field] = el.type === "checkbox" ? el.checked : (el.type === "number" ? toNumber(el.value) : el.value);
    renderNominaCalculator();
  }));
  $$("[data-nom-remove-empleado]", host).forEach((btn) => btn.addEventListener("click", () => {
    state.empleados.splice(Number(btn.dataset.nomRemoveEmpleado), 1);
    renderNominaCalculator();
  }));
  $$("[data-nom-remove-novedad]", host).forEach((btn) => btn.addEventListener("click", () => {
    state.novedades.splice(Number(btn.dataset.nomRemoveNovedad), 1);
    renderNominaCalculator();
  }));
  $("#btnNominaAgregarEmpleado", host)?.addEventListener("click", () => {
    state.empleados.push({ nombre: "Nueva persona", documento: String(Date.now()).slice(-8), salario: 0, riesgo: "I", estado: "ACTIVO" });
    renderNominaCalculator();
  });
  $("#btnNominaAgregarNovedad", host)?.addEventListener("click", () => {
    state.novedades.push({ documento: state.empleados[0]?.documento || "", tipo: "Adicionales Salariales", dias: 0, valor: 0, afectaDias: false, comentarioContabilidad: "" });
    renderNominaCalculator();
  });
  $("#btnNominaCargarNovedades", host)?.addEventListener("click", async () => {
    try {
      toast("Cargando novedades del mes...");
      await getProjectToken("admin");
      const rows = await listNovedadesFirestore({ mes: state.parametros.periodo });
      state.novedades = (Array.isArray(rows) ? rows : []).map(mapNovedadToNomina).map((nov) => {
        if (state.empleados.some((emp) => emp.documento === nov.documento)) return nov;
        const emp = state.empleados.find((e) => e.nombre === nov.persona);
        return { ...nov, documento: emp?.documento || nov.documento };
      });
      toast(`${state.novedades.length} novedad(es) cargadas`);
      renderNominaCalculator();
    } catch (err) {
      toast("Error cargando novedades: " + err.message);
    }
  });
}

// Snapshot de prestaciones del estado actual (se guarda con el mes para poder
// acumular liquidaciones sin recalcular desde los perfiles).
function nominaSnapshot(state) {
  return state.empleados.map((emp) => {
    const diasAfectados = state.novedades
      .filter((n) => n.documento === emp.documento && n.afectaDias)
      .reduce((sum, n) => sum + toNumber(n.dias), 0);
    const p = calcularPrestaciones(emp, state.parametros, diasAfectados);
    return {
      documento: String(emp.documento || ""),
      nombre: emp.nombre || "",
      salario: toNumber(emp.salario),
      fechaIngreso: emp.fechaIngreso || "",
      dias: p.diasTrabajados,
      auxTransporte: p.auxTransporte,
      prima: p.prima,
      cesantias: p.cesantias,
      interesesCesantias: p.interesesCesantias,
      vacaciones: p.vacaciones,
      total: p.totalPrestaciones
    };
  });
}

async function guardarNominaMes() {
  const state = ensureNominaCalcState();
  const periodo = state.parametros.periodo;
  const status = $("#nominaStatus");
  if (!periodo) { setStatus(status, "Selecciona un periodo (mes y año).", "err"); return; }
  setStatus(status, "Guardando mes...", "");
  try {
    await getProjectToken("admin");
    await saveNominaMes(periodo, {
      parametros: state.parametros,
      empleados: state.empleados,
      novedades: state.novedades,
      prestaciones: nominaSnapshot(state),
      actualizadoPor: currentUserEmail
    });
    setStatus(status, `Mes ${periodo} guardado ✓`, "ok");
  } catch (err) {
    setStatus(status, "Error guardando: " + err.message, "err");
  }
}

async function cargarNominaMes(periodo) {
  const state = ensureNominaCalcState();
  const status = $("#nominaStatus");
  state.parametros.periodo = periodo;
  setStatus(status, "Cargando mes...", "");
  try {
    await getProjectToken("admin");
    const doc = await getNominaMes(periodo);
    if (doc) {
      state.parametros = { ...state.parametros, ...(doc.parametros || {}), periodo };
      state.empleados = Array.isArray(doc.empleados)
        ? doc.empleados.map((e) => ({ ...e, salario: toNumber(e.salario) }))
        : state.empleados;
      state.novedades = Array.isArray(doc.novedades) ? doc.novedades : [];
      setStatus(status, `Mes ${periodo} cargado (guardado).`, "ok");
    } else {
      // Mes sin guardar: parte de los perfiles del equipo, novedades vacías.
      state.empleados = (CONFIG?.empleados || [])
        .filter((emp) => emp.elegibleNovedades !== false)
        .map(defaultNominaEmpleado);
      state.novedades = [];
      setStatus(status, `Mes ${periodo} nuevo (sin guardar aún).`, "");
    }
    renderNominaCalculator();
  } catch (err) {
    setStatus(status, "Error cargando mes: " + err.message, "err");
    renderNominaCalculator();
  }
}

async function renderNominaAcumulado() {
  const host = $("#nominaAcumulado");
  if (!host) return;
  const state = ensureNominaCalcState();
  const year = String(state.parametros.periodo || "").slice(0, 4);
  host.innerHTML = `<div class="panel"><div class="small">Cargando acumulado ${escapeHtml(year)}...</div></div>`;
  try {
    await getProjectToken("admin");
    const meses = await listNominaMeses();
    const delAno = meses
      .filter((m) => String(m.periodo || m.id || "").startsWith(year))
      .sort((a, b) => String(a.periodo || a.id).localeCompare(String(b.periodo || b.id)));

    if (!delAno.length) {
      host.innerHTML = `<div class="panel"><div class="panelHead"><div class="panelTitle">Acumulado ${escapeHtml(year)}</div></div><div class="summaryEmpty">No hay meses guardados de ${escapeHtml(year)}. Guarda al menos un mes con "💾 Guardar mes".</div></div>`;
      return;
    }

    const byDoc = new Map();
    for (const m of delAno) {
      const periodo = String(m.periodo || m.id || "");
      const sem = Number(periodo.slice(5, 7)) <= 6 ? 1 : 2;
      const snap = Array.isArray(m.prestaciones) ? m.prestaciones : [];
      for (const r of snap) {
        const key = String(r.documento || r.nombre || "");
        if (!byDoc.has(key)) byDoc.set(key, { nombre: r.nombre || key, doc: r.documento || "", primaS1: 0, primaS2: 0, ces: 0, int: 0, vac: 0, dias: 0, meses: 0 });
        const o = byDoc.get(key);
        o.nombre = r.nombre || o.nombre;
        if (sem === 1) o.primaS1 += num(r.prima); else o.primaS2 += num(r.prima);
        o.ces += num(r.cesantias);
        o.int += num(r.interesesCesantias);
        o.vac += num(r.vacaciones);
        o.dias += num(r.dias);
        o.meses += 1;
      }
    }

    const filas = Array.from(byDoc.values()).sort((a, b) => a.nombre.localeCompare(b.nombre, "es"));
    const tot = filas.reduce((a, r) => ({
      primaS1: a.primaS1 + r.primaS1, primaS2: a.primaS2 + r.primaS2,
      ces: a.ces + r.ces, int: a.int + r.int, vac: a.vac + r.vac
    }), { primaS1: 0, primaS2: 0, ces: 0, int: 0, vac: 0 });

    const mesesGuardados = delAno.map((m) => String(m.periodo || m.id).slice(0, 7)).join(", ");

    host.innerHTML = `
      <div class="panel">
        <div class="panelHead">
          <div class="panelTitle">Acumulado y liquidaciones ${escapeHtml(year)}</div>
          <div class="hint">Suma de los meses guardados. Prima por semestre (pago jun/dic). Cesantías, intereses y vacaciones acumulados del año.</div>
        </div>
        <div class="small" style="padding:0 4px 10px">Meses guardados: ${escapeHtml(mesesGuardados)}</div>
        <div class="tableScroll compactTable">
          <table>
            <thead><tr>
              <th>Empleado</th><th>Meses</th><th>Días acum.</th>
              <th>Prima 1er sem</th><th>Prima 2do sem</th>
              <th>Cesantías año</th><th>Int. cesantías</th><th>Vacaciones acum.</th>
            </tr></thead>
            <tbody>${filas.map((r) => `
              <tr>
                <td>${escapeHtml(r.nombre)}</td>
                <td>${r.meses}</td>
                <td>${Math.round(r.dias)}</td>
                <td>${money(r.primaS1)}</td>
                <td>${money(r.primaS2)}</td>
                <td><b>${money(r.ces)}</b></td>
                <td>${money(r.int)}</td>
                <td>${money(r.vac)}</td>
              </tr>`).join("")}</tbody>
            <tfoot><tr>
              <td colspan="3"><b>Totales</b></td>
              <td><b>${money(tot.primaS1)}</b></td>
              <td><b>${money(tot.primaS2)}</b></td>
              <td><b>${money(tot.ces)}</b></td>
              <td><b>${money(tot.int)}</b></td>
              <td><b>${money(tot.vac)}</b></td>
            </tr></tfoot>
          </table>
        </div>
      </div>`;
  } catch (err) {
    host.innerHTML = `<div class="panel"><div class="small errText">Error cargando acumulado: ${escapeHtml(err.message)}</div></div>`;
  }
}

function loadNomina() {
  const fresh = !nominaCalcState;
  const state = ensureNominaCalcState();
  // La primera vez carga el mes guardado (si existe); después conserva lo editado.
  if (fresh) cargarNominaMes(state.parametros.periodo);
  else renderNominaCalculator();
}

/* =========================
   Refresh global
========================= */
btnRefresh?.addEventListener("click", () => {
  const active = tabBtns.find((b) => b.classList.contains("active"))?.dataset?.tab || "registrar";
  if (active === "resumen") loadSummary();
  else if (active === "solicitudes") loadSolicitudes();
  else if (active === "rip") { firebaseBundleCache = null; firebaseBundleScope = ""; loadRIP(); }
  else if (active === "asistencia") loadAsistencia(true);
  else if (active === "horarios") loadHorarios();
  else if (active === "nomina") toast("Sube el Excel arriba ðŸ‘†");
  else toast("Listo âœ…");
});

/* =========================
   Init
========================= */
document.addEventListener("DOMContentLoaded", () => {
  showLoggedOut();
});
