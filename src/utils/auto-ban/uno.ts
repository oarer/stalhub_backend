import { redis } from 'bun'
import { env } from '@/env'
import { handleAccountViolation } from './index'

const UNO_HITS_WINDOW_SECONDS = 24 * 60 * 60
const UNO_RPS_WINDOW_SECONDS = 1

export const UNO_HITS_KEY_PREFIX = 'uno-user-hits:'
export const UNO_MANUAL_BAN_KEY_PREFIX = 'uno-user-ban:'
const UNO_ABUSE_KEY_PREFIX = 'uno-user-abuse:'
const UNO_RPS_KEY_PREFIX = 'uno-user-rps:'

export function shouldBlockForViolations(
	count: number,
	threshold: number
): boolean {
	return threshold > 0 && Number.isFinite(count) && count > threshold
}

const UNO_NON_ABUSE_STATUSES = new Set([401, 403, 429, 503])

export function shouldRecordUnoAbuse(status: number): boolean {
	return status >= 400 && !UNO_NON_ABUSE_STATUSES.has(status)
}

export function unoErrorStatus(status: unknown): number {
	if (typeof status === 'number') return status
	if (typeof status === 'string') {
		const parsed = Number(status)
		if (Number.isFinite(parsed)) return parsed
	}
	return 0
}

export type UnoManualBan = {
	reason: string
	banned_at: string
	banned_by: string | null
}

function parseManualBan(raw: string | null): UnoManualBan | null {
	if (!raw) return null
	try {
		const parsed = JSON.parse(raw) as Partial<UnoManualBan>
		if (
			typeof parsed.reason !== 'string' ||
			typeof parsed.banned_at !== 'string'
		) {
			return null
		}
		return {
			reason: parsed.reason,
			banned_at: parsed.banned_at,
			banned_by:
				typeof parsed.banned_by === 'string' ? parsed.banned_by : null,
		}
	} catch {
		return null
	}
}

export async function getUnoManualBan(
	user_id: number
): Promise<UnoManualBan | null> {
	if (!Number.isInteger(user_id) || user_id <= 0) return null
	try {
		return parseManualBan(
			await redis.get(`${UNO_MANUAL_BAN_KEY_PREFIX}${user_id}`)
		)
	} catch {
		return null
	}
}

export async function isUnoManuallyBanned(user_id: number): Promise<boolean> {
	if (!Number.isInteger(user_id) || user_id <= 0) return false
	try {
		return (
			(await redis.get(`${UNO_MANUAL_BAN_KEY_PREFIX}${user_id}`)) !==
			null
		)
	} catch {
		return false
	}
}

export async function banUserManually(
	user_id: number,
	reason: string,
	bannedBy: string | null
): Promise<UnoManualBan> {
	const record: UnoManualBan = {
		reason,
		banned_at: new Date().toISOString(),
		banned_by: bannedBy,
	}
	await redis.set(
		`${UNO_MANUAL_BAN_KEY_PREFIX}${user_id}`,
		JSON.stringify(record)
	)
	return record
}

export async function unbanUserManually(user_id: number): Promise<void> {
	await redis.del(`${UNO_MANUAL_BAN_KEY_PREFIX}${user_id}`)
}

export async function recordUnoHit(user_id: number): Promise<void> {
	if (!Number.isInteger(user_id) || user_id <= 0) return
	try {
		const key = `${UNO_HITS_KEY_PREFIX}${user_id}`
		const count = await redis.incr(key)
		if (count === 1) {
			await redis.expire(key, UNO_HITS_WINDOW_SECONDS)
		}
	} catch (err) {
		console.error('[AutoBan] recordUnoHit failed:', err)
	}
}

export async function enforceUnoUserRateLimit(
	user_id: number,
	threshold = env.UNO_RPS_THRESHOLD
): Promise<boolean> {
	if (!Number.isInteger(user_id) || user_id <= 0 || threshold <= 0) {
		return false
	}
	try {
		const bucket = `${UNO_RPS_KEY_PREFIX}${user_id}:${Math.floor(Date.now() / 1000)}`
		const count = await redis.incr(bucket)
		if (count === 1) {
			await redis.expire(bucket, UNO_RPS_WINDOW_SECONDS * 2)
		}
		return count > threshold
	} catch {
		return false
	}
}

export async function recordUnoAbuse(
	user_id: number,
	info: { route: string; status: number }
): Promise<void> {
	if (
		!Number.isInteger(user_id) ||
		user_id <= 0 ||
		env.UNO_ABUSE_MAX_VIOLATIONS <= 0
	) {
		return
	}
	try {
		const key = `${UNO_ABUSE_KEY_PREFIX}${user_id}`
		const count = await redis.incr(key)
		if (count === 1) {
			await redis.expire(key, env.UNO_ABUSE_WINDOW_SECONDS)
		}
		if (shouldBlockForViolations(count, env.UNO_ABUSE_MAX_VIOLATIONS)) {
			await redis.set(
				key,
				'0',
				'EX',
				String(env.UNO_ABUSE_WINDOW_SECONDS)
			)
			const result = await handleAccountViolation(
				user_id,
				'request_abuse',
				{
					source: 'uno',
					route: info.route,
					status: info.status,
					violations: count,
				}
			)
			console.log(
				`[AutoBan] UNO abuse: user ${user_id} -> ${result} (${count} violations, e.g. ${info.route} ${info.status})`
			)
		}
	} catch (err) {
		console.error('[AutoBan] recordUnoAbuse failed:', err)
	}
}
