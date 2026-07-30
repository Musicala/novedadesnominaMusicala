import { FIREBASE_PROJECTS, NOMINA_NOVEDADES_COLLECTION, authFor, getProjectToken, signInWithGoogle } from "./firebase.js";
import {
  jornadaEsperada,
  esFestivo,
  parseYmdLocal,
  weekdayKey,
  DIAS_LABEL
} from "./asistencia.js";

// ── Firestore ─────────────────────────────────────────────────────────────────
const FIRESTORE_BASE = "https://firestore.googleapis.com/v1/projects";
const PROJECT = FIREBASE_PROJECTS.admin;
const COLLECTION = NOMINA_NOVEDADES_COLLECTION;
const EMPLEADOS_COLLECTION = "apps/manager-musicala/empleados";
const SOPORTES_MAX_BYTES = 10 * 1024 * 1024;
const SOPORTES_ALLOWED_TYPES = new Set(["application/pdf", "image/jpeg", "image/png", "image/webp", "image/gif"]);
const SOPORTES_DIR_BY_TIPO = {
  incapacidad: "incapacidades",
  remunerada: "licencias_remuneradas",
  no_remunerada: "licencias_no_remuneradas",
  cambio_horario: "cambios_horario",
  horas_extras: "horas_extras",
  clases_extra: "clases_extra",
  bonificaciones: "bonificaciones"
};

function encodeVal(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  return { stringValue: String(v) };
}
function encodeDoc(obj) {
  const fields = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) fields[k] = encodeVal(v);
  return { fields };
}
async function fsCreate(data) {
  const url = `${FIRESTORE_BASE}/${PROJECT.projectId}/databases/(default)/documents/${COLLECTION}?key=${PROJECT.apiKey}`;
  const token = await getProjectToken("admin");
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(encodeDoc(data))
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    const msg = e?.error?.message || `HTTP ${res.status}`;
    if (res.status === 403 || /permission/i.test(msg)) {
      throw new Error("Firestore denegó el guardado. Publica las reglas de Firestore para apps/manager-musicala/novedades_nomina o revisa que tu sesión admin esté autorizada.");
    }
    throw new Error(msg);
  }
}

function profileDocId(email) {
  return String(email || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "") || `perfil_${Date.now()}`;
}

async function fsSetProfile(data) {
  const id = cleanDoc(data.documento) || profileDocId(data.email);
  const url = `${FIRESTORE_BASE}/${PROJECT.projectId}/databases/(default)/documents/${EMPLEADOS_COLLECTION}/${encodeURIComponent(id)}?key=${PROJECT.apiKey}`;
  const token = await getProjectToken("admin");
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(encodeDoc(data))
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    throw new Error(e?.error?.message || `HTTP ${res.status}`);
  }
  return id;
}

// Vincula el correo con el que entró la persona como pendiente de confirmación
// en el perfil de Equipo (sin reemplazar el correo principal y SIN otorgar
// acceso todavía). Así documento ↔ correo quedan enlazados y un admin puede
// confirmarlo después en la pestaña Equipo. Best-effort: nunca bloquea.
async function linkAliasEmail(emp, email) {
  const e = normEmailValue(email);
  if (!emp || !e) return;
  const principal = normEmailValue(emp.email || emp.correo || emp.firebaseEmail);
  if (e === principal) return;
  // Ya reconocido (alias confirmado) o ya registrado como pendiente → nada que hacer.
  const aliasConf = Array.isArray(emp.emailsAlias) ? emp.emailsAlias.map(normEmailValue).filter(Boolean) : [];
  if (aliasConf.includes(e)) return;
  const pendientes = Array.isArray(emp.emailsPendientes) ? emp.emailsPendientes.map(normEmailValue).filter(Boolean) : [];
  if (pendientes.includes(e)) return;
  const next = Array.from(new Set([...pendientes, e]));

  const id = cleanDoc(emp.documento || emp._id || emp.id || emp.numeroDocumento);
  if (!id) return;

  const params = new URLSearchParams({ key: PROJECT.apiKey });
  params.append("updateMask.fieldPaths", "emailsPendientes");
  const url = `${FIRESTORE_BASE}/${PROJECT.projectId}/databases/(default)/documents/${EMPLEADOS_COLLECTION}/${encodeURIComponent(id)}?${params.toString()}`;
  const token = await getProjectToken("admin");
  const body = { fields: { emailsPendientes: { arrayValue: { values: next.map((v) => ({ stringValue: v })) } } } };
  const res = await fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error?.message || `HTTP ${res.status}`);
  }
  emp.emailsPendientes = next; // refleja el cambio en la copia local de CONFIG
}

function safeStorageName(name = "soporte") {
  return String(name)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 120) || "soporte";
}

function validateSoporte(file) {
  if (!file) throw new Error("Debes adjuntar un soporte.");
  if (!SOPORTES_ALLOWED_TYPES.has(file.type)) {
    throw new Error("El soporte debe ser PDF o imagen (JPG, PNG, WebP o GIF).");
  }
  if (file.size > SOPORTES_MAX_BYTES) {
    throw new Error("El soporte no puede superar 10 MB.");
  }
}

async function uploadSoporte(file, tipo, session = {}) {
  validateSoporte(file);
  const token = await getProjectToken("admin");
  const dir = SOPORTES_DIR_BY_TIPO[tipo] || "otros";
  const owner = safeStorageName(session.email || "admin");
  const ts  = new Date().toISOString().replace(/[:.]/g, "-");
  const path = `novedades_nomina/${dir}/${owner}/${ts}_${safeStorageName(file.name)}`;
  const bucket = PROJECT.storageBucket;

  const url = `https://firebasestorage.googleapis.com/v0/b/${bucket}/o?uploadType=media&name=${encodeURIComponent(path)}`;
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": file.type || "application/octet-stream",
      "Authorization": `Bearer ${token}`
    },
    body: file
  });
  if (!res.ok) {
    const e = await res.json().catch(() => ({}));
    const msg = e?.error?.message || `Error subiendo archivo (${res.status})`;
    if (res.status === 401 || res.status === 403 || /permission/i.test(msg)) {
      throw new Error("Storage denegó la subida del soporte. Inicia sesión en Nómina · Admin y publica storage.rules en el bucket musicala-admin-hub.");
    }
    throw new Error(msg);
  }
  const json = await res.json();
  const token2 = json.downloadTokens;
  return {
    bucket,
    path,
    gsUri: `gs://${bucket}/${path}`,
    url: `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/${encodeURIComponent(path)}?alt=media&token=${token2}`
  };
}

async function ensureAdminSession(session = {}) {
  const auth = authFor("admin");
  const wantedEmail = normEmailValue(session.email);
  const currentEmail = normEmailValue(auth.currentUser?.email);
  if (auth.currentUser && (!wantedEmail || currentEmail === wantedEmail)) return;

  const result = await signInWithGoogle("admin");
  const signedEmail = normEmailValue(result?.user?.email);
  if (wantedEmail && signedEmail && signedEmail !== wantedEmail) {
    throw new Error("La sesión de Nómina · Admin debe ser con el mismo correo con el que entraste a la app.");
  }
}

