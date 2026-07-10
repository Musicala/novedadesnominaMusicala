// Nómina mes (v1) — replica columnas clave del Excel "Nomina mes"
// Fuente 1: Novedades (list) -> agrega por persona/tipo (keyword matching)
// Fuente 2: RIP (TSV) -> conteo clases fuera jornada (para estimar horas extra)

export const NOMINA_COLUMNS = [
  { key:"doc", label:"# Doc" },
  { key:"persona", label:"PERSONA" },
  { key:"td", label:"TD" },
  { key:"salario_basico", label:"SALARIO BASICO", editable:true },

  { key:"dias_novedades", label:"Dias Novedades" },
  { key:"dias_vacaciones", label:"Dias Vacaciones" },
  { key:"dias_trabajados", label:"DIAS TRABAJADOS" },
  { key:"salario_trabajado", label:"Salario trabajado" },

  { key:"incapacidad", label:"Incapacidad" },
  { key:"vacaciones_valor", label:"vacaciones" },
  { key:"horas_extras", label:"Horas extras / Festivos" },
  { key:"adicionales_salariales", label:"Adicionales Salariales" },
  { key:"base_devengado", label:"Base devengado" },

  { key:"aux_conectividad", label:"Aux de conectividad", editable:true },
  { key:"primas", label:"Primas", editable:true },
  { key:"int_cesantias", label:"Intereses de cesantias", editable:true },
  { key:"adicionales_no_salariales", label:"Adicionales no Salariales", editable:true },
  { key:"liquidacion", label:"Liquidacion", editable:true },

  { key:"total_devengado", label:"TOTAL DEVENGADO" },
  { key:"pago_estimado", label:"Pago estimado (aprox)" }
];

function norm(s){ return String(s||"").trim().toLowerCase(); }
export function num(x){
  if(x===null || x===undefined || x==="") return 0;
  const n = Number(String(x).replace(/[^0-9,.-]/g,"").replace(",","."));
  return Number.isFinite(n) ? n : 0;
}

export function summarizeNovedades(rows){
  // keyword rules for mapping
  const rules = {
    incapacidad: ["incapacidad"],
    vacaciones: ["vacacion","vacaciones"],
    horas_extras: ["hora extra","horas extras","festivo","recargo"]
  };

  const out = new Map();
  for(const r of rows){
    const persona = String(r.persona||"").trim();
    if(!persona) continue;

    if(!out.has(persona)) out.set(persona, {
      persona,
      doc: r.doc || "",
      td: r.td || "",
      salario_basico: 0,
      aux_conectividad: 0,
      primas: 0,
      int_cesantias: 0,
      adicionales_no_salariales: 0,
      liquidacion: 0,

      dias_novedades: 0,
      dias_vacaciones: 0,
      incapacidad: 0,
      vacaciones_valor: 0,
      horas_extras: 0,
      adicionales_salariales: 0
    });

    const acc = out.get(persona);
    const tipo = norm(r.tipo);
    const subtipo = norm(r.subtipo);
    const detalle = norm(r.detalle);
    const blob = `${tipo} ${subtipo} ${detalle}`;

    // best-effort values
    const dias = num(r.dias || r.dias_novedad || "");
    const valor = num(r.valor || r.monto || r.total || "");
    const horas = num(r.horas || "");

    const isIncap = rules.incapacidad.some(k => blob.includes(k));
    const isVac = rules.vacaciones.some(k => blob.includes(k));
    const isHex = rules.horas_extras.some(k => blob.includes(k));

    if(isVac){
      acc.dias_vacaciones += dias || 0;
      acc.vacaciones_valor += valor || 0;
    } else if(isIncap){
      acc.dias_novedades += dias || 0;
      acc.incapacidad += valor || 0;
    } else if(isHex){
      // treat as hours if available; else value
      acc.horas_extras += horas || valor || 0;
    } else {
      acc.adicionales_salariales += valor || 0;
    }
  }
  return Array.from(out.values());
}

export function computeDiasTrabajados({ dias_novedades, dias_vacaciones }){
  const dn = num(dias_novedades), dv = num(dias_vacaciones);
  return Math.max(0, 30 - dn - dv);
}

/**
 * Días trabajados en el mes (base comercial de 30 días), prorrateados según la
 * fecha de ingreso: si ingresó dentro del periodo, cuenta desde ese día.
 *  - Ingreso posterior al periodo → 0
 *  - Ingreso en meses anteriores → mes completo (diasMes)
 *  - Ingreso en el mismo mes → diasMes - (díaIngreso - 1)
 */
