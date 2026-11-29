import {
	type ErrorCode,
	parseCommand,
	type ServerMessage,
	type TopicCommand,
} from './protocol'

export interface Identity {
	userId: number | null
	username: string | null
}

interface Socket {
	send(data: string): number
	close(code: number, reason: string): void
}

type DropReason = 'backpressure' | 'closed' | 'limit'
type PendingMessage = { body: string; valid: () => boolean }

export interface Connection extends Identity {
	id: string
	ip: string
	connectedAt: number
	lastMessageAt: number
	messages: number
}

interface Session extends Connection {
	socket: Socket
	lastActivityAt: number
	blocked: boolean
	pending: Map<string, PendingMessage>
	queue: Promise<void>
	queueSize: number
	windowStart: number
	windowMessages: number
}

interface TopicHandler {
	message(conn: Connection, command: TopicCommand): void | Promise<void>
	close(conn: Connection): void
}

export class WsHub {
	private readonly sessions = new Map<string, Session>()
	private readonly topics = new Map<string, TopicHandler>()
	private heartbeat: ReturnType<typeof setInterval> | undefined

	constructor(
		private readonly heartbeatMs: number,
		private readonly onDrop: (reason: DropReason) => void = () => undefined
	) {}

	registerTopic(name: string, handler: TopicHandler) {
		if (this.topics.has(name))
			throw new Error(`Duplicate WS topic: ${name}`)
		this.topics.set(name, handler)
	}

	connections(): Iterable<Connection> {
		return this.sessions.values()
	}

	open(id: string, socket: Socket, identity: Identity, ip: string) {
		const now = Date.now()
		this.sessions.set(id, {
			id,
			socket,
			...identity,
			ip,
			connectedAt: now,
			lastMessageAt: now,
			lastActivityAt: now,
			messages: 0,
			blocked: false,
			pending: new Map(),
			queue: Promise.resolve(),
			queueSize: 0,
			windowStart: now,
			windowMessages: 0,
		})
		this.heartbeat ??= setInterval(() => {
			const cutoff = Date.now() - 3 * this.heartbeatMs
			for (const conn of this.sessions.values()) {
				if (conn.lastActivityAt < cutoff)
					this.close(conn.id, 1001, 'Heartbeat timeout')
			}
		}, this.heartbeatMs).unref()
	}

	has(id: string) {
		return this.sessions.has(id)
	}

	activity(id: string) {
		const conn = this.sessions.get(id)
		if (conn) conn.lastActivityAt = Date.now()
	}

	remove(id: string) {
		const conn = this.sessions.get(id)
		if (!conn) return false
		this.sessions.delete(id)
		conn.pending.clear()
		for (const topic of this.topics.values()) topic.close(conn)
		if (!this.sessions.size) {
			clearInterval(this.heartbeat)
			this.heartbeat = undefined
		}
		return true
	}

	close(id: string, code: number, reason: string) {
		const conn = this.sessions.get(id)
		if (!conn) return false
		this.remove(id)
		conn.socket.close(code, reason)
		return true
	}

	message(id: string, body: unknown) {
		const conn = this.sessions.get(id)
		if (!conn) return
		const now = Date.now()
		conn.messages++
		conn.lastActivityAt = conn.lastMessageAt = now
		if (now - conn.windowStart >= 1000) {
			conn.windowStart = now
			conn.windowMessages = 0
		}
		if (++conn.windowMessages > 40 || conn.queueSize >= 16) {
			this.onDrop('limit')
			this.close(id, 4403, 'Message rate limit exceeded')
			return
		}
		const result = parseCommand(body)
		if (!result.success) {
			this.error(id, 'BAD_REQUEST', 'Invalid message')
			return
		}
		const command = result.data
		if (command.type === 'ping') {
			this.send(id, { type: 'pong' })
			return
		}
		const topic = this.topics.get(command.topic)
		if (!topic) {
			this.error(id, 'BAD_REQUEST', 'Unknown topic', command)
			return
		}
		conn.queueSize++
		conn.queue = conn.queue
			.then(async () => {
				if (this.has(id)) await topic.message(conn, command)
			})
			.catch((error: unknown) => {
				console.error('[ws] topic handler failed:', error)
				if (this.has(id))
					this.error(
						id,
						'UPSTREAM_ERROR',
						'Topic unavailable',
						command
					)
			})
			.finally(() => {
				conn.queueSize--
			})
		return conn.queue
	}

	error(
		id: string,
		code: ErrorCode,
		message: string,
		target?: Pick<TopicCommand, 'topic' | 'itemId' | 'region'>
	) {
		return this.send(id, {
			type: 'error',
			code,
			message,
			...(target && {
				topic: target.topic,
				itemId: target.itemId,
				region: target.region,
			}),
		})
	}

	send(
		id: string,
		message: ServerMessage,
		latest?: { key: string; valid: () => boolean }
	) {
		const conn = this.sessions.get(id)
		if (!conn) {
			this.onDrop('closed')
			return false
		}
		const body = JSON.stringify(message)
		if (conn.blocked) {
			if (!latest) {
				this.onDrop('backpressure')
				this.close(id, 1013, 'Client cannot keep up')
				return false
			}
			if (conn.pending.has(latest.key)) this.onDrop('backpressure')
			conn.pending.set(latest.key, { body, valid: latest.valid })
			return true
		}
		return this.write(conn, body)
	}

	discard(id: string, key: string) {
		this.sessions.get(id)?.pending.delete(key)
	}

	drain(id: string) {
		const conn = this.sessions.get(id)
		if (!conn) return
		conn.blocked = false
		for (const [key, value] of conn.pending) {
			if (conn.blocked) break
			conn.pending.delete(key)
			if (value.valid()) {
				if (!this.write(conn, value.body)) break
			} else this.onDrop('backpressure')
		}
	}

	private write(conn: Session, body: string) {
		const sent = conn.socket.send(body)
		if (sent === -1) conn.blocked = true
		if (sent !== 0) return true
		this.onDrop('closed')
		this.close(conn.id, 1013, 'Unable to deliver message')
		return false
	}
}