// ── Tipos ─────────────────────────────────────────────────────────────────────
const TIPOS = {
  incapacidad: {
    label: "Incapacidad médica",
    icon: "🏥",
    descripcion: "Con soporte médico. EPS o ARL cubre el pago según los días.",
    ejemplos: [
      "<strong>Enfermedad general</strong> — primeros 3 días a cargo de Musicala; desde el día 4 cubre la EPS al 66.67%",
      "<strong>Accidente de trabajo</strong> — soporte de ARL (cubre al 100%)",
      "<strong>Cirugía u hospitalización</strong> — soporte hospitalario + EPS",
      "<strong>Licencia de maternidad/paternidad</strong> — cubre EPS según legislación vigente",
      "<strong>Prórroga de incapacidad</strong> — cuando la incapacidad inicial se extiende con nuevo soporte"
    ],
    motivos: ["Enfermedad general", "Accidente de trabajo", "Cirugía u hospitalización", "Licencia de maternidad", "Licencia de paternidad", "Prórroga de incapacidad", "Otro"]
  },
  remunerada: {
    label: "Licencia remunerada",
    icon: "💼",
    descripcion: "Con pago. Aplica cuando existe respaldo legal o normativo.",
    ejemplos: [
      "<strong>Calamidad doméstica</strong> — muerte o accidente grave de familiar cercano",
      "<strong>Luto</strong> — fallecimiento de familiar (5 días hábiles según ley colombiana)",
      "<strong>Matrimonio</strong> — hasta 5 días hábiles",
      "<strong>Maternidad / paternidad</strong> — según legislación vigente",
      "<strong>Permiso sindical o cívico</strong> — con documentación oficial"
    ],
    motivos: ["Calamidad doméstica", "Luto", "Matrimonio", "Licencia de maternidad", "Licencia de paternidad", "Permiso sindical", "Otro"]
  },
  vacaciones: {
    label: "Vacaciones",
    icon: "🏖️",
    descripcion: "Registro independiente de vacaciones para su liquidación en nómina.",
    ejemplos: ["<strong>Vacaciones programadas</strong> — período autorizado para descanso", "<strong>Vacaciones anticipadas</strong> — disfrutadas antes de causar el período completo"],
    motivos: ["Vacaciones programadas", "Vacaciones anticipadas", "Compensación autorizada", "Otro"]
  },
  no_remunerada: {
    label: "Licencia no remunerada",
    icon: "📋",
    descripcion: "Sin pago. Queda pendiente de revisión administrativa antes de aplicarse.",
    ejemplos: [
      "<strong>Trámites personales o familiares</strong> urgentes no cubiertos por ley",
      "<strong>Viaje personal</strong> — situación no justificable con soporte",
      "<strong>Cita médica sin incapacidad</strong> — consulta rutinaria sin soporte médico",
      "<strong>Estudios o capacitación</strong> no financiada por Musicala",
      "<strong>Situación familiar especial</strong> — cuidado de familiar, emergencia familiar"
    ],
    motivos: ["Trámites personales", "Viaje personal", "Cita médica sin incapacidad", "Estudios o capacitación", "Situación familiar especial", "Otro"]
  },
  cambio_horario: {
    label: "Cambio de horario",
    icon: "🔄",
    descripcion: "Solicita ajustar tu horario o reponer el tiempo. Queda pendiente de aprobación administrativa.",
    ejemplos: [
      "<strong>Cita o trámite puntual</strong> — mueves tus clases o jornada a otra franja el mismo día",
      "<strong>Reposición de tiempo</strong> — recuperas en otra fecha las horas que no cubriste",
      "<strong>Intercambio de jornada</strong> — acuerdas con otro colaborador cubrir y reponer",
      "<strong>Ajuste temporal</strong> — cambio de horario por un periodo definido"
    ],
    motivos: ["Cita o trámite personal", "Situación familiar", "Estudios o capacitación", "Reposición de tiempo", "Intercambio de jornada", "Otro"]
  },
  horas_extras: {
    label: "Horas extras",
    icon: "⏱️",
    descripcion: "Trabajo fuera de jornada. Se requiere autorización previa.",
    ejemplos: [
      "<strong>Evento o presentación</strong> — montaje, ensayo o evento fuera de horario",
      "<strong>Cierre de mes</strong> — tareas administrativas urgentes",
      "<strong>Cobertura de ausencia</strong> — cuando se reemplaza a otro colaborador",
      "<strong>Proyecto especial</strong> — trabajo puntual solicitado por dirección"
    ],
    motivos: null
  },
  clases_extra: {
    label: "Clases extra",
    icon: "🎵",
    descripcion: "Clases adicionales fuera del horario habitual del docente.",
    ejemplos: [
      "<strong>MS · Música individual</strong> — clase de instrumento fuera de jornada",
      "<strong>MV · Canto</strong> — clase de voz adicional",
      "<strong>MH · Taller grupal</strong> — taller o clase grupal por fuera de horario"
    ],
    motivos: null
  },
  movimiento_contrato: {
    label: "Movimiento de contrato",
    icon: "📝",
    descripcion: "Registra ingreso, retiro o modificación contractual para trazabilidad de nómina.",
    ejemplos: ["<strong>Ingreso</strong> — alta de una persona y fecha de inicio", "<strong>Retiro</strong> — finalización del vínculo", "<strong>Modificación</strong> — cambio de salario, cargo, tipo de contrato o jornada"],
    motivos: null
  },
  bonificaciones: {
    label: "Bonificaciones",
    icon: "✨",
    descripcion: "Pagos adicionales al salario base.",
    ejemplos: [
      "<strong>Transporte</strong> — auxilio de transporte según días trabajados",
      "<strong>Rendimiento</strong> — reconocimiento por desempeño sobresaliente",
      "<strong>Sorpresa</strong> — bonificación especial por ocasión puntual"
    ],
    motivos: null
  }
};

const TIPOS_DOC = ["CC", "CE", "Pasaporte", "PEP", "Otro"];
const MESES = ["Enero","Febrero","Marzo","Abril","Mayo","Junio","Julio","Agosto","Septiembre","Octubre","Noviembre","Diciembre"];

// ── Helpers ───────────────────────────────────────────────────────────────────
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );
}
function fmtDate(isoStr) {
  if (!isoStr) return "—";
  const [y, m, d] = String(isoStr).slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}
function setStatus(el, msg, cls) {
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("ok", "err");
  if (cls) el.classList.add(cls);
}
function normEmailValue(email) {
  return String(email || "").trim().toLowerCase();
}

function employeeEmail(emp) {
  return normEmailValue(emp?.email || emp?.correo || emp?.firebaseEmail);
}

// Todos los correos que identifican al empleado: principal + alias confirmados.
// Los pendientes NO cuentan (aún sin confirmar por un admin).
function employeeEmails(emp) {
  const alias = Array.isArray(emp?.emailsAlias) ? emp.emailsAlias : [];
  return [emp?.email, emp?.correo, emp?.firebaseEmail, ...alias]
    .map(normEmailValue)
    .filter(Boolean);
}

function employeeHasEmail(emp, email) {
  const wanted = normEmailValue(email);
  return !!wanted && employeeEmails(emp).includes(wanted);
}

function cleanDoc(value) {
  return String(value || "").trim().replace(/\s+/g, "");
}

function employeeDoc(emp) {
  return cleanDoc(emp?.documento || emp?._id || emp?.id || emp?.numeroDocumento);
}

function findEmployeeByDocument(config, documentNumber) {
  const wanted = cleanDoc(documentNumber);
  if (!wanted) return null;
  return (config?.empleados || []).find((emp) => employeeDoc(emp) === wanted) || null;
}

function sessionEmployee(config, session = {}) {
  const email = normEmailValue(session.email);
  return (config?.empleados || [])
    .filter((e) => e.elegibleNovedades)
    .find((e) => employeeHasEmail(e, email));
}

function needsProfile() {
  // El Equipo lo administra exclusivamente el admin. A un correo no reconocido
  // NO se le pide recrear su perfil completo: registra escribiendo su número de
  // documento (autorrellena desde Equipo si existe y vincula el correo como
  // pendiente). Por eso el formulario "Completa tu perfil" queda desactivado.
  return false;
}

function empOpts(config, session = {}) {
  const role = session.role || "trabajador";
  const email = normEmailValue(session.email);
  let empleados = (config?.empleados || []).filter((e) => e.elegibleNovedades);

  if (role !== "admin") {
    const matches = empleados.filter((e) => employeeHasEmail(e, email));
    empleados = matches.length
      ? matches
      : [{
          nombre: session.displayName || session.email || "Mi novedad",
          alias: session.email || "",
          email: session.email,
          elegibleNovedades: true
        }];
  }

  return `<option value="">Selecciona</option>` +
    empleados
      .map((e) => `<option value="${esc(e.nombre)}">${esc(e.nombre)}${e.alias ? ` (${esc(e.alias)})` : ""}</option>`)
      .join("");
}
function realOpts(config) {
  const names = config?.realizadoresHorasExtras ||
    (config?.empleados || []).filter((e) => e.elegibleNovedades).map((e) => e.nombre);
  return `<option value="">Selecciona</option>` + names.map((n) => `<option value="${esc(n)}">${esc(n)}</option>`).join("");
}

