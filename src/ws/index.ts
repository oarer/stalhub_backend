import { websocket } from 'elysia/websocket'
import { type HotAuctionHub, hotAuctionHub } from '@/app/api/hot-auction/hub'
import { getHotAuctionSettings } from '@/app/api/hot-auction/settings'
import { env } from '@/env'
import { clientIp } from '@/utils/auto-ban'
import { createElysia } from '@/utils/elysia'
import { jwtPlugin } from '@/utils/jwt.plugin'
import { authenticateWs } from './auth'
import type { Identity } from './hub'

type Admission =
	| { identity: Identity; ip: string }
	| { code: number; reason: string }

export function createWsRoutes(
	allowedOrigins: readonly string[],
	hub: HotAuctionHub = hotAuctionHub,
	getSettings = getHotAuctionSettings,
	authenticate = authenticateWs
) {
	const admissions = new WeakMap<Request, Admission>()
	return createElysia()
		.use(jwtPlugin)
		.use(
			websocket({
				idleTimeout: 60,
				maxPayloadLength: env.HOT_AUCTION_WS_MAX_PAYLOAD,
				backpressureLimit: 512 * 1024,
				closeOnBackpressureLimit: true,
				sendPings: true,
			})
		)
		.ws('/ws', {
			async beforeHandle({ request, cookie, jwt, server, set }) {
				const origin = request.headers.get('origin')
				if (origin !== null && !allowedOrigins.includes(origin)) {
					set.status = 403
					return { error: 'Forbidden origin' }
				}
				if (
					request.headers.get('upgrade')?.toLowerCase() !==
					'websocket'
				)
					return
				try {
					const settings = await getSettings()
					hub.configure(settings)
					if (!settings.enabled) {
						admissions.set(request, {
							code: 4403,
							reason: 'Auction disabled',
						})
						return
					}
					const identity = await authenticate(
						request,
						cookie,
						jwt,
						settings.auth_required
					)
					const ip = clientIp(
						Object.fromEntries(request.headers),
						server?.requestIP(request)?.address ?? ''
					)
					admissions.set(
						request,
						identity
							? { identity, ip }
							: { code: 4401, reason: 'Unauthorized' }
					)
				} catch {
					admissions.set(request, {
						code: 1011,
						reason: 'Auction unavailable',
					})
				}
			},
			open(ws) {
				const admission = admissions.get(ws.request)
				admissions.delete(ws.request)
				if (!admission) return ws.close(4401, 'Unauthorized')
				if ('code' in admission)
					return ws.close(admission.code, admission.reason)
				hub.open(ws.id, ws, admission.identity, admission.ip)
			},
			async message(ws, body) {
				if (typeof body === 'string') {
					try {
						body = JSON.parse(body)
					} catch {
						body = null
					}
				}
				await hub.ws.message(ws.id, body)
			},
			drain(ws) {
				hub.ws.drain(ws.id)
			},
			pong(ws) {
				hub.ws.activity(ws.id)
			},
			close(ws) {
				hub.ws.remove(ws.id)
			},
		})
}
