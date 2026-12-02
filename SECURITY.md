# Seguridad

## Qué puede hacer la API para agentes

Mientras el editor está abierto sirve una API HTTP en `127.0.0.1:7899` (o en el
puerto de `VIDEO_EDITOR_AGENT_PORT`). La API existe para que un programa de tu
propia computadora edite tu video. Ten en cuenta lo siguiente:

- Escucha solo en la dirección local. Otros equipos de tu red no pueden
  alcanzarla.
- Comprueba la cabecera `Host` y rechaza las peticiones cuyo `Origin` no sea
  local, así que una página web que visites no puede llamarla desde tu
  navegador.
- No tiene contraseña. Cualquier programa que corra con tu usuario puede
  llamarla mientras el editor está abierto.
- Quien la llama puede importar medios de cualquier ruta que tu usuario pueda
  leer, y exportar o guardar proyectos en cualquier ruta donde pueda escribir.
  La exportación se niega a escribir encima de un medio de origen del propio
  proyecto.

Usa el editor solo con agentes y scripts en los que confíes, igual que con
cualquier herramienta que pueda tocar tus archivos. No reenvíes ni expongas el
puerto a una red.

## Cómo reportar una vulnerabilidad

Reporta los problemas de seguridad en privado, desde **Security ▸ Report a
vulnerability** en el repositorio de GitHub, y no en un issue público. Incluye
la versión o el commit, los pasos para reproducirlo y qué consigue un atacante.
Recibirás respuesta en cuanto se lea el reporte; es un proyecto pequeño, sin un
plazo de respuesta garantizado. Puedes escribir en español o en inglés.