function applyEmployeeToSection(section, emp) {
  if (!section || !emp) return;
  const set = (name, value) => {
    const el = section.querySelector(`[name="${name}"]`);
    if (el && value !== undefined && value !== null && String(value).trim() !== "") el.value = value;
  };
  set("nombre", emp.nombre || "");
  set("solicitante", emp.nombre || "");
  set("realizador", emp.nombre || "");
  set("cargo", emp.rol || "");
  set("tipoDocumento", emp.tipoDocumento || "CC");
  set("numeroDocumento", employeeDoc(emp));
  set("documentoEmpleado", employeeDoc(emp));
  set("empleadoEmail", employeeEmail(emp));
  set("eps", emp.eps || "");
  set("arl", emp.arl || "");
  set("pension", emp.pension || "");
}

function docLookupHTML() {
  return `
            <label><span>Número de documento *</span><input name="numeroDocumento" type="text" required placeholder="Ej: 1234567890" /></label>
            <input name="documentoEmpleado" type="hidden" />
            <input name="empleadoEmail" type="hidden" />
            <div class="wide small muted docLookupStatus"></div>`;
}

// Bloque "Datos del colaborador" con el número de documento como guía principal:
// se ingresa primero, autorrellena desde Equipo si el documento existe y, si no,
// permite completar el nombre y los demás datos manualmente.
function colaboradorDatosHTML(e, docOpts) {
  return `
            <input name="documentoEmpleado" type="hidden" />
            <input name="empleadoEmail" type="hidden" />
            <label><span>Número de documento *</span><input name="numeroDocumento" type="text" required placeholder="Ej: 1234567890" /></label>
            <div class="wide small muted docLookupStatus"></div>
            <label class="wide"><span>Empleado *</span><select name="nombre" required>${e}</select></label>
            <label><span>Tipo de documento *</span><select name="tipoDocumento" required>${docOpts}</select></label>
            <label class="wide"><span>Cargo / rol en Musicala *</span><input name="cargo" type="text" required placeholder="Ej: Docente de guitarra" /></label>`;
}
export function buildAutorizacionText(data) {
  const {
    nombreCompleto = "[nombre completo]",
    tipoDocumento = "[tipo doc]",
    numeroDocumento = "[número]",
    cargo = "[cargo]",
    numeroDias = "[días]",
    fechaAusencia = "",
    motivoBreve = "[motivo]"
  } = data;
  return `Yo, <strong>${esc(nombreCompleto)}</strong>, identificado(a) con <strong>${esc(tipoDocumento)}</strong> No. <strong>${esc(numeroDocumento)}</strong>, en mi calidad de <strong>${esc(cargo)}</strong> en Musicala, autorizo a la empresa para que realice el descuento correspondiente a <strong>${esc(numeroDias)}</strong> día(s) de inasistencia laboral no remunerada ocurrida el <strong>${fmtDate(fechaAusencia)}</strong>, debido a <em>${esc(motivoBreve)}</em>.<br><br>Declaro que he sido informado(a) del procedimiento y acepto este descuento como parte del acuerdo sobre la recuperación o ajuste en mis pagos, según lo acordado con el área administrativa.<br><br><strong>Firma del colaborador:</strong><br><br>___________________________<br>${esc(nombreCompleto)}<br>C.C. No. ${esc(numeroDocumento)}`;
}

export function buildCambioHorarioText(data) {
  const {
    nombreCompleto = "[nombre completo]",
    tipoDocumento = "[tipo doc]",
    numeroDocumento = "[número]",
    cargo = "[cargo]",
    fechaAfectada = "",
    motivoBreve = "[motivo]",
    propuesta = "[propuesta de horario o reposición]"
  } = data;
  return `Yo, <strong>${esc(nombreCompleto)}</strong>, identificado(a) con <strong>${esc(tipoDocumento)}</strong> No. <strong>${esc(numeroDocumento)}</strong>, en mi calidad de <strong>${esc(cargo)}</strong> en Musicala, solicito autorización para realizar un <strong>cambio de horario o reposición de tiempo</strong> correspondiente al <strong>${fmtDate(fechaAfectada)}</strong>, debido a <em>${esc(motivoBreve)}</em>.<br><br>Mi propuesta de horario o reposición es la siguiente: <em>${esc(propuesta)}</em>.<br><br>Declaro que esta es una <strong>solicitud</strong> que queda sujeta a revisión y aprobación del área administrativa, y me comprometo a cumplir el ajuste una vez sea autorizado. Podré consultar el estado de mi solicitud en la sección de Solicitudes.<br><br><strong>Firma del colaborador:</strong><br><br>___________________________<br>${esc(nombreCompleto)}<br>C.C. No. ${esc(numeroDocumento)}`;
}

