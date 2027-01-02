# Service Catalog

Portal de gestión de clientes de Cenas IT (ISO/IEC 20000): React 18 + Vite + Tailwind + Supabase. Los equipos de los clientes informan con scripts (`scripts/`) a funciones de Supabase (`ingest-*`), y con eso se arman el panel interno, el portal del cliente y los tickets en TaskTracker.

**Este repositorio es público.** Nada de claves, nombres de clientes, IPs públicas ni datos de sus redes en código, commits o documentos. Eso va en el portal (notas internas del servicio) o en el `config.ps1` / `.env` de cada equipo.

## Cómo trabajar

- Responder en español rioplatense, corto y práctico. Los comandos, listos para pegar.
- El usuario mergea a `main`. No abrir PR ni pushear a otra rama salvo que lo pida.
- Mirar los datos reales (`service_backups`, `service_heartbeats`, `alert_tickets`) antes de explicar una causa. Si es una suposición, decirlo.
- Las claves las carga el usuario en cada equipo. Nunca pedirlas ni mostrarlas en el chat.
- Antes de borrar algo que no creamos nosotros (carpetas, registros, copias): mostrar qué es, confirmar que hay otra copia buena y pedir el OK.

## Verificar antes de subir

No hay suite de tests. Según lo que se toque:

- **Web:** `npm run build` y `npm run typecheck`. Al 1/1/2027 hay 15 errores de tipos y unos 300 avisos de `npm run lint` viejos: no sumar nuevos.
- **PowerShell:** revisar la sintaxis con el parser y probar la función cambiada con datos parecidos a los reales (`pwsh` en Linux alcanza).
- **Funciones con lógica** (sobre todo `sync-alert-tickets`): simular los casos en memoria antes de publicar.

## Publicar

| Qué | Cómo llega a producción |
|---|---|
| Scripts Windows/Linux | Merge a `main`; cada equipo los baja solo cada 48 h, o a mano con `update-scripts` |
| `config.ps1` | No se pisa: queda como `config.ps1.new`. Quien lo reemplaza entero pierde las variables del equipo |
| MikroTik (`.rsc`) | Se pega a mano en el router. `mk-network-report` se actualiza solo cada semana en los que tienen `mk-update`: un merge a `main` les llega |
| Funciones de Supabase | A mano, una por una, y comparar lo publicado con el repo |
| Migraciones | Archivo en `supabase/migrations/` y aplicarla; no alcanza con el merge |
| Web | El usuario actualiza el contenedor en su VPS |

- Todo cambio en un script sube su `$SCRIPT_VERSION` / `SCRIPT_VERSION`: el actualizador compara por versión.
- `.github/workflows/deploy-functions.yml` publica **todas** las funciones. Antes de volver a usarlo, comparar producción con el repo, y mantener su lista `NO_JWT` igual a lo que está en producción.
- Una función que llaman scripts, webhooks o links públicos puede ir sin verificación de JWT, pero valida su propio secreto o token.

## Qué puede ver el cliente

- Breve: el inicio del portal y el mensual dicen el estado en una frase, lo que está en curso y lo terminado. Nada de listas de trabajos de respaldo ni nombres técnicos; el detalle va plegado.
- Solo datos 100 % confirmados. Lo deducido (IPs, nombres de equipos de red, usuarios de sesión) queda en el panel interno.
- El portal lee con la clave `anon`, columna por columna. Una columna nueva se agrega en `supabase/functions/_shared/shareColumns.ts` **y** en un `GRANT SELECT` de una migración.
- El `payload` de `service_heartbeats` lo puede leer el portal del cliente. Lo interno va en una tabla propia sin permisos para `anon` (ejemplos: `published_services`, los dominios que publica cada servidor; `tailscale_peers`, los equipos que ve por Tailscale, que pueden ser de otros clientes; `legacy_agents`, restos del agente de monitoreo viejo).
- Toda tabla nueva lleva, además de sus políticas, la restrictiva `"segundo factor"` (`mfa_ok()`, ver `20270102210000_segundo_factor.sql`): sin ella, con la contraseña sola se lee aunque el segundo factor esté activado.
- `client_apps` ("Qué corre") se ve en el portal del cliente. Lo que detectan los scripts se muestra solo adentro hasta que alguien lo agrega.
- Las horas (`support_hours`) vienen de TaskTracker y el cliente las ve. Importar historial viejo también cambia lo que ve.