export function diasTrabajadosMes(fechaIngreso, periodo, diasMes = 30) {
  const dm = num(diasMes) || 30;
  if (!periodo) return dm;
  const [py, pm] = String(periodo).split("-").map(Number);
  if (!fechaIngreso) return dm;
  const [iy, im, idd] = String(fechaIngreso).split("-").map(Number);
  if (!iy || !im) return dm;
  if (iy > py || (iy === py && im > pm)) return 0;            // aún no ingresaba
  if (iy < py || (iy === py && im < pm)) return dm;           // mes completo
  const dia = Math.min(Math.max(idd || 1, 1), dm);            // mismo mes
  return Math.max(0, dm - (dia - 1));
}

/** Antigüedad aproximada en días (base comercial) hasta el fin del periodo. */
export function diasAcumuladosDesdeIngreso(fechaIngreso, periodo, diasMes = 30) {
  const dm = num(diasMes) || 30;
  if (!fechaIngreso || !periodo) return 0;
  const [py, pm] = String(periodo).split("-").map(Number);
  const [iy, im, idd] = String(fechaIngreso).split("-").map(Number);
  if (!iy || !im) return 0;
  const mesesCompletos = (py - iy) * 12 + (pm - im);
  if (mesesCompletos < 0) return 0;
  const dia = Math.min(Math.max(idd || 1, 1), dm);
  return (dm - (dia - 1)) + mesesCompletos * dm;
}

/**
 * Prestaciones sociales del mes (provisión), según días trabajados:
 *  - Auxilio de transporte: si salario ≤ 2 SMMLV, proporcional a días.
 *  - Prima de servicios   : (salario prop. + aux) / 12      (≈8.33%)
 *  - Cesantías            : (salario prop. + aux) / 12      (≈8.33%)
 *  - Intereses cesantías  : cesantías del mes × 12%
 *  - Vacaciones           : salario prop. / 24              (≈4.17%, 15 días/año)
 */
export function calcularPrestaciones(empleado, parametros, diasAfectados = 0) {
  const dm = num(parametros.diasMes) || 30;
  const diasMesTrab = diasTrabajadosMes(empleado.fechaIngreso, parametros.periodo, dm);
  const dias = Math.max(0, diasMesTrab - num(diasAfectados));
  const salario = num(empleado.salario);
  const aplicaAux = salario > 0 && salario <= num(parametros.salarioMinimo) * 2;
  const auxTransporte = aplicaAux ? (num(parametros.auxilioTransporte) * dias) / dm : 0;
  const salarioProporcional = (salario * dias) / dm;
  const baseConAux = salarioProporcional + auxTransporte;

  const prima = baseConAux / 12;
  const cesantias = baseConAux / 12;
  const interesesCesantias = cesantias * 0.12;
  const vacaciones = salarioProporcional / 24;

  return {
    diasTrabajados: dias,
    diasAcumulados: diasAcumuladosDesdeIngreso(empleado.fechaIngreso, parametros.periodo, dm),
    auxTransporte,
    salarioProporcional,
    prima,
    cesantias,
    interesesCesantias,
    vacaciones,
    totalPrestaciones: prima + cesantias + interesesCesantias + vacaciones
  };
}

export function computeSalarioTrabajado({ salario_basico, dias_trabajados }){
  const sb = num(salario_basico);
  const dt = num(dias_trabajados);
  if(sb<=0) return 0;
  return (sb/30)*dt;
}

export const ARL_RATES = { I: 0.00522, II: 0.01044, III: 0.02436, IV: 0.04350, V: 0.06960 };

export const TIPOS_CALCULO_NOMINA = [
  "Incapacidad",
  "Licencia No remunerada",
  "Horas extras / Festivos",
  "Adicionales Salariales",
  "Adicionales no Salariales",
  "Descuento prestamos / anticipos",
  "Retencion en la fuente",
  "Prima",
  "Intereses cesantias",
  "Liquidacion",
  "Vacaciones"
];

// Tipos cuyo valor, si no se ingresa monto, se liquida como salario × días / 30
// (igual que la columna "$ VALOR" del Excel: =SI(F=0; C*G/30; F)).
const TIPOS_POR_DIAS = ["Incapacidad", "Licencia No remunerada", "Vacaciones"];

// Valor efectivo de una novedad: el monto ingresado o, si es por días y no hay
// monto, salario × días / diasMes.
function novedadValorEff(nov, salario, diasMes) {
  const v = num(nov.valor);
  if (v) return v;
  if (TIPOS_POR_DIAS.includes(nov.tipo) && num(nov.dias)) {
    return (num(salario) / (num(diasMes) || 30)) * num(nov.dias);
  }
  return 0;
}

function sumNominaRows(rows, key) {
  return rows.reduce((total, row) => total + (row[key] || 0), 0);
}