// ── HTML principal ────────────────────────────────────────────────────────────
function buildFormHTML(config, session = {}) {
  if (needsProfile(config, session)) return buildProfileHTML(session);
  const e = empOpts(config, session);
  const r = realOpts(config);
  const docOpts = TIPOS_DOC.map((d) => `<option>${d}</option>`).join("");

  return `
    <div class="cardHead">
      <h2>Registrar novedad</h2>
      <div class="hint">Selecciona el tipo y completa los datos. Todo queda guardado para el equipo administrativo.</div>
    </div>

    <form id="registrarForm" autocomplete="off">

      <!-- Selector de tipo -->
      <div class="tipoGrid" id="tipoGrid">
        ${Object.entries(TIPOS).map(([key, t]) => `
          <label class="tipoCard" data-tipo="${key}">
            <input type="radio" name="tipoNovedad" value="${key}" />
            <div class="tipoCardBody">
              <span class="tipoCardIcon">${t.icon}</span>
              <div>
                <div class="tipoCardLabel">${esc(t.label)}</div>
                <div class="tipoCardDesc">${esc(t.descripcion)}</div>
              </div>
            </div>
          </label>
        `).join("")}
      </div>

      <!-- Ejemplos contextuales -->
      <div id="tipoEjemplos" class="hidden"></div>

      <!-- Campos dinámicos por tipo (todos ocultos hasta selección) -->
      <div id="registrarFields" class="hidden">

        <!-- ── INCAPACIDAD ── -->
        <div id="fields-incapacidad" class="tipoFields hidden">
          <div class="formSection">Datos de la incapacidad</div>
          <div class="grid">
            ${docLookupHTML()}
            <label class="wide"><span>Empleado *</span><select name="nombre" required>${e}</select></label>
            <label class="wide"><span>Cargo / rol en Musicala</span><input name="cargo" type="text" placeholder="Se autorrellena si existe en Equipo" /></label>
            <label><span>Fecha inicio *</span><input name="fechaInicio" type="date" required /></label>
            <label><span>Fecha fin</span><input name="fechaFin" type="date" /></label>
            <label><span>Motivo *</span>
              <select name="motivo" required>
                <option value="">Selecciona</option>
                ${TIPOS.incapacidad.motivos.map((m) => `<option>${esc(m)}</option>`).join("")}
              </select>
            </label>
            <label><span>Entidad que expide *</span>
              <select name="entidadExpide" required>
                <option value="">Selecciona</option>
                <option>EPS</option><option>ARL</option><option>Médico particular</option><option>Hospital / clínica</option><option>Otro</option>
              </select>
            </label>
            <label><span>Número de días *</span><input name="diasIncapacidad" type="number" min="1" required placeholder="Ej: 3" /></label>
            <label class="wide"><span>Diagnóstico <span class="optional">(opcional — puedes omitirlo si es privado)</span></span>
              <input name="diagnostico" type="text" placeholder="Ej: gripa, procedimiento quirúrgico…" />
            </label>
            <label class="wide"><span>Soporte médico * <span class="optional">(PDF o imagen)</span></span>
              <input name="archivoSoporte" id="incapArchivo" type="file" accept="application/pdf,image/*" />
            </label>
            <label class="wide"><span>Observaciones</span><textarea name="descripcion" rows="2" placeholder="Contexto adicional…"></textarea></label>
          </div>
        </div>

        <!-- ── LICENCIA REMUNERADA ── -->
        <div id="fields-remunerada" class="tipoFields hidden">
          <div class="formSection">Datos del colaborador</div>
          <div class="grid">
            ${colaboradorDatosHTML(e, docOpts)}
          </div>
          <div class="formSection">Detalles del permiso</div>
          <div class="grid">
            <label><span>Fecha inicio *</span><input name="fechaInicio" type="date" required /></label>
            <label><span>Fecha fin <span class="optional">(si es más de 1 día)</span></span><input name="fechaFin" type="date" /></label>
            <label><span>Motivo *</span>
              <select name="motivo" required>
                <option value="">Selecciona</option>
                ${TIPOS.remunerada.motivos.map((m) => `<option>${esc(m)}</option>`).join("")}
              </select>
            </label>
            <label class="wide"><span>Descripción *</span><textarea name="descripcion" rows="3" required placeholder="Describe brevemente la situación…"></textarea></label>
            <label class="wide"><span>Soporte o constancia * <span class="optional">(PDF o imagen)</span></span>
              <input name="archivoSoporte" id="remArchivo" type="file" accept="application/pdf,image/*" />
            </label>
          </div>
        </div>

        <!-- ── LICENCIA NO REMUNERADA ── -->
        <div id="fields-no_remunerada" class="tipoFields hidden">
          <div class="formSection">Datos del colaborador</div>
          <div class="grid">
            ${colaboradorDatosHTML(e, docOpts)}
          </div>
          <div class="formSection">Detalles del permiso</div>
          <div class="grid">
            <label><span>Fecha inicio *</span><input name="fechaInicio" type="date" required /></label>
            <label><span>Fecha fin <span class="optional">(si es más de 1 día)</span></span><input name="fechaFin" type="date" /></label>
            <label><span>Motivo *</span>
              <select name="motivo" required>
                <option value="">Selecciona</option>
                ${TIPOS.no_remunerada.motivos.map((m) => `<option>${esc(m)}</option>`).join("")}
              </select>
            </label>
            <label class="wide"><span>Descripción *</span><textarea name="descripcion" rows="3" required placeholder="Describe brevemente la situación…"></textarea></label>
            <label class="wide"><span>Soporte o constancia * <span class="optional">(PDF o imagen)</span></span>
              <input name="archivoSoporte" id="noRemArchivo" type="file" accept="application/pdf,image/*" />
            </label>
          </div>
          <div class="formSection authSection">
            Solicitud sujeta a revisión administrativa
            <span class="reqBadge">Pendiente</span>
          </div>
          <div class="authBox">
            <p class="authNote">Al solicitar una licencia no remunerada se registra como pendiente. Administración la revisará y te aparecerá como en proceso, aprobada o denegada.</p>
            <div class="grid">
              <label><span>Número de días / fracción *</span><input id="noRemDias" name="numeroDias" type="text" placeholder="Ej: 1, 0.5, 2" /></label>
              <label><span>Fecha específica de la ausencia *</span><input id="noRemFechaAusencia" name="fechaAusencia" type="date" /></label>
              <label class="wide"><span>Motivo breve para el documento *</span><input id="noRemMotivoBreve" name="motivoBreve" type="text" placeholder="Ej: situación personal, calamidad doméstica…" /></label>
            </div>
            <div class="authPreviewWrap">
              <div class="authPreviewLabel">Vista previa · Autorización de descuento</div>
              <div id="authPreview" class="authPreview"></div>
            </div>
          </div>
        </div>

        <!-- ── CAMBIO DE HORARIO ── -->
        <div id="fields-vacaciones" class="tipoFields hidden">
          <div class="formSection">Vacaciones</div>
          <div class="grid">
            ${colaboradorDatosHTML(e, docOpts)}
            <label><span>Fecha inicio *</span><input name="fechaInicio" type="date" required /></label>
            <label><span>Fecha fin *</span><input name="fechaFin" type="date" required /></label>
            <label><span>Días de vacaciones *</span><input name="numeroDias" type="number" min="1" required /></label>
            <label><span>Tipo *</span><select name="motivo" required><option value="">Selecciona</option>${TIPOS.vacaciones.motivos.map((m) => `<option>${esc(m)}</option>`).join("")}</select></label>
            <label class="wide"><span>Observaciones</span><textarea name="descripcion" rows="3" placeholder="Información para nómina…"></textarea></label>
          </div>
        </div>

        <div id="fields-movimiento_contrato" class="tipoFields hidden">
          <div class="formSection">Movimiento laboral</div>
          <div class="grid">
            ${colaboradorDatosHTML(e, docOpts)}
            <label><span>Movimiento *</span><select name="tipoMovimiento" required><option value="">Selecciona</option><option>Ingreso</option><option>Retiro</option><option>Modificación de contrato</option><option>Actualización de seguridad social</option></select></label>
            <label><span>Fecha efectiva *</span><input name="fecha" type="date" required /></label>
            <label><span>Tipo de contrato</span><input name="tipoContrato" type="text" placeholder="Ej: término indefinido" /></label>
            <label><span>Nuevo salario</span><input name="nuevoSalario" type="number" min="0" step="1000" /></label>
            <label><span>Nuevo cargo</span><input name="nuevoCargo" type="text" /></label>
            <label><span>Nueva EPS</span><input name="nuevaEps" type="text" placeholder="Ej: Sura" /></label>
            <label><span>Nueva pensión</span><input name="nuevaPension" type="text" placeholder="Ej: Porvenir" /></label>
            <label><span>Nueva ARL</span><input name="nuevaArl" type="text" placeholder="Ej: Positiva" /></label>
            <label><span>Nueva caja de compensación</span><input name="nuevaCajaCompensacion" type="text" placeholder="Ej: Compensar" /></label>
            <label class="wide"><span>Detalle / motivo *</span><textarea name="descripcion" rows="3" required placeholder="Describe el ingreso, retiro o modificación acordada…"></textarea></label>
          </div>
        </div>

        <div id="fields-cambio_horario" class="tipoFields hidden">
          <div class="formSection">Datos del colaborador</div>
          <div class="grid">
            ${colaboradorDatosHTML(e, docOpts)}
          </div>

          <div class="formSection">¿Tu situación implica un cambio de horario?</div>
          <div class="grid">
            <div class="wide">
              <span class="fieldLabel">¿La situación implica un cambio de horario o reposición de tiempo? *</span>
              <div class="checkboxGroup">
                <label class="checkItem">
                  <input type="radio" name="implicaCambio" value="si" id="chImplicaSi" />
                  <span>Sí, propongo un cambio de horario o reposición</span>
                </label>
                <label class="checkItem">
                  <input type="radio" name="implicaCambio" value="no" id="chImplicaNo" />
                  <span>No implica cambio de horario ni reposición</span>
                </label>
              </div>
            </div>
          </div>

          <!-- Redirección cuando NO implica cambio de horario -->
          <div id="chRedirectNoRem" class="banner hidden">
            <span class="bannerIcon">💡</span>
            <div>
              <strong>Esto corresponde a una licencia no remunerada</strong>
              <p>Si tu ausencia no implica un cambio de horario ni reposición de tiempo, debes registrarla como <strong>Licencia no remunerada</strong>.</p>
              <button type="button" class="btn small" id="chIrNoRem">Ir a Licencia no remunerada</button>
            </div>
          </div>

          <!-- Propuesta cuando SÍ implica cambio de horario -->
          <div id="chPropuesta" class="hidden">
            <div class="formSection">Detalles del permiso</div>
            <div class="grid">
              <label><span>Fecha inicio *</span><input name="fechaInicio" type="date" /></label>
              <label><span>Fecha fin <span class="optional">(si es más de 1 día)</span></span><input name="fechaFin" type="date" /></label>
              <label><span>Motivo *</span>
                <select name="motivo">
                  <option value="">Selecciona</option>
                  ${TIPOS.cambio_horario.motivos.map((m) => `<option>${esc(m)}</option>`).join("")}
                </select>
              </label>
              <label class="wide"><span>Descripción *</span><textarea name="descripcion" rows="3" placeholder="Describe brevemente la situación…"></textarea></label>
              <label class="wide"><span>Propuesta de horario o reposición de tiempo *</span>
                <textarea id="chPropuestaTexto" name="propuesta" rows="3" placeholder="Ej: el martes traslado mis clases de 3–5 pm a 6–8 pm; o repongo las 2 horas el sábado 10–12 am…"></textarea>
              </label>
              <label class="wide"><span>Soporte o constancia <span class="optional">(opcional · PDF o imagen)</span></span>
                <input name="archivoSoporte" id="cambioHorarioArchivo" type="file" accept="application/pdf,image/*" />
              </label>
            </div>

            <div class="formSection authSection">
              Solicitud sujeta a revisión administrativa
              <span class="reqBadge">Pendiente</span>
            </div>
            <div class="authBox">
              <p class="authNote">Esta es una <strong>solicitud</strong> de autorización de cambio de horario. Al enviarla se registra como pendiente; podrás revisar su estado (en proceso, aprobada o denegada) en la sección de <strong>Solicitudes</strong>.</p>
              <div class="grid">
                <label><span>Fecha específica afectada *</span><input id="chFechaAfectada" name="fechaAusencia" type="date" /></label>
                <label class="wide"><span>Motivo breve para el documento *</span><input id="chMotivoBreve" name="motivoBreve" type="text" placeholder="Ej: cita médica, situación familiar…" /></label>
              </div>
              <div class="authPreviewWrap">
                <div class="authPreviewLabel">Vista previa · Autorización de cambio de horario</div>
                <div id="chPreview" class="authPreview"></div>
              </div>
            </div>
          </div>
        </div>

        <!-- ── HORAS EXTRAS ── -->
        <div id="fields-horas_extras" class="tipoFields hidden">
          <div id="festivoBanner" class="banner hidden">
            <span class="bannerIcon">⚡</span>
            <div>
              <strong id="festivoBannerTitle">Semana con festivo</strong>
              <p id="festivoBannerText"></p>
            </div>
          </div>
          <div class="grid">
            ${docLookupHTML()}
            <label><span>Solicitante *</span><select name="solicitante" required>${e}</select></label>
            <label><span>Realizador *</span><select name="realizador" id="heRealizador" required>${r}</select></label>
            <label><span>Fecha *</span><input name="fecha" id="heFecha" type="date" required /></label>
            <label><span>Hora inicio *</span><input name="inicio" id="heInicio" type="time" required /></label>
            <label><span>Hora fin *</span><input name="fin" id="heFin" type="time" required /></label>
            <label class="wide"><span>Motivo *</span><textarea name="motivo" rows="3" required placeholder="¿Por qué se realizaron las horas extras?"></textarea></label>
          </div>
        </div>

        <!-- ── CLASES EXTRA ── -->
        <div id="fields-clases_extra" class="tipoFields hidden">
          <div class="grid">
            ${docLookupHTML()}
            <label><span>Docente *</span><select name="nombre" required>${e}</select></label>
            <label><span>Fecha de la clase *</span><input name="fecha" type="date" required /></label>
            <label><span>Tipo de clase *</span>
              <select name="tipo_clase" id="ceTipoClase" required>
                <option value="">Selecciona</option>
                <option value="MS">MS</option>
                <option value="MV">MV</option>
                <option value="MH">MH</option>
              </select>
            </label>
            <label><span>Cantidad de clases *</span><input name="cantidad" id="ceCantidad" type="number" min="1" required /></label>
            <label><span>Valor unitario</span><input name="valor_unitario" id="ceValorUnit" type="number" readonly /></label>
            <label><span>Valor total</span><input name="valor_total" id="ceValorTotal" type="number" readonly /></label>
            <label class="wide"><span>Observaciones</span><textarea name="observaciones" rows="2" placeholder="Cualquier detalle adicional…"></textarea></label>
          </div>
        </div>

        <!-- ── BONIFICACIONES ── -->
        <div id="fields-bonificaciones" class="tipoFields hidden">
          <div class="grid">
            ${docLookupHTML()}
            <label><span>Empleado *</span><select name="nombre" required>${e}</select></label>
            <label><span>Mes *</span>
              <select name="mes" required>
                <option value="">Selecciona</option>
                ${MESES.map((m) => `<option>${m}</option>`).join("")}
              </select>
            </label>
            <div class="wide">
              <span class="fieldLabel">Tipo de bonificación *</span>
              <div class="checkboxGroup">
                ${["Transporte","Rendimiento","Sorpresa"].map((o) => `
                  <label class="checkItem">
                    <input type="checkbox" name="tipo_bonificacion" value="${o}" class="boniCheck">
                    <span>${esc(o)}</span>
                  </label>`).join("")}
              </div>
            </div>
            <label><span>Cantidad *</span><input name="cantidad" id="boniCantidad" type="number" min="1" required /></label>
            <label><span>Valor unitario</span><input name="valor_unitario" id="boniValorUnit" type="number" readonly /></label>
            <label><span>Valor total</span><input name="valor_total" id="boniValorTotal" type="number" readonly /></label>
          </div>
        </div>

        <!-- Footer del form -->
        <div class="formFooter">
          <label class="wide">
            <span>Comentario para contabilidad <span class="optional">(opcional)</span></span>
            <textarea name="comentarioContabilidad" rows="2" placeholder="Indica cualquier precisión necesaria para liquidación o pago…"></textarea>
          </label>
          <label class="inlineFile">
            <span>Soporte adicional <span class="optional">(PDF o imagen)</span></span>
            <input name="archivoSoporteGeneral" id="soporteGeneralArchivo" type="file" accept="application/pdf,image/*" />
          </label>
          <button type="submit" class="btn primary" id="btnEnviarNovedad">Enviar novedad</button>
          <span id="registrarStatus" class="small status" aria-live="polite"></span>
        </div>

      </div><!-- /registrarFields -->
    </form>
  `;
}

