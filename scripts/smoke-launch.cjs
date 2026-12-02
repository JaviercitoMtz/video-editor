const { app } = require('electron')
app.setPath('userData', process.env.VIDEO_EDITOR_SMOKE_PROFILE)
require('../out/main/index.js')
