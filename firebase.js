import { parseDateAny, parseTimeToMinutes, ymdLocal } from "./asistencia.js";
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.5/firebase-app.js";
import {
  GoogleAuthProvider,
  getAuth,
  onAuthStateChanged,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.5/firebase-auth.js";

const FIRESTORE_BASE = "https://firestore.googleapis.com/v1/projects";
const ADMIN_APP_ROOT = "apps/manager-musicala";
export const NOMINA_NOVEDADES_COLLECTION = `${ADMIN_APP_ROOT}/novedades_nomina`;

export const FIREBASE_PROJECTS = {
  docentes: {
    apiKey: "AIzaSyC06dLl2Lig3-kD4OVmh4C9LpFW9AeTyOc",
    authDomain: "musicala-docentes-hub.firebaseapp.com",
    projectId: "musicala-docentes-hub",
    storageBucket: "musicala-docentes-hub.firebasestorage.app",
    messagingSenderId: "936379833270",
    appId: "1:936379833270:web:512519cf318c919e3abf17"
  },
  rip: {
    apiKey: "AIzaSyCaCizVkfWdx97LROV7PYQbFXLPMpxynBg",
    authDomain: "rip-musicala.firebaseapp.com",
    projectId: "rip-musicala",
    storageBucket: "rip-musicala.firebasestorage.app",
    messagingSenderId: "401885071105",
    appId: "1:401885071105:web:6bb9b6867d7d81fdec3d00"
  },
  admin: {
    apiKey: "AIzaSyCsXw0N_GkdwYMkdfZ_H2XIBNeTpGFn_rg",
    authDomain: "musicala-admin-hub.firebaseapp.com",
    projectId: "musicala-admin-hub",
    storageBucket: "musicala-admin-hub.firebasestorage.app",
    messagingSenderId: "468927778540",
    appId: "1:468927778540:web:619daeb67ff0287d92dfc9"
  }
};

const firebaseApps = {};
const firebaseAuths = {};

function appFor(projectKey) {
  if (!firebaseApps[projectKey]) {
    const cfg = FIREBASE_PROJECTS[projectKey];
    firebaseApps[projectKey] = initializeApp(cfg, projectKey);
    firebaseAuths[projectKey] = getAuth(firebaseApps[projectKey]);
  }
  return firebaseApps[projectKey];
}

// Inicializar los 3 proyectos al cargar el módulo para que Firebase
// restaure las sesiones desde IndexedDB en paralelo desde el inicio.
Object.keys(FIREBASE_PROJECTS).forEach(key => appFor(key));

export function authFor(projectKey) {
  appFor(projectKey);
  return firebaseAuths[projectKey];
}

export function onMainAuthChanged(callback) {
  // El acceso principal es admin-hub: ahí viven el Equipo y las novedades.
  // Docentes/RIP solo se piden cuando se usan (abrir jornada, clases RIP).
  return onAuthStateChanged(authFor("admin"), callback);
}

export async function signInWithGoogle(projectKey = "admin") {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  return signInWithPopup(authFor(projectKey), provider);
}

export async function signOutFirebase() {
  await Promise.allSettled([
    signOut(authFor("docentes")),
    signOut(authFor("rip")),
    signOut(authFor("admin"))
  ]);
}

function waitForAuth(projectKey) {
  return new Promise((resolve) => {
    const auth = authFor(projectKey);
    if (auth.currentUser !== undefined && auth.currentUser !== null) {
      resolve(auth.currentUser);
      return;
    }
    // Espera a que Firebase restaure la sesión desde IndexedDB
    const unsub = onAuthStateChanged(auth, (user) => {
      unsub();
      resolve(user);
    });
  });
}

async function tokenFor(projectKey = "docentes") {
  const user = await waitForAuth(projectKey);
  if (!user) throw new Error(`Sin sesión en proyecto ${projectKey} — vuelve a iniciar sesión`);
  return user.getIdToken();
}

export async function getProjectToken(projectKey = "docentes") {
  const user = await waitForAuth(projectKey);
  const activeUser = user || (await signInWithGoogle(projectKey)).user;
  return activeUser.getIdToken();
}

const DAY_MAP = {
  dom: "domingo",
  domingo: "domingo",
  lun: "lunes",
  lunes: "lunes",
  mar: "martes",
  martes: "martes",
  mie: "miercoles",
  "mié": "miercoles",
  miercoles: "miercoles",
  "miércoles": "miercoles",
  jue: "jueves",
  jueves: "jueves",
  vie: "viernes",
  viernes: "viernes",
  sab: "sabado",
  "sáb": "sabado",
  sabado: "sabado",
  "sábado": "sabado"
};

export function normText(v) {
  return String(v ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

export function emailId(email) {
  return String(email || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

function decodeFirestoreValue(value) {
  if (!value || typeof value !== "object") return null;
  if ("stringValue" in value) return value.stringValue;
  if ("integerValue" in value) return Number(value.integerValue);
  if ("doubleValue" in value) return Number(value.doubleValue);
  if ("booleanValue" in value) return Boolean(value.booleanValue);
  if ("timestampValue" in value) return value.timestampValue;
  if ("nullValue" in value) return null;
  if ("arrayValue" in value) {
    return (value.arrayValue.values || []).map(decodeFirestoreValue);
  }
  if ("mapValue" in value) {
    const out = {};
    const fields = value.mapValue.fields || {};
    for (const [key, fieldValue] of Object.entries(fields)) out[key] = decodeFirestoreValue(fieldValue);
    return out;
  }
  return null;
}

function decodeDocument(doc) {
  const fields = doc?.fields || {};
  const data = {};
  for (const [key, value] of Object.entries(fields)) data[key] = decodeFirestoreValue(value);
  return {
    id: String(doc?.name || "").split("/").pop(),
    path: doc?.name || "",
    ...data
  };
}

function encodeFirestoreValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeFirestoreValue) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [key, value] of Object.entries(v)) fields[key] = encodeFirestoreValue(value);
    return { mapValue: { fields } };
  }
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v) };
}

