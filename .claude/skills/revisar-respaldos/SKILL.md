---
name: revisar-respaldos
description: Revisa los respaldos de todos los clientes (o de uno) en el Service Catalog y dice solo lo que está mal, por qué y qué hacer. Usar cuando el usuario pregunte "cómo salieron los respaldos", "revisá los backups", "qué falló anoche", "cómo está <cliente>", "me llegó una alerta de backup", o quiera repasar los tickets de respaldo abiertos.
---

# Revisar respaldos

Solo lectura: no cambiar registros, tickets ni equipos en esta revisión. Si hace falta corregir algo, proponerlo al final.

## 1. Traer los datos

Correr entero [`problemas.sql`](problemas.sql) con la herramienta de SQL de Supabase. Si preguntan por un cliente, agregar `where cliente ilike '%…%'` antes del `order by` final. La columna `ahora` da la hora de Uruguay: usarla para hablar de "anoche" o "hoy".

| `tipo` | Qué significa |
|---|---|
| ticket abierto | Ya lo sabe el usuario: decir si sigue siendo cierto o si se cierra solo |
| última corrida failed / warning | Ver el detalle antes de decir "falló" (punto 2) |
| atrasado | Tendría que haber corrido y no llegó nada |
| servicio sin copia | Todo el servicio está callado: pensar en el equipo, la conexión o el script |
| destino que falla | El resumen puede salir bien hoy y un disco estar fallando seguido: casi siempre falta espacio |
| tamaño raro | Menos de la mitad de lo normal: ¿origen sin montar?, ¿copia incremental? |
| mismo trabajo en dos servicios | El script informa al servicio equivocado, o quedaron registros de antes de corregirlo |
| bien | Solo para el conteo final |

## 2. Entender cada problema antes de contarlo

Mirar las últimas 10 corridas del trabajo (`service_backups` por `service_id` y `job_name`, orden `backed_up_at desc`) para distinguir una falla suelta de una que se repite.

- **Archivos abiertos** (`errors=1`, `errors=2`, "está siendo utilizado por otro proceso"): la copia se hizo, salvo esos archivos. Es advertencia. Nombrar los archivos si figuran: un `FOXUSER` no importa, la base de datos sí.
- **Veeam informa a la mañana siguiente:** la corrida de hoy al mediodía puede llegar recién a las 07:00 de mañana. No es atraso.
- **Trabajos semanales o mensuales:** el ticket sigue abierto hasta la próxima corrida. Decir cuándo toca.
- **Un trabajo que falló y no volvió a correr** en varios días: preguntar si se dio de baja, no darlo por resuelto.
- **"No llegó":** buscar primero si entró en otro servicio, después el último `update-scripts` y `system-health` del equipo en `service_heartbeats`.
- **Copia buena en otro lado:** decir si ese mismo dato tiene otro respaldo sano. Es lo que define la urgencia.

Las reglas de alertas, horas y frecuencias están en `CLAUDE.md`. Si la causa es una suposición, decirlo y dar el comando para confirmarla.

## 3. Contarlo

Corto y en este orden:

1. **Una frase con el resultado:** "Todo bien salvo 2 cosas" o "Hay una copia que preocupa".
2. **Lo que hay que atender**, de más a menos urgente: cliente, qué pasa, desde cuándo, si hay otra copia sana y qué hacer (con el comando listo).
3. **Lo que se arregla solo**, en una línea cada uno y con cuándo.
4. **El resto**, solo el número: "Los otros 39 trabajos, bien".

Juntar en un solo punto las filas que son el mismo problema (el ticket, la última corrida y el destino suelen ser lo mismo contado tres veces). No listar lo que está bien ni pegar la salida cruda.
