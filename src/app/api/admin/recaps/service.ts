import { logAdminAction } from '@/lib/admin-audit'
import { prisma } from '@/lib/prisma'
import { mskYear, mskYearPeriod } from '@/lib/msk'
import { checkRole } from '@/utils/auth.guard'
import { RECAP_MIN_YEAR, RecapError } from '@/app/api/recap/constants'
import { buildRecapsForYear } from '@/app/api/recap/generator'

const STALE_GENERATION_MS = 60 * 60 * 1000
const INSERT_CHUNK_SIZE = 500

function validateYear(year: number) {
	if (
		!Number.isInteger(year) ||
		year < RECAP_MIN_YEAR ||
		year >= mskYear()
	) {
		throw new RecapError(422, 'year_not_completed')
	}
}

async function actorName(actorId: number): Promise<string> {
	const user = await prisma.user.findUnique({
		where: { id: actorId },
		select: { username: true },
	})
	return user?.username ?? ''
}

const YEAR_SELECT = {
	year: true,
	status: true,
	period_start: true,
	period_end: true,
	users_count: true,
	generation_started_at: true,
	generated_at: true,
	generation_error: true,
	approved_by: true,
	approved_at: true,
	created_at: true,
	updated_at: true,
} as const

export async function listYears() {
	const rows = await prisma.recapYear.findMany({
		orderBy: { year: 'desc' },
		select: {
			...YEAR_SELECT,
			_count: { select: { recaps: true } },
		},
	})
	return rows.map((row) => ({
		...row,
		recaps_count: row._count.recaps,
		_count: undefined,
	}))
}

export async function getYear(year: number) {
	const row = await prisma.recapYear.findUnique({
		where: { year },
		select: { ...YEAR_SELECT, _count: { select: { recaps: true } } },
	})
	if (!row) throw new RecapError(404, 'recap_year_not_found')
	return { ...row, recaps_count: row._count.recaps, _count: undefined }
}

async function beginGeneration(year: number) {
	validateYear(year)
	const period = mskYearPeriod(year)
	const existing = await prisma.recapYear.findUnique({ where: { year } })
	if (!existing) {
		try {
			await prisma.recapYear.create({
				data: {
					year,
					status: 'DRAFT',
					period_start: period.start,
					period_end: period.end,
				},
			})
		} catch {
			// another request created it concurrently
		}
	}

	const staleBefore = new Date(Date.now() - STALE_GENERATION_MS)
	const claimed = await prisma.recapYear.updateMany({
		where: {
			year,
			OR: [
				{ status: { in: ['DRAFT', 'FAILED', 'REVIEW'] } },
				{
					status: 'GENERATING',
					generation_started_at: { lt: staleBefore },
				},
			],
		},
		data: {
			status: 'GENERATING',
			generation_started_at: new Date(),
			generation_error: null,
			period_start: period.start,
			period_end: period.end,
		},
	})
	if (claimed.count === 0) {
		const current = await prisma.recapYear.findUnique({ where: { year } })
		if (current?.status === 'PUBLISHED')
			throw new RecapError(409, 'already_published')
		if (current?.status === 'GENERATING')
			throw new RecapError(409, 'generation_in_progress')
		throw new RecapError(409, 'invalid_state')
	}
	return prisma.recapYear.findUniqueOrThrow({
		where: { year },
		select: YEAR_SELECT,
	})
}

export async function runGeneration(year: number) {
	try {
		const { usersCount, rows } = await buildRecapsForYear(year)
		await prisma.userRecap.deleteMany({ where: { year } })
		for (let i = 0; i < rows.length; i += INSERT_CHUNK_SIZE) {
			const chunk = rows.slice(i, i + INSERT_CHUNK_SIZE)
			await prisma.userRecap.createMany({
				data: chunk.map((row) => ({
					year,
					user_id: row.user_id,
					data: row.data as never,
					activity_score: row.activity_score,
				})),
			})
		}
		await prisma.recapYear.update({
			where: { year },
			data: {
				status: 'REVIEW',
				generated_at: new Date(),
				users_count: usersCount,
				generation_error: null,
			},
		})
	} catch (error) {
		console.error(`[Recap] generation failed for ${year}:`, error)
		const message =
			error instanceof Error ? error.message : String(error ?? 'unknown')
		await prisma.recapYear
			.update({
				where: { year },
				data: {
					status: 'FAILED',
					generation_error: message.slice(0, 1000),
				},
			})
			.catch((err) =>
				console.error(`[Recap] failed to mark ${year} FAILED:`, err)
			)
	}
}