function encodeFirestoreDocument(obj) {
  const fields = {};
  for (const [key, value] of Object.entries(obj || {})) {
    if (value !== undefined) fields[key] = encodeFirestoreValue(value);
  }
  return { fields };
}

export async function createDocument(projectKey, collection, data) {
  const project = FIREBASE_PROJECTS[projectKey];
  const url = `${FIRESTORE_BASE}/${project.projectId}/databases/(default)/documents/${collection}?key=${project.apiKey}`;
  const idToken = await getProjectToken(projectKey);
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(encodeFirestoreDocument(data))
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    const msg = err?.error?.message || `No se pudo guardar en ${collection}`;
    if (res.status === 403 || /permission/i.test(msg)) {
      throw new Error(`Firestore denegó el guardado en ${collection}. Revisa las reglas del proyecto ${project.projectId}.`);
    }
    throw new Error(msg);
  }
  return decodeDocument(await res.json());
}

export async function updateDocument(projectKey, documentPath, data) {
  const project = FIREBASE_PROJECTS[projectKey];
  const relativePath = String(documentPath || "").includes("/documents/")
    ? String(documentPath).split("/documents/").pop()
    : String(documentPath || "");
  const params = new URLSearchParams({ key: project.apiKey });
  for (const key of Object.keys(data || {})) params.append("updateMask.fieldPaths", key);
  const url = `${FIRESTORE_BASE}/${project.projectId}/databases/(default)/documents/${relativePath}?${params.toString()}`;
  const idToken = await getProjectToken(projectKey);
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${idToken}` },
    body: JSON.stringify(encodeFirestoreDocument(data))
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `No se pudo actualizar ${relativePath}`);
  }
  return decodeDocument(await res.json());
}

export async function deleteDocument(projectKey, documentPath) {
  const project = FIREBASE_PROJECTS[projectKey];
  const relativePath = String(documentPath || "").includes("/documents/")
    ? String(documentPath).split("/documents/").pop()
    : String(documentPath || "");
  const params = new URLSearchParams({ key: project.apiKey });
  const url = `${FIRESTORE_BASE}/${project.projectId}/databases/(default)/documents/${relativePath}?${params.toString()}`;
  const idToken = await getProjectToken(projectKey);
  const res = await fetch(url, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${idToken}` }
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `No se pudo eliminar ${relativePath}`);
  }
  return true;
}