## Respaldos y tickets

- `backed_up_at` es cuándo corrió la copia; `created_at`, cuándo llegó el reporte. Las alertas usan `backed_up_at`.
- `ingest-backup` ignora repetidos (mismo servicio, trabajo y hora). Si un reporte "no llega", ver primero Telemetría → Envíos (`ingest_rejects`: rechazados y repetidos) y si está cargado en otro servicio.
- Cada trabajo tiene su alerta: que uno ande bien no cierra ni tapa la del otro. El nombre del trabajo no lleva cantidades ni fechas, porque cada nombre distinto es un trabajo nuevo.
- Copia que se desactiva a propósito: poner `expected_interval_hours = 87600` en su última corrida. No alerta más, cierra su ticket, no se ve en el portal del cliente y conserva el historial.
- `sync-alert-tickets` corre cada hora y cierra después de 2 chequeos sin alerta.
- Un ticket automático carga 1 h **solo** si la copia buena se corrió a mano (`run_mode = 'manual'`), una sola vez por cliente en 3 h. Todo lo demás cierra sin horas.
- rsnapshot rota moviendo carpetas: con una sola semanal guardada, el día 1 `weekly.0` pasa a ser `monthly.0` y falta hasta el lunes. No es una falla.
- Kopia: hasta 10 archivos sin leer es advertencia, no falla (hasta 9 en los avisos directos: Kopia lista 10 como mucho y ahí pueden ser más).
- TaskTracker es otro repo. Su API permite crear, cerrar, reabrir, anotar y unificar; no permite bajar horas ni borrar.

## Errores que ya cometimos

- **Windows en español:** los números vienen con coma (`14,12 GB`) y los mensajes, traducidos. No asumir punto ni inglés.
- **Fechas:** PowerShell 7 convierte solo las fechas ISO de un JSON y puede correrlas 3 horas. La base guarda UTC; mostrar siempre en `America/Montevideo`.
- **PowerShell 5.1 también tiene que andar:** no usar opciones que solo existen en la 7 (`-AsArray`). En el repo los `.ps1` van en UTF-8 sin BOM; `update-scripts` se lo agrega al instalar.
- **Rutas de Windows como regex** (`Y:\`): escaparlas o comparar literal.
- **Bloques para pegar en la consola:** `} else {` en la misma línea, o envolver todo en `& { ... }`. Pegado línea por línea, el `if` se corta.
- **RouterOS:** los permisos que valen son los de quien ejecuta (el scheduler), no los del script. Y una variable llamada como un campo (`$name`) en un `find where` trae todo.
- **Unidades mapeadas:** una tarea programada no ve `Z:`. Usar la ruta `\\servidor\carpeta`. Tampoco hereda la credencial con la que entró tu ventana (`Get-SmbConnection` la muestra): correrla con el usuario del equipo, no SYSTEM, y guardarle la credencial con `cmdkey /add:servidor /user:… /pass`.
- **Sumar por destino:** si la herramienta da un solo tiempo o tamaño para varios discos, no contarlo una vez por disco.
- **Memoria máxima según el BIOS:** suele quedar corta (un mini PC declara 32 GB y el fabricante admite 64). Antes de decir que un equipo no se puede ampliar o qué módulo comprar, buscar el modelo exacto: un mini PC usa SO-DIMM, no DIMM.

Cuando el usuario corrija algo que se puede repetir, agregar acá una línea con la regla.

## Dónde mirar

- `.claude/skills/alta-cliente/`: alta de clientes y equipos, y configuración de cada herramienta de respaldo.
- `.claude/skills/revisar-respaldos/`: cómo salieron los respaldos de todos los clientes.
- `scripts/README.md` y los README de cada carpeta: instalación de los scripts.
- `docs/tailscale-etiquetas.md`: etiquetas y accesos de Tailscale, igual para todos los clientes.
- `docs/roadmap.md`: pendientes y lo ya hecho.
- Trabajos por pasos con comandos (cortes, mudanzas): Roadmap → Planes. Son `critical_notes` con `kind = 'plan'`; el formato está en `src/lib/plan.ts`. Al cambiar un plan, no destildar lo que el usuario ya marcó. Sin claves.
- Cómo entrar a cada equipo y cómo quedó armado: tabla `critical_notes` (notas internas, las trae el buscador con Ctrl+K). Si cambia algo de eso, actualizar la nota. `services.description` la ve el cliente: no va ahí.
