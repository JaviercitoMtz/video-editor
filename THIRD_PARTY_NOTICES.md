# Avisos de terceros

El código fuente de Video Editor tiene licencia MIT (ver `LICENSE`). El
proyecto también incluye o descarga los componentes de abajo, cada uno con su
propia licencia. La lista completa de dependencias de npm y sus versiones está
en `package-lock.json`; cada paquete trae el texto de su licencia en
`node_modules` después de `npm install`.

## Incluido en este repositorio

| Componente | Dónde | Licencia |
|---|---|---|
| Tipografías Anton, Bebas Neue, Montserrat, Oswald, Poppins y Roboto, con los pesos estáticos `ve-*.ttf` derivados de ellas | `resources/fonts/` | SIL Open Font License 1.1. Textos en `resources/fonts/OFL-*.txt`. |

Las imágenes de `resources/reel/` las genera
`scripts/generate-reel-overlays.py` y pertenecen a este proyecto.

## Incluido en la aplicación empaquetada

| Componente | Paquete | Licencia |
|---|---|---|
| Ejecutable de FFmpeg 6.1.1 | `ffmpeg-static` | GPL-3.0-or-later |
| Ejecutable de ffprobe | `ffprobe-static` | Envoltorio MIT de una compilación del proyecto FFmpeg, que conserva la licencia de FFmpeg |
| Electron y Chromium | `electron` | MIT, más las licencias de Chromium y Node.js incluidas en la distribución de Electron |
| libass compilado a WebAssembly | `jassub` | LGPL-2.1-or-later AND (FTL OR GPL-2.0-or-later) AND MIT AND MIT-Modern-Variant AND ISC AND NTP AND Zlib AND BSL-1.0 |
| Transformers.js y ONNX Runtime | `@huggingface/transformers` | Apache-2.0 |
| React, Zustand, Immer, fluent-ffmpeg | sus paquetes | MIT |
| Iconos Lucide | `lucide-react` | ISC |
| Paquetes de fuentes Fontsource | `@fontsource/*` | SIL Open Font License 1.1 |

Video Editor ejecuta FFmpeg y ffprobe como programas aparte y no se enlaza con
ellos. El instalador incluye el ejecutable de FFmpeg que distribuye
`ffmpeg-static` bajo la GPL versión 3 o posterior. Su código fuente y sus
scripts de compilación están en <https://github.com/eugeneware/ffmpeg-static>
y <https://ffmpeg.org>.

## Descargado al usar la aplicación

Los modelos se descargan del Hugging Face Hub la primera vez que se usan y
quedan guardados en tu computadora. Cada uno conserva la licencia que indica
su repositorio.

| Modelo | Repositorio | Para qué |
|---|---|---|
| Whisper tiny, base, small, medium | `onnx-community/whisper-<tamaño>_timestamped` | Transcripción con tiempos por palabra. OpenAI publica Whisper con licencia MIT. |
| Whisper tiny, base, small, medium (respaldo) | `onnx-community/whisper-<tamaño>-ONNX` | Transcripción por frases si ya está en caché y el modelo con tiempos por palabra no se puede descargar |
| Whisper large-v3-turbo | `onnx-community/whisper-large-v3-turbo_timestamped` | Transcripción en WebGPU |
| WavLM Base+ de verificación de hablante | `Xenova/wavlm-base-plus-sv` | Distinguir a quienes hablan, cuando se pide |
