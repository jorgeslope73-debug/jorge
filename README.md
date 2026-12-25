# Ajedrez

**[Jugar al ajedrez](https://jorgeslope73-debug.github.io/jorge/)**

Partidas en red para dos personas, con chat durante el juego.

Pulsa **Crear partida en red** y luego **Compartir partida**. Puedes mandar el enlace por WhatsApp, copiarlo o enseñar el código QR a tu rival para que lo escanee. En una partida nueva el anfitrión juega con blancas. La conexión dura mientras mantenga su pestaña abierta. Para iniciar otra partida simultánea, abre el juego en otra pestaña. PeerJS Cloud ayuda a establecer la conexión WebRTC entre ambos navegadores.

Para hacer una pausa, pulsa **Guardar partida** o **Salir → Guardar y salir**. Desde la pantalla de inicio, entra en **Partidas guardadas → Continuar** y envía el nuevo enlace a tu rival. Cualquiera de los jugadores puede guardar y retomar la partida; conserva las piezas, los movimientos y el turno. Las partidas se guardan en el navegador de ese dispositivo, no en la nube; el chat no se guarda.

El tablero y las piezas se representan en 3D con WebGL, sombras y animaciones. Si el navegador no admite WebGL, se conserva automáticamente el tablero 2D.

Selecciona una pieza y después una casilla marcada. Con el teclado, usa las flechas para recorrer el tablero y `Enter` para seleccionar.

## Desarrollo

Ejecuta `npm ci` y `npm run dev`. Para actualizar la versión de GitHub Pages, ejecuta `npm run pages` y sube a `main` los cambios de `index.html` y `assets/` junto con el código fuente.
