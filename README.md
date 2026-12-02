<img src="docs/images/icon.png" alt="Icono de Video Editor" width="96">

# Video Editor

Un editor de video de escritorio, gratis y de código abierto, que los agentes de IA pueden manejar. Hecho por [MTZ Studios](https://mtzstudios.dev).

[Read in English](README.en.md)

![Modo Revisión: cada clip que puso un agente espera a que el dueño lo acepte](docs/images/review-mode.png)

Video Editor es un editor con línea de tiempo de varias pistas para Windows (Electron + React + FFmpeg). Mientras está abierto sirve una API HTTP en `http://127.0.0.1:7899`, así que Claude Code, Codex o cualquier script pueden leer la línea de tiempo, mandar ediciones y comprobar el resultado. El control sigue siendo tuyo: cada tanda de órdenes de un agente es un solo paso de deshacer, y cada clip que pone un agente queda marcado y espera en el panel de Revisión hasta que lo aceptas.

Todo corre en tu computadora. No hay cuenta, ni servicio en la nube, ni suscripción.

## Qué hace

- **Edición en línea de tiempo.** Pistas de video, voz, sonidos, música, textos y efectos. Dividir, recortar, borrar cerrando el hueco, velocidad, fotogramas clave, fundidos encadenados, fundidos de entrada y salida, encuadre de la fuente, cuadros congelados y colores sólidos.
- **Subtítulos automáticos.** Transcripción local con Whisper y tiempos por palabra, siete preajustes de subtítulo y seis fuentes incluidas.
- **Corte de silencios.** Una sola llamada detecta las pausas y las borra en todas las pistas, con un fundido y un sonido opcionales en cada corte.
- **Efectos.** Sacudida, zooms, pulso, balanceo, giro, glitch, desenfoque, destello, viñeta y fundido a negro, como clips en la pista de efectos.
- **Censura por zonas.** Pixela o desenfoca un rectángulo de la imagen durante un intervalo.
- **Exportación.** Con FFmpeg, en x264 o NVENC, y un comando que renderiza sin abrir el editor.
- **API para agentes.** Vista previa en seco de las órdenes, control de revisión, claves de idempotencia, puntos de control con nombre, trabajos en segundo plano con progreso y verificación del proyecto y del render.

La interfaz y la documentación del proyecto están en español. La API, sus mensajes de error y [`AGENTS.md`](AGENTS.md) están en inglés, porque es lo que leen los agentes.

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
    { "op": "addText", "text": "HOLA", "at": 1.5, "duration": 2 },
    { "op": "addEffect", "type": "zoom-in", "at": 1.5, "duration": 2 }
  ]
}'
```

`GET /capabilities` enumera las órdenes, los tipos de trabajo y los límites conocidos. La referencia completa es [`AGENTS.md`](AGENTS.md).

![Censura de una zona directamente sobre el visor](docs/images/censor-region.png)

## Instalación

Descarga el instalador de Windows de la [última versión](https://github.com/JaviercitoMtz/video-editor/releases/latest) y ábrelo. El instalador no está firmado, así que Windows SmartScreen muestra un aviso la primera vez: pulsa «Más información» y luego «Ejecutar de todas formas».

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
- Node.js 22 o más nuevo.
- Una GPU de NVIDIA es opcional. Activa la exportación con NVENC y el modelo grande de Whisper en WebGPU.

El instalador ya trae FFmpeg y ffprobe; al compilar desde el código, `npm install` los descarga. La primera transcripción descarga un modelo de Whisper desde Hugging Face (el grande pesa cerca de 1 GB). Después el editor funciona sin conexión.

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
```

- `src/shared/` contiene el modelo del documento y las operaciones de edición puras.
- `src/renderer/` contiene la interfaz en React y el compositor de la vista previa.
- `src/main/` contiene el proceso principal de Electron: el compilador de exportación con FFmpeg, la lectura de medios y la API para agentes.

Una propiedad nueva de un clip tiene que funcionar en los dos motores, la vista previa y la exportación. Lee [`CONTRIBUTING.md`](CONTRIBUTING.md) y la guía de la interfaz en [`docs/interfaz.md`](docs/interfaz.md).

## Seguridad

La API para agentes escucha solo en `127.0.0.1` y rechaza las peticiones de otros equipos y de páginas web de otros orígenes. No tiene contraseña: cualquier programa de tu computadora puede llamarla mientras el editor está abierto, y puede leer y escribir los medios y proyectos que le indiques. Lee [`SECURITY.md`](SECURITY.md).

## Licencia

El código fuente tiene [licencia MIT](LICENSE). Las fuentes incluidas, los binarios de FFmpeg y las demás dependencias conservan sus propias licencias, que están en [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
