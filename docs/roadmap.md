# Roadmap — Service Catalog

Lo que falta hacer, por área. Lo terminado está abajo, en "Hecho".

---

## 🟡 Para publicar

Cambios que están en `claude/security-rls-review-4ptzlh` y necesitan merge a `main` y deploy.

- [ ] Web: `docker compose up -d --build client-manager` (pestaña Referencias, Actualizaciones en Telemetría, chips "Ticket TT", frecuencia por job)
- [ ] Funciones: `supabase functions deploy client-weekly-digest backup-alert-digest weekly-digest send-notification-change submit-acl-review license-reminder email-preferences send-welcome ingest-backup ingest-heartbeat sync-script-versions`
- [ ] Scripts: los equipos los bajan solos de `main` cada 48 h. Para verlos en Telemetría → Actualizaciones, correr una vez `update-scripts` a mano en cada equipo (dos veces: la primera se actualiza, la segunda reporta).

---

## 📅 Enero 2027

### Semana 1–2: datos que todavía no cruzamos
Prioridad: 5, 7 y 2 (bajo costo, evitan los problemas más caros).

**Seguridad y riesgo**
- [ ] 1. Parches pendientes (Endpoint Central) y reinicio pendiente (`system-health`) por equipo en Infraestructura → PC.
- [ ] 2. Cuentas del NAS (reporte de usuarios del OMV) × cuentas de M365 con licencia: gente que se fue y sigue con acceso al NAS.
- [ ] 3. Antivirus del agente × licencia de antivirus × ManageEngine: PCs sin antivirus, con otro distinto al contratado o con Defender apagado.
- [ ] 4. Equipo nuevo en la red (MAC que el router ve por primera vez y no es de nadie conocido): aviso en el resumen diario.

**Respaldos**
- [ ] 5. Carpetas compartidas del OMV × respaldos: qué carpeta no entra en ningún respaldo (ej. `envio_correo`, `home_usuarios`).
- [ ] 6. Disco con errores × qué vive en él (VMs, réplicas, carpetas): la alerta dice qué está en riesgo (ej. disco D de Regional → réplica de KORE y de SQL).
- [ ] 7. Espacio de los destinos de respaldo × crecimiento: aviso de "se llena en N semanas" (Respaldo-C se llenó sin aviso el 06/12/2026).

**Red**
- [ ] 8. Clientes de Wi-Fi × usuario de la PC × horario: equipos personales o conectados fuera de hora.
- [ ] 9. VPN × uso real: peers de WireGuard que nunca conectan y usuarios PPTP/L2TP sin sesiones en 90 días (bajas).
- [ ] 10. Equipos importantes (servidores, NVR, impresoras) sin reserva en el DHCP.

**Costos y licencias**
- [ ] 11. Por cliente: licencias pagadas vs usadas, y horas de tickets automáticos por servicio.
- [ ] 12. Escritorio Remoto (Regional, 17 licencias): que el script de los servidores informe los usuarios que se conectan, para contarlas.

### Tarea global: pasar las PCs a Windows 11
Windows 10 dejó de recibir actualizaciones de seguridad en octubre de 2025.
- [ ] `device-report`: informar si la PC puede pasar a Windows 11 (TPM 2.0, Secure Boot, procesador de la lista de
      Microsoft: Intel 8ª gen / Ryzen 2000 en adelante, RAM ≥ 8 GB, disco ≥ 64 GB) y el motivo si no puede.
- [ ] Vista por cliente en Infraestructura → PC / inventario: ya en Windows 11 · lista para actualizar · necesita algo
      (activar TPM/Secure Boot en el BIOS, más RAM) · no compatible (cambiar el equipo).
- [ ] Actualizar con Endpoint Central (Feature Update de Windows 11) por grupos: piloto de 1–2 PCs, después el resto,
      fuera de horario. Antes: respaldo del perfil y chequear programas viejos (ej. Office 2010).
- [ ] Para el cliente: en "Tus equipos", cuántos están en Windows 11 y cuántos falta pasar (y cuáles hay que cambiar).

### Semana 3–4: nomenclatura
- [ ] Acordar el criterio (borrador):
  - Código de cliente de 3 letras (CRZ, REG, RMI, CAR, ECH, PGG, GIS, AVZ…); nombres de Windows de 15 caracteres como máximo (NetBIOS); sin nombres de personas; mayúsculas, guiones, sin tildes.
  - PC/notebook `CLI-PC-AREANN` / `CLI-NB-AREANN` · host físico `CLI-HVNN` · VM/servidor `CLI-SRV-ROL` · VPS `CLI-VPS-ROL` · router/AP/switch `CLI-RTR-SITIO`, `CLI-AP-LUGAR`, `CLI-SW-LUGAR` · impresora/NVR `CLI-IMP-LUGAR`, `CLI-NVR`.
  - Portal: nombre del servicio = hostname; `business_name` = nombre amigable para el cliente. Respaldos: `Frecuencia · Origen → Destino`. Comentario del lease del DHCP = hostname.
  - VPS: `/opt/<cliente>/<app>/` con `docker-compose.yml`, `.env` y `data/`.
