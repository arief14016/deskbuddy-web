import 'dotenv/config'
import { app } from './index.js'

const port = Number(process.env.API_PORT ?? 3001)
app.listen(port, '0.0.0.0', () => console.log(`DeskBuddy API berjalan pada port ${port}`))
