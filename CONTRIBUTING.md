# Cómo contribuir

Gracias por querer mejorar Video Editor. El idioma principal del proyecto es el
español. Los issues y los pull requests también se aceptan en inglés.

## Antes de empezar

- Si encontraste un fallo, abre un issue con los pasos, lo que esperabas y lo
  que pasó. Un proyecto guardado (`.json`) que lo reproduzca ayuda mucho. Si
  quieres, quita antes las rutas de tus medios.
- Si quieres proponer una función nueva, abre un issue antes de escribir código
  para acordar primero el enfoque.

## Preparar el entorno

```bash
npm install
npm run dev
```

Hace falta Windows 10 u 11 y Node.js 22.12.0 o posterior. El proyecto se desarrolla
y se prueba solo en Windows.

## Reglas del código

- Cada edición es una transformación inmutable de `ProjectDocument`, en
  `src/shared/document/ops.ts`, con sus pruebas unitarias al lado.
- Una propiedad nueva de un clip tiene que entrar en los dos motores: la vista
  previa (`src/renderer/src/player/PlaybackController.ts`) y la exportación
  (`src/main/ffmpeg/compile.ts`), además de su panel en la interfaz.
- Todo lo que la interfaz puede hacer debe poder hacerse también desde la API
  para agentes (`src/main/agent/agent-api.ts` y
  `src/renderer/src/agent/bridge.ts`) y quedar documentado en `AGENTS.md`.
- Los textos de la interfaz van en español y siguen `docs/interfaz.md`. Los
  mensajes de la API, `AGENTS.md` y los comentarios del código van en inglés.

## Antes de abrir un pull request

```bash
npm run typecheck
npm test
npm run test:electron   # si cambiaste la interfaz o el proceso principal
```

Los tres tienen que pasar. Describe qué cambiaste y cómo lo probaste. Cada pull
request trata un solo tema.

## Licencia

Al contribuir aceptas que tu aportación se publique con la licencia MIT de
este proyecto.
