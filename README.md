# Novedades Nomina - Musicala

App migrada a Firebase. Ya no usa Apps Script ni TSV publicados.

## Flujo de login

- La entrada principal usa Google Auth de `musicala-docentes-hub`.
- Cada pestaña que necesita otro proyecto abre login Google de ese proyecto cuando hace falta:
  - `rip-musicala` para clases RIP.
  - `musicala-admin-hub` para novedades, soportes, resumen y equipo.

## Fuentes

- Novedades: Firestore `musicala-admin-hub/apps/manager-musicala/novedades`.
- Equipo: Firestore `musicala-admin-hub/apps/manager-musicala/empleados`.
- Docentes: Firestore `musicala-docentes-hub`.
- RIP: Firestore `rip-musicala/registro`.
- Admin asistencia/horarios: Firestore `musicala-admin-hub`.
- Soportes de licencias/incapacidades: Storage `musicala-admin-hub/novedades_nomina/{tipo}/{correo}/{archivo}`.

## Storage

Las reglas sugeridas estan en `storage.rules`. Permiten a usuarios autenticados con Google en el proyecto admin subir solo PDF o imagenes de maximo 10 MB para:

- `novedades_nomina/incapacidades/...`
- `novedades_nomina/licencias_remuneradas/...`
- `novedades_nomina/licencias_no_remuneradas/...`

Publica `storage.rules` en Firebase Console -> Storage -> Rules del proyecto `musicala-admin-hub`.

## Firestore Rules

Las reglas sugeridas estan en `firestore.rules`. Publicalas en Firebase Console -> Firestore Database -> Rules del proyecto `musicala-admin-hub` para permitir guardar novedades en:

- `apps/manager-musicala/novedades_nomina`
- `apps/manager-musicala/empleados`

## Archivos principales

- `index.html`
- `styles.css`
- `app.js`
- `firebase.js`
- `permisos.js`
- `equipo.js`
- `asistencia.js`
- `rip.js`
- `nomina.js`
- `config.json`