export async function listCollection(projectKey, collection, pageSize = 1000) {
  const project = FIREBASE_PROJECTS[projectKey];
  const all = [];
  let pageToken = "";

  do {
    const params = new URLSearchParams({
      key: project.apiKey,
      pageSize: String(pageSize)
    });
    if (pageToken) params.set("pageToken", pageToken);

    const url = `${FIRESTORE_BASE}/${project.projectId}/databases/(default)/documents/${collection}?${params.toString()}`;
    const idToken = await getProjectToken(projectKey);
    const res = await fetch(url, {
      cache: "no-store",
      headers: { Authorization: `Bearer ${idToken}` }
    });
    if (!res.ok) throw new Error(`No se pudo leer ${collection} (${project.projectId})`);
    const json = await res.json();
    all.push(...(json.documents || []).map(decodeDocument));
    pageToken = json.nextPageToken || "";
  } while (pageToken);

  return all;
}

export async function listEquipoFirestore() {
  return listCollection("admin", `${ADMIN_APP_ROOT}/empleados`, 1000);
}

export async function getDocument(projectKey, documentPath) {
  const project = FIREBASE_PROJECTS[projectKey];
  const relativePath = String(documentPath || "").includes("/documents/")
    ? String(documentPath).split("/documents/").pop()
    : String(documentPath || "");
  const url = `${FIRESTORE_BASE}/${project.projectId}/databases/(default)/documents/${relativePath}?key=${project.apiKey}`;
  const idToken = await getProjectToken(projectKey);
  const res = await fetch(url, { cache: "no-store", headers: { Authorization: `Bearer ${idToken}` } });
  if (res.status === 404) return null;
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `No se pudo leer ${relativePath}`);
  }
  return decodeDocument(await res.json());
}

/* ── Nómina mensual (persistencia por periodo YYYY-MM) ── */
const NOMINA_MENSUAL_COLLECTION = `${ADMIN_APP_ROOT}/nomina_mensual`;

export async function saveNominaMes(periodo, data) {
  return updateDocument("admin", `${NOMINA_MENSUAL_COLLECTION}/${periodo}`, {
    ...data,
    periodo,
    actualizadoEn: new Date().toISOString()
  });
}

export async function getNominaMes(periodo) {
  return getDocument("admin", `${NOMINA_MENSUAL_COLLECTION}/${periodo}`);
}

export async function listNominaMeses() {
  return listCollection("admin", NOMINA_MENSUAL_COLLECTION, 1000);
}

function isInMonth(dateYmd, month) {
  return !month || String(dateYmd || "").startsWith(month);
}

function firstValue(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}

function recordDate(doc) {
  const date = firstValue(doc, ["date", "fecha", "fechaYmd"]);
  if (date) return String(date).slice(0, 10);
  const idDate = String(doc?.id || "").match(/\d{4}-\d{2}-\d{2}/)?.[0];
  if (idDate) return idDate;
  const stamp = firstValue(doc, ["stamp", "clientCreatedAt", "createdAt"]);
  const parsed = parseDateAny(stamp);
  return parsed ? ymdLocal(parsed) : "";
}

