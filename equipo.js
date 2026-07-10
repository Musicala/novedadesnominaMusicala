/**
 * equipo.js — Gestión de perfiles del equipo
 * Lee/escribe en apps/manager-musicala/empleados (musicala-admin-hub)
 */
import { FIREBASE_PROJECTS, getProjectToken } from "./firebase.js";

const ADMIN_PROJECT   = FIREBASE_PROJECTS.admin;
const FIRESTORE_BASE  = "https://firestore.googleapis.com/v1/projects";
const COL_PATH        = "apps/manager-musicala/empleados";
const TIPOS_CONTRATO = ["Contrato laboral", "Prestacion de servicios", "Aprendizaje", "Temporal", "Otro"];

const ROLES = ["Docente", "Administrativo", "Dirección"];
const DIAS  = ["lunes", "martes", "miercoles", "jueves", "viernes", "sabado", "domingo"];

// Estado de edición para correos vinculados del perfil abierto
let editAlias = [];       // confirmados (cuentan como miembro del equipo)
let editPendientes = [];  // auto-vinculados, esperando confirmación de admin

function normEmailEq(email) {
  return String(email || "").trim().toLowerCase();
}

/* ── REST helpers ─────────────────────────── */

async function adminToken() {
  return getProjectToken("admin");
}

function encodeValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === "boolean") return { booleanValue: v };
  if (typeof v === "number") return { integerValue: String(v) };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encodeValue) } };
  if (typeof v === "object") {
    const fields = {};
    for (const [k, val] of Object.entries(v)) fields[k] = encodeValue(val);
    return { mapValue: { fields } };
  }
  return { stringValue: String(v) };
}

function decodeValue(v) {
  if (!v) return null;
  if ("stringValue"  in v) return v.stringValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue"  in v) return Number(v.doubleValue);
  if ("nullValue"    in v) return null;
  if ("arrayValue"   in v) return (v.arrayValue.values || []).map(decodeValue);
  if ("mapValue"     in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) out[k] = decodeValue(val);
    return out;
  }
  return null;
}

function decodeDoc(doc) {
  const data = {};
  for (const [k, v] of Object.entries(doc.fields || {})) data[k] = decodeValue(v);
  return { _id: doc.name.split("/").pop(), ...data };
}

async function listEmpleados() {
  const token = await adminToken();
  const url = `${FIRESTORE_BASE}/${ADMIN_PROJECT.projectId}/databases/(default)/documents/${COL_PATH}?key=${ADMIN_PROJECT.apiKey}&pageSize=200`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  return (json.documents || []).map(decodeDoc);
}

async function saveEmpleado(id, data) {
  const token  = await adminToken();
  const fields = {};
  for (const [k, v] of Object.entries(data)) fields[k] = encodeValue(v);

  const url = `${FIRESTORE_BASE}/${ADMIN_PROJECT.projectId}/databases/(default)/documents/${COL_PATH}/${encodeURIComponent(id)}?key=${ADMIN_PROJECT.apiKey}`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ fields })
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error?.message || `HTTP ${res.status}`);
  }
  return res.json();
}

