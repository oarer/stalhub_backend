import { type AuthContext, requireAuth } from '@/utils/auth.guard'
import type { Identity } from './hub'

export async function authenticateWs(
	request: Request,
	cookie: AuthContext['cookie'],
	jwt: AuthContext['jwt'],
	authRequired: boolean
): Promise<Identity | null> {
	const token =
		cookie.access_token?.value ??
		new URL(request.url).searchParams.get('token')
	if (token === null || token === undefined) {
		return authRequired ? null : { userId: null, username: null }
	}
	if (!token || token.length > 4096) return null
	const payload = await jwt.verify(token)
	// Access JWTs have roles and a username; a refresh JWT must not authorize /ws.
	if (
		!payload ||
		!Array.isArray(payload.role) ||
		typeof payload.username !== 'string' ||
		typeof payload.exp !== 'number' ||
		payload.exp <= Date.now() / 1000
	)
		return null
	const store: AuthContext['store'] = {}
	const denied = await requireAuth({
		request,
		cookie,
		jwt: { sign: jwt.sign, verify: async () => payload },
		store,
		set: { headers: {} },
	})
	if (denied || typeof store.authUserId !== 'number') return null
	return { userId: store.authUserId, username: payload.username }
}