function recordTime(doc, keys = ["time", "hora", "hour"]) {
  const time = firstValue(doc, keys);
  if (time) return String(time).slice(0, 5);
  const stamp = firstValue(doc, ["stamp", "clientCreatedAt", "createdAt"]);
  const parsed = parseDateAny(stamp);
  if (!parsed) return "";
  return `${String(parsed.getHours()).padStart(2, "0")}:${String(parsed.getMinutes()).padStart(2, "0")}`;
}

function actionKind(action) {
  const a = normText(action);
  if (a.includes("fin") || a.includes("salida") || a.includes("cierre")) return "salida";
  return "ingreso";
}

function attendanceRecord(doc, sourceId) {
  const fechaYmd = recordDate(doc);
  const hora = recordTime(doc);
  const kind = actionKind(firstValue(doc, ["action", "accion", "raw"]));

  return {
    sourceId,
    rowIndex: 0,
    raw: doc,
    fechaRaw: fechaYmd,
    fecha: parseDateAny(fechaYmd),
    fechaYmd,
    nombre: firstValue(doc, ["name", "nombre", "profesor", "teacherName"]),
    email: firstValue(doc, ["email", "correo"]),
    modalidad: firstValue(doc, ["modalidad", "mode"]),
    ingreso: kind === "ingreso" ? hora : "",
    salida: kind === "salida" ? hora : "",
    ingresoMins: kind === "ingreso" ? parseTimeToMinutes(hora) : null,
    salidaMins: kind === "salida" ? parseTimeToMinutes(hora) : null
  };
}

function adminRecordDocToRecords(doc) {
  if (doc?.tipo === "normalidad_asistencia" || doc?.action === "normalidad_asistencia") return [];
  const current = doc?.newData && typeof doc.newData === "object" ? doc.newData : doc;
  const previous = doc?.oldData && typeof doc.oldData === "object" ? doc.oldData : {};
  const merged = { ...previous, ...doc, ...current };
  const fechaYmd = recordDate(merged) || recordDate(doc);
  const ingreso = recordTime(merged, ["ingresoTime", "ingreso", "entradaTime", "entrada", "startTime", "start"]);
  const salida = recordTime(merged, ["salidaTime", "salida", "finTime", "fin", "endTime", "end"]);
  const emailFromId = String(doc?.id || "").replace(/_\d{4}-\d{2}-\d{2}.*$/, "").replace(/_gmail_com/i, "@gmail.com");
  const email = firstValue(merged, ["email", "correo", "userEmail", "employeeEmail"]) || emailFromId;
  const nombre = firstValue(merged, ["name", "nombre", "empleado", "displayName"]) || email;
  const modalidad = firstValue(merged, ["modalidad", "mode"]);

  if (ingreso || salida) {
    return [{
      sourceId: "administrativos",
      rowIndex: 0,
      raw: doc,
      fechaRaw: fechaYmd,
      fecha: parseDateAny(fechaYmd),
      fechaYmd,
      nombre,
      email,
      modalidad,
      ingreso,
      salida,
      ingresoMins: ingreso ? parseTimeToMinutes(ingreso) : null,
      salidaMins: salida ? parseTimeToMinutes(salida) : null
    }];
  }

  return [attendanceRecord(merged, "administrativos")];
}

function sessionToRecords(doc, sourceId) {
  if (doc?.tipo === "normalidad_asistencia" || doc?.action === "normalidad_asistencia") return [];
  const records = [];
  const last = doc.lastRecord && typeof doc.lastRecord === "object" ? doc.lastRecord : null;
  if (last) records.push(attendanceRecord(last, sourceId));

  const closedAt = firstValue(doc, ["closedAt", "clientClosedAt"]);
  const closeTime = closedAt ? recordTime({ stamp: closedAt }) : "";
  const fechaYmd = recordDate(doc) || recordDate(last || {});
  if (closeTime) {
    records.push({
      sourceId,
      rowIndex: 0,
      raw: doc,
      fechaRaw: fechaYmd,
      fecha: parseDateAny(fechaYmd),
      fechaYmd,
      nombre: firstValue(doc, ["name"]) || firstValue(last || {}, ["name"]),
      email: firstValue(doc, ["email"]) || firstValue(last || {}, ["email"]),
      modalidad: firstValue(doc, ["modalidad", "mode"]) || firstValue(last || {}, ["modalidad", "mode"]),
      ingreso: "",
      salida: closeTime,
      ingresoMins: null,
      salidaMins: parseTimeToMinutes(closeTime)
    });
  }
  return records.filter((r) => r.fechaYmd);
}

