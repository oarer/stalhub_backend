import { describe, expect, test } from 'bun:test'
import {
	sortUserStats,
	type UnoUserStatItem,
} from '@/app/api/admin/uno/uno.service'
import { isTrustedProxyIp, normalizeIp } from '@/utils/auto-ban'
import {
	shouldRecordUnoAbuse,
	shouldBlockForViolations,
} from '@/utils/auto-ban/uno'

describe('normalizeIp', () => {
	test('strips the IPv4-mapped prefix from a valid mapped address', () => {
		expect(normalizeIp('::ffff:172.19.0.1')).toBe('172.19.0.1')
		expect(normalizeIp('::FFFF:10.0.0.5')).toBe('10.0.0.5')
	})

	test('keeps plain addresses unchanged', () => {
		expect(normalizeIp('172.19.0.1')).toBe('172.19.0.1')
		expect(normalizeIp('2001:db8::1')).toBe('2001:db8::1')
	})

	test('keeps the prefix when the remainder is not a real IPv4', () => {
		expect(normalizeIp('::ffff:not-an-ip')).toBe('::ffff:not-an-ip')
		expect(normalizeIp('::ffff:1.2.3.256')).toBe('::ffff:1.2.3.256')
		expect(normalizeIp('::ffff:1.2.3')).toBe('::ffff:1.2.3')
	})
})

describe('isTrustedProxyIp', () => {
	test('trusts mapped IPv4 socket IP via CIDR (production bug case)', () => {
		expect(isTrustedProxyIp('::ffff:172.19.0.1', ['172.19.0.0/16'])).toBe(
			true
		)
	})

	test('trusts mapped IPv4 socket IP via exact entry', () => {
		expect(isTrustedProxyIp('::ffff:172.19.0.1', ['172.19.0.1'])).toBe(true)
	})

	test('trusts plain IPv4 socket IP via CIDR', () => {
		expect(isTrustedProxyIp('172.19.0.1', ['172.19.0.0/16'])).toBe(true)
	})

	test('rejects mapped socket IP with empty trusted list', () => {
		expect(isTrustedProxyIp('::ffff:172.19.0.1', [])).toBe(false)
	})

	test('rejects foreign IP not in trusted list', () => {
		expect(isTrustedProxyIp('203.0.113.5', ['172.19.0.0/16'])).toBe(false)
	})

	test('always trusts loopback addresses regardless of the list', () => {
		expect(isTrustedProxyIp('::1', [])).toBe(true)
		expect(isTrustedProxyIp('127.0.0.1', [])).toBe(true)
		expect(isTrustedProxyIp('::ffff:127.0.0.1', [])).toBe(true)
	})
})

describe('shouldBlockForViolations', () => {
	test('blocks only above threshold', () => {
		expect(shouldBlockForViolations(0, 20)).toBe(false)
		expect(shouldBlockForViolations(20, 20)).toBe(false)
		expect(shouldBlockForViolations(21, 20)).toBe(true)
	})

	test('is disabled when threshold is 0', () => {
		expect(shouldBlockForViolations(999, 0)).toBe(false)
		expect(shouldBlockForViolations(999, -1)).toBe(false)
	})
})

describe('shouldRecordUnoAbuse', () => {
	test('ignores auth, ban, rate-limit and maintenance responses', () => {
		expect(shouldRecordUnoAbuse(401)).toBe(false)
		expect(shouldRecordUnoAbuse(403)).toBe(false)
		expect(shouldRecordUnoAbuse(429)).toBe(false)
		expect(shouldRecordUnoAbuse(503)).toBe(false)
	})

	test('records other client and server errors', () => {
		expect(shouldRecordUnoAbuse(400)).toBe(true)
		expect(shouldRecordUnoAbuse(422)).toBe(true)
		expect(shouldRecordUnoAbuse(500)).toBe(true)
	})

	test('ignores successful statuses', () => {
		expect(shouldRecordUnoAbuse(200)).toBe(false)
	})
})

describe('sortUserStats', () => {
	test('sorts by hits descending', () => {
		const items: UnoUserStatItem[] = [
			{
				user_id: 1,
				username: 'a',
				hits: 5,
				auto_blocked: false,
				manual_banned: false,
			},
			{
				user_id: 2,
				username: 'b',
				hits: 90,
				auto_blocked: true,
				manual_banned: false,
			},
			{
				user_id: 3,
				username: null,
				hits: 0,
				auto_blocked: false,
				manual_banned: true,
			},
		]
		const sorted = sortUserStats(items)
		expect(sorted.map((item) => item.user_id)).toEqual([2, 1, 3])
	})

	test('does not mutate the input array', () => {
		const items: UnoUserStatItem[] = [
			{
				user_id: 1,
				username: 'a',
				hits: 5,
				auto_blocked: false,
				manual_banned: false,
			},
			{
				user_id: 2,
				username: 'b',
				hits: 90,
				auto_blocked: false,
				manual_banned: false,
			},
		]
		sortUserStats(items)
		expect(items[0].user_id).toBe(1)
	})

	test('keeps manual bans with zero hits in the list', () => {
		const items: UnoUserStatItem[] = [
			{
				user_id: 3,
				username: null,
				hits: 0,
				auto_blocked: false,
				manual_banned: true,
			},
			{
				user_id: 4,
				username: null,
				hits: 0,
				auto_blocked: false,
				manual_banned: false,
			},
		]
		expect(sortUserStats(items)).toHaveLength(2)
	})
})