function buildProfileHTML(session = {}) {
  const email = session.email || "";
  const displayName = session.displayName && !String(session.displayName).includes("@") ? session.displayName : "";
  return `
    <div class="cardHead">
      <h2>Completa tu perfil</h2>
      <div class="hint">Antes de registrar novedades necesitamos guardar tus datos en Equipo. Esto queda asociado a tu correo.</div>
    </div>
    <form id="perfilEmpleadoForm" autocomplete="off">
      <div class="grid">
        <label class="wide"><span>Nombre completo *</span><input name="nombre" required value="${esc(displayName)}" placeholder="Nombre y apellido"/></label>
        <label><span>Correo</span><input name="email" type="email" readonly value="${esc(email)}"/></label>
        <label><span>Número de documento *</span><input name="documento" required placeholder="Ej: 1012345678"/></label>
        <label><span>Rol</span>
          <select name="rol">
            <option>Docente</option>
            <option>Administrativo</option>
          </select>
        </label>
        <label><span>EPS</span><input name="eps" placeholder="Ej: Sura"/></label>
        <label><span>ARL</span><input name="arl" placeholder="Ej: Positiva"/></label>
        <label class="wide"><span>Pensión</span><input name="pension" placeholder="Ej: Porvenir"/></label>
        <label class="wide"><span>Alias o nombre en RIP</span><textarea name="matchNames" rows="2" placeholder="Opcional: escribe un alias por línea"></textarea></label>
        <div class="wide rowActions">
          <button class="btn primary" type="submit">Guardar perfil</button>
          <span id="perfilEmpleadoStatus" class="small status" aria-live="polite"></span>
        </div>
      </div>
    </form>
  `;
}

