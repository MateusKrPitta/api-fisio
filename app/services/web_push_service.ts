import * as webpush from 'web-push'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import PushSubscription from '#models/push_subscription'
import { DateTime } from 'luxon'

export interface WebPushPayload {
  title: string
  body: string
  url?: string | null
  tag?: string
  category?: string
  severity?: 'info' | 'success' | 'warning' | 'danger'
}

export default class WebPushService {
  private static configured = false

  private static ensureConfigured(): boolean {
    if (this.configured) return true

    const publicKey = env.get('VAPID_PUBLIC_KEY')?.trim()
    const privateKey = env.get('VAPID_PRIVATE_KEY')?.trim()
    const subject = env.get('VAPID_SUBJECT')?.trim() || 'mailto:suporte@fismovie.com.br'

    if (!publicKey || !privateKey) {
      return false
    }

    try {
      webpush.setVapidDetails(subject, publicKey, privateKey)
      this.configured = true
      return true
    } catch (err) {
      logger.error({ err }, 'WebPushService VAPID configuration error')
      return false
    }
  }

  static getPublicKey(): string | null {
    const key = env.get('VAPID_PUBLIC_KEY')?.trim()
    return key && env.get('VAPID_PRIVATE_KEY')?.trim() ? key : null
  }

  static isConfigured(): boolean {
    return this.ensureConfigured()
  }

  /**
   * Dispatch push notifications asynchronously to all registered devices of the given user IDs.
   * Automatically prunes expired/revoked endpoints (HTTP 404 / 410).
   */
  static async sendToUsers(userIds: number[], payload: WebPushPayload): Promise<void> {
    if (!userIds.length || !this.ensureConfigured()) return

    try {
      const uniqueIds = Array.from(new Set(userIds.filter((id) => Number.isInteger(id) && id > 0)))
      if (!uniqueIds.length) return

      const subscriptions = await PushSubscription.query()
        .select('id', 'user_id', 'endpoint', 'p256dh', 'auth')
        .whereIn('user_id', uniqueIds)

      if (!subscriptions.length) return

      const safeUrl =
        payload.url && payload.url.startsWith('/')
          ? payload.url
          : payload.url?.startsWith('release:')
          ? '/notifications'
          : '/notifications'

      const serializedPayload = JSON.stringify({
        title: payload.title.slice(0, 120),
        body: payload.body.slice(0, 260),
        url: safeUrl,
        tag: payload.tag || `fismovie-${payload.category || 'general'}`,
        category: payload.category || 'system',
        severity: payload.severity || 'info',
      })

      const expiredIds: number[] = []
      const deliveredIds: number[] = []

      await Promise.allSettled(
        subscriptions.map(async (sub) => {
          try {
            await webpush.sendNotification(
              {
                endpoint: sub.endpoint,
                keys: {
                  p256dh: sub.p256dh,
                  auth: sub.auth,
                },
              },
              serializedPayload,
              {
                TTL: 60 * 60 * 24, // 24h
                urgency: payload.severity === 'danger' ? 'high' : 'normal',
              }
            )
            deliveredIds.push(sub.id)
          } catch (err: any) {
            const statusCode = Number(err?.statusCode || err?.status || 0)
            if (statusCode === 404 || statusCode === 410) {
              expiredIds.push(sub.id)
            } else {
              logger.warn(
                { statusCode, subId: sub.id, userId: sub.userId, errMsg: err?.message },
                'WebPush delivery failed for subscription'
              )
            }
          }
        })
      )

      if (expiredIds.length > 0) {
        await PushSubscription.query().whereIn('id', expiredIds).delete()
      }

      if (deliveredIds.length > 0) {
        const nowSql = DateTime.now().toSQL({ includeOffset: false })
        await PushSubscription.query().whereIn('id', deliveredIds).update({ last_used_at: nowSql })
      }
    } catch (err) {
      logger.error({ err }, 'WebPushService.sendToUsers failure')
    }
  }
}
