// RIP parser + reglas de jornada (v3)
// E = fecha, G = hora inicio, H = docente

function normText(v){
  return String(v ?? "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[_\-]/g, " ")
    .replace(/\s+/g, " ");
}

function normRIP(s) {
  return String(s ?? "")
    .replaceAll("\u00A0", " ")
    .replaceAll("\u200B", "")
    .replaceAll("\u200C", "")
    .replaceAll("\u200D", "")
    .replaceAll("\uFEFF", "")
    .replace(/\s+/g, " ")
    .trim();
}

function upperRIP(s) {
  return normRIP(s).toUpperCase();
}

function firstField(obj, names) {
  for (const name of names) {
    const value = obj?.[name];
    if (value !== undefined && value !== null && String(value).trim() !== "") return value;
  }
  return "";
}

const USELESS_CLASIF = /^(NO\s*CLASIF|SIN\s*CATEG|SIN\s*CLASIF|NO\s*CATEG)/;

function serviceBaseCategory(obj) {
  const clasifRaw = upperRIP(firstField(obj, ["L", "l", "P", "p", "clasificacion", "clasificación", "clasifFinal", "clasif"]));
  const servicioRaw = upperRIP(firstField(obj, ["servicio", "Servicio", "servicioKey", "categoria", "Categoria", "F", "f"]));
  const key = (!clasifRaw || USELESS_CLASIF.test(clasifRaw)) ? servicioRaw : clasifRaw;

  if (!key) return "";
  if (key === "TV") return "TV";
  if (key.startsWith("MV:")) return "MV P";
  if (key.startsWith("MH:")) return "MH P";
  if (key.startsWith("MS:")) return "MS P";
  if (key.startsWith("ME:") || key.includes("MUSICALA ESPACIOS")) return "MS P";
  if (key.includes("MUSICALA VIRTUAL") || key.startsWith("MV")) return /\bMV\s*G\b|GRUP/.test(key) ? "MV G" : "MV P";
  if (key.includes("MUSICALA HOGAR") || key.startsWith("MH")) return /\bMH\s*G\b|GRUP/.test(key) ? "MH G" : "MH P";
  if (key.includes("MUSICALA SEDE") || key.startsWith("MS")) return /\bMS\s*G\b|GRUP/.test(key) ? "MS G" : "MS P";
  if (key.includes("SPACES")) return "SPACES";
  if (key.includes("TALLER")) return "TALLER";
  if (key.includes("ENSAMBLE") || key.includes("ENSEMBLE")) return "ENSAMBLE";
  return key;
}

export function ripClassCountKey(obj) {
  // En RIP una clase grupal viene en una fila por estudiante. La identidad de
  // la clase es su fecha, profesor, servicio y hora; no el id del documento ni
  // el estudiante de cada fila.
  // Preferimos el docente que se muestra en RIP. Algunos registros del mismo
  // profesor traen profesorKey distintos, aunque correspondan a una sola clase.
  const docente = normText(firstField(obj, ["profesor", "Profesor", "docente", "Docente", "teacherName", "profesorKey"]));
  // Diferentes etiquetas internas del mismo servicio (p. ej. MS: / Musicala
  // Sede) deben contar como la misma modalidad de nómina.
  const servicio = serviceBaseCategory(obj) || upperRIP(firstField(obj, ["servicio", "Servicio", "servicioKey", "categoria", "Categoria", "F", "f"]));
  const fechaOriginal = firstField(obj, ["fecha", "Fecha", "date", "fechaRaw", "FechaRaw"]);
  const fechaParseada = parseDateAny(fechaOriginal);
  const fecha = fechaParseada
    ? `${fechaParseada.getFullYear()}-${String(fechaParseada.getMonth() + 1).padStart(2, "0")}-${String(fechaParseada.getDate()).padStart(2, "0")}`
    : normRIP(fechaOriginal);
  const horaOriginal = firstField(obj, ["hora", "Hora", "inicio", "time", "G", "g"]);
  // RIP alterna formatos como "10:00" / "10:00 am" para la misma clase.
  // La clave usa minutos, no el texto, para que no se duplique el grupo.
  const minutos = parseTimeToMinutes(horaOriginal);
  const hora = minutos === null ? normRIP(horaOriginal) : String(minutos);
  return `${fecha}|${servicio}|${hora}|${docente}`;
}

export function ripParticipantCounts(docs) {
  const counts = new Map();
  for (const obj of docs || []) {
    const raw = obj?.raw && typeof obj.raw === "object" ? obj.raw : obj;
    const key = ripClassCountKey(raw);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export function ripFinalCategory(obj, participantCount = 1) {
  const raw = obj?.raw && typeof obj.raw === "object" ? obj.raw : obj;
  const tipo = upperRIP(firstField(raw, ["O", "o", "tipo", "Tipo"]));
  const servicio = normRIP(firstField(raw, ["F", "f", "servicio", "Servicio", "servicioKey", "categoria", "Categoria"]));
  const servicioKey = upperRIP(servicio);

  if (tipo === "PAGO") {
    if (servicioKey.includes("MUSICALA VIRTUAL") || servicioKey.startsWith("MV")) return servicioKey.includes(" G") ? "MV G" : "MV P";
    if (servicioKey.includes("MUSICALA HOGAR") || servicioKey.startsWith("MH")) return servicioKey.includes(" G") ? "MH G" : "MH P";
    if (servicioKey.includes("MUSICALA SEDE") || servicioKey.startsWith("MS")) return servicioKey.includes(" G") ? "MS G" : "MS P";
    if (servicioKey.includes("SPACES")) return "SPACES";
    if (servicioKey.includes("TALLER")) return participantCount > 1 ? "MS G" : "MS P";
    if (servicioKey.includes("ENSAMBLE") || servicioKey.includes("ENSEMBLE")) return participantCount > 1 ? "MS G" : "MS P";
    return "PAGO";
  }

  const clasif = upperRIP(firstField(raw, ["J", "j", "clasif", "clasificacion", "clasificación"]));
  if (clasif === "MULTA") return "MULTA";

  const base = serviceBaseCategory(raw);
  if (base === "MV G" || base === "MV P") return participantCount > 1 ? "MV G" : "MV P";
  if (base === "MH G" || base === "MH P") return participantCount > 1 ? "MH G" : "MH P";
  if (base === "MS G" || base === "MS P") return participantCount > 1 ? "MS G" : "MS P";
  if (base === "TALLER" || base === "ENSAMBLE") return participantCount > 1 ? "MS G" : "MS P";
  if (base === "TV") return "MS G";
  return base || "SIN_CATEGORIA";
}

export function parseTSV(tsvText){
  const lines = String(tsvText || "")
    .replace(/\r/g, "")
    .split("\n")
    .filter(l => l.trim() !== "");

  if(!lines.length) return { header: [], rows: [] };

  const header = lines[0].split("\t");
  const rows = lines.slice(1).map(line => line.split("\t"));
  return { header, rows };
}

function parseDateAny(s){
  const v = String(s || "").trim();
  if(!v) return null;

  // YYYY-MM-DD
  let m = v.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if(m){
    const yy = Number(m[1]);
    const mm = Number(m[2]) - 1;
    const dd = Number(m[3]);
    const d = new Date(yy, mm, dd);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // DD/MM/YYYY o D/M/YYYY
  m = v.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if(m){
    const dd = Number(m[1]);
    const mm = Number(m[2]) - 1;
    const yy = Number(m[3]);
    const d = new Date(yy, mm, dd);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // DD-MM-YYYY
  m = v.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);
  if(m){
    const dd = Number(m[1]);
    const mm = Number(m[2]) - 1;
    const yy = Number(m[3]);
    const d = new Date(yy, mm, dd);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  // fallback final
  const iso = Date.parse(v);
  if(!Number.isNaN(iso)) return new Date(iso);

  return null;
}

function weekdayEs(d){
  const names = ["domingo","lunes","martes","miercoles","jueves","viernes","sabado"];
  return names[d.getDay()];
}

function parseTimeToMinutes(s){
  let v = String(s || "").trim().toLowerCase();
  if(!v) return null;

  v = v
    .replace(/\./g, "")
    .replace(/\s+/g, " ")
    .replace("a m", "am")
    .replace("p m", "pm")
    .replace("a. m", "am")
    .replace("p. m", "pm")
    .replace("a.m", "am")
    .replace("p.m", "pm");

  // 08:00
  let m = v.match(/^(\d{1,2}):(\d{2})$/);
  if(m){
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if(hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return hh * 60 + mm;
  }

  // 08:00:00
  m = v.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if(m){
    const hh = Number(m[1]);
    const mm = Number(m[2]);
    if(hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) return hh * 60 + mm;
  }

  // 8:00am / 8:00 pm
  m = v.match(/^(\d{1,2}):(\d{2})\s*(am|pm)$/);
  if(m){
    let hh = Number(m[1]);
    const mm = Number(m[2]);
    const ap = m[3];
    if(mm < 0 || mm > 59 || hh < 1 || hh > 12) return null;
    if(hh === 12) hh = 0;
    if(ap === "pm") hh += 12;
    return hh * 60 + mm;
  }

  return null;
}

function parseRangeStr(s){
  const v = String(s || "").trim();
  const m = v.match(/^(\d{1,2}:\d{2})\s*-\s*(\d{1,2}:\d{2})$/);
  if(!m) return null;

  const start = parseTimeToMinutes(m[1]);
  const end = parseTimeToMinutes(m[2]);

  if(start === null || end === null) return null;
  return { start, end };
}

function inAnyRange(mins, ranges){
  if(mins === null) return false;
  for(const r of ranges){
    if(mins >= r.start && mins < r.end) return true;
  }
  return false;
}

export function defaultJornadas(){
  return {
    default: {
      lunes: ["08:00-18:00"],
      martes: ["08:00-18:00"],
      miercoles: ["08:00-18:00"],
      jueves: ["08:00-18:00"],
      viernes: ["08:00-18:00"],
      sabado: ["08:00-13:00"],
      domingo: []
    }
  };
}

function getDocenteConfig(jornadas, docente){
  if(!jornadas || typeof jornadas !== "object") return null;

  const wanted = normText(docente);
  if(!wanted) return jornadas.default || null;

  for(const key of Object.keys(jornadas)){
    if(normText(key) === wanted) return jornadas[key];
  }

  return jornadas.default || null;
}

function getDayRanges(cfg, dayName){
  if(!cfg || typeof cfg !== "object") return [];

  const wanted = normText(dayName);

  for(const key of Object.keys(cfg)){
    if(normText(key) === wanted){
      return Array.isArray(cfg[key]) ? cfg[key] : [];
    }
  }

  return [];
}

export function isOutsideJornada({ docente, fecha, horaInicioMins, jornadas }){
  if(!fecha || horaInicioMins === null) return null;

  const day = weekdayEs(fecha);
  const cfg = getDocenteConfig(jornadas || defaultJornadas(), docente);
  const rangesRaw = getDayRanges(cfg, day);
  const ranges = rangesRaw.map(parseRangeStr).filter(Boolean);

  // Si no hay jornada definida para ese día, se considera fuera de jornada
  if(!ranges.length) return true;

  return !inAnyRange(horaInicioMins, ranges);
}

export function normalizeRIPRow(row){
  const get = (idx) => (idx < row.length ? row[idx] : "");

  const fechaStr = get(4);       // E
  const horaInicio = get(6);     // G
  const docente = String(get(7) || "").trim(); // H

  const fecha = parseDateAny(fechaStr);
  const horaInicioMins = parseTimeToMinutes(horaInicio);

  return {
    raw: row,
    fechaStr,
    fecha,
    dia: fecha ? weekdayEs(fecha) : "",
    hora_inicio: horaInicio,
    horaInicioMins,
    docente,
    modalidad: get(14),      // O
    clasificacion: get(15),  // P
    horas: get(9)            // J
  };
}

export function filterAndCompute(parsed, { docente, soloFuera, q, jornadas }){
  const docenteNorm = normText(docente);
  const qq = normText(q);
  const out = [];

  for(const r of parsed.rows){
    const n = normalizeRIPRow(r);

    if(docenteNorm && normText(n.docente) !== docenteNorm) continue;

    const outside = isOutsideJornada({
      docente: n.docente,
      fecha: n.fecha,
      horaInicioMins: n.horaInicioMins,
      jornadas
    });

    n.fueraJornada = outside === null ? "" : (outside ? "SI" : "NO");

    if(soloFuera === "si" && n.fueraJornada !== "SI") continue;

    if(qq){
      const blob = normText([
        n.modalidad,
        n.clasificacion,
        n.hora_inicio,
        n.fechaStr,
        n.dia,
        ...n.raw
      ].join(" "));
      if(!blob.includes(qq)) continue;
    }

    out.push(n);
  }

  return out;
}

export function countBy(list, key){
  const m = new Map();

  for(const it of list){
    const k = String(it[key] || "(Vacío)").trim() || "(Vacío)";
    m.set(k, (m.get(k) || 0) + 1);
  }

  return Array.from(m.entries())
    .map(([k, v]) => ({ k, v }))
    .sort((a, b) => b.v - a.v || a.k.localeCompare(b.k));
}

export function toCSVVisible(list){
  const cols = ["docente","participante","dia","fechaStr","hora_inicio","fueraJornada","modalidad","clasificacion","horas"];
  const lines = [cols.join(",")];

  for(const it of list){
    const row = cols.map(c => {
      const val = String(it[c] ?? "");
      return `"${val.replace(/"/g, '""')}"`;
    }).join(",");
    lines.push(row);
  }

  return lines.join("\n");
}