// ── Render principal ──────────────────────────────────────────────────────────
export function renderRegistrar(container, config, session = {}) {
  container.innerHTML = buildFormHTML(config, session);
  if (needsProfile(config, session)) wireProfileForm(container, config, session);
  else wireForm(container, config, session);
}

export function prefillRegistrar(container, tipo, datos = {}) {
  const radio = container.querySelector(`input[name="tipoNovedad"][value="${tipo}"]`);
  if (!radio) return;
  radio.checked = true;
  radio.dispatchEvent(new Event("change", { bubbles: true }));

  for (const [name, value] of Object.entries(datos)) {
    const el = container.querySelector(`#fields-${tipo} [name="${name}"]`);
    if (el) el.value = value;
  }
}

// ── Lógica del formulario ─────────────────────────────────────────────────────
function wireProfileForm(container, config, session = {}) {
  const form = container.querySelector("#perfilEmpleadoForm");
  const status = container.querySelector("#perfilEmpleadoStatus");
  if (!form) return;

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = form.querySelector("button[type='submit']");
    btn.disabled = true;
    setStatus(status, "Guardando perfil...", "");
    try {
      const fd = new FormData(form);
      const matchNames = String(fd.get("matchNames") || "")
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean);
      const nombre = String(fd.get("nombre") || "").trim();
      if (nombre && !matchNames.includes(nombre)) matchNames.unshift(nombre);

      await fsSetProfile({
        nombre,
        email: session.email || fd.get("email") || "",
        documento: String(fd.get("documento") || "").trim(),
        rol: String(fd.get("rol") || "Docente").trim(),
        eps: String(fd.get("eps") || "").trim(),
        arl: String(fd.get("arl") || "").trim(),
        pension: String(fd.get("pension") || "").trim(),
        matchNames,
        elegibleNovedades: true,
        elegibleAsistencia: false,
        creadoPorEmail: session.email || "",
        creadoEn: new Date().toISOString()
      });

      setStatus(status, "Perfil guardado. Ya puedes registrar novedades.", "ok");
      renderRegistrar(container, config, {
        ...session,
        profileCompleted: true,
        displayName: nombre || session.displayName
      });
    } catch (err) {
      setStatus(status, "Error: " + err.message, "err");
      btn.disabled = false;
    }
  });
}

function wireForm(container, config, session = {}) {
  const $ = (s) => container.querySelector(s);

  const tipoGrid      = $("#tipoGrid");
  const tipoEjemplos  = $("#tipoEjemplos");
  const regFields     = $("#registrarFields");
  const form          = $("#registrarForm");
  const status        = $("#registrarStatus");
  const btnEnviar     = $("#btnEnviarNovedad");

  let selectedTipo = null;

  function setSectionFieldsEnabled(section, enabled) {
    section.querySelectorAll("input, select, textarea, button").forEach((el) => {
      el.disabled = !enabled;
    });
  }

  function activateTipoFields(tipo) {
    container.querySelectorAll(".tipoFields").forEach((section) => {
      const isActive = section.id === `fields-${tipo}`;
      section.classList.toggle("hidden", !isActive);
      setSectionFieldsEnabled(section, isActive);
    });
  }

  container.querySelectorAll(".tipoFields").forEach((section) => setSectionFieldsEnabled(section, false));

  // ── Selección de tipo ────────────────────────────────────────────────────
  tipoGrid.addEventListener("change", (e) => {
    const radio = e.target.closest("input[type=radio]");
    if (!radio) return;
    selectedTipo = radio.value;

    tipoGrid.querySelectorAll(".tipoCard").forEach((c) =>
      c.classList.toggle("selected", c.dataset.tipo === selectedTipo)
    );

    const tipoCfg = TIPOS[selectedTipo];

    tipoEjemplos.innerHTML = `
      <div class="ejemplosBox">
        <div class="ejemplosTitle">¿Cuándo aplica ${selectedTipo === "incapacidad" ? "una" : "una"} ${esc(tipoCfg.label).toLowerCase()}?</div>
        <ul class="ejemplosList">${tipoCfg.ejemplos.map((ex) => `<li>${ex}</li>`).join("")}</ul>
      </div>`;
    tipoEjemplos.classList.remove("hidden");

    activateTipoFields(selectedTipo);
    setupDocumentLookup(container, config, selectedTipo);

    regFields.classList.remove("hidden");
    setStatus(status, "", "");

    if (selectedTipo === "no_remunerada") updateAuthPreview(container);
    if (selectedTipo === "cambio_horario") setupCambioHorario(container, config, () => {
      const radio = tipoGrid.querySelector('input[name="tipoNovedad"][value="no_remunerada"]');
      if (radio) { radio.checked = true; radio.dispatchEvent(new Event("change", { bubbles: true })); }
    });
    if (selectedTipo === "horas_extras") setupHorasExtrasAutofill(container, config);
    if (selectedTipo === "clases_extra") setupClasesExtraCalc(container, config);
    if (selectedTipo === "bonificaciones") setupBonificacionesCalc(container, config);
  });

  // ── Submit ───────────────────────────────────────────────────────────────
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedTipo) {
      setStatus(status, "Selecciona el tipo de novedad.", "err");
      return;
    }

    if (selectedTipo === "bonificaciones") {
      const checked = container.querySelectorAll(".boniCheck:checked");
      if (!checked.length) {
        setStatus(status, "Selecciona al menos un tipo de bonificación.", "err");
        return;
      }
    }

    if (selectedTipo === "cambio_horario") {
      const implica = container.querySelector('input[name="implicaCambio"]:checked')?.value;
      if (!implica) {
        setStatus(status, "Indica si tu situación implica un cambio de horario o reposición.", "err");
        return;
      }
      if (implica === "no") {
        setStatus(status, "Sin cambio de horario ni reposición, regístralo como Licencia no remunerada.", "err");
        return;
      }
      const propuesta = container.querySelector("#chPropuestaTexto")?.value.trim();
      if (!propuesta) {
        setStatus(status, "Describe tu propuesta de cambio de horario o reposición.", "err");
        return;
      }
    }

    btnEnviar.disabled = true;
    setStatus(status, "Validando sesión admin…", "");

    try {
      await ensureAdminSession(session);
      const section = $(`#fields-${selectedTipo}`);
      const fd = new FormData(form);
      const data = {};

      // Campos normales (excluye files y radio principal)
      for (const [k, v] of fd.entries()) {
        if (k === "tipoNovedad" || k === "tipo_bonificacion" || k === "archivoSoporte" || k === "archivoSoporteGeneral") continue;
        data[k] = data[k] ? `${data[k]}, ${v}` : v;
      }

      // Checkboxes de bonificación
      if (selectedTipo === "bonificaciones") {
        const checks = Array.from(section.querySelectorAll(".boniCheck:checked")).map((c) => c.value);
        data.tipo_bonificacion = checks.join(", ");
      }
      if (data.nombreManual) {
        data.nombre = data.nombre || data.nombreManual;
        data.solicitante = data.solicitante || data.nombreManual;
        data.persona = data.persona || data.nombreManual;
        delete data.nombreManual;
      }
      if (selectedTipo === "movimiento_contrato") {
        const cambios = [
          ["Movimiento", data.tipoMovimiento], ["Contrato", data.tipoContrato],
          ["Salario", data.nuevoSalario], ["Cargo", data.nuevoCargo],
          ["EPS", data.nuevaEps], ["Pensión", data.nuevaPension],
          ["ARL", data.nuevaArl], ["Caja de compensación", data.nuevaCajaCompensacion]
        ].filter(([, value]) => String(value || "").trim())
          .map(([label, value]) => `${label}: ${value}`);
        data.descripcion = [data.descripcion, ...cambios].filter(Boolean).join(" · ");
      }

      // Validación y subida de soporte a musicala-admin-hub.firebasestorage.app
      const REQUIEREN_SOPORTE = ["incapacidad", "remunerada", "no_remunerada"];
      const FILE_INPUT_ID = { incapacidad: "incapArchivo", remunerada: "remArchivo", no_remunerada: "noRemArchivo", cambio_horario: "cambioHorarioArchivo" };
      const specificFileInput = FILE_INPUT_ID[selectedTipo] ? $(`#${FILE_INPUT_ID[selectedTipo]}`) : null;
      const generalFileInput = $("#soporteGeneralArchivo");
      const file = specificFileInput?.files?.[0] || generalFileInput?.files?.[0] || null;
      if (file || REQUIEREN_SOPORTE.includes(selectedTipo)) {
        if (!file) {
          setStatus(status, "⚠️ Es necesario adjuntar una constancia o evidencia de la situación.", "err");
          btnEnviar.disabled = false;
          return;
        }
        setStatus(status, "Subiendo soporte…", "");
        const soporte = await uploadSoporte(file, selectedTipo, session);
        data.soporteBucket = soporte.bucket;
        data.soporteGsUri = soporte.gsUri;
        data.soporteUrl = soporte.url;
        data.soportePath = soporte.path;
        data.soporteNombre = file.name;
        data.soporteTipo = file.type;
        data.soporteTamano = file.size;
        data.tieneSoporte = "si";
      }

      data.tipo       = selectedTipo;
      data.tipoLabel  = TIPOS[selectedTipo].label;
      data.numeroDocumento = cleanDoc(data.numeroDocumento || data.documentoEmpleado || "");
      data.documentoEmpleado = cleanDoc(data.documentoEmpleado || data.numeroDocumento || "");
      data.empleadoId = data.documentoEmpleado || data.numeroDocumento || "";
      if (!data.empleadoEmail) {
        const emp = findEmployeeByDocument(config, data.empleadoId);
        data.empleadoEmail = employeeEmail(emp) || session.email || "";
      }
      data.estado     = ["incapacidad","remunerada","no_remunerada","cambio_horario"].includes(selectedTipo) ? "pendiente" : "registrado";
      data.solicitanteEmail = session.email || "";
      data.creadoPorEmail = session.email || "";
      data.empleadoEmail = data.empleadoEmail || session.email || "";
      data.creadoEn   = new Date().toISOString();

      setStatus(status, "Guardando…", "");
      await fsCreate(data);

      // Vincular el correo de la sesión con el perfil del documento (alias),
      // para que documento ↔ correo queden enlazados. No bloquea el registro.
      try {
        const empDoc = findEmployeeByDocument(config, data.empleadoId);
        if (empDoc && session.email) await linkAliasEmail(empDoc, session.email);
      } catch (linkErr) {
        console.warn("No se pudo vincular el correo al perfil:", linkErr.message);
      }

      setStatus(status, "✅ Solicitud recibida. Queda pendiente de revisión administrativa.", "ok");
      form.reset();
      tipoGrid.querySelectorAll(".tipoCard").forEach((c) => c.classList.remove("selected"));
      tipoEjemplos.classList.add("hidden");
      regFields.classList.add("hidden");
      activateTipoFields(null);
      selectedTipo = null;
    } catch (err) {
      setStatus(status, `❌ Error: ${err.message}`, "err");
    } finally {
      btnEnviar.disabled = false;
    }
  });

  // ── Autorización no remunerada ───────────────────────────────────────────
  ["noRemDias", "noRemFechaAusencia", "noRemMotivoBreve"].forEach((id) => {
    $(`#${id}`)?.addEventListener("input", () => updateAuthPreview(container));
  });

  $('[name="numeroDocumento"]')?.addEventListener("input", () => updateAuthPreview(container));
  $('[name="tipoDocumento"]')?.addEventListener("change", () => updateAuthPreview(container));
  $('[name="cargo"]')?.addEventListener("input", () => updateAuthPreview(container));

  // Sincronizar fechaInicio → fechaAusencia en no_remunerada
  container.querySelectorAll('[name="fechaInicio"]').forEach((input) => {
    input.addEventListener("change", () => {
      const fa = $("#noRemFechaAusencia");
      if (fa && !fa.value) fa.value = input.value;
      updateAuthPreview(container);
    });
  });

  // Nombre → autorización
  container.querySelectorAll('[name="nombre"]').forEach((sel) => {
    sel.addEventListener("change", () => updateAuthPreview(container));
  });
  container.querySelectorAll('[name="nombreManual"]').forEach((input) => {
    input.addEventListener("input", () => updateAuthPreview(container));
  });
}