function sumNovedades(novedades, documento, tipo) {
  return novedades
    .filter((n) => n.documento === documento && n.tipo === tipo)
    .reduce((sum, n) => sum + num(n.valor), 0);
}

function sumDiasAfectados(novedades, documento) {
  return novedades
    .filter((n) => n.documento === documento && n.afectaDias)
    .reduce((sum, n) => sum + num(n.dias), 0);
}

export function fondoSolidaridad(base, salarioMinimo) {
  const smlv = salarioMinimo ? base / salarioMinimo : 0;
  if (smlv < 4) return 0;
  if (smlv < 16) return base * 0.01;
  if (smlv < 17) return base * 0.012;
  if (smlv < 18) return base * 0.014;
  if (smlv < 19) return base * 0.016;
  if (smlv < 20) return base * 0.018;
  return base * 0.02;
}

export function calcularNominaEmpleado(empleado, novedades, parametros) {
  const diasMes = num(parametros.diasMes) || 30;
  const salario = num(empleado.salario);
  const smlv = num(parametros.salarioMinimo);

  if (empleado.estado !== "ACTIVO" || !salario) return {
    empleado, diasTrabajados: 0, salarioTrabajado: 0, base: 0, baseSalud: 0,
    auxilio: 0, totalDevengado: 0, totalDeducciones: 0, neto: 0,
    saludEmpleado: 0, pensionEmpleado: 0, solidaridad: 0, retencion: 0, descuentos: 0,
    saludEmpresa: 0, pensionEmpresa: 0, arl: 0, caja: 0, sena: 0, icbf: 0,
    aportesEmpresa: 0, prestaciones: 0, costo: 0
  };

  const propias = novedades.filter((n) => n.documento === empleado.documento);
  const valorTipo = (tipo) => propias
    .filter((n) => n.tipo === tipo)
    .reduce((sum, n) => sum + novedadValorEff(n, salario, diasMes), 0);
  const diasTipo = (tipos) => propias
    .filter((n) => tipos.includes(n.tipo))
    .reduce((sum, n) => sum + num(n.dias), 0);

  // Días: 30 (o prorrateado por ingreso) − días de novedad − días de vacaciones
  const diasVacaciones = diasTipo(["Vacaciones"]);
  const diasNovedades = diasTipo(["Incapacidad", "Licencia No remunerada"]);
  const diasBaseMes = diasTrabajadosMes(empleado.fechaIngreso, parametros.periodo, diasMes);
  const diasTrabajados = Math.max(0, diasBaseMes - diasNovedades - diasVacaciones);
  const salarioTrabajado = (salario / diasMes) * diasTrabajados;

  // Devengados (Excel: Base devengado = SUM(H:L))
  const incapacidad = valorTipo("Incapacidad");
  const vacacionesValor = valorTipo("Vacaciones");
  const horasExtras = valorTipo("Horas extras / Festivos");
  const adicSalariales = valorTipo("Adicionales Salariales");
  const base = salarioTrabajado + incapacidad + vacacionesValor + horasExtras + adicSalariales;

  const auxilio = salario <= smlv * 2 ? (num(parametros.auxilioTransporte) * diasTrabajados) / diasMes : 0;
  const primas = valorTipo("Prima");
  const intCesantias = valorTipo("Intereses cesantias");
  const adicNoSalariales = valorTipo("Adicionales no Salariales");
  const liquidacion = valorTipo("Liquidacion");
  const totalDevengado = base + auxilio + primas + intCesantias + adicNoSalariales + liquidacion;

  // Deducciones empleado
  const licenciaNoRem = valorTipo("Licencia No remunerada");
  const baseSalud = Math.max(0, base - licenciaNoRem); // Excel: base salud = M − licencia no remunerada
  const saludEmpleado = baseSalud * 0.04;
  const pensionEmpleado = base * 0.04;
  const solidaridad = salario > smlv * 4 ? base * 0.01 : 0; // Excel V: si salario > 4 SMMLV → base × 1%
  const retencion = valorTipo("Retencion en la fuente");
  const descuentos = valorTipo("Descuento prestamos / anticipos");
  const totalDeducciones = saludEmpleado + pensionEmpleado + solidaridad + retencion + descuentos;

  // Aportes empresa (con exoneración Ley 1607: salud/SENA/ICBF solo si base > 10 SMMLV)
  const exonera = baseSalud > smlv * 10;
  const saludEmpresa = exonera ? baseSalud * 0.08 : 0; // Excel Aportes F: D × 8%
  const pensionEmpresa = base * 0.12;
  const baseArl = baseSalud + vacacionesValor; // Excel L: base ARL = base salud + vacaciones
  const arl = baseArl * (ARL_RATES[empleado.riesgo] || 0);
  const caja = base * 0.04;
  const sena = exonera ? base * 0.02 : 0;
  const icbf = exonera ? base * 0.03 : 0;
  const aportesEmpresa = saludEmpresa + pensionEmpresa + arl + caja + sena + icbf;

  // Provisión de prestaciones del mes (prima + cesantías + intereses + vacaciones)
  const basePrestaciones = base + auxilio;
  const cesantias = basePrestaciones * 0.0833;
  const prestaciones = cesantias + (cesantias * 0.12) + cesantias + (base * 0.0417);

  return {
    empleado, diasTrabajados, salarioTrabajado, base, baseSalud, auxilio, totalDevengado,
    totalDeducciones, neto: totalDevengado - totalDeducciones,
    saludEmpleado, pensionEmpleado, solidaridad, retencion, descuentos,
    saludEmpresa, pensionEmpresa, arl, caja, sena, icbf,
    aportesEmpresa, prestaciones, costo: totalDevengado + aportesEmpresa + prestaciones
  };
}