- [ ] Marcar en Infraestructura → PC los nombres fuera de criterio, con el nombre sugerido (renombrar de a poco; el historial sigue por la MAC).

---

## 🌐 Topología de red

- [ ] Activar SNMP en los 5 switches Omada de RBUY y sumarlos al mapa
- [ ] Detección de loops (eventos RSTP) como alerta

## 📶 Reportes de red al cliente

- [ ] **Google Wifi / Nest Wifi** — no tiene API local. Opción: modo bridge detrás del router del cliente (MikroTik/UDM) para que ese router vea los equipos por DHCP.
- [ ] **Inventario desde Zoho/ManageEngine Endpoint Central** — dos caminos:
  - Distribuir `device-report.ps1` (v2) como Custom Script de tipo **User** al iniciar sesión (trae M365, usuario NAS y Office).
  - Leer por API el inventario que ya junta el agente y cargarlo en `device_reports` (sin tocar las PCs; no trae M365 ni NAS).
- [ ] Definir un servicio "Inventario de equipos" por cliente (su ingest secret va en el script distribuido).
- [ ] **Informe mensual automático** en PDF para el cliente: servicios, backups, accesos SMB, Wi-Fi, mapa de red e inventario.

## 💾 Backups

- [ ] Scripts pre/post-snapshot para Veeam Agent (apagar servicios, respaldar, volver a levantar) en los hosts de VMs.
- [ ] Revisar la revisión de carpeta de RMI: apunta a `C:\Respaldos` (debería ser `K:\Respaldo-RMI`).

## 🔐 Portal de login

- [ ] Integrar `PlatformLoginLanding` (diseñado, todavía no está en `src/`): `supportEmail` = `info@cenas.uy` y `onLogin` con Supabase Auth.

## 🛠️ Infraestructura interna

- [ ] **Stirling PDF** — activar login (`DOCKER_ENABLE_SECURITY=true`, `SECURITY_ENABLELOGIN=true`), cambiar la contraseña por defecto y dejarlo detrás de NPM (red `npm_default`).

## 🧰 Skills de Claude

- [ ] "Deploy pendiente": junta lo que falta publicar de la rama (funciones, migraciones, web, scripts).
- [x] `revisar-respaldos`: revisa los backups de todos los clientes y dice solo lo que está mal.
- [ ] "Diagnóstico": heartbeats y alertas de un cliente (los backups ya los cubre `revisar-respaldos`).

---

## ✅ Hecho

**Notificaciones y resúmenes**
- Centro de Notificaciones con contactos, frecuencias, tracking de aperturas y clics (`resend-webhook`, `email_opens`), mail de bienvenida (`send-welcome`), vista previa por versión y pestaña "Próximos envíos".
- Auditoría de todos los mails: SMART en el resumen, chips de salud, recordatorio de licencias (filtraba por una columna inexistente), preferencias del portal (`daily` → `all`, opción mensual), link al portal con `/share/<token>`.
- Página **Referencias** en el portal del cliente y link "¿Qué significa cada estado?" en los resúmenes.

**Alertas y Task Tracker**
- `sync-alert-tickets`: una tarea en Task Tracker por alerta de "Para hoy" (backup fallido/vencido, dejó de reportar, servicio caído) que se cierra sola con una nota cuando la alerta desaparece. Endpoint `POST /api/tasks/:id/resolve` en Task Tracker.
- Frecuencia esperada por servicio (diario, días hábiles, semanal, mensual) y por job dentro del servicio.

**Topología de red**
- Mapa con React Flow, tablas `net_devices`, `net_links`, `net_edges`, `net_layout_overrides`, `net_custom_nodes`; `ingest-net-topology` con `net-topology-report.rsc`; los servicios absorben los equipos descubiertos por MAC/IP.

**Scripts**
- Auto-actualizador que reporta al portal y vista Telemetría → Actualizaciones (al día / se actualiza solo / push manual).
- Veeam Agent: un solo registro por reintento, sin reenvíos al cortarse. Cobian: lectura del log UTF-16 y corridas pasada la medianoche. AnyDesk ID en todos los equipos. Umbral de temperatura propio para NVMe.
- Wi-Fi: MikroTik (`mk-wifi-report.sh` + importador), TP-Link Deco, UniFi.