function setupDocumentLookup(container, config, tipo) {
  const section = container.querySelector(`#fields-${tipo}`);
  if (!section || section.dataset.docLookupReady === "1") return;
  section.dataset.docLookupReady = "1";
  const docInput = section.querySelector('[name="numeroDocumento"]');
  const status = section.querySelector(".docLookupStatus");
  const footer = container.querySelector(".formFooter");
  if (!docInput) return;
  const grid = docInput.closest(".grid");
  let manualName = section.querySelector('[name="nombreManual"]');
  if (!manualName && grid) {
    const label = document.createElement("label");
    label.className = "wide hidden docManualName";
    label.innerHTML = `<span>Nombre completo *</span><input name="nombreManual" type="text" placeholder="Escribe el nombre completo" />`;
    const anchor = status || docInput.closest("label");
    anchor?.after(label);
    manualName = label.querySelector("input");
    manualName?.addEventListener("input", () => updateAuthPreview(container));
  }

  function setKnownPersonFieldsVisible(visible) {
    section.querySelectorAll('[name="nombre"], [name="solicitante"]').forEach((el) => {
      const label = el.closest("label");
      label?.classList.toggle("hidden", !visible);
      el.disabled = !visible;
      if (!visible) el.value = "";
    });
    const manualLabel = manualName?.closest("label");
    manualLabel?.classList.toggle("hidden", visible);
    if (manualName) {
      manualName.disabled = visible;
      manualName.required = !visible;
    }
  }

  function setRestVisible(visible) {
    const docLabel = docInput.closest("label");
    grid?.querySelectorAll(":scope > *").forEach((el) => {
      const isDocControl = el === docLabel || el === status || el.matches?.('input[type="hidden"]');
      if (!isDocControl) el.classList.toggle("hidden", !visible);
    });
    section.querySelectorAll(":scope > .formSection, :scope > .authBox").forEach((el) => {
      if (!grid?.contains(el)) el.classList.toggle("hidden", !visible);
    });
    footer?.classList.toggle("hidden", !visible);
  }

  function refresh() {
    const doc = cleanDoc(docInput.value);
    section.querySelector('[name="documentoEmpleado"]')?.setAttribute("value", doc);
    const hiddenDoc = section.querySelector('[name="documentoEmpleado"]');
    if (hiddenDoc) hiddenDoc.value = doc;
    if (!doc) {
      if (status) status.textContent = "";
      setRestVisible(false);
      setKnownPersonFieldsVisible(true);
      return;
    }
    const emp = findEmployeeByDocument(config, doc);
    if (!emp) {
      if (status) status.textContent = "No existe en Equipo. Completa los demás datos y se guardará la novedad con este documento.";
      setRestVisible(true);
      setKnownPersonFieldsVisible(false);
      updateAuthPreview(container);
      return;
    }
    applyEmployeeToSection(section, emp);
    if (status) status.textContent = `Encontrado en Equipo: ${emp.nombre || doc}. Datos autorrellenados.`;
    setRestVisible(true);
    setKnownPersonFieldsVisible(true);
    updateAuthPreview(container);
  }

  docInput.addEventListener("input", refresh);
  docInput.addEventListener("change", refresh);
  setRestVisible(false);
  refresh();
}

