import { QUOTA_PER_MINUTE_NODE, QUOTA_WINDOW_MS } from './config'

const nextAtByNode = new Map<number | string, number>()

export function paceNode(
	nodeId: number | string,
	cost: number,
	now = Date.now()
): number {
	const interval = (QUOTA_WINDOW_MS / QUOTA_PER_MINUTE_NODE) * cost
	const readyAt = Math.max(now, nextAtByNode.get(nodeId) ?? 0)
	nextAtByNode.set(nodeId, readyAt + interval)
	return readyAt - now
}

export const sleep = (ms: number): Promise<void> =>
	new Promise((resolve) => setTimeout(resolve, ms))
