/*
 * SPDX-FileCopyrightText: 2026 Nextcloud GmbH and Nextcloud contributors
 * SPDX-License-Identifier: AGPL-3.0-or-later
 */

import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { defineComponent } from 'vue'
import { CHAT } from '../../constants.ts'

const mockStore = vi.hoisted(() => ({ current: null }))

vi.mock('vuex', async (importOriginal) => ({
	...(await importOriginal()),
	useStore: () => mockStore.current,
}))
vi.mock('vue-router', async (importOriginal) => ({
	...(await importOriginal()),
	useRoute: () => ({ name: 'conversation', hash: '' }),
}))
vi.mock('../useGetToken.ts', async () => {
	const { ref } = await import('vue')
	const token = ref('TOKEN')
	return { useGetToken: () => token }
})
vi.mock('../useGetThreadId.ts', async () => {
	const { ref } = await import('vue')
	const threadId = ref(0)
	return { useGetThreadId: () => threadId }
})

const TOKEN = 'TOKEN'

/**
 * @param {number} id message id
 */
function generateMessage(id) {
	return {
		id,
		token: TOKEN,
		actorType: 'users',
		actorId: 'alice',
		message: `Message ${id}`,
		messageType: 'comment',
		systemMessage: '',
		messageParameters: {},
	}
}

describe('useGetMessagesProvider', () => {
	let dispatch
	let chatStore
	let EventBus
	let useGetMessagesProvider

	beforeEach(async () => {
		vi.useFakeTimers()
		// Reset the module state of the composable (chat-relay support, timers) between tests
		vi.resetModules()
		;({ EventBus } = await import('../../services/EventBus.ts'))
		;({ useGetMessagesProvider } = await import('../useGetMessages.ts'))
		const { useChatStore } = await import('../../stores/chat.ts')

		setActivePinia(createPinia())
		chatStore = useChatStore()

		const conversation = { token: TOKEN, lastReadMessage: 41, lastMessage: generateMessage(41) }
		dispatch = vi.fn()
		mockStore.current = {
			getters: {
				conversation: () => conversation,
				findParticipant: () => ({ attendeeId: 1 }),
				isInLobby: false,
				message: () => undefined,
			},
			dispatch,
		}
	})

	afterEach(() => {
		vi.useRealTimers()
	})

	test.each([
		['HTTP 503', { response: { status: 503 } }],
		['network error', { code: 'ERR_NETWORK' }],
	])('fallback polling fetches the gap after the first chat-relay poll fails with %s', async (_, error) => {
		dispatch.mockImplementation(async (action) => {
			if (action === 'pollNewMessages') {
				throw error
			}
		})

		const wrapper = mount(defineComponent({
			setup() {
				useGetMessagesProvider()
				return () => null
			},
		}))
		await flushPromises()
		expect(chatStore.getLastKnownId(TOKEN)).toBe(41)

		// Signaling confirms chat-relay support, the first poll fails
		EventBus.emit('signaling-supported-features', ['chat-relay'])
		await flushPromises()
		expect(dispatch).toHaveBeenCalledWith('pollNewMessages', expect.objectContaining({ lastKnownMessageId: 41, timeout: 0 }))

		// Message 43 arrives over chat-relay, while 42 is missed
		EventBus.emit('signaling-message-received', { token: TOKEN, message: generateMessage(43) })
		expect(chatStore.getLastKnownId(TOKEN)).toBe(43)

		dispatch.mockClear()
		await vi.advanceTimersByTimeAsync(120_000)

		expect(dispatch).toHaveBeenCalledWith('fetchMessages', expect.objectContaining({
			token: TOKEN,
			lastKnownMessageId: 41,
			lookIntoFuture: CHAT.FETCH_NEW,
		}))

		wrapper.unmount()
	})
})
