# STOP

Aplicación móvil para jugar STOP con escritura con el dedo o teclado, categorías Normal y Alizabeth, revisión individual y general, y puntuación por rondas.

## Uso

Sirve esta carpeta con cualquier servidor estático. `index.html` carga `app.js` y las cuatro hojas de estilo de la misma carpeta. No requiere instalación de dependencias ni compilación.

## Procedencia

Copia íntegra de los seis archivos publicados en STOP, recuperados del código fuente original, commit `044c566fffef154546d8e7b354978b76cd2d054f`.

Los datos de las partidas se guardan en el navegador con la clave `stop-hand-v1`. Cada dominio conserva sus propios datos.

## STOP en línea

- `online.html`: crear sala o unirse con nombre y código de ocho caracteres. El enlace de invitación abre directamente la sala.
- El anfitrión elige la letra, inicia, pausa, reanuda (sin borrar las respuestas), abre la revisión, cierra rondas y cierra la sala.
- Todos pueden indicar STOP cuando completen sus categorías. Se pueden reanudar rondas detenidas y anular sus puntos provisionales.
- Cada jugador escribe y puntúa en su propio dispositivo; solo se sincronizan las categorías, letra, estados, nombres y total enviado. La revisión de palabras se acuerda entre jugadores. El marcador muestra cada ronda y los totales.
- WebSockets hibernables, una sala por Durable Object SQLite, sin D1, sin polling, sin cron, sin transmisión de trazos. Una alarma única elimina la sala a las 12 horas; el cierre del anfitrión la elimina antes. Hasta 20 jugadores y 30 rondas.
- El servidor está en `worker/index.mjs`, proyecto Cloudflare `stop-online`. Para desplegar con una sesión Wrangler autorizada: desde `worker/`, `npx wrangler deploy`. El frontend usa `wss://stop-online.mbckp-at.workers.dev/room/`. Web y APK de Games empaquetan los mismos archivos estáticos.
- La partida local conserva `stop-hand-v1`; la sala utiliza almacenamiento separado y reanuda la misma sesión después de una recarga. La invitación no incluye la credencial del anfitrión.
