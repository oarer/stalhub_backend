import { Prisma } from 'generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { mskYearPeriod } from '@/lib/msk'
import {
	buildPersonalYearSection,
	computeRanks,
	type PersonalYearMonthRow,
} from './aggregate'
import { RECAP_SCHEMA_VERSION } from './constants'

type ContentCandidate = {
	id: number
	external_id: string
	title: string | null
	created_at: Date
	stars_count: number
	comments_count: number
	views: number
}

type TopItem = {
	id: number
	external_id: string
	title: string | null
	created_at: string
	stars_count: number
	comments_count: number
	views: number
}

type CommentWrittenRow = {
	user_id: number
	article: number
	art: number
	build: number
	tier_list: number
	post: number
	profile: number
	total: number
}

type ReceivedRow = {
	user_id: number | null
	target_type: string
	c: number
}

type MonthlyEventRow = {
	user_id: number
	month: string
	cnt: number
	first_ts: Date
	last_ts: Date
}

type StageRow = {
	user_id: number
	type: string
	c: number
}

type GoldDropRow = {
	user_id: number
	c: number
}

const RARITY_RANK: Record<string, number> = {
	COMMON: 1,
	RARE: 2,
	EPIC: 3,
	LEGENDARY: 4,
}

function bump(map: Map<number, number>, key: number, by = 1) {
	map.set(key, (map.get(key) ?? 0) + by)
}

function pickTop(
	map: Map<number, ContentCandidate>,
	userId: number,
	candidate: ContentCandidate
) {
	const current = map.get(userId)
	if (!current) {
		map.set(userId, candidate)
		return
	}
	const compare = (a: ContentCandidate, b: ContentCandidate) => {
		if (a.stars_count !== b.stars_count)
			return a.stars_count - b.stars_count
		if (a.comments_count !== b.comments_count)
			return a.comments_count - b.comments_count
		if (a.views !== b.views) return a.views - b.views
		return a.created_at.getTime() - b.created_at.getTime()
	}
	if (compare(candidate, current) > 0) map.set(userId, candidate)
}

function toTopItem(candidate: ContentCandidate): TopItem {
	return {
		id: candidate.id,
		external_id: candidate.external_id,
		title: candidate.title,
		created_at: candidate.created_at.toISOString(),
		stars_count: candidate.stars_count,
		comments_count: candidate.comments_count,
		views: candidate.views,
	}
}

function emptyByType() {
	return {
		build: 0,
		article: 0,
		art: 0,
		tier_list: 0,
		post: 0,
	}
}

function toTypeKey(raw: string): string {
	return raw.toLowerCase()
}

function addByType(target: Record<string, number>, raw: string, count: number) {
	const key = toTypeKey(raw)
	target[key] = (target[key] ?? 0) + count
}

export interface BuildRecapsResult {
	usersCount: number
	rows: Array<{ user_id: number; data: unknown; activity_score: number }>
}

