const path = require('path')
const startStream = require('./autoAmb.js')

const fastify = require('fastify')({
  // set this to true for detailed logging:
  logger: false,
})

fastify.register(require('@fastify/formbody'))

// Wakeup endpoint
fastify.get('/wakeup', function (request, reply) {
  reply.send('Success')
  console.log('Wakeup Triggered')
})

fastify.get('/startStream', function (request, reply) {
  startStream()
  reply.send('Success')
})

// Run the server and report out to the logs
fastify.listen(
  { port: process.env.PORT, host: '0.0.0.0' },
  function (err, address) {
    if (err) {
      console.error(err)
      process.exit(1)
    }
    console.log(`Your app is listening on ${address}`)
  }
)
