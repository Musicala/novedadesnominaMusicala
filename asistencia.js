/* =========================================================
   MUSICALA · Asistencia
   - Lee TSV de marcaciones: Fecha · Nombre · Ingreso · Salida
   - Cruza contra jornada esperada de config.json
   - Maneja múltiples fuentes: docentes / administrativos
   ========================================================= */

export const DIAS = ["domingo","lunes","martes","miercoles","jueves","viernes","sabado"];
export const DIAS_LABEL = {
  domingo: "Domingo",
  lunes: "Lunes",
  martes: "Martes",
  miercoles: "Miércoles",
  jueves: "Jueves",
  viernes: "Viernes",
  sabado: "Sábado"
};

export function normText(v) {
  return String(v ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

export function ymdLocal(date) {
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return "";
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${dd}`;
}

export function parseYmdLocal(s) {
  const v = String(s || "").trim();
  const m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function parseDateAny(value) {
  const v = String(value || "").trim();
  if (!v) return null;

  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));

  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));

  m = v.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if (m) return new Date(Number(m[3]), Number(m[2]) - 1, Number(m[1]));

  const parsed = Date.parse(v);
  return Number.isNaN(parsed) ? null : new Date(parsed);
}

export function weekdayKey(date) {
  return DIAS[new Date(date).getDay()];
}

export function parseTimeToMinutes(value) {
  let v = String(value || "").trim().toLowerCase();
  if (!v) return null;

  v = v
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .replace("a m", "am")
    .replace("p m", "pm")
    .replace("a. m", "am")
    .replace("p. m", "pm")
    .replace("a.m", "am")
    .replace("p.m", "pm");

  let m = v.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (m) {
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return hh * 60 + mm;
    return null;
  }

  m = v.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/);
  if (m) {
    let hh = Number(m[1]);
    const mm = Number(m[2]);
    const ap = m[3];
    if (hh < 1 || hh > 12 || mm < 0 || mm > 59) return null;
    if (hh === 12) hh = 0;
    if (ap === "pm") hh += 12;
    return hh * 60 + mm;
  }

  return null;
}

export function minutesToTime(mins) {
  if (mins === null || mins === undefined || Number.isNaN(Number(mins))) return "";
  const n = Math.max(0, Number(mins));
  const h = Math.floor(n / 60);
  const m = n % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function minutesDiffLabel(mins) {
  const n = Math.round(Number(mins || 0));
  const sign = n > 0 ? "+" : "";
  if (Math.abs(n) < 60) return `${sign}${n} min`;
  const h = Math.trunc(Math.abs(n) / 60);
  const m = Math.abs(n) % 60;
  return `${n < 0 ? "-" : "+"}${h}h${m ? ` ${m}m` : ""}`;
}

export function hoursBetween(startMins, endMins) {
  if (startMins === null || endMins === null) return 0;
  return Math.max(0, (endMins - startMins) / 60);
}

export function getMonthDays(monthValue) {
  const v = String(monthValue || "").trim();
  const [y, m] = v.split("-").map(Number);
  if (!y || !m) return [];

  const days = [];
  const d = new Date(y, m - 1, 1);
  while (d.getMonth() === m - 1) {
    days.push(new Date(d));
    d.setDate(d.getDate() + 1);
  }
  return days;
}

export function semanaDeFecha(date) {
  const d = new Date(date);
  const day = d.getDay();
  const diffLunes = day === 0 ? -6 : 1 - day;
  const lunes = new Date(d);
  lunes.setDate(d.getDate() + diffLunes);

  const out = [];
  for (let i = 0; i < 7; i++) {
    const x = new Date(lunes);
    x.setDate(lunes.getDate() + i);
    out.push(ymdLocal(x));
  }
  return out;
}

export function festivosEnSemana(fechaYmd, config) {
  const d = parseYmdLocal(fechaYmd);
  if (!d || !Array.isArray(config?.festivos)) return [];
  const semana = semanaDeFecha(d);
  return semana.filter((x) => config.festivos.includes(x));
}

export function esFestivo(fechaYmd, config) {
  return Array.isArray(config?.festivos) && config.festivos.includes(fechaYmd);
}

export function jornadaEsperada(empleado, fechaYmd, config) {
  if (!empleado || !fechaYmd || !empleado.jornadaBase) return null;

  if (esFestivo(fechaYmd, config)) {
    return { tipo: "festivo", inicio: "", fin: "", extendida: false, festivos: [fechaYmd] };
  }

  const date = parseYmdLocal(fechaYmd);
  if (!date) return null;
  const dia = weekdayKey(date);
  const base = empleado.jornadaBase?.[dia];
  if (!base) return null;

  const festivos = festivosEnSemana(fechaYmd, config);
  const aplicaExtension = festivos.some((f) => {
    const fd = parseYmdLocal(f);
    if (!fd) return false;
    const diaFestivo = weekdayKey(fd);
    return !!empleado.jornadaBase?.[diaFestivo];
  });

  const festivo = empleado.jornadaConFestivo?.[dia];
  if (aplicaExtension && festivo) {
    return { ...festivo, base, extendida: true, festivos, tipo: "laboral" };
  }

  return { ...base, base, extendida: false, festivos, tipo: "laboral" };
}

function splitTSVLine(line) {
  return String(line || "").split("\t");
}

function detectIndex(headerNorm, candidates, fallbackIndex) {
  const idx = headerNorm.findIndex((h) => candidates.some((c) => h === c || h.includes(c)));
  return idx >= 0 ? idx : fallbackIndex;
}

export function parseAsistenciaTSV(tsvText, sourceId = "") {
  const lines = String(tsvText || "")
    .replace(/\r/g, "")
    .split("\n")
    .filter((line) => line.trim() !== "");

  if (!lines.length) return [];

  const header = splitTSVLine(lines[0]);
  const headerNorm = header.map(normText);

  const idxFecha = detectIndex(headerNorm, ["fecha", "date"], 0);
  const idxNombre = detectIndex(headerNorm, ["nombre", "empleado", "docente", "persona"], 1);
  const idxIngreso = detectIndex(headerNorm, ["ingreso", "entrada", "hora ingreso", "hora entrada"], 2);
  const idxSalida = detectIndex(headerNorm, ["salida", "hora salida"], 3);

  return lines.slice(1).map((line, index) => {
    const row = splitTSVLine(line);
    const fechaRaw = row[idxFecha] || "";
    const fecha = parseDateAny(fechaRaw);
    const fechaYmd = fecha ? ymdLocal(fecha) : "";
    const ingresoRaw = row[idxIngreso] || "";
    const salidaRaw = row[idxSalida] || "";

    return {
      sourceId,
      rowIndex: index + 2,
      raw: row,
      fechaRaw,
      fecha,
      fechaYmd,
      nombre: String(row[idxNombre] || "").trim(),
      ingreso: ingresoRaw,
      salida: salidaRaw,
      ingresoMins: parseTimeToMinutes(ingresoRaw),
      salidaMins: parseTimeToMinutes(salidaRaw)
    };
  }).filter((r) => r.fechaYmd || r.nombre || r.ingreso || r.salida);
}

export function empleadoMatchesRecord(empleado, record) {
  const rec = normText(record.nombre);
  const recEmail = normText(record.email);

  const names = [empleado.nombre, empleado.alias, ...(empleado.matchNames || [])]
    .filter(Boolean)
    .map(normText);

  const emails = [empleado.email, empleado.correo, empleado.firebaseEmail]
    .filter(Boolean)
    .map(normText);

  return (
    (rec && names.some((n) => n && (rec === n || rec.includes(n) || n.includes(rec)))) ||
    (recEmail && emails.some((e) => e && e === recEmail))
  );
}

export function groupRecordsByEmployeeDate(records, empleados) {
  const map = new Map();

  for (const r of records) {
    const emp = empleados.find((e) => empleadoMatchesRecord(e, r));
    if (!emp || !r.fechaYmd) continue;
    const key = `${emp.id}::${r.fechaYmd}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(r);
  }

  for (const arr of map.values()) {
    arr.sort((a, b) => (a.ingresoMins ?? 9999) - (b.ingresoMins ?? 9999));
  }

  return map;
}

function firstAndLastRecord(records) {
  if (!records?.length) return { ingresoMins: null, salidaMins: null, ingreso: "", salida: "", incompleto: false, records: [] };

  const ingresos = records.map((r) => r.ingresoMins).filter((n) => n !== null && n !== undefined);
  const salidas = records.map((r) => r.salidaMins).filter((n) => n !== null && n !== undefined);
  const ingresoMins = ingresos.length ? Math.min(...ingresos) : null;
  const salidaMins = salidas.length ? Math.max(...salidas) : null;

  return {
    ingresoMins,
    salidaMins,
    ingreso: minutesToTime(ingresoMins),
    salida: minutesToTime(salidaMins),
    incompleto: ingresoMins !== null && salidaMins === null,
    records
  };
}

export function buildAsistenciaReport(config, records, options = {}) {
  const month = options.month || new Date().toISOString().slice(0, 7);
  const sourceId = options.sourceId || "todos";
  const employeeId = options.employeeId || "todos";
  const tolerance = Number(config?.asistencia?.toleranciaMinutos ?? 10);
  const normalidadSet = new Set((options.normalidades || []).map((n) => {
    const empId = n.empleadoId || n.idEmpleado || "";
    const fecha = n.fechaYmd || n.fecha || "";
    return `${empId}::${fecha}`;
  }));

  const empleados = (config?.empleados || [])
    .filter((e) => e.elegibleAsistencia)
    .filter((e) => sourceId === "todos" || e.fuenteAsistencia === sourceId)
    .filter((e) => employeeId === "todos" || e.id === employeeId);

  const sourceFilteredRecords = records.filter((r) => sourceId === "todos" || r.sourceId === sourceId);
  const grouped = groupRecordsByEmployeeDate(sourceFilteredRecords, empleados);
  const days = getMonthDays(month);
  const todayYmd = ymdLocal(new Date());

  const rows = [];
  const alerts = [];
  const byEmployee = new Map();
  const totals = {
    expected: 0,
    ok: 0,
    absent: 0,
    incomplete: 0,
    review: 0,
    holidays: 0,
    workedHours: 0,
    expectedHours: 0,
    future: 0,
    futureHours: 0
  };

  for (const emp of empleados) {
    const empSummary = {
      empleado: emp,
      expected: 0,
      ok: 0,
      absent: 0,
      incomplete: 0,
      review: 0,
      holidays: 0,
      workedHours: 0,
      expectedHours: 0,
      future: 0,
      futureHours: 0,
      rows: []
    };

    for (const date of days) {
      const fechaYmd = ymdLocal(date);
      const dia = weekdayKey(date);
      const jornada = jornadaEsperada(emp, fechaYmd, config);

      if (jornada?.tipo === "festivo") {
        totals.holidays += 1;
        empSummary.holidays += 1;

        if (config?.asistencia?.mostrarFestivosEnReporte) {
          const row = {
            empleado: emp,
            fechaYmd,
            dia,
            esperado: "Festivo",
            registrado: "—",
            diferencia: "—",
            estado: "festivo",
            estadoLabel: "Festivo",
            severity: "neutral",
            jornada,
            records: []
          };
          rows.push(row);
          empSummary.rows.push(row);
        }
        continue;
      }

      if (!jornada) continue;

      const expectedStart = parseTimeToMinutes(jornada.inicio);
      const expectedEnd = parseTimeToMinutes(jornada.fin);
      const expectedHours = hoursBetween(expectedStart, expectedEnd);
      const key = `${emp.id}::${fechaYmd}`;
      const dayRecords = grouped.get(key) || [];
      const actual = firstAndLastRecord(dayRecords);
      const workedHours = hoursBetween(actual.ingresoMins, actual.salidaMins);

      // Un turno posterior a hoy sigue programado, pero no puede contarse
      // como ausencia ni afectar las horas/porcentajes ya trabajados.
      if (fechaYmd > todayYmd) {
        totals.future += 1;
        totals.futureHours += expectedHours;
        empSummary.future += 1;
        empSummary.futureHours += expectedHours;
        const row = {
          empleado: emp, fechaYmd, dia,
          esperado: `${jornada.inicio}â€“${jornada.fin}${jornada.extendida ? " âš¡" : ""}`,
          registrado: "Por trabajar", diferencia: "Pendiente",
          estado: "futuro", estadoLabel: "Por trabajar", severity: "neutral",
          jornada, records: dayRecords, workedHours: 0, expectedHours
        };
        rows.push(row);
        empSummary.rows.push(row);
        continue;
      }

      totals.expected += 1;
      totals.expectedHours += expectedHours;
      empSummary.expected += 1;
      empSummary.expectedHours += expectedHours;

      let estado = "ok";
      let estadoLabel = "OK";
      let severity = "ok";
      let diffLabel = "0 min";

      if (!dayRecords.length) {
        if (normalidadSet.has(key)) {
          estado = "normalidad";
          estadoLabel = "Normalidad";
          severity = "ok";
          diffLabel = "0 min";
          totals.ok += 1;
          empSummary.ok += 1;
        } else {
          estado = "ausente";
          estadoLabel = "Sin registro";
          severity = "danger";
          diffLabel = `-${Math.round(expectedHours * 60)} min`;
          totals.absent += 1;
          empSummary.absent += 1;
        }
      } else if (actual.incompleto || actual.ingresoMins === null || actual.salidaMins === null) {
        estado = "incompleto";
        estadoLabel = "Registro incompleto";
        severity = "warning";
        diffLabel = "Falta salida";
        totals.incomplete += 1;
        empSummary.incomplete += 1;
      } else {
        totals.workedHours += workedHours;
        empSummary.workedHours += workedHours;

        const late = actual.ingresoMins - expectedStart;
        const early = expectedEnd - actual.salidaMins;
        const netDiff = Math.round((workedHours - expectedHours) * 60);
        diffLabel = minutesDiffLabel(netDiff);

        if (late > tolerance || early > tolerance) {
          estado = "revisar";
          estadoLabel = late > tolerance ? "Llegada tarde" : "Salida temprana";
          if (late > tolerance && early > tolerance) estadoLabel = "Tarde y salida temprana";
          severity = "warning";
          totals.review += 1;
          empSummary.review += 1;
        } else {
          estado = "ok";
          estadoLabel = jornada.extendida ? "OK · jornada extendida" : "OK";
          severity = "ok";
          totals.ok += 1;
          empSummary.ok += 1;
        }
      }

      const row = {
        empleado: emp,
        fechaYmd,
        dia,
        esperado: `${jornada.inicio}–${jornada.fin}${jornada.extendida ? " ⚡" : ""}`,
        registrado: dayRecords.length ? `${actual.ingreso || "—"}–${actual.salida || "—"}` : "—",
        diferencia: diffLabel,
        estado,
        estadoLabel,
        severity,
        jornada,
        records: dayRecords,
        workedHours,
        expectedHours
      };

      rows.push(row);
      empSummary.rows.push(row);

      if (["ausente", "incompleto", "revisar"].includes(estado)) alerts.push(row);
    }

    byEmployee.set(emp.id, empSummary);
  }

  return {
    month,
    sourceId,
    employeeId,
    empleados,
    rows,
    alerts,
    summaries: Array.from(byEmployee.values()),
    totals
  };
}
