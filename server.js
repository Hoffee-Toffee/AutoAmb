import path from 'path'
import autoAmb from './autoAmb.js'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import fetch from 'node-fetch'
import express, { static as _static, urlencoded, json as _json } from 'express'
const app = express()

// define __dirname
const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)

app.use(urlencoded({ extended: true }))
app.use(_json())

// Wakeup endpoint
app.get('/wakeup', function (request, reply) {
  reply.send('Success')
  console.log('Wakeup Triggered')
})

app.get('/startStream', function (request, reply) {
  autoAmb.start()
  reply.send('Success')
})
app.get('/testStream', function (request, reply) {
  autoAmb.test()
  reply.send('Success')
})
app.get('/testStream/:cycles', function (req, reply) {
  const cycles = parseInt(req.params.cycles)
  autoAmb.test(cycles)
  reply.send('Success')
})

app.get('/stopStream', function (request, reply) {
  autoAmb.stop()
  reply.send('Success')
})
app.get('/chunkReady', function (req, reply) {
  const chunk = req.query.chunk // The chunk number
  autoAmb.start(chunk)
  reply.send('Success')
})
app.get('/chunk/:chunk', async (req, res) => {
  // Return the saved chunk file
  const chunk = req.params.chunk
  res.sendFile(`${__dirname}/temp${chunk}.mp3`)
})
app.get('/log', (req, res) => {
  res.sendFile(`${__dirname}/testLog.txt`)
})
// Run the server and report out to the logs
app.listen(
  { port: process.env.PORT, host: '0.0.0.0' },
  function (err, address) {
    if (err) {
      console.error(err)
      process.exit(1)
    }
    console.log(`Your app is listening on ${address}`)
  }
)

setTimeout(() => {
  setInterval(() => {
    fetch('https://ds-streamer.glitch.me/wakeup')
  }, 120000)
}, 120000 - (Date.now() % 120000))