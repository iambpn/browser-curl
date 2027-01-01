/** Start a real Firefox with a private profile, and control it through Marionette, its built-in automation protocol. */
import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {writeFile} from 'node:fs/promises'
import {connect, createServer} from 'node:net'
import {join} from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'

/** Return a free local port. */
async function freePort() {
  const server = createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const {port} = server.address()
  server.close()
  await once(server, 'close')
  return port
}

/** Connect to Marionette, and try again while Firefox starts. */
async function connectWhenReady(port) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const socket = connect(port, '127.0.0.1')
    try {
      await once(socket, 'connect')
      return socket
    } catch {
      await delay(200)
    }
  }
  throw new Error('Firefox did not start its automation server.')
}

/** One running Firefox. */
export class Firefox {
  process
  socket
  buffer = Buffer.alloc(0)
  pending = new Map()
  nextId = 1

  /** Start Firefox headless with the given profile folder and preferences. */
  async start(binary, profile, preferences) {
    const port = await freePort()
    const entries = Object.entries({...preferences, 'marionette.port': port})
    const lines = entries.map(([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});`)
    await writeFile(join(profile, 'user.js'), lines.join('\n'))
    const options = ['--headless', '--no-remote', '--marionette', '--profile', profile]
    const env = {...process.env, MOZ_REMOTE_ALLOW_SYSTEM_ACCESS: '1'}
    this.process = spawn(binary, options, {env, stdio: 'ignore'})
    this.socket = await connectWhenReady(port)
    this.socket.on('data', this.receive)
    this.socket.on('error', this.fail)
    this.socket.on('close', this.fail)
    const {capabilities} = await this.send('WebDriver:NewSession', {capabilities: {alwaysMatch: {}}})
    await this.send('WebDriver:SetTimeouts', {script: 60000})
    return capabilities.browserVersion
  }

  /** Read each complete message. A message starts with its length and a colon. */
  receive = (data) => {
    this.buffer = Buffer.concat([this.buffer, data])
    while (true) {
      const colon = this.buffer.indexOf(':')
      if (colon === -1) return
      const end = colon + 1 + Number(this.buffer.subarray(0, colon))
      if (this.buffer.length < end) return
      const message = JSON.parse(this.buffer.subarray(colon + 1, end))
      this.buffer = this.buffer.subarray(end)
      if (Array.isArray(message)) this.settle(message)
    }
  }

  /** Settle the command that a message answers. */
  settle([, id, error, result]) {
    const command = this.pending.get(id)
    this.pending.delete(id)
    if (error) command?.reject(new Error(error.message))
    else command?.resolve(result)
  }

  /** Reject the waiting commands when Firefox closes the connection. */
  fail = () => {
    for (const {reject} of this.pending.values()) reject(new Error('Firefox closed the connection.'))
    this.pending.clear()
  }

  /** Run one Marionette command. */
  send(name, parameters = {}) {
    const id = this.nextId
    this.nextId += 1
    const command = Promise.withResolvers()
    this.pending.set(id, command)
    const text = JSON.stringify([0, id, name, parameters])
    this.socket.write(`${Buffer.byteLength(text)}:${text}`)
    return command.promise
  }

  /** Run a function in the current page and return its result. */
  async evaluate(callback, argument) {
    const script = `const [argument, finish] = arguments
      Promise.resolve().then(() => (${callback})(argument))
        .then((value) => finish({value}), (error) => finish({error: String(error)}))`
    const answer = await this.send('WebDriver:ExecuteAsyncScript', {script, args: [argument ?? null], sandbox: null})
    if (answer.value.error) throw new Error(answer.value.error)
    return answer.value.value
  }

  /** Close Firefox and wait until its process ends. */
  async stop() {
    if (!this.process || this.process.exitCode !== null) return
    const exited = once(this.process, 'exit')
    void this.send('Marionette:Quit', {flags: ['eForceQuit']}).catch(() => {})
    const timer = setTimeout(() => this.process.kill('SIGKILL'), 10000)
    await exited
    clearTimeout(timer)
    this.socket.destroy()
  }
}