function updateAuthPreview(container) {
  const $ = (s) => container.querySelector(s);
  updateCambioHorarioPreview(container);

  const preview = $("#authPreview");
  if (!preview) return;

  // Leer nombre del empleado seleccionado en el campo de no_remunerada
  const nombreEl = container.querySelector("#fields-no_remunerada [name='nombre']");
  const nombreManualEl = container.querySelector("#fields-no_remunerada [name='nombreManual']");

  preview.innerHTML = buildAutorizacionText({
    nombreCompleto:  nombreEl?.value || nombreManualEl?.value,
    tipoDocumento:   container.querySelector("#fields-no_remunerada [name='tipoDocumento']")?.value,
    numeroDocumento: container.querySelector("#fields-no_remunerada [name='numeroDocumento']")?.value,
    cargo:           container.querySelector("#fields-no_remunerada [name='cargo']")?.value,
    numeroDias:      $("#noRemDias")?.value,
    fechaAusencia:   $("#noRemFechaAusencia")?.value,
    motivoBreve:     $("#noRemMotivoBreve")?.value
  });
}

// ── Cambio de horario ─────────────────────────────────────────────────────────
function updateCambioHorarioPreview(container) {
  const section = container.querySelector("#fields-cambio_horario");
  const preview = container.querySelector("#chPreview");
  if (!section || !preview) return;
  const nombreEl = section.querySelector("[name='nombre']");
  const nombreManualEl = section.querySelector("[name='nombreManual']");
  preview.innerHTML = buildCambioHorarioText({
    nombreCompleto:  nombreEl?.value || nombreManualEl?.value,
    tipoDocumento:   section.querySelector("[name='tipoDocumento']")?.value,
    numeroDocumento: section.querySelector("[name='numeroDocumento']")?.value,
    cargo:           section.querySelector("[name='cargo']")?.value,
    fechaAfectada:   container.querySelector("#chFechaAfectada")?.value,
    motivoBreve:     container.querySelector("#chMotivoBreve")?.value,
    propuesta:       container.querySelector("#chPropuestaTexto")?.value
  });
}

function setupCambioHorario(container, config, goToNoRemunerada) {
  const section = container.querySelector("#fields-cambio_horario");
  if (!section) return;
  const redirect  = section.querySelector("#chRedirectNoRem");
  const propuesta = section.querySelector("#chPropuesta");
  const irNoRem   = section.querySelector("#chIrNoRem");

  function applyImplica() {
    const val = section.querySelector('input[name="implicaCambio"]:checked')?.value;
    redirect?.classList.toggle("hidden", val !== "no");
    propuesta?.classList.toggle("hidden", val !== "si");
    if (val === "si") updateCambioHorarioPreview(container);
  }

  if (section.dataset.cambioHorarioReady !== "1") {
    section.dataset.cambioHorarioReady = "1";
    section.querySelectorAll('input[name="implicaCambio"]').forEach((r) =>
      r.addEventListener("change", applyImplica)
    );
    irNoRem?.addEventListener("click", () => { if (typeof goToNoRemunerada === "function") goToNoRemunerada(); });

    // Cualquier cambio en los datos que alimentan la carta refresca la vista previa
    ["nombre", "tipoDocumento", "numeroDocumento", "cargo"].forEach((name) => {
      section.querySelectorAll(`[name="${name}"]`).forEach((el) => {
        el.addEventListener("input", () => updateCambioHorarioPreview(container));
        el.addEventListener("change", () => updateCambioHorarioPreview(container));
      });
    });
    ["#chFechaAfectada", "#chMotivoBreve", "#chPropuestaTexto"].forEach((sel) => {
      section.querySelector(sel)?.addEventListener("input", () => updateCambioHorarioPreview(container));
    });
    // Sincroniza la fecha de inicio con la fecha específica afectada
    section.querySelector('[name="fechaInicio"]')?.addEventListener("change", (ev) => {
      const fa = container.querySelector("#chFechaAfectada");
      if (fa && !fa.value) fa.value = ev.target.value;
      updateCambioHorarioPreview(container);
    });
  }

  applyImplica();
}

// ── Autofill horas extras ─────────────────────────────────────────────────────
function setupHorasExtrasAutofill(container, config) {
  const realizador = container.querySelector("#heRealizador");
  const fecha      = container.querySelector("#heFecha");
  const inicio     = container.querySelector("#heInicio");
  const fin        = container.querySelector("#heFin");

  function hideBanner() {
    const b = container.querySelector("#festivoBanner");
    b?.classList.add("hidden");
  }
  function showBanner(title, text) {
    const b = container.querySelector("#festivoBanner");
    const t = container.querySelector("#festivoBannerTitle");
    const p = container.querySelector("#festivoBannerText");
    if (!b) return;
    if (t) t.textContent = title;
    if (p) p.textContent = text;
    b.classList.remove("hidden");
  }

  function autofill() {
    hideBanner();
    if (!realizador?.value || !fecha?.value) return;

    const empleado = (config?.empleados || []).find(
      (emp) => emp.nombre === realizador.value
    );
    if (!empleado?.jornadaBase) return;

    const fechaYmd = fecha.value;

    if (esFestivo(fechaYmd, config)) {
      showBanner("Día festivo", `${fechaYmd} es festivo. Revísalo como trabajo extraordinario ya que no hay jornada base ese día.`);
      return;
    }

    const jornada = jornadaEsperada(empleado, fechaYmd, config);
    if (!jornada) {
      const dia = DIAS_LABEL[weekdayKey(parseYmdLocal(fechaYmd))] || "ese día";
      showBanner("Fuera de jornada", `${empleado.nombre} no tiene jornada base el ${dia}. Si trabajó probablemente corresponde a hora extra.`);
      return;
    }

    if (inicio && !inicio.dataset.touched) inicio.value = jornada.inicio;
    if (fin   && !fin.dataset.touched)     fin.value   = jornada.fin;

    if (jornada.extendida && jornada.base) {
      const base = jornada.base;
      if (base.inicio !== jornada.inicio || base.fin !== jornada.fin) {
        showBanner(
          "Semana con festivo",
          `Jornada aplicada para ${empleado.nombre}: ${jornada.inicio}–${jornada.fin} (base ${base.inicio}–${base.fin}).`
        );
      }
    }
  }

  realizador?.addEventListener("change", autofill);
  fecha?.addEventListener("change", autofill);
  inicio?.addEventListener("input", () => { inicio.dataset.touched = "1"; }, { once: true });
  fin?.addEventListener("input",    () => { fin.dataset.touched    = "1"; }, { once: true });
}

// ── Cálculo clases extra ──────────────────────────────────────────────────────
function setupClasesExtraCalc(container, config) {
  const tipoClase  = container.querySelector("#ceTipoClase");
  const cantidad   = container.querySelector("#ceCantidad");
  const valorUnit  = container.querySelector("#ceValorUnit");
  const valorTotal = container.querySelector("#ceValorTotal");

  function recalc() {
    const tarifa = Number(config?.valores?.clases_extra?.[tipoClase?.value] || 0);
    const qty    = Number(cantidad?.value || 0);
    if (valorUnit)  valorUnit.value  = tarifa || "";
    if (valorTotal) valorTotal.value = tarifa && qty ? tarifa * qty : "";
  }

  tipoClase?.addEventListener("change", recalc);
  cantidad?.addEventListener("input",  recalc);
  recalc();
}

// ── Cálculo bonificaciones ────────────────────────────────────────────────────
function setupBonificacionesCalc(container, config) {
  const cantidad   = container.querySelector("#boniCantidad");
  const valorUnit  = container.querySelector("#boniValorUnit");
  const valorTotal = container.querySelector("#boniValorTotal");

  function recalc() {
    const qty = Number(cantidad?.value || 0);
    if (valorUnit)  valorUnit.value  = qty || "";
    if (valorTotal) valorTotal.value = qty || "";
  }

  cantidad?.addEventListener("input", recalc);
  recalc();
}
