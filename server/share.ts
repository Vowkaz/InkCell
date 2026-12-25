import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http'
import { type NetworkInterfaceInfo, networkInterfaces } from 'node:os'
import type { Address, ShareState } from '../shared/types.ts'

/** Networks that only exist inside this computer, such as those of containers and virtual machines. */
const INSIDE = /^(docker|br-|veth|virbr|vmnet|vboxnet|vEthernet|podman|cni|lxc|lxd)/i

/** Where other devices can reach this computer. Tailscale gives addresses from 100.64.0.0/10. */
export function reachable(all: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces()): Address[] {
  return Object.entries(all).flatMap(([name, list]) => (INSIDE.test(name) ? [] : list ?? []))
    .filter(x => x.family === 'IPv4' && !x.internal && !x.address.startsWith('169.254.'))
    .map((x): Address => ({ ip: x.address, kind: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(x.address) ? 'tailscale' : 'network' }))
    .sort((a, b) => a.kind.localeCompare(b.kind))
}

const secret = () => randomBytes(18).toString('base64url')
const same = (a: string, b: string) => { const x = Buffer.from(a), y = Buffer.from(b); return x.length === y.length && timingSafeEqual(x, y) }
const COOKIE = 'inkcell_guest'
function readCookie(cookie: string): { pass?: string; person?: string } {
  const [pass, person] = cookie.split(/; */).find(c => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1).split('.') ?? []
  return { pass, person: person && /^[\w-]{24}$/.test(person) ? person : undefined }
}

/** What brings the same link back after a restart. The key is not a hash because the owner sees the link again. */
export interface SavedShare { key: string; pass: string; port: number; era: number }
export interface ShareMemory { read(): SavedShare | null; write(saved: Omit<SavedShare, 'era'> | null): void }

/** A second door to the app, for other people. It only exists while the owner shares, and only opens with the key of the link.
 * Once open, it comes back with the app until the owner stops it. */
export class Share {
  private server: Server | null = null
  private starting: Promise<void> | null = null
  private key = ''
  /** What the cookie has. The key itself stays in the link. */
  private pass = ''
  private guests = new WeakSet<IncomingMessage>()

  /** `port` is the one to try first, so that a firewall rule keeps working. */
  constructor(private handle: RequestListener, private port: number, private memory: ShareMemory) {}

  isGuest(req: IncomingMessage) { return this.guests.has(req) }

  state(): ShareState {
    const at = this.server?.address()
    return at && typeof at === 'object' ? { on: true, port: at.port, key: this.key, addresses: reachable() } : { on: false }
  }

  async start() {
    if (this.server) return
    this.starting ??= this.open().finally(() => { this.starting = null })
    await this.starting
  }

  /** Opens again what was open when the app closed, with the same link. */
  async resume() {
    const saved = this.memory.read()
    if (!saved || this.server) return
    this.starting ??= this.open(saved).finally(() => { this.starting = null })
    await this.starting
  }

  private async open(saved?: SavedShare) {
    this.key = saved?.key ?? secret()
    this.pass = saved?.pass ?? secret()
    const listen = (port: number) => new Promise<Server>((resolve, reject) => {
      const s = createServer((req, res) => { this.guests.add(req); this.handle(req, res) })
      s.once('error', reject)
      s.listen(port, '0.0.0.0', () => { s.off('error', reject); resolve(s) })
    })
    this.server = await listen(saved?.port ?? this.port).catch(() => listen(0))
    // If the port was taken this time, the link should still work the next one.
    if (!saved) this.save()
  }

  private save() {
    const at = this.server?.address()
    if (at && typeof at === 'object') this.memory.write({ key: this.key, pass: this.pass, port: at.port })
  }

  /** The old link stops working, and whoever came by it has to come again. */
  renew() {
    this.key = secret()
    this.pass = secret()
    this.save()
    this.server?.closeAllConnections()
  }

  /** The owner stops sharing: the link never works again. */
  async stop() {
    await this.starting?.catch(() => {})
    this.memory.write(null)
    await this.close()
  }

  /** The app closes. The link works again when it is back. */
  async close() {
    await this.starting?.catch(() => {})
    const s = this.server
    this.server = null
    if (!s) return
    await new Promise<void>(done => { s.close(() => done()); s.closeAllConnections() })
  }

  /** The cookie for whoever brings the right key. Its second part tells one guest from another, and stays when they come by a new link. */
  enter(key: string, cookie = ''): string | null {
    return this.server && same(key, this.key) ? `${COOKIE}=${this.pass}.${readCookie(cookie).person ?? secret()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000` : null
  }

  /** Whether the request goes to an address of this computer, and which guest it is, if it brings the cookie. */
  known(req: IncomingMessage) {
    const at = this.server?.address(), { host = '', cookie = '' } = req.headers
    const port = at && typeof at === 'object' ? at.port : 0
    const here = host.endsWith(`:${port}`) && (reachable().some(a => host === `${a.ip}:${port}`) || host === `127.0.0.1:${port}`)
    const { pass, person } = readCookie(cookie)
    // Others may see the id, but it does not give the cookie away.
    const guest = pass && person && this.server && same(pass, this.pass) ? createHash('sha256').update(person).digest('hex').slice(0, 32) : null
    return { here, guest }
  }
}
