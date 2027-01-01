# Etiquetas de Tailscale

Regla única para todos los clientes. La política con los clientes reales no va en este repositorio (es público): se guarda en la consola de Tailscale.

| Etiqueta | Para qué equipo |
|---|---|
| `tag:<cliente>-srv` | Servidores que están en lo del cliente |
| `tag:<cliente>-nube` | VPS del cliente donde se guardan los respaldos |
| sin etiqueta | Notebooks y celulares: entran con el usuario de la persona |

`<cliente>` va en minúscula, sin espacios ni tildes, y no se cambia más.

## Quién llega a quién

- Cenas IT (`group:cenas`, los usuarios de sus técnicos) llega a todos los equipos etiquetados, solo por estos puertos TCP más ping:
  - A todos: 22, 80, 81, 443, 8080, 8081, 8443, 9000, 9001 y 9443.
  - A los `-srv` (Windows), además: 389, 445, 3389 (también UDP) y 5900.
- `-srv` llega solo a la `-nube` de su mismo cliente, por el puerto del respaldo (RustFS: 9000) y ping (lo usa `kopia-report`).
- `-nube` no inicia conexiones hacia nadie.
- Nadie llega a equipos de otro cliente.

## Cliente nuevo

Agregar en la política (Access controls):

```jsonc
// tagOwners
"tag:cliente-srv":  ["autogroup:owner", "autogroup:admin"],
"tag:cliente-nube": ["autogroup:owner", "autogroup:admin"],

// grants
{ "src": ["tag:cliente-srv"], "dst": ["tag:cliente-nube"], "ip": ["tcp:9000", "icmp:*"] },

// Sumar las dos etiquetas al "dst" de las reglas de group:cenas (la de Windows, solo -srv)

// tests: si no se cumple, Tailscale no deja guardar
{ "src": "tag:cliente-srv", "accept": ["tag:cliente-nube:9000"], "deny": ["tag:cliente-nube:22", "tag:otro-nube:9000", "tag:otro-srv:3389"] },
```

Después, en Machines: etiquetar el equipo **y** desactivar el vencimiento de la clave. Etiquetar un equipo que ya estaba en la red no cambia su vencimiento.

## Una persona del cliente que entra por Escritorio remoto

Su notebook y su celular van sin etiqueta. Se la agrega a un grupo y el grupo llega solo a RDP:

```jsonc
// groups
"group:cliente-remoto": ["persona@ejemplo.com"],

// grants
{ "src": ["group:cliente-remoto"], "dst": ["tag:cliente-srv"], "ip": ["tcp:3389", "udp:3389"] },
```

Conviene que la persona sea *Member* de la red: un Admin u Owner puede cambiar la política.

## Firewall del proveedor (UpCloud)

Las etiquetas limitan lo que entra por Tailscale; por la IP pública manda el firewall de UpCloud. Van juntos: todo lo que se pasa a Tailscale se cierra ahí. También frena los puertos que publica Docker, que se saltean `ufw`.

Reglas de **entrada**, en este orden, y al final **Default: drop**. La salida queda en *accept*.

| Protocolo | Puerto | Desde | Para qué |
|---|---|---|---|
| TCP | 80 y 443 (destino) | cualquiera | Solo si publica sitios |
| UDP | 41641 (destino) | cualquiera | Tailscale directo. Sin esto anda, pero por un servidor intermedio y más lento |
| UDP | 53 (**origen**) | DNS de UpCloud (los muestra `resolvectl status`) | Respuestas de DNS |
| UDP | 123 (**origen**) | cualquiera | Respuestas de la hora (NTP) |
| TCP | el que haga falta | solo la IP del otro servidor | Proxy o monitoreo que entra desde otro equipo |

- El firewall de UpCloud (*Public & Utility*) **no recuerda conexiones**: las respuestas TCP pasan, las UDP no. Sin la regla de DNS, el servidor se queda sin resolver nombres.
- También filtra la red *Utility* (10.x). Si otro servidor entra por ahí, lleva su regla.
- **No se abren** a Internet: 22, 81, 3389, 5432, 8080, 9000, 9001, 9443.
- Las bases administradas de UpCloud tienen su propia lista de IP permitidas, aparte.

Orden para no quedarse afuera:

1. Tailscale andando, etiqueta puesta y vencimiento desactivado.
2. Entrar por SSH con la IP de Tailscale y dejar esa ventana abierta.
3. Cargar las reglas y activar el firewall.
4. Probar en otra ventana: SSH por Tailscale, `getent hosts google.com`, `apt-get update` y los sitios que publica.
5. Si algo falla: la consola web de UpCloud, o desactivar el firewall desde el panel.

Lo de cada servidor (qué puertos usa y desde dónde) va en su nota interna del portal, no acá.

## Cuidados

- Con la regla inicial "todos con todos" puesta, las etiquetas no limitan nada: hay que sacarla.
- Un acceso extra (otro puerto, una persona del cliente) se agrega como un `grant` aparte con un comentario que diga para qué es.
- Un equipo etiquetado deja de pertenecer al usuario que lo conectó: no etiquetar notebooks.