export function calcularNominaCompleta(empleados, novedades, parametros) {
  const rows = empleados.map((empleado) => calcularNominaEmpleado(empleado, novedades, parametros));
  const totalPlanilla = ["saludEmpleado", "pensionEmpleado", "solidaridad", "saludEmpresa", "pensionEmpresa", "arl", "caja", "sena", "icbf"]
    .reduce((total, key) => total + sumNominaRows(rows, key), 0);
  return {
    rows,
    resumen: {
      totalDevengado: sumNominaRows(rows, "totalDevengado"),
      totalDeducciones: sumNominaRows(rows, "totalDeducciones"),
      totalNeto: sumNominaRows(rows, "neto"),
      totalPlanilla,
      aportesEmpresa: sumNominaRows(rows, "aportesEmpresa"),
      prestaciones: sumNominaRows(rows, "prestaciones"),
      costoEmpresa: sumNominaRows(rows, "costo"),
      saludEmpleado: sumNominaRows(rows, "saludEmpleado"),
      pensionEmpleado: sumNominaRows(rows, "pensionEmpleado"),
      fondoSolidaridad: sumNominaRows(rows, "solidaridad"),
      saludEmpresa: sumNominaRows(rows, "saludEmpresa"),
      pensionEmpresa: sumNominaRows(rows, "pensionEmpresa"),
      arl: sumNominaRows(rows, "arl"),
      caja: sumNominaRows(rows, "caja"),
      sena: sumNominaRows(rows, "sena"),
      icbf: sumNominaRows(rows, "icbf")
    }
  };
}

export function applyRIPExtras(nominaRows, ripList, { dur, mult, tarifas }){
  const byDocente = new Map();
  for(const it of ripList){
    const d = String(it.docente||"").trim();
    if(!d) continue;
    if(!byDocente.has(d)) byDocente.set(d, { total:0, fuera:0 });
    const o = byDocente.get(d);
    o.total += 1;
    if(it.fueraJornada === "SI") o.fuera += 1;
  }

  const people = nominaRows.map(r => ({...r}));

  for(const r of people){
    const matchDoc = Array.from(byDocente.keys()).find(d =>
      r.persona.toLowerCase().includes(d.toLowerCase()) || d.toLowerCase().includes(r.persona.toLowerCase())
    );
    const docente = matchDoc || r.persona;
    const rec = matchDoc ? byDocente.get(matchDoc) : { total:0, fuera:0 };

    const tarifa = num(tarifas[docente] ?? tarifas[r.persona] ?? 0);
    const horasExtraEstimadas = rec.fuera * dur;
    const horasNormalesEstimadas = Math.max(0, rec.total * dur - horasExtraEstimadas);

    r._rip_total_clases = rec.total;
    r._rip_fuera = rec.fuera;
    r._horas_normales = horasNormalesEstimadas;
    r._horas_extra = horasExtraEstimadas;

    // base devengado: salario trabajado si existe, si no, estimado por horas normales
    const salarioTrab = computeSalarioTrabajado(r);
    const base = salarioTrab > 0 ? salarioTrab : (horasNormalesEstimadas * tarifa);
    const extraPay = horasExtraEstimadas * tarifa * mult;

    r.base_devengado = num(base) + num(r.adicionales_salariales) + num(r.vacaciones_valor) + num(r.incapacidad);

    r.total_devengado = r.base_devengado
      + num(r.aux_conectividad)
      + num(r.primas)
      + num(r.int_cesantias)
      + num(r.adicionales_no_salariales)
      + num(r.liquidacion);

    r.pago_estimado = r.total_devengado + extraPay;
  }

  return people;
}