async function deleteEmpleado(id) {
  const token = await adminToken();
  const url = `${FIRESTORE_BASE}/${ADMIN_PROJECT.projectId}/databases/(default)/documents/${COL_PATH}/${encodeURIComponent(id)}?key=${ADMIN_PROJECT.apiKey}`;
  const res  = await fetch(url, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/* ── Helpers de UI ────────────────────────── */

function escHtml(s) {
  return String(s ?? "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

function $q(sel, ctx = document) { return ctx.querySelector(sel); }

/* ── Render ───────────────────────────────── */

export function renderEquipo(container) {
  container.innerHTML = `
    <div class="cardHead">
      <h2>Equipo · Perfiles</h2>
      <div class="hint">Datos sensibles del equipo (email, documento, alias). Solo visibles para admins.</div>
    </div>

    <div class="equipoWrap">
      <!-- Lista -->
      <div class="equipoList" id="equipoList">
        <div class="equipoListHead">
          <span>Perfiles guardados</span>
          <button class="btn small" id="btnNuevoEmp">+ Nuevo</button>
        </div>
        <div id="equipoListBody" class="equipoListBody">
          <div class="small muted">Cargando...</div>
        </div>
      </div>

      <!-- Formulario -->
      <div class="equipoForm hidden" id="equipoForm">
        <div class="equipoFormHead">
          <strong id="equipoFormTitle">Nuevo perfil</strong>
          <button class="btn ghost small" id="btnCerrarForm">✕</button>
        </div>

        <div class="formGrid">
          <label class="wide">
            <span class="fieldLabel">Nombre completo</span>
            <input id="empNombre" placeholder="Emily Bejarano" autocomplete="off"/>
          </label>

          <label>
            <span class="fieldLabel">N° documento <small>(usado como ID)</small></span>
            <input id="empDocumento" placeholder="1012345678" autocomplete="off"/>
          </label>

          <label>
            <span class="fieldLabel">Email</span>
            <input id="empEmail" type="email" placeholder="emily@gmail.com" autocomplete="off"/>
          </label>

          <label>
            <span class="fieldLabel">Rol</span>
            <select id="empRol">
              ${ROLES.map(r => `<option value="${r}">${r}</option>`).join("")}
            </select>
          </label>

          <label>
            <span class="fieldLabel">Tipo de contrato</span>
            <select id="empTipoContrato">
              ${TIPOS_CONTRATO.map(t => `<option value="${t}">${t}</option>`).join("")}
            </select>
          </label>

          <label>
            <span class="fieldLabel">Salario</span>
            <input id="empSalarioBasico" type="number" min="0" step="1000" placeholder="1750905" autocomplete="off"/>
          </label>

          <label>
            <span class="fieldLabel">Fecha de ingreso <small>(para prestaciones)</small></span>
            <input id="empFechaIngreso" type="date" autocomplete="off"/>
          </label>

          <label>
            <span class="fieldLabel">Horas por semana
              <button type="button" id="btnHorasDesdeJornada" class="btn ghost small" title="Calcular desde la jornada base">↻ jornada</button>
            </span>
            <input id="empHorasSemanales" type="number" min="0" step="0.5" placeholder="Ej: 48" autocomplete="off"/>
          </label>

          <label class="wide">
            <span class="fieldLabel">Alias / nombres en RIP <small>(uno por línea)</small></span>
            <textarea id="empMatchNames" rows="3" placeholder="Emily Bejarano&#10;Emily"></textarea>
          </label>

          <label>
            <span class="fieldLabel">EPS</span>
            <input id="empEps" placeholder="Ej: Sura" autocomplete="off"/>
          </label>

          <label>
            <span class="fieldLabel">ARL</span>
            <input id="empArl" placeholder="Ej: Positiva" autocomplete="off"/>
          </label>

          <label class="wide">
            <span class="fieldLabel">Pensión</span>
            <input id="empPension" placeholder="Ej: Porvenir" autocomplete="off"/>
          </label>

          <label class="wide check-row">
            <input type="checkbox" id="empElegibleNovedades" checked/>
            <span>Puede registrar novedades</span>
          </label>

          <label class="wide check-row">
            <input type="checkbox" id="empElegibleAsistencia"/>
            <span>Entra en revisión de asistencia</span>
          </label>
        </div>

        <!-- Jornada -->
        <div class="jornadaSection">
          <div class="jornadaHead">
            <strong>Jornada base</strong>
            <span class="hint">Dejar vacío = no aplica revisión de jornada · <b id="jornadaHorasCalc">0 h</b> / semana según jornada</span>
          </div>
          <div class="jornadaGrid" id="jornadaGrid">
            ${DIAS.map(d => `
              <div class="jornadaRow" data-dia="${d}">
                <label class="jornadaCheck">
                  <input type="checkbox" class="jornadaDiaChk" data-dia="${d}"/>
                  <span>${d.charAt(0).toUpperCase() + d.slice(1)}</span>
                </label>
                <div class="jornadaTimes hidden" id="jornadaTimes_${d}">
                  <input type="time" class="jornadaInicio" data-dia="${d}" placeholder="08:00"/>
                  <span>–</span>
                  <input type="time" class="jornadaFin"    data-dia="${d}" placeholder="18:00"/>
                </div>
              </div>`).join("")}
          </div>
        </div>

        <!-- Correos vinculados -->
        <div class="correosSection">
          <div class="jornadaHead">
            <strong>Correos vinculados</strong>
            <span class="hint">Correos alternos con los que esta persona ha entrado. Confirma para darles acceso como miembro del equipo.</span>
          </div>
          <div id="empCorreosVinculados" class="correosWrap">
            <div class="small muted">Sin correos vinculados.</div>
          </div>
        </div>

        <div class="formFooter">
          <div id="equipoStatus" class="small status" aria-live="polite"></div>
          <div class="footerBtns">
            <button class="btn ghost small" id="btnEliminarEmp" style="color:var(--accent)">Eliminar</button>
            <button class="btn primary" id="btnGuardarEmp">Guardar</button>
          </div>
        </div>
      </div>
    </div>
  `;

  wireEquipo(container);
  refreshList(container);
}

/* ── Lógica ───────────────────────────────── */

// Suma de horas semanales según la jornada base marcada (fin - inicio por día).
function computeHorasJornada(container) {
  let totalMin = 0;
  DIAS.forEach((d) => {
    const chk = $q(`.jornadaDiaChk[data-dia="${d}"]`, container);
    if (!chk?.checked) return;
    const ini = $q(`.jornadaInicio[data-dia="${d}"]`, container)?.value || "";
    const fin = $q(`.jornadaFin[data-dia="${d}"]`, container)?.value || "";
    if (!ini || !fin) return;
    const [hi, mi] = ini.split(":").map(Number);
    const [hf, mf] = fin.split(":").map(Number);
    const mins = (hf * 60 + mf) - (hi * 60 + mi);
    if (Number.isFinite(mins) && mins > 0) totalMin += mins;
  });
  return Math.round((totalMin / 60) * 100) / 100;
}

function updateHorasCalc(container) {
  const horas = computeHorasJornada(container);
  const el = $q("#jornadaHorasCalc", container);
  if (el) el.textContent = `${horas} h`;
  return horas;
}

function wireEquipo(container) {
  // Mostrar/ocultar horas al marcar día + recalcular total
  container.querySelectorAll(".jornadaDiaChk").forEach((chk) => {
    chk.addEventListener("change", () => {
      const times = $q(`#jornadaTimes_${chk.dataset.dia}`, container);
      times?.classList.toggle("hidden", !chk.checked);
      updateHorasCalc(container);
    });
  });
  container.querySelectorAll(".jornadaInicio, .jornadaFin").forEach((inp) => {
    inp.addEventListener("input", () => updateHorasCalc(container));
  });

  $q("#btnHorasDesdeJornada", container)?.addEventListener("click", () => {
    const horas = updateHorasCalc(container);
    const field = $q("#empHorasSemanales", container);
    if (field) field.value = horas || "";
  });

  $q("#btnNuevoEmp", container)?.addEventListener("click", () => openForm(container, null));
  $q("#btnCerrarForm", container)?.addEventListener("click", () => closeForm(container));
  $q("#btnGuardarEmp", container)?.addEventListener("click", () => guardarEmp(container));
  $q("#btnEliminarEmp", container)?.addEventListener("click", () => eliminarEmp(container));
}

async function refreshList(container) {
  const body = $q("#equipoListBody", container);
  try {
    const emps = await listEmpleados();
    if (!emps.length) {
      body.innerHTML = `<div class="small muted">Sin perfiles aún. Crea uno con "+ Nuevo".</div>`;
      return;
    }
    body.innerHTML = emps.map(e => `
      <div class="equipoListItem" data-id="${escHtml(e._id)}">
        <div class="empListName">${escHtml(e.nombre || e._id)}</div>
        <div class="empListMeta">
          <span>${escHtml(e.rol || "")}</span>
          ${e.tipoContrato ? `<span>${escHtml(e.tipoContrato)}</span>` : ""}
          ${e.salarioBasico || e.salario ? `<span>$${Number(e.salarioBasico || e.salario || 0).toLocaleString("es-CO")}</span>` : ""}
          ${e.horasSemanales ? `<span>${e.horasSemanales} h/sem</span>` : ""}
          ${e.email ? `<span>${escHtml(e.email)}</span>` : ""}
        </div>
      </div>`).join("");

    body.querySelectorAll(".equipoListItem").forEach(item => {
      item.addEventListener("click", () => {
        const emp = emps.find(e => e._id === item.dataset.id);
        if (emp) openForm(container, emp);
      });
    });
  } catch (err) {
    body.innerHTML = `<div class="small err">Error: ${escHtml(err.message)}</div>`;
  }
}

function openForm(container, emp) {
  const form = $q("#equipoForm", container);
  form?.classList.remove("hidden");

  const isNew = !emp;
  $q("#equipoFormTitle", container).textContent = isNew ? "Nuevo perfil" : "Editar perfil";
  $q("#btnEliminarEmp", container).style.display = isNew ? "none" : "";

  // Limpiar
  ["empNombre","empEmail","empDocumento","empSalarioBasico","empFechaIngreso","empHorasSemanales","empEps","empArl","empPension"].forEach(id => {
    const el = $q(`#${id}`, container);
    if (el) el.value = "";
  });
  $q("#empMatchNames", container).value = "";
  $q("#empElegibleNovedades", container).checked = true;
  $q("#empElegibleAsistencia", container).checked = false;
  $q("#empRol", container).value = "Docente";
  $q("#empTipoContrato", container).value = "Contrato laboral";

  DIAS.forEach(d => {
    const chk   = $q(`.jornadaDiaChk[data-dia="${d}"]`, container);
    const times = $q(`#jornadaTimes_${d}`, container);
    if (chk) chk.checked = false;
    times?.classList.add("hidden");
    const ini = $q(`.jornadaInicio[data-dia="${d}"]`, container);
    const fin = $q(`.jornadaFin[data-dia="${d}"]`, container);
    if (ini) ini.value = "";
    if (fin) fin.value = "";
  });

  if (emp) {
    $q("#empNombre", container).value    = emp.nombre    || "";
    $q("#empEmail", container).value     = emp.email     || "";
    $q("#empDocumento", container).value = emp.documento || emp._id || "";
    $q("#empDocumento", container).readOnly = true;
    $q("#empEps",      container).value    = emp.eps     || "";
    $q("#empArl",      container).value    = emp.arl     || "";
    $q("#empPension",  container).value    = emp.pension || "";
    $q("#empRol", container).value     = emp.rol     || "Docente";
    $q("#empTipoContrato", container).value = emp.tipoContrato || "Contrato laboral";
    $q("#empSalarioBasico", container).value = emp.salarioBasico || emp.salario || "";
    $q("#empFechaIngreso", container).value = emp.fechaIngreso || "";
    $q("#empHorasSemanales", container).value = emp.horasSemanales ?? "";
    $q("#empMatchNames", container).value = (emp.matchNames || []).join("\n");
    $q("#empElegibleNovedades", container).checked  = emp.elegibleNovedades  !== false;
    $q("#empElegibleAsistencia", container).checked = emp.elegibleAsistencia === true;

    editAlias = (Array.isArray(emp.emailsAlias) ? emp.emailsAlias : []).map(normEmailEq).filter(Boolean);
    editPendientes = (Array.isArray(emp.emailsPendientes) ? emp.emailsPendientes : []).map(normEmailEq).filter(Boolean);

    const jb = emp.jornadaBase || {};
    for (const [dia, val] of Object.entries(jb)) {
      const chk = $q(`.jornadaDiaChk[data-dia="${dia}"]`, container);
      if (!chk || !val) continue;
      chk.checked = true;
      $q(`#jornadaTimes_${dia}`, container)?.classList.remove("hidden");
      const ini = $q(`.jornadaInicio[data-dia="${dia}"]`, container);
      const fin = $q(`.jornadaFin[data-dia="${dia}"]`, container);
      if (ini) ini.value = val.inicio || "";
      if (fin) fin.value = val.fin    || "";
    }
  } else {
    $q("#empDocumento", container).readOnly = false;
    editAlias = [];
    editPendientes = [];
  }

  renderCorreosVinculados(container);
  updateHorasCalc(container);
  setStatus($q("#equipoStatus", container), "", "");
}

function closeForm(container) {
  $q("#equipoForm", container)?.classList.add("hidden");
}

function renderCorreosVinculados(container) {
  const wrap = $q("#empCorreosVinculados", container);
  if (!wrap) return;
  if (!editAlias.length && !editPendientes.length) {
    wrap.innerHTML = `<div class="small muted">Sin correos vinculados.</div>`;
    return;
  }
  const aliasHtml = editAlias.map((e) => `
    <div class="correoChip ok">
      <span>${escHtml(e)}</span>
      <span class="correoTag">confirmado</span>
      <button type="button" class="correoBtn" data-quitar-alias="${escHtml(e)}" title="Quitar">✕</button>
    </div>`).join("");
  const pendHtml = editPendientes.map((e) => `
    <div class="correoChip pend">
      <span>${escHtml(e)}</span>
      <span class="correoTag">pendiente</span>
      <button type="button" class="correoBtn ok" data-confirmar="${escHtml(e)}" title="Confirmar acceso">✓</button>
      <button type="button" class="correoBtn" data-quitar-pend="${escHtml(e)}" title="Quitar">✕</button>
    </div>`).join("");
  wrap.innerHTML = aliasHtml + pendHtml;

  wrap.querySelectorAll("[data-confirmar]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const e = normEmailEq(btn.dataset.confirmar);
      editPendientes = editPendientes.filter((x) => normEmailEq(x) !== e);
      if (!editAlias.map(normEmailEq).includes(e)) editAlias.push(e);
      renderCorreosVinculados(container);
    });
  });
  wrap.querySelectorAll("[data-quitar-pend]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const e = normEmailEq(btn.dataset.quitarPend);
      editPendientes = editPendientes.filter((x) => normEmailEq(x) !== e);
      renderCorreosVinculados(container);
    });
  });
  wrap.querySelectorAll("[data-quitar-alias]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const e = normEmailEq(btn.dataset.quitarAlias);
      editAlias = editAlias.filter((x) => normEmailEq(x) !== e);
      renderCorreosVinculados(container);
    });
  });
}