function normalizeWeekly(weekly) {
  const out = {};
  if (!weekly || typeof weekly !== "object") return out;

  const entries = Array.isArray(weekly)
    ? weekly.map((value) => [firstValue(value, ["day", "dia", "weekday", "key"]), value])
    : Object.entries(weekly);

  for (const [key, value] of entries) {
    const day = DAY_MAP[normText(key)];
    if (!day || !value) continue;
    const start = firstValue(value, ["start", "inicio", "ingreso", "ingresoTime", "entrada", "entradaTime"]);
    const end = firstValue(value, ["end", "fin", "salida", "salidaTime", "endTime"]);
    if (start && end) out[day] = { inicio: String(start).slice(0, 5), fin: String(end).slice(0, 5) };
  }

  return out;
}

function employeeFromSchedule(doc, sourceId, role) {
  const emailFromId = String(doc.id || "").includes("@")
    ? doc.id
    : String(doc.id || "").replace(/_gmail_com/i, "@gmail.com");
  const email = firstValue(doc, ["email", "correo", "userEmail", "employeeEmail"]) || emailFromId;
  const name = firstValue(doc, ["name", "nombre", "profesor", "displayName", "employeeName"]) || email || doc.id;
  const jornadaBase = normalizeWeekly(doc.weekly || doc.jornada || doc.schedule || doc.schedules || doc.horario || doc.jornadaBase || {});
  if (!email && !name) return null;

  return {
    id: firstValue(doc, ["documento", "numeroDocumento", "document", "documentNumber", "cedula"]) || `${sourceId}_${emailId(email || name)}`,
    nombre: name,
    rol: role,
    documento: firstValue(doc, ["documento", "numeroDocumento", "document", "documentNumber", "cedula"]),
    email,
    fuenteAsistencia: sourceId,
    matchNames: [name, email].filter(Boolean),
    elegibleNovedades: true,
    elegibleAsistencia: true,
    jornadaBase: Object.keys(jornadaBase).length ? jornadaBase : null,
    jornadaConFestivo: null
  };
}

function mergeEmployees(configEmployees, firebaseEmployees) {
  const byKey = new Map();
  const keysFor = (emp) => [emp.id, emp.email, emp.nombre, ...(emp.matchNames || [])].filter(Boolean).map(normText);

  for (const emp of configEmployees || []) {
    const copy = { ...emp };
    byKey.set(normText(copy.id || copy.nombre), copy);
    for (const key of keysFor(copy)) byKey.set(key, copy);
  }

  for (const emp of firebaseEmployees) {
    const key = keysFor(emp).find((k) => byKey.has(k));
    if (key) {
      const existing = byKey.get(key);
      if (emp.email && !existing.email) existing.email = emp.email;
      if (emp.jornadaBase) existing.jornadaBase = emp.jornadaBase;
      if (emp.fuenteAsistencia) existing.fuenteAsistencia = emp.fuenteAsistencia;
      existing.matchNames = Array.from(new Set([...(existing.matchNames || []), ...(emp.matchNames || [])]));
    } else {
      byKey.set(normText(emp.id), emp);
    }
  }

  return Array.from(new Set(byKey.values()));
}

