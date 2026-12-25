# Ajedrez

**[Jugar al ajedrez](https://jorgeslope73-debug.github.io/jorge/)**

Partidas para dos personas en el mismo dispositivo o por internet. El navegador guarda la partida local para poder continuarla después.

Para jugar en red, pulsa **Crear partida en red**, abre **Compartir partida** y envía el enlace a tu rival. El anfitrión juega con blancas y valida las jugadas. La partida en red dura mientras el anfitrión mantenga abierta su pestaña. PeerJS Cloud ayuda a establecer la conexión WebRTC entre ambos navegadores.

Selecciona una pieza y después una casilla marcada. Con el teclado, usa las flechas para recorrer el tablero y `Enter` para seleccionar.

## Desarrollo

Ejecuta `npm ci` y `npm run dev`. Para actualizar la versión de GitHub Pages, ejecuta `npm run pages` y sube a `main` los cambios de `index.html` y `assets/` junto con el código fuente.
