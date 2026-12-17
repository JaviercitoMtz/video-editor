<img src="docs/images/icon.png" alt="Icono de Video Editor" width="96">

# Video Editor

Un editor de video de escritorio, gratis y de código abierto, que los agentes de IA pueden manejar. Hecho por [MTZ Studios](https://mtzstudios.dev).

**[⬇ Descargar para Windows](https://github.com/JaviercitoMtz/video-editor/releases/latest)** · [Cómo instalarlo](#instalación) · [Read in English](README.en.md)

![Modo Revisión: cada clip que puso un agente espera a que el dueño lo acepte](docs/images/review-mode.png)

Video Editor es un editor con línea de tiempo de varias pistas para Windows (Electron + React + FFmpeg). Mientras está abierto sirve una API HTTP en `http://127.0.0.1:7899`, así que Claude Code, Codex o cualquier script pueden leer la línea de tiempo, mandar ediciones y comprobar el resultado. Puedes deshacer las ediciones de la línea de tiempo de una tanda con Ctrl+Z. Los medios importados quedan en la biblioteca. Los clips que añade un agente se identifican en el panel Revisión para que decidas cuáles conservar.

Todo corre en tu computadora. No hay cuenta, ni servicio en la nube, ni suscripción.

## Qué hace

- **Edición en línea de tiempo.** Pistas de video, voz, sonidos, música, textos y efectos. Dividir, recortar, borrar cerrando el hueco, velocidad, fotogramas clave, fundidos encadenados, fundidos de entrada y salida, encuadre de la fuente, cuadros congelados y colores sólidos.
- **Textos y subtítulos.** Cuatro plantillas de títulos, transcripción local con Whisper y tiempos por palabra, siete estilos de subtítulo y seis fuentes incluidas. Importa y exporta SRT o WebVTT desde **Textos ▸ Subtítulos**. Los archivos conservan texto y tiempos. El estilo queda en el proyecto.
- **Pegar atributos.** Copia un clip con Ctrl+C, selecciona otros del mismo tipo y pulsa Ctrl+Alt+V para elegir qué ajustes repetir. Los fotogramas clave se adaptan a la duración de cada destino.
- **Corte de silencios.** Una sola llamada detecta las pausas y las borra en todas las pistas, con un fundido y un sonido opcionales en cada corte.
- **Efectos.** Sacudida, zooms, pulso, balanceo, giro, glitch, desenfoque, destello, viñeta, blanco y negro, sepia, negativo y fundido a negro. Usa Ctrl+K para buscar un efecto o título por nombre y añadirlo en el cabezal.
- **Editar por transcripción.** En Textos ▸ Subtítulos, busca una frase, selecciona palabras con Mayús y las flechas y escucha el empalme antes de cortar. El corte ajusta todas las pistas de la secuencia y se deshace con Ctrl+Z. Si faltan tiempos de palabra fiables, selecciona segmentos completos.
- **Seguir sujeto.** Ancla un texto, un gráfico superpuesto o una zona de censura a un detalle con contraste. Revisa las muestras antes de aplicar el seguimiento. Puedes corregir la trayectoria a mano. El desenfoque y el pixelado admiten rectángulos y elipses.
- **Multicámara.** Selecciona vídeos en pistas distintas y abre Estructura (Alt+6). Sincroniza de dos a nueve cámaras por sonido o ajusta los desfases. Con el foco en el monitor, pulsa 1–9 para cambiar de toma mientras reproduces. El audio vinculado cambia con la toma.
- **Probar MP4.** Comprueba LUT, estabilización y mezcla con el motor de exportación. La prueba dura hasta seis segundos alrededor del cabezal o hasta quince entre las marcas I y O. También puedes abrir las cuatro herramientas desde Ctrl+K.
- **Exportación.** Con FFmpeg, en x264 o NVENC, y un comando que renderiza sin abrir el editor.
- **API para agentes.** Simulación de órdenes, control de revisión y secuencia, claves de idempotencia, puntos de control con nombre, trabajos en segundo plano con progreso y verificación del proyecto y del render.

La interfaz y la documentación del proyecto están en español. La API, sus mensajes de error y [`AGENTS.md`](AGENTS.md) están en inglés, porque es lo que leen los agentes.

**Al volver a exportar proyectos anteriores.** Destello sigue la curva de brillo del visor y la separación de canales de Interferencia RGB coincide con la dirección de la vista previa. Revisa esos dos efectos si necesitas reproducir un MP4 antiguo. El proyecto guardado conserva sus parámetros.

## Úsalo con un agente de IA

1. Abre el editor (`npm run dev`, o la app instalada).
2. Dale a tu agente el archivo [`AGENTS.md`](AGENTS.md). Claude Code y Codex lo leen solos cuando trabajan dentro de este repositorio. Si tu agente trabaja en otra carpeta, copia el archivo a su proyecto o pégalo en la conversación.
3. Pide la edición con tus palabras, por ejemplo «importa `C:/videos/toma1.mp4`, quita los silencios y ponle subtítulos en español».

Comprueba que la API responde:

```bash
curl -s http://127.0.0.1:7899/ping
# {"ok":true,"app":"video-editor","version":2}
```

Una edición pequeña, enviada como una sola tanda que se deshace de un golpe:

```bash
curl -s -X POST http://127.0.0.1:7899/command -H "Content-Type: application/json" -d '{
  "commands": [
    { "op": "addText", "template": "headline", "text": "HOLA", "at": 1.5, "duration": 2 },
    { "op": "addEffect", "type": "sepia", "at": 1.5, "duration": 2 }
  ]
}'
```

`GET /capabilities` enumera los campos de cada orden, los efectos y los estilos disponibles. Antes de editar un proyecto abierto, lee `/doc`, simula el lote en `/command/preview` y envía `expectedRevision` y `expectedSequenceId` al aplicarlo. La referencia completa es [`AGENTS.md`](AGENTS.md).

![Censura de una zona directamente sobre el visor](docs/images/censor-region.png)

## Instalación

1. Abre la [última versión](https://github.com/JaviercitoMtz/video-editor/releases/latest) y, en **Assets**, descarga `Video-Editor-Setup-<versión>.exe`. Funciona en Windows 10 y 11 de 64 bits.
2. Ábrelo. El instalador no está firmado, así que Windows SmartScreen muestra un aviso: pulsa «Más información» y luego «Ejecutar de todas formas».
3. Elige si lo instalas solo para ti o para todos los usuarios y la carpeta. Al terminar queda un acceso directo en el escritorio y en el menú Inicio.

Para actualizar, descarga la versión nueva e instálala encima. Tus proyectos y el autoguardado se conservan. El instalador ya trae FFmpeg, así que no hay que instalar nada más.

También puedes compilarlo desde el código:

```bash
git clone https://github.com/JaviercitoMtz/video-editor.git
cd video-editor
npm install
npm run dev        # abre el editor con recarga en caliente
npm run package    # genera el instalador de Windows en release/
```

Requisitos:

- Windows 10 u 11. El editor se desarrolla y se prueba solo en Windows. No está probado en macOS ni en Linux.
- Node.js 22.12.0 o posterior para desarrollar y empaquetar.
- Una GPU de NVIDIA es opcional. Activa la exportación con NVENC y el modelo grande de Whisper en WebGPU.

El instalador trae FFmpeg y ffprobe. Al compilar desde el código, `npm install` los descarga. El primer uso de cada modelo de Whisper requiere conexión a Hugging Face. La variante con tiempos por palabra puede requerir otra descarga si solo tenías la anterior en caché. El audio se procesa en el equipo.

El empaquetado usa `electron-builder` 27 en versión preliminar fijada y ASAR 4. La distribución es manual. Para validar el paquete de Windows x64, ejecuta `npm run package:dir` y después `node scripts/smoke-package.cjs`. La prueba comprueba el contenido del ASAR, los binarios de Windows y los recursos. También importa un reel sintético y compara la imagen y el audio decodificados con la compilación local.

## Renderizar sin abrir el editor

```bash
npm run build
node scripts/render.cjs --project "C:/proyectos/mi-video.json" --out "C:/videos/salida.mp4" --verify
```

El comando imprime un resultado en JSON y usa un perfil temporal propio, así que no molesta a un editor abierto.

## Desarrollo

```bash
npm run typecheck   # TypeScript, proceso principal e interfaz
npm test            # pruebas unitarias y de integración con FFmpeg (vitest)
npm run test:electron   # compila y maneja la app real con Playwright
node scripts/smoke-multicam.cjs
node scripts/smoke-multicam-sync.cjs
node scripts/smoke-reference-preview.cjs
```

- `src/shared/` contiene el modelo del documento y las operaciones de edición puras.
- `src/renderer/` contiene la interfaz en React y el compositor de la vista previa.
- `src/main/` contiene el proceso principal de Electron: el compilador de exportación con FFmpeg, la lectura de medios y la API para agentes.

Una propiedad nueva de un clip tiene que funcionar en los dos motores, la vista previa y la exportación. Lee [`CONTRIBUTING.md`](CONTRIBUTING.md) y la guía de la interfaz en [`docs/interfaz.md`](docs/interfaz.md).

## Seguridad

La API para agentes escucha solo en `127.0.0.1` y rechaza las peticiones de otros equipos y de páginas web de otros orígenes. No tiene contraseña: cualquier programa de tu computadora puede llamarla mientras el editor está abierto, y puede leer y escribir los medios y proyectos que le indiques. Lee [`SECURITY.md`](SECURITY.md).

## Licencia

El código fuente tiene [licencia MIT](LICENSE). Las fuentes incluidas, los binarios de FFmpeg y las demás dependencias conservan sus propias licencias, que están en [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
