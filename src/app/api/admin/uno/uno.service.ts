import { redis } from 'bun'
import { unoManualBansTotal } from '@/app/api/metrics'
import { prisma } from '@/lib/prisma'
import {
	banUserManually,
	getUnoManualBan,
	UNO_HITS_KEY_PREFIX,
	UNO_MANUAL_BAN_KEY_PREFIX,
	type UnoManualBan,
} from '@/utils/auto-ban/uno'

export type UnoUserStatItem = {
	user_id: number
	username: string | null
	hits: number
	auto_blocked: boolean
	manual_banned: boolean
}

export type UnoBanItem = {
	user_id: number
	username: string | null
	reason: string
	banned_at: string
	banned_by: string | null
}

export function sortUserStats(items: UnoUserStatItem[]): UnoUserStatItem[] {
	return [...items].sort((a, b) => b.hits - a.hits)
}

async function scanKeys(pattern: string): Promise<string[]> {
	try {
		const keys: string[] = []
		let cursor = '0'
		do {
			const [next, batch] = await redis.scan(
				cursor,
				'MATCH',
				pattern,
				'COUNT',
				500
			)
			keys.push(...batch)
			cursor = next
		} while (cursor !== '0')
		return keys
	} catch (err) {
		console.error('[AdminUno] Failed to scan keys:', err)
		return []
	}
}

function parseUserId(raw: string): number | null {
	const value = Number(raw)
	return Number.isSafeInteger(value) && value > 0 ? value : null
}

async function usernamesByIds(
	ids: number[]
): Promise<Map<number, string | null>> {
	const map = new Map<number, string | null>()
	if (ids.length === 0) return map
	try {
		const users = await prisma.user.findMany({
			where: { id: { in: ids } },
			select: { id: true, username: true },
		})
		for (const user of users) map.set(user.id, user.username)
	} catch (err) {
		console.error('[AdminUno] Failed to load usernames:', err)
	}
	return map
}

async function autoBannedByIds(ids: number[]): Promise<Set<number>> {
	const set = new Set<number>()
	if (ids.length === 0) return set
	try {
		const settings = await prisma.userSettings.findMany({
			where: { user_id: { in: ids }, auto_banned: true },
			select: { user_id: true },
		})
		for (const row of settings) set.add(row.user_id)
	} catch (err) {
		console.error('[AdminUno] Failed to load ban flags:', err)
	}
	return set
}

export async function listUnoUserStats(take: number): Promise<{
	generated_at: string
	window_hours: number
	total_users: number
	items: UnoUserStatItem[]
}> {
	const [hitKeys, banKeys] = await Promise.all([
		scanKeys(`${UNO_HITS_KEY_PREFIX}*`),
		scanKeys(`${UNO_MANUAL_BAN_KEY_PREFIX}*`),
	])

	const manualBanned = new Set<number>()
	for (const key of banKeys) {
		const id = parseUserId(key.slice(UNO_MANUAL_BAN_KEY_PREFIX.length))
		if (id !== null) manualBanned.add(id)
	}

	const ids = new Set<number>()
	for (const key of hitKeys) {
		const id = parseUserId(key.slice(UNO_HITS_KEY_PREFIX.length))
		if (id !== null) ids.add(id)
	}
	for (const id of manualBanned) ids.add(id)

	const idList = [...ids]
	const [usernames, autoBanned] = await Promise.all([
		usernamesByIds(idList),
		autoBannedByIds(idList),
	])

	const items: UnoUserStatItem[] = []
	for (const user_id of idList) {
		const hitsRaw = await redis
			.get(`${UNO_HITS_KEY_PREFIX}${user_id}`)
			.catch(() => null)
		items.push({
			user_id,
			username: usernames.get(user_id) ?? null,
			hits: hitsRaw ? parseInt(hitsRaw, 10) || 0 : 0,
			auto_blocked: autoBanned.has(user_id),
			manual_banned: manualBanned.has(user_id),
		})
	}

	const sorted = sortUserStats(items)
	return {
		generated_at: new Date().toISOString(),
		window_hours: 24,
		total_users: sorted.length,
		items: sorted.slice(0, take),
	}
}

export async function listUnoBans(): Promise<{ items: UnoBanItem[] }> {
	const keys = await scanKeys(`${UNO_MANUAL_BAN_KEY_PREFIX}*`)
	const records: Array<{ user_id: number; record: UnoManualBan }> = []
	for (const key of keys) {
		const user_id = parseUserId(
			key.slice(UNO_MANUAL_BAN_KEY_PREFIX.length)
		)
		if (user_id === null) continue
		const record = await getUnoManualBan(user_id)
		if (!record) continue
		records.push({ user_id, record })
	}
	const usernames = await usernamesByIds(
		records.map((item) => item.user_id)
	)
	const items: UnoBanItem[] = records.map(({ user_id, record }) => ({
		user_id,
		username: usernames.get(user_id) ?? null,
		...record,
	}))
	items.sort((a, b) => b.banned_at.localeCompare(a.banned_at))
	return { items }
}

export async function banUnoUser(
	user_id: number,
	reason: string,
	banned_by: string | null
): Promise<UnoBanItem> {
	const record = await banUserManually(user_id, reason, banned_by)
	unoManualBansTotal.inc({ action: 'ban' })
	const usernames = await usernamesByIds([user_id])
	return {
		user_id,
		username: usernames.get(user_id) ?? null,
		...record,
	}
}

export async function unbanUnoUser(user_id: number): Promise<void> {
	const removed = await redis
		.del(`${UNO_MANUAL_BAN_KEY_PREFIX}${user_id}`)
		.catch(() => 0)
	if (removed > 0) {
		unoManualBansTotal.inc({ action: 'unban' })
	}
}
