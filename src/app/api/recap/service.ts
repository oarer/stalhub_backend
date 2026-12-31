import { prisma } from '@/lib/prisma'
import { sanitizeRecapData } from './aggregate'
import { RECAP_MIN_YEAR, RecapError } from './constants'

export interface RecapResponse {
	year: number
	published_at: string | null
	user: { id: number; username: string; name: string }
	data: unknown
}

async function findPublishedYear(year?: number) {
	if (year !== undefined && (!Number.isInteger(year) || year < RECAP_MIN_YEAR))
		throw new RecapError(404, 'recap_unavailable')
	const row =
		year !== undefined
			? await prisma.recapYear.findUnique({ where: { year } })
			: await prisma.recapYear.findFirst({
					where: { status: 'PUBLISHED', year: { gte: RECAP_MIN_YEAR } },
					orderBy: { year: 'desc' },
				})
	if (!row || row.status !== 'PUBLISHED' || row.year < RECAP_MIN_YEAR)
		throw new RecapError(404, 'recap_unavailable')
	return row
}

async function findRecap(userId: number, year?: number) {
	const recapYear = await findPublishedYear(year)
	const recap = await prisma.userRecap.findUnique({
		where: {
			year_user_id: { year: recapYear.year, user_id: userId },
		},
	})
	if (!recap) throw new RecapError(404, 'recap_unavailable')
	return { recapYear, recap }
}

export async function listPublishedYears() {
	const rows = await prisma.recapYear.findMany({
		where: { status: 'PUBLISHED', year: { gte: RECAP_MIN_YEAR } },
		orderBy: { year: 'desc' },
		select: { year: true, approved_at: true },
	})
	return rows.map((row) => ({
		year: row.year,
		published_at: row.approved_at,
	}))
}

export async function getMyRecap(
	userId: number,
	year?: number
): Promise<RecapResponse> {
	const user = await prisma.user.findUnique({
		where: { id: userId },
		select: { id: true, username: true, name: true },
	})
	if (!user) throw new RecapError(404, 'recap_unavailable')
	const { recapYear, recap } = await findRecap(userId, year)
	return {
		year: recapYear.year,
		published_at: recapYear.approved_at
			? recapYear.approved_at.toISOString()
			: null,
		user: { id: user.id, username: user.username, name: user.name },
		data: recap.data,
	}
}

export async function getPublicRecap(
	username: string,
	year?: number
): Promise<RecapResponse> {
	const user = await prisma.user.findUnique({
		where: { username },
		select: {
			id: true,
			username: true,
			name: true,
			user_settings: { select: { public_profile: true } },
			personal_profile: { select: { is_public: true } },
		},
	})
	if (!user || !user.user_settings?.public_profile)
		throw new RecapError(404, 'recap_unavailable')
	const { recapYear, recap } = await findRecap(user.id, year)
	const allowPersonal = Boolean(user.personal_profile?.is_public)
	return {
		year: recapYear.year,
		published_at: recapYear.approved_at
			? recapYear.approved_at.toISOString()
			: null,
		user: { id: user.id, username: user.username, name: user.name },
		data: sanitizeRecapData(recap.data, allowPersonal),
	}
}
