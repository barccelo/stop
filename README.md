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
- La letra elegida se conserva al entrar alguien, incluso durante una ronda. Solo el anfitrión puede cambiarla durante el juego sin borrar respuestas ni rondas anteriores.
- Se puede hacer STOP con casillas vacías tras confirmarlo. Al abrir la revisión se comparte una única versión compacta de las respuestas de cada jugador, sin transmitir trazos mientras escribe. En la revisión, las respuestas de todos son la vista principal. Cada jugador puntúa su respuesta con 0, 50 o 100 y todos ven el color al instante, incluso antes de terminar las demás categorías. Se puede ampliar cualquier respuesta. La puntuación se guarda automáticamente al completar las categorías; las coincidencias no determinan puntos.
- Al puntuar en línea, el candado está cerrado por defecto: solo el anfitrión cambia la categoría y los demás lo siguen. El anfitrión puede abrir el candado para que cada participante navegue libremente; al cerrarlo de nuevo, todos vuelven a la categoría del anfitrión. El candado no bloquea la asignación de puntos.
- En la puntuación, desliza hacia la izquierda para avanzar y hacia la derecha para retroceder. Con el candado cerrado solo navega el anfitrión; abierto, cada jugador navega por su cuenta. La fila de categorías mantiene su desplazamiento horizontal y los botones de puntuación conservan sus toques.
- El marcador conserva las rondas y se desplaza horizontalmente sin estrechar la columna de nombres. Los datos de respuestas compartidas se eliminan al cerrar o reanudar la ronda.
- WebSockets hibernables, una sala por Durable Object SQLite, sin D1, sin polling, sin cron, sin transmisión de trazos. Una alarma única elimina la sala a las 12 horas; el cierre del anfitrión la elimina antes. Hasta 20 jugadores y 30 rondas.
- El servidor está en `worker/index.mjs`, proyecto Cloudflare `stop-online`. Para desplegar con una sesión Wrangler autorizada: desde `worker/`, `npx wrangler deploy`. El frontend usa `wss://stop-online.mbckp-at.workers.dev/room/`. Web y APK de Games empaquetan los mismos archivos estáticos.
- La partida local conserva `stop-hand-v1`; la sala utiliza almacenamiento separado y reanuda la misma sesión después de una recarga. La invitación no incluye la credencial del anfitrión.

## Pruebas

Ejecuta `node --test tests/room.test.mjs` para probar reglas, letras, permisos y serialización. La prueba de navegador en `tests/ui.cjs` usa Playwright y Chrome; define `CHROME_BIN` si no está en `/usr/bin/google-chrome`.

### Invitaciones y activación de anfitrión

Los enlaces con `?room=CODIGO` solo permiten entrar a esa sala. Para crear salas,
el navegador o la app Games debe activarse una vez con un enlace privado de
un solo uso. La activación guarda una credencial firmada en el almacenamiento
local del navegador o de la app; no hay contraseñas que escribir. Las invitaciones
de sala nunca contienen esa credencial. El secreto `HOST_ACCESS_SECRET` del
Worker firma las activaciones y credenciales; rotarlo revoca todas las activaciones.
Los enlaces de activación se emiten fuera del sitio, tienen caducidad y se consumen
una sola vez. Sin el secreto configurado, la creación queda deshabilitada.
Los invitados pueden hacer STOP con todas sus casillas completas; solo el
anfitrión puede hacerlo con vacías.