async function tryCollection(projectKey, collection, pageSize) {
  try {
    return await listCollection(projectKey, collection, pageSize);
  } catch (err) {
    console.warn(`[firebase] colección omitida (${projectKey}/${collection}):`, err.message);
    return [];
  }
}

export async function fetchFirebaseAttendanceBundle(month = "", include = {}) {
  const opts = { docentes: true, admin: true, rip: true, ...include };
  const [teacherSchedules, teacherOverrides, teacherStarts, teacherSessions, adminMemberSettings, adminOverrides, adminRecords, ripRecords] = await Promise.all([
    opts.docentes ? tryCollection("docentes", "teacherSchedules") : [],
    opts.docentes ? tryCollection("docentes", "teacherScheduleOverrides") : [],
    opts.docentes ? tryCollection("docentes", "teacherClassStartRecords") : [],
    opts.docentes ? tryCollection("docentes", "teacherOpenShiftSessions") : [],
    opts.admin ? tryCollection("admin", "adminMemberSettings") : [],
    opts.admin ? tryCollection("admin", "adminScheduleOverrides") : [],
    opts.admin ? tryCollection("admin", "adminShiftRecords") : [],
    opts.rip ? tryCollection("rip", "registro") : []
  ]);

  const employees = [
    ...teacherSchedules.map((doc) => employeeFromSchedule(doc, "docentes", "Docente")).filter(Boolean),
    ...teacherOverrides.map((doc) => employeeFromSchedule(doc, "docentes", "Docente")).filter(Boolean),
    ...adminMemberSettings.map((doc) => employeeFromSchedule(doc, "administrativos", "Administracion")).filter(Boolean),
    ...adminOverrides.map((doc) => employeeFromSchedule(doc, "administrativos", "Administracion")).filter(Boolean)
  ];

  const records = [
    ...teacherStarts
      .filter((doc) => doc?.tipo !== "normalidad_asistencia" && doc?.action !== "normalidad_asistencia")
      .map((doc) => attendanceRecord(doc, "docentes")),
    ...teacherSessions.flatMap((doc) => sessionToRecords(doc, "docentes")),
    ...adminRecords.flatMap((doc) => {
      const events = Array.isArray(doc.events) ? doc.events : [];
      return events.length
        ? events.map((event) => attendanceRecord({ ...event, date: doc.date || event.date }, "administrativos"))
        : adminRecordDocToRecords(doc);
    })
  ].filter((r) => r.fechaYmd && isInMonth(r.fechaYmd, month));

  const ripClasses = ripRecords
    .filter((doc) => isInMonth(firstValue(doc, ["fecha", "date"]) || "", month))
    .map((doc) => ({
      raw: doc,
      fechaStr: firstValue(doc, ["fecha", "date"]),
      fecha: parseDateAny(firstValue(doc, ["fecha", "date"])),
      hora_inicio: firstValue(doc, ["hora", "inicio", "time"]),
      participante: firstValue(doc, ["participante", "Participante", "estudiante", "Estudiante", "alumno", "Alumno", "nombre", "Nombre", "D", "d"]),
      docente: firstValue(doc, ["profesor", "profesorKey", "teacherName"]),
      modalidad: firstValue(doc, ["modalidad", "mode"]),
      servicio: firstValue(doc, ["servicio", "servicioKey"]),
      clasificacion: firstValue(doc, ["clasificacion", "clasificación", "clasif", "clasifFinal", "categoria", "P", "p", "L", "l", "J", "j"]),
      tipo: firstValue(doc, ["tipo"]),
      pago: firstValue(doc, ["pago"]),
      cantidad: firstValue(doc, ["cantidad", "Cantidad", "cant", "Cant", "O", "o", "movimiento", "Movimiento"]),
      horas: firstValue(doc, ["horas", "duracion"])
    }));

  return { employees, records, ripClasses };
}

export function mergeFirebaseEmployees(config, firebaseEmployees) {
  return {
    ...config,
    empleados: mergeEmployees(config?.empleados || [], firebaseEmployees || [])
  };
}

