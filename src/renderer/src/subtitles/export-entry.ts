import { prepareSubtitleAss } from './wrap-for-export'
import './fonts.css'

window.api?.onPrepareExportSubtitles?.(prepareSubtitleAss)