export async function buildRecapsForYear(
	year: number
): Promise<BuildRecapsResult> {
	const { start, end } = mskYearPeriod(year)
	const range = { gte: start, lt: end }

	const users = await prisma.user.findMany({
		where: { joined_at: { lt: end } },
		select: { id: true, joined_at: true },
	})

	const buildsCount = await prisma.build.groupBy({
		by: ['author_id'],
		where: { created_at: range },
		_count: { _all: true },
	})
	const buildCreated = new Map<number, number>()
	for (const row of buildsCount) buildCreated.set(row.author_id, row._count._all)

	const posts = await prisma.post.findMany({
		where: { author_id: { not: null }, created_at: range },
		select: {
			id: true,
			external_id: true,
			author_id: true,
			title: true,
			created_at: true,
			stars_count: true,
			comments_count: true,
		},
	})
	const postCreated = new Map<number, number>()
	const postTop = new Map<number, ContentCandidate>()
	for (const post of posts) {
		const authorId = post.author_id
		if (authorId === null) continue
		bump(postCreated, authorId)
		pickTop(postTop, authorId, {
			id: post.id,
			external_id: post.external_id,
			title: post.title,
			created_at: post.created_at,
			stars_count: post.stars_count,
			comments_count: post.comments_count,
			views: 0,
		})
	}

	const articles = await prisma.article.findMany({
		where: { status: 'APPROVED', created_at: range },
		select: {
			id: true,
			external_id: true,
			author_id: true,
			title: true,
			created_at: true,
			views: true,
		},
	})
	const articleCreated = new Map<number, number>()
	const articleTop = new Map<number, ContentCandidate>()
	for (const article of articles) {
		bump(articleCreated, article.author_id)
		pickTop(articleTop, article.author_id, {
			id: article.id,
			external_id: article.external_id,
			title: article.title,
			created_at: article.created_at,
			stars_count: 0,
			comments_count: 0,
			views: article.views,
		})
	}

	const arts = await prisma.art.findMany({
		where: { author_id: { not: null }, created_at: range },
		select: {
			id: true,
			external_id: true,
			author_id: true,
			title: true,
			type: true,
			created_at: true,
			views: true,
		},
	})
	const artCreated = new Map<number, number>()
	const artTop = new Map<number, ContentCandidate>()
	for (const art of arts) {
		const authorId = art.author_id
		if (authorId === null) continue
		bump(artCreated, authorId)
		if (art.type === 'NSFW') continue
		pickTop(artTop, authorId, {
			id: art.id,
			external_id: art.external_id,
			title: art.title,
			created_at: art.created_at,
			stars_count: 0,
			comments_count: 0,
			views: art.views,
		})
	}

	const tierLists = await prisma.tierList.findMany({
		where: {
			author_id: { not: null },
			kind: 'USER',
			is_public: true,
			removed_at: null,
			created_at: range,
		},
		select: {
			id: true,
			external_id: true,
			author_id: true,
			title: true,
			created_at: true,
			stars_count: true,
			comments_count: true,
			views: true,
		},
	})
	const tierListCreated = new Map<number, number>()
	const tierListTop = new Map<number, ContentCandidate>()
	for (const list of tierLists) {
		const authorId = list.author_id
		if (authorId === null) continue
		bump(tierListCreated, authorId)
		pickTop(tierListTop, authorId, {
			id: list.id,
			external_id: list.external_id,
			title: list.title,
			created_at: list.created_at,
			stars_count: list.stars_count,
			comments_count: list.comments_count,
			views: list.views,
		})
	}

	const commentsWrittenRows = await prisma.$queryRaw<CommentWrittenRow[]>(
		Prisma.sql`
			SELECT
				"author_id" AS user_id,
				count(*) FILTER (WHERE "article_id" IS NOT NULL)::int AS article,
				count(*) FILTER (WHERE "art_id" IS NOT NULL)::int AS art,
				count(*) FILTER (WHERE "build_id" IS NOT NULL)::int AS build,
				count(*) FILTER (WHERE "tier_list_id" IS NOT NULL)::int AS tier_list,
				count(*) FILTER (WHERE "post_id" IS NOT NULL)::int AS post,
				count(*) FILTER (WHERE "profile_user_id" IS NOT NULL)::int AS profile,
				count(*)::int AS total
			FROM "article_comments"
			WHERE "created_at" >= ${start} AND "created_at" < ${end}
			GROUP BY "author_id"
		`
	)
	const commentsWritten = new Map<
		number,
		{ total: number; by_type: Record<string, number> }
	>()
	for (const row of commentsWrittenRows) {
		const byType: Record<string, number> = {
			build: row.build,
			article: row.article,
			art: row.art,
			tier_list: row.tier_list,
			post: row.post,
			profile: row.profile,
		}
		commentsWritten.set(row.user_id, { total: row.total, by_type: byType })
	}

	const commentsReceivedRows = await prisma.$queryRaw<ReceivedRow[]>(
		Prisma.sql`
			SELECT x.user_id, x.target_type, count(*)::int AS c
			FROM (
				SELECT b."author_id" AS user_id, 'BUILD'::text AS target_type
				FROM "article_comments" c
				JOIN "builds" b ON b."id" = c."build_id"
				WHERE c."created_at" >= ${start} AND c."created_at" < ${end}
				UNION ALL
				SELECT a."author_id", 'ARTICLE'::text
				FROM "article_comments" c
				JOIN "articles" a ON a."id" = c."article_id"
				WHERE c."created_at" >= ${start} AND c."created_at" < ${end}
				UNION ALL
				SELECT ar."author_id", 'ART'::text
				FROM "article_comments" c
				JOIN "arts" ar ON ar."id" = c."art_id"
				WHERE c."created_at" >= ${start} AND c."created_at" < ${end}
				UNION ALL
				SELECT tl."author_id", 'TIER_LIST'::text
				FROM "article_comments" c
				JOIN "tier_lists" tl ON tl."id" = c."tier_list_id"
				WHERE c."created_at" >= ${start} AND c."created_at" < ${end}
				UNION ALL
				SELECT p."author_id", 'POST'::text
				FROM "article_comments" c
				JOIN "posts" p ON p."id" = c."post_id"
				WHERE c."created_at" >= ${start} AND c."created_at" < ${end}
			) x
			WHERE x.user_id IS NOT NULL
			GROUP BY x.user_id, x.target_type
		`
	)
	const commentsReceived = new Map<
		number,
		{ total: number; by_type: Record<string, number> }
	>()
	for (const row of commentsReceivedRows) {
		if (row.user_id === null) continue
		const entry = commentsReceived.get(row.user_id) ?? {
			total: 0,
			by_type: emptyByType(),
		}
		entry.total += row.c
		addByType(entry.by_type, row.target_type, row.c)
		commentsReceived.set(row.user_id, entry)
	}

	const starsGivenRows = await prisma.star.groupBy({
		by: ['user_id', 'target_type'],
		where: { created_at: range },
		_count: { _all: true },
	})
	const starsGiven = new Map<
		number,
		{ total: number; by_type: Record<string, number> }
	>()
	for (const row of starsGivenRows) {
		const entry = starsGiven.get(row.user_id) ?? {
			total: 0,
			by_type: emptyByType(),
		}
		entry.total += row._count._all
		addByType(entry.by_type, String(row.target_type), row._count._all)
		starsGiven.set(row.user_id, entry)
	}

	const starsReceivedRows = await prisma.$queryRaw<ReceivedRow[]>(
		Prisma.sql`
			SELECT x.user_id, x.target_type, count(*)::int AS c
			FROM (
				SELECT b."author_id" AS user_id, 'BUILD'::text AS target_type
				FROM "stars" s
				JOIN "builds" b ON b."id" = s."target_id"
				WHERE s."target_type" = 'BUILD'
					AND s."created_at" >= ${start} AND s."created_at" < ${end}
				UNION ALL
				SELECT a."author_id", 'ARTICLE'::text
				FROM "stars" s
				JOIN "articles" a ON a."id" = s."target_id"
				WHERE s."target_type" = 'ARTICLE'
					AND s."created_at" >= ${start} AND s."created_at" < ${end}
				UNION ALL
				SELECT ar."author_id", 'ART'::text
				FROM "stars" s
				JOIN "arts" ar ON ar."id" = s."target_id"
				WHERE s."target_type" = 'ART'
					AND s."created_at" >= ${start} AND s."created_at" < ${end}
				UNION ALL
				SELECT tl."author_id", 'TIER_LIST'::text
				FROM "stars" s
				JOIN "tier_lists" tl ON tl."id" = s."target_id"
				WHERE s."target_type" = 'TIER_LIST'
					AND s."created_at" >= ${start} AND s."created_at" < ${end}
				UNION ALL
				SELECT p."author_id", 'POST'::text
				FROM "stars" s
				JOIN "posts" p ON p."id" = s."target_id"
				WHERE s."target_type" = 'POST'
					AND s."created_at" >= ${start} AND s."created_at" < ${end}
			) x
			WHERE x.user_id IS NOT NULL
			GROUP BY x.user_id, x.target_type
		`
	)
	const starsReceived = new Map<
		number,
		{ total: number; by_type: Record<string, number> }
	>()
	for (const row of starsReceivedRows) {
		if (row.user_id === null) continue
		const entry = starsReceived.get(row.user_id) ?? {
			total: 0,
			by_type: emptyByType(),
		}
		entry.total += row.c
		addByType(entry.by_type, row.target_type, row.c)
		starsReceived.set(row.user_id, entry)
	}

	const achievementsRows = await prisma.userAchievement.findMany({
		where: { unlocked_at: range },
		select: {
			user_id: true,
			unlocked_at: true,
			achievement: {
				select: {
					slug: true,
					title: true,
					description: true,
					icon: true,
					rarity: true,
					hidden: true,
				},
			},
		},
	})
	const achievements = new Map<
		number,
		Array<{
			slug: string
			title: string
			icon: string
			rarity: string
			hidden: boolean
			unlocked_at: string
		}>
	>()
	for (const row of achievementsRows) {
		const list = achievements.get(row.user_id) ?? []
		list.push({
			slug: row.achievement.slug,
			title: row.achievement.title,
			icon: row.achievement.icon,
			rarity: row.achievement.rarity,
			hidden: row.achievement.hidden,
			unlocked_at: row.unlocked_at.toISOString(),
		})
		achievements.set(row.user_id, list)
	}

	const awardVotesRows = await prisma.awardVote.groupBy({
		by: ['user_id'],
		where: { created_at: range, excluded_at: null },
		_count: { _all: true },
	})
	const awardVotes = new Map<number, number>()
	for (const row of awardVotesRows)
		awardVotes.set(row.user_id, row._count._all)

	const stageRows = await prisma.$queryRaw<StageRow[]>(
		Prisma.sql`
			SELECT sa."user_id" AS user_id, ss."type"::text AS type, count(*)::int AS c
			FROM "stage_attendance" sa
			JOIN "stage_sessions" ss ON ss."id" = sa."session_id"
			WHERE sa."user_id" IS NOT NULL
				AND sa."status" IN ('PRESENT', 'LATE')
				AND ss."started_at" >= ${start} AND ss."started_at" < ${end}
			GROUP BY sa."user_id", ss."type"
		`
	)
	const stagesAttended = new Map<
		number,
		{ total: number; by_type: Record<string, number> }
	>()
	for (const row of stageRows) {
		const entry = stagesAttended.get(row.user_id) ?? {
			total: 0,
			by_type: { TOURNAMENT: 0, BRAWL: 0, BASE_CAPTURE: 0 },
		}
		entry.total += row.c
		entry.by_type[row.type] =
			(entry.by_type[row.type] ?? 0) + row.c
		stagesAttended.set(row.user_id, entry)
	}

	const goldDropRows = await prisma.$queryRaw<GoldDropRow[]>(
		Prisma.sql`
			SELECT cm."user_id" AS user_id, count(*)::int AS c
			FROM "gold_drop_attendees" gda
			JOIN "clan_members" cm ON cm."id" = gda."member_id"
			JOIN "gold_drops" gd ON gd."id" = gda."drop_id"
			WHERE cm."user_id" IS NOT NULL
				AND gd."date" >= ${start} AND gd."date" < ${end}
			GROUP BY cm."user_id"
		`
	)
	const goldDrops = new Map<number, number>()
	for (const row of goldDropRows) goldDrops.set(row.user_id, row.c)

	const clanProfiles = await prisma.userClanProfile.findMany({
		where: { is_active: true },
		select: {
			user_id: true,
			clan: { select: { id: true, name: true, tag: true } },
		},
	})
	const clanHistory = await prisma.clanHistory.findMany({
		where: { seen_at: range, user_id: { not: null } },
		orderBy: { seen_at: 'desc' },
		select: {
			user_id: true,
			clan_id: true,
			clan_name: true,
			clan_tag: true,
		},
	})
	const clansByUser = new Map<
		number,
		Array<{ id: string; name: string; tag: string }>
	>()
	const addClan = (
		userId: number | null,
		clan: { id: string; name: string; tag: string }
	) => {
		if (userId === null) return
		const list = clansByUser.get(userId) ?? []
		if (list.some((c) => c.id === clan.id)) return
		if (list.length >= 20) return
		list.push(clan)
		clansByUser.set(userId, list)
	}
	for (const profile of clanProfiles) addClan(profile.user_id, profile.clan)
	for (const row of clanHistory) {
		if (row.user_id === null) continue
		addClan(row.user_id, {
			id: row.clan_id,
			name: row.clan_name,
			tag: row.clan_tag,
		})
	}

	const personalRows = await prisma.personalMonthlySnapshot.findMany({
		where: { year },
		orderBy: [{ user_id: 'asc' }, { month: 'asc' }],
		select: {
			user_id: true,
			month: true,
			region: true,
			character_name: true,
			character_uuid: true,
			data: true,
		},
	})
	const personalByUser = new Map<number, PersonalYearMonthRow[]>()
	for (const row of personalRows) {
		const list = personalByUser.get(row.user_id) ?? []
		list.push({
			month: row.month,
			region: row.region,
			character_name: row.character_name,
			character_uuid: row.character_uuid,
			data: row.data,
		})
		personalByUser.set(row.user_id, list)
	}

	const monthlyEventRows = await prisma.$queryRaw<MonthlyEventRow[]>(
		Prisma.sql`
			WITH events AS (
				SELECT "author_id" AS user_id, "created_at" AS ts
				FROM "builds"
				WHERE "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "author_id", "created_at"
				FROM "posts"
				WHERE "author_id" IS NOT NULL
					AND "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "author_id", "created_at"
				FROM "articles"
				WHERE "author_id" IS NOT NULL AND "status" = 'APPROVED'
					AND "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "author_id", "created_at"
				FROM "arts"
				WHERE "author_id" IS NOT NULL
					AND "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "author_id", "created_at"
				FROM "tier_lists"
				WHERE "author_id" IS NOT NULL AND "kind" = 'USER' AND "is_public" = true
					AND "removed_at" IS NULL
					AND "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "author_id", "created_at"
				FROM "article_comments"
				WHERE "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "user_id", "created_at"
				FROM "stars"
				WHERE "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT "user_id", "unlocked_at"
				FROM "UserAchievement"
				WHERE "unlocked_at" >= ${start} AND "unlocked_at" < ${end}
				UNION ALL
				SELECT "user_id", "created_at"
				FROM "award_votes"
				WHERE "excluded_at" IS NULL
					AND "created_at" >= ${start} AND "created_at" < ${end}
				UNION ALL
				SELECT sa."user_id", ss."started_at"
				FROM "stage_attendance" sa
				JOIN "stage_sessions" ss ON ss."id" = sa."session_id"
				WHERE sa."user_id" IS NOT NULL
					AND sa."status" IN ('PRESENT', 'LATE')
					AND ss."started_at" >= ${start} AND ss."started_at" < ${end}
			)
			SELECT
				user_id,
				to_char(ts + interval '3 hours', 'YYYY-MM') AS month,
				count(*)::int AS cnt,
				min(ts) AS first_ts,
				max(ts) AS last_ts
			FROM events
			WHERE user_id IS NOT NULL
			GROUP BY user_id, month
		`
	)
	const timeline = new Map<
		number,
		{
			eventsByMonth: number[]
			total: number
			first: Date | null
			last: Date | null
		}
	>()
	for (const row of monthlyEventRows) {
		const entry = timeline.get(row.user_id) ?? {
			eventsByMonth: Array.from({ length: 12 }, () => 0),
			total: 0,
			first: null,
			last: null,
		}
		const monthIndex = Number(row.month.slice(5, 7)) - 1
		if (monthIndex >= 0 && monthIndex < 12)
			entry.eventsByMonth[monthIndex] += row.cnt
		entry.total += row.cnt
		if (!entry.first || row.first_ts < entry.first)
			entry.first = row.first_ts
		if (!entry.last || row.last_ts > entry.last) entry.last = row.last_ts
		timeline.set(row.user_id, entry)
	}

	const rankEntries = users.map((u) => ({
		user_id: u.id,
		score: timeline.get(u.id)?.total ?? 0,
	}))
	const ranks = computeRanks(rankEntries)

	const rows: BuildRecapsResult['rows'] = []
	for (const user of users) {
		const timelineEntry = timeline.get(user.id) ?? {
			eventsByMonth: Array.from({ length: 12 }, () => 0),
			total: 0,
			first: null,
			last: null,
		}
		const rank = ranks.get(user.id) ?? {
			rank: null,
			percentile: 0,
			users_ranked: users.length,
		}
		const mostActiveMonthIndex = timelineEntry.eventsByMonth.reduce(
			(best, count, index, arr) =>
				count > arr[best] ? index : best,
			0
		)
		const mostActiveMonth =
			timelineEntry.total > 0 ? mostActiveMonthIndex + 1 : null

		const achList = [...(achievements.get(user.id) ?? [])].sort((a, b) => {
			const rarityDiff =
				(RARITY_RANK[b.rarity] ?? 0) - (RARITY_RANK[a.rarity] ?? 0)
			if (rarityDiff !== 0) return rarityDiff
			return a.unlocked_at < b.unlocked_at ? -1 : 1
		})

		const stages = stagesAttended.get(user.id) ?? {
			total: 0,
			by_type: { TOURNAMENT: 0, BRAWL: 0, BASE_CAPTURE: 0 },
		}
		const commentsW = commentsWritten.get(user.id) ?? {
			total: 0,
			by_type: {},
		}
		const commentsR = commentsReceived.get(user.id) ?? {
			total: 0,
			by_type: emptyByType(),
		}
		const starsG = starsGiven.get(user.id) ?? {
			total: 0,
			by_type: emptyByType(),
		}
		const starsR = starsReceived.get(user.id) ?? {
			total: 0,
			by_type: emptyByType(),
		}

		const personal = buildPersonalYearSection(
			personalByUser.get(user.id) ?? []
		)

		const data = {
			schema_version: RECAP_SCHEMA_VERSION,
			year,
			period: {
				start: start.toISOString(),
				end: end.toISOString(),
			},
			account: {
				joined_at: user.joined_at.toISOString(),
				days_on_site: Math.max(
					0,
					Math.floor(
						(end.getTime() - user.joined_at.getTime()) / 86_400_000
					)
				),
				joined_this_year:
					user.joined_at >= start && user.joined_at < end,
			},
			content: {
				builds: { created: buildCreated.get(user.id) ?? 0 },
				posts: {
					created: postCreated.get(user.id) ?? 0,
					top: postTop.has(user.id)
						? toTopItem(postTop.get(user.id)!)
						: null,
				},
				articles: {
					created: articleCreated.get(user.id) ?? 0,
					top: articleTop.has(user.id)
						? toTopItem(articleTop.get(user.id)!)
						: null,
				},
				arts: {
					created: artCreated.get(user.id) ?? 0,
					top: artTop.has(user.id)
						? toTopItem(artTop.get(user.id)!)
						: null,
				},
				tier_lists: {
					created: tierListCreated.get(user.id) ?? 0,
					top: tierListTop.has(user.id)
						? toTopItem(tierListTop.get(user.id)!)
						: null,
				},
			},
			interactions: {
				comments: {
					written: commentsW,
					received: commentsR,
				},
				stars: {
					given: starsG,
					received: starsR,
				},
				award_votes: {
					cast: awardVotes.get(user.id) ?? 0,
				},
			},
			achievements: {
				unlocked: achList.length,
				items: achList,
				rarest: achList[0] ?? null,
			},
			clan: {
				stages_attended: stages,
				gold_drops_attended: goldDrops.get(user.id) ?? 0,
				clans: clansByUser.get(user.id) ?? [],
			},
			personal,
			summary: {
				total_events: timelineEntry.total,
				activity_score: timelineEntry.total,
				rank: rank.rank,
				percentile: rank.percentile,
				users_ranked: rank.users_ranked,
				events_by_month: timelineEntry.eventsByMonth,
				most_active_month: mostActiveMonth,
				first_activity_at: timelineEntry.first
					? timelineEntry.first.toISOString()
					: null,
				last_activity_at: timelineEntry.last
					? timelineEntry.last.toISOString()
					: null,
			},
		}

		rows.push({
			user_id: user.id,
			data,
			activity_score: timelineEntry.total,
		})
	}

	return { usersCount: users.length, rows }
}