const TIME_OFF_NOVEDAD_TYPES = new Set(["incapacidad", "remunerada", "no_remunerada"]);

function novedadDateKey(value) {
  const raw = String(value || "").trim();
  if (!raw) return "";
  const iso = raw.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const local = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (local) return `${local[3]}-${local[2].padStart(2, "0")}-${local[1].padStart(2, "0")}`;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "";
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function isTimeOffNovedad(row) {
  return TIME_OFF_NOVEDAD_TYPES.has(String(row.tipo || row.rawTipo || "").trim());
}

function effectiveNovedadRange(row) {
  // Para permisos, la fecha que importa es cuándo se disfruta el permiso,
  // no cuándo se registró ni cuándo fue aprobado.
  const start = novedadDateKey(row.fechaInicio || row.fechaAusencia || row.fecha);
  const end = novedadDateKey(row.fechaFin || start) || start;
  return { start, end: end || start };
}

function monthFromNovedad(row) {
  const { start } = effectiveNovedadRange(row);
  if (isTimeOffNovedad(row) && !start) return "";
  const raw = start || row.mes || row.creadoEn || row.createdAt || "";
  return String(raw || "").slice(0, 7);
}

function novedadTouchesMonth(row, month) {
  if (!month) return true;
  const { start, end } = effectiveNovedadRange(row);
  if (isTimeOffNovedad(row) && !start) return false;
  if (!start) return monthFromNovedad(row) === month;
  const lastDay = new Date(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0).getDate();
  const first = `${month}-01`;
  const last = `${month}-${String(lastDay).padStart(2, "0")}`;
  return start <= last && (end || start) >= first;
}

export async function listNovedadesFirestore(filters = {}) {
  const rows = await listCollection("admin", NOMINA_NOVEDADES_COLLECTION, 1000);
  const mes = normText(filters.mes);
  const persona = normText(filters.persona);
  const documento = normText(filters.documento);
  const estado = normText(filters.estado);
  const q = normText(filters.q);

  return rows
    .map((row) => ({
      ...row,
      persona: row.persona || row.nombre || row.solicitante || row.realizador || "",
      documento: row.numeroDocumento || row.documentoEmpleado || row.documento || row.empleadoId || "",
      detalle: row.detalle || row.descripcion || row.motivo || row.observaciones || row.motivoBreve || "",
      mes: monthFromNovedad(row),
      horas: row.horas || row.cantidad || "",
      tipo: row.tipoLabel || row.tipo || "",
      rawTipo: row.tipo || "",
      estado: row.estado || ""
    }))
    .filter((row) => {
      const blob = normText(Object.values(row).join(" "));
      if (mes && !novedadTouchesMonth(row, filters.mes)) return false;
      if (persona && !normText(row.persona).includes(persona)) return false;
      if (documento && !normText(row.documento).includes(documento)) return false;
      if (estado && !normText(row.estado).includes(estado)) return false;
      if (q && !blob.includes(q)) return false;
      return true;
    });
}

function normalizedNovedad(row) {
  return {
    ...row,
    persona: row.persona || row.nombre || row.solicitante || row.realizador || "",
    documento: row.numeroDocumento || row.documentoEmpleado || row.documento || row.empleadoId || "",
    detalle: row.detalle || row.descripcion || row.motivo || row.observaciones || row.motivoBreve || "",
    mes: monthFromNovedad(row),
    horas: row.horas || row.cantidad || "",
    rawTipo: row.tipo || "",
    tipo: row.tipoLabel || row.tipo || "",
    estado: row.estado || ""
  };
}

export async function listSolicitudesRevision(filters = {}) {
  const rows = await listCollection("admin", NOMINA_NOVEDADES_COLLECTION, 1000);
  const email = normText(filters.email);
  const documento = normText(filters.documento);
  const ownDocumentos = (filters.ownDocumentos || []).map(normText).filter(Boolean);
  const includeAll = Boolean(filters.includeAll);
  const q = normText(filters.q);
  const tipo = normText(filters.tipo);
  const estado = normText(filters.estado);
  const reviewable = new Set(["incapacidad", "remunerada", "no_remunerada"]);

  return rows
    .map(normalizedNovedad)
    .filter((row) => !includeAll || reviewable.has(String(row.tipo || "").trim()) || reviewable.has(String(row.rawTipo || "").trim()))
    .filter((row) => {
      // Propiedad: solo lo del usuario, reconocido por su correo (cualquiera de
      // los correos asociados a la novedad) o por su documento de perfil.
      if (!includeAll) {
        const ownerEmails = [
          row.solicitanteEmail, row.creadoPorEmail, row.email, row.correo, row.empleadoEmail
        ].map(normText).filter(Boolean);
        const ownerDocument = normText(row.documento);
        const emailMatch = email && ownerEmails.includes(email);
        const docMatch = ownerDocument && ownDocumentos.includes(ownerDocument);
        if (!emailMatch && !docMatch) return false;
      }
      // Filtro manual opcional por documento escrito en el buscador.
      if (documento && !normText(row.documento).includes(documento)) return false;
      if (tipo && normText(row.tipo) !== tipo && normText(row.rawTipo) !== tipo) return false;
      if (estado && normText(row.estado) !== estado) return false;
      if (q) {
        const blob = normText([row.persona, row.documento, row.detalle, row.tipo, row.estado, row.solicitanteEmail].join(" "));
        if (!blob.includes(q)) return false;
      }
      return true;
    })
    .sort((a, b) => String(b.creadoEn || "").localeCompare(String(a.creadoEn || "")));
}

export async function updateNovedad(path, data) {
  return updateDocument("admin", path, {
    ...data,
    actualizadoEn: new Date().toISOString()
  });
}

export async function deleteNovedad(path) {
  return deleteDocument("admin", path);
}

export async function updateSolicitudEstado(path, estado, adminEmail = "") {
  return updateDocument("admin", path, {
    estado,
    revisadoPor: adminEmail,
    actualizadoEn: new Date().toISOString()
  });
}

export async function listNormalidadAsistencia(month = "") {
  const [adminRows, docenteRows] = await Promise.all([
    tryCollection("admin", "adminShiftRecords", 1000),
    tryCollection("docentes", "teacherClassStartRecords", 1000)
  ]);

  return [
    ...adminRows.map((row) => ({ ...row, fuenteAsistencia: "administrativos" })),
    ...docenteRows.map((row) => ({ ...row, fuenteAsistencia: "docentes" }))
  ]
    .filter((row) => row.tipo === "normalidad_asistencia" || row.action === "normalidad_asistencia")
    .filter((row) => !month || String(row.fechaYmd || row.fecha || row.date || "").startsWith(month));
}

export async function createNormalidadAsistencia(data) {
  const source = data?.fuenteAsistencia === "docentes" ? "docentes" : "admin";
  const collection = source === "docentes" ? "teacherClassStartRecords" : "adminShiftRecords";
  const safeEmail = emailId(data?.empleadoEmail || data?.registradoPor || data?.empleadoId || "normalidad");
  const safeDate = String(data?.fechaYmd || data?.fecha || new Date().toISOString().slice(0, 10)).replace(/[^0-9-]/g, "");
  const documentPath = `${collection}/${safeEmail}_${safeDate}_normalidad`;

  return updateDocument(source, documentPath, {
    ...data,
    tipo: "normalidad_asistencia",
    action: "normalidad_asistencia",
    estado: "registrado",
    fecha: data?.fechaYmd || data?.fecha || "",
    date: data?.fechaYmd || data?.fecha || "",
    creadoEn: new Date().toISOString()
  });
}