function setStatus(el, msg, type) {
  if (!el) return;
  el.textContent = msg;
  el.className = `small status${type === "err" ? " err" : type === "ok" ? " ok" : ""}`;
}

async function guardarEmp(container) {
  const status = $q("#equipoStatus", container);
  const id     = ($q("#empDocumento", container)?.value || "").trim().replace(/\s+/g, "");
  if (!id) { setStatus(status, "El N° de documento es obligatorio.", "err"); return; }

  const matchNamesRaw = $q("#empMatchNames", container)?.value || "";
  const matchNames = matchNamesRaw.split("\n").map(s => s.trim()).filter(Boolean);

  // Jornada
  const jornadaBase = {};
  DIAS.forEach(d => {
    const chk = $q(`.jornadaDiaChk[data-dia="${d}"]`, container);
    if (!chk?.checked) return;
    const ini = ($q(`.jornadaInicio[data-dia="${d}"]`, container)?.value || "").trim();
    const fin = ($q(`.jornadaFin[data-dia="${d}"]`,    container)?.value || "").trim();
    if (ini && fin) jornadaBase[d] = { inicio: ini, fin };
  });

  const data = {
    nombre:    ($q("#empNombre",    container)?.value || "").trim(),
    email:     ($q("#empEmail",     container)?.value || "").trim().toLowerCase(),
    documento: ($q("#empDocumento", container)?.value || "").trim(),
    eps:       ($q("#empEps",       container)?.value || "").trim(),
    arl:       ($q("#empArl",       container)?.value || "").trim(),
    pension:   ($q("#empPension",   container)?.value || "").trim(),
    rol:       $q("#empRol",        container)?.value || "Docente",
    tipoContrato: $q("#empTipoContrato", container)?.value || "Contrato laboral",
    salarioBasico: Number($q("#empSalarioBasico", container)?.value || 0),
    fechaIngreso: ($q("#empFechaIngreso", container)?.value || "").trim(),
    horasSemanales: Number($q("#empHorasSemanales", container)?.value || 0),
    matchNames,
    elegibleNovedades:   $q("#empElegibleNovedades",  container)?.checked ?? true,
    elegibleAsistencia:  $q("#empElegibleAsistencia", container)?.checked ?? false,
    jornadaBase:         Object.keys(jornadaBase).length ? jornadaBase : null,
    emailsAlias:         Array.from(new Set(editAlias.map(normEmailEq).filter(Boolean))),
    emailsPendientes:    Array.from(new Set(
                            editPendientes.map(normEmailEq).filter(Boolean)
                              .filter((e) => !editAlias.map(normEmailEq).includes(e))
                          ))
  };

  const btn = $q("#btnGuardarEmp", container);
  btn.disabled = true;
  setStatus(status, "Guardando...", "");

  try {
    await saveEmpleado(id, data);
    setStatus(status, "Guardado ✓", "ok");
    refreshList(container);
  } catch (err) {
    setStatus(status, "Error: " + err.message, "err");
  } finally {
    btn.disabled = false;
  }
}

async function eliminarEmp(container) {
  const id     = ($q("#empDocumento", container)?.value || "").trim();
  const nombre = ($q("#empNombre", container)?.value || id).trim();
  if (!confirm(`¿Eliminar el perfil de ${nombre}? Esta acción no se puede deshacer.`)) return;

  const status = $q("#equipoStatus", container);
  setStatus(status, "Eliminando...", "");

  try {
    await deleteEmpleado(id);
    closeForm(container);
    refreshList(container);
  } catch (err) {
    setStatus(status, "Error: " + err.message, "err");
  }
}
