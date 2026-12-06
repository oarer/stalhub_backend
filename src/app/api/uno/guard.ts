import {
	type AuthContext,
	fromStore,
	requireAuth,
} from '@/utils/auth.guard'
import {
	enforceUnoUserRateLimit,
	isUnoManuallyBanned,
	recordUnoHit,
} from '@/utils/auto-ban/uno'
import { getUnoMaintenance } from './maintenance'

export async function requireUnoAccess(ctx: AuthContext) {
	const maintenance = await getUnoMaintenance()
	if (maintenance.enabled) {
		ctx.set.status = 503
		return {
			error: 'UNO API is under maintenance',
			maintenance: true,
			message: maintenance.message,
			updated_at: maintenance.updated_at,
		}
	}

	const unauthorized = await requireAuth(ctx)
	if (unauthorized) return unauthorized

	const { user_id } = fromStore(ctx.store)

	if (await isUnoManuallyBanned(user_id)) {
		ctx.set.status = 403
		return { error: 'UNO access is banned' }
	}

	await recordUnoHit(user_id)

	if (await enforceUnoUserRateLimit(user_id)) {
		ctx.set.status = 429
		return { error: 'Too many requests, try again later' }
	}
}