export async function startGeneration(year: number) {
	const row = await beginGeneration(year)
	void runGeneration(year)
	return row
}

export async function generateYear(year: number) {
	await beginGeneration(year)
	await runGeneration(year)
	return getYear(year)
}

export async function approveYear(year: number, actorId: number) {
	const result = await prisma.recapYear.updateMany({
		where: { year, status: 'REVIEW' },
		data: {
			status: 'PUBLISHED',
			approved_by: actorId,
			approved_at: new Date(),
		},
	})
	if (result.count === 0) {
		const current = await prisma.recapYear.findUnique({ where: { year } })
		if (!current) throw new RecapError(404, 'recap_year_not_found')
		if (current.status === 'PUBLISHED')
			throw new RecapError(409, 'already_published')
		throw new RecapError(409, 'not_ready')
	}
	await logAdminAction({
		actor_id: actorId,
		actor_name: await actorName(actorId),
		action: 'recap.approve',
		entity: 'recap',
		entity_id: String(year),
	})
	return getYear(year)
}

export async function unpublishYear(year: number, actorId: number) {
	if (!(await checkRole(actorId, 'owner')))
		throw new RecapError(403, 'owner_required')
	const result = await prisma.recapYear.updateMany({
		where: { year, status: 'PUBLISHED' },
		data: {
			status: 'REVIEW',
			approved_by: null,
			approved_at: null,
		},
	})
	if (result.count === 0) {
		const current = await prisma.recapYear.findUnique({ where: { year } })
		if (!current) throw new RecapError(404, 'recap_year_not_found')
		throw new RecapError(409, 'not_published')
	}
	await logAdminAction({
		actor_id: actorId,
		actor_name: await actorName(actorId),
		action: 'recap.unpublish',
		entity: 'recap',
		entity_id: String(year),
	})
	return getYear(year)
}

export async function listUsers(
	year: number,
	query: {
		q?: string
		limit?: number
		offset?: number
		sort?: 'score' | 'username'
	}
) {
	const yearRow = await prisma.recapYear.findUnique({ where: { year } })
	if (!yearRow) throw new RecapError(404, 'recap_year_not_found')
	const limit = Math.min(Math.max(query.limit ?? 50, 1), 100)
	const offset = Math.max(query.offset ?? 0, 0)
	const q = query.q?.trim()
	const where = {
		year,
		...(q
			? {
					user: {
						OR: [
							{ username: { contains: q, mode: 'insensitive' as const } },
							{ name: { contains: q, mode: 'insensitive' as const } },
						],
					},
				}
			: {}),
	}
	const [total, rows] = await Promise.all([
		prisma.userRecap.count({ where }),
		prisma.userRecap.findMany({
			where,
			orderBy:
				query.sort === 'username'
					? { user: { username: 'asc' } }
					: [{ activity_score: 'desc' }, { user_id: 'asc' }],
			skip: offset,
			take: limit,
			select: {
				user_id: true,
				activity_score: true,
				created_at: true,
				user: { select: { username: true, name: true } },
			},
		}),
	])
	return {
		total,
		limit,
		offset,
		items: rows.map((row) => ({
			user_id: row.user_id,
			username: row.user.username,
			name: row.user.name,
			activity_score: row.activity_score,
			created_at: row.created_at,
		})),
	}
}

export async function previewUser(year: number, userId: number) {
	const yearRow = await prisma.recapYear.findUnique({ where: { year } })
	if (!yearRow) throw new RecapError(404, 'recap_year_not_found')
	const recap = await prisma.userRecap.findUnique({
		where: { year_user_id: { year, user_id: userId } },
		select: {
			data: true,
			activity_score: true,
			created_at: true,
			user: { select: { id: true, username: true, name: true } },
		},
	})
	if (!recap) throw new RecapError(404, 'recap_not_found')
	return {
		year,
		status: yearRow.status,
		user: recap.user,
		activity_score: recap.activity_score,
		created_at: recap.created_at,
		data: recap.data,
	}
}
