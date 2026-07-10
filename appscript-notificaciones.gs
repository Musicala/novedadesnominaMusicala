/**
 * Notificaciones de novedades — Musicala
 * --------------------------------------
 * Web App de Google Apps Script que recibe un POST desde la app de Nómina
 * y envía un correo al solicitante cuando cambia el estado de su solicitud.
 *
 * CÓMO PUBLICARLO
 * 1. Ve a https://script.google.com → Nuevo proyecto.
 * 2. Pega este código en Code.gs (reemplaza lo que haya).
 * 3. (Opcional) Cambia REMITENTE_NOMBRE.
 * 4. Implementar → Nueva implementación → Tipo: "Aplicación web".
 *      - Ejecutar como: "Yo" (tu cuenta).
 *      - Quién tiene acceso: "Cualquiera".
 *    Implementar y autoriza los permisos (enviar correo en tu nombre).
 * 5. Copia la URL que termina en /exec y pégala en config.json:
 *      "notificaciones": { "appsScriptUrl": "https://script.google.com/.../exec" }
 *
 * Cada vez que cambies el código, crea una NUEVA implementación (o
 * "Gestionar implementaciones" → editar → Nueva versión) para que tome efecto.
 */

var REMITENTE_NOMBRE = "Nómina Musicala";

// Etiquetas legibles de cada estado.
var ESTADOS = {
  pendiente: "Pendiente",
  en_proceso: "En proceso",
  aprobado: "Aprobado",
  denegado: "Denegado",
  registrado: "Registrado"
};

function doPost(e) {
  try {
    var data = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    var to = String(data.to || "").trim();
    if (!to) return _json({ ok: false, error: "Falta el correo destino" });

    var estadoLabel = data.estadoLabel || ESTADOS[data.estado] || data.estado || "actualizada";
    var persona = data.persona || "";
    var tipo = data.tipo || "";

    var asunto = "Tu solicitud está " + estadoLabel + " — Nómina Musicala";

    var lineas = [];
    lineas.push("Hola" + (persona ? " " + persona : "") + ",");
    lineas.push("");
    lineas.push("El estado de tu solicitud cambió a: " + estadoLabel.toUpperCase() + ".");
    lineas.push("");
    if (tipo) lineas.push("Tipo: " + tipo);
    if (data.documento) lineas.push("Documento: " + data.documento);
    if (data.detalle) lineas.push("Detalle: " + data.detalle);
    if (data.revisadoPor) lineas.push("Revisado por: " + data.revisadoPor);
    if (data.soporteUrl) lineas.push("Soporte: " + data.soporteUrl);
    lineas.push("");
    lineas.push("Si tienes dudas, responde a este correo o escribe al área administrativa.");
    lineas.push("");
    lineas.push("— " + REMITENTE_NOMBRE);

    var cuerpo = lineas.join("\n");

    MailApp.sendEmail({
      to: to,
      subject: asunto,
      body: cuerpo,
      name: REMITENTE_NOMBRE,
      htmlBody: _html(persona, estadoLabel, tipo, data)
    });

    return _json({ ok: true });
  } catch (err) {
    return _json({ ok: false, error: String(err) });
  }
}

// Prueba rápida en el navegador: abre la URL /exec y debe responder "ok".
function doGet() {
  return _json({ ok: true, service: "notificaciones-musicala" });
}

function _html(persona, estadoLabel, tipo, data) {
  var fila = function (k, v) {
    return v ? '<tr><td style="padding:4px 12px 4px 0;color:#6b7280">' + k +
      '</td><td style="padding:4px 0"><b>' + _esc(v) + "</b></td></tr>" : "";
  };
  return '' +
    '<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#111;line-height:1.5">' +
      "<p>Hola" + (persona ? " " + _esc(persona) : "") + ",</p>" +
      "<p>El estado de tu solicitud cambió a " +
        '<b style="color:#7c3aed">' + _esc(estadoLabel) + "</b>.</p>" +
      "<table>" +
        fila("Tipo", tipo) +
        fila("Documento", data.documento) +
        fila("Detalle", data.detalle) +
        fila("Revisado por", data.revisadoPor) +
      "</table>" +
      (data.soporteUrl ? '<p><a href="' + _esc(data.soporteUrl) + '">Ver soporte</a></p>' : "") +
      '<p style="color:#6b7280;font-size:12px">Si tienes dudas, responde a este correo.<br>— ' +
        _esc(REMITENTE_NOMBRE) + "</p>" +
    "</div>";
}

function _esc(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function _json(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
