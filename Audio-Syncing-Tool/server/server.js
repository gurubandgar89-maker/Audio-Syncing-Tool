// server/server.js
import express from 'express'
import path from 'path'
import { fileURLToPath } from 'url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

const app = express()
const port = process.env.PORT || 8787

const staticDir = path.join(__dirname, 'dist')

// Mount static at /audio_synching_tool/public/
app.use('/audio_synching_tool/public', express.static(staticDir))

// SPA fallback: for any route starting with /audio_synching_tool/public
app.get('/audio_synching_tool/public/*', (req, res) => {
  res.sendFile(path.join(staticDir, 'index.html'))
})

app.listen(port, () => console.log(`Server listening on http://localhost:${port}`))