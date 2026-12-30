import type { HttpContext } from '@adonisjs/core/http'
import Notification, { type NotificationCategory } from '#models/notification'
import PushSubscription from '#models/push_subscription'
import NotificationService from '#services/notification_service'
import WebPushService from '#services/web_push_service'
import TenantGuardService from '#services/tenant_guard_service'
import {
  subscribePushValidator,
  unsubscribePushValidator,
} from '#validators/push_subscription'
import { DateTime } from 'luxon'

const VALID_CATEGORIES: NotificationCategory[] = [
  'clinical',
  'schedule',
  'financial',
  'birthday',
  'system',
]

export default class NotificationsController {
  /**
   * Allowed notification categories per RBAC role (defense-in-depth).
   */
  private getAllowedCategories(role: string): NotificationCategory[] {
    switch (role) {
      case 'superadmin':
        return ['financial', 'system']
      case 'clinic_admin':
        return ['clinical', 'schedule', 'financial', 'birthday', 'system']
      case 'physiotherapist':
        return ['clinical', 'schedule', 'birthday', 'system']
      case 'secretary':
        return ['schedule', 'birthday', 'system']
      default:
        return ['system']
    }
  }

  /**
   * Ultra-lightweight unread counter for the Header bell badge (~40 bytes JSON).
   */
  async unreadCount({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const { todayBirthdayCount } = await NotificationService.ensureDailyAlerts(user)
    const allowedCategories = this.getAllowedCategories(user.role)

    const countRow = await Notification.query()
      .where('user_id', user.id)
      .whereIn('category', allowedCategories)
      .whereNull('read_at')
      .count('* as total')
      .first()

    const eligibleRelease = NotificationService.getPendingReleaseForUser(user)

    return response.ok({
      unreadCount: Number(countRow?.$extras?.total || 0),
      todayBirthdayCount,
      pendingRelease: eligibleRelease?.showModal ? eligibleRelease : null,
    })
  }

  /**
   * Paginated notifications inbox for the authenticated user (fetched on-demand).
   */
  async index({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    await NotificationService.ensureDailyAlerts(user)

    const allowedCategories = this.getAllowedCategories(user.role)
    const page = Math.max(1, Number(request.input('page', 1)) || 1)
    const rawLimit = Number(request.input('limit', 15)) || 15
    const limit = Math.min(Math.max(1, rawLimit), 50)
    const onlyUnread = String(request.input('onlyUnread', 'false')) === 'true'
    const rawCategory = String(request.input('category', 'all')).toLowerCase()

    const requestedCategory =
      rawCategory !== 'all' && VALID_CATEGORIES.includes(rawCategory as NotificationCategory)
        ? (rawCategory as NotificationCategory)
        : null

    const effectiveCategories = requestedCategory
      ? allowedCategories.filter((c) => c === requestedCategory)
      : allowedCategories

    const buildListQuery = () => {
      const q = Notification.query()
        .select('id', 'category', 'severity', 'title', 'message', 'link', 'read_at', 'created_at')
        .where('user_id', user.id)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')

      if (effectiveCategories.length === 0) {
        q.whereRaw('1 = 0')
      } else {
        q.whereIn('category', effectiveCategories)
      }

      if (onlyUnread) {
        q.whereNull('read_at')
      }

      return q
    }

    const unreadQuery = Notification.query()
      .where('user_id', user.id)
      .whereIn('category', allowedCategories)
      .whereNull('read_at')
      .count('* as total')
      .first()

    let [paginated, unreadRow] = await Promise.all([
      buildListQuery().paginate(page, limit),
      unreadQuery,
    ])

    const total = Number(paginated.total || 0)
    const lastPage = Math.max(1, Math.ceil(total / limit))

    if (total > 0 && page > lastPage) {
      paginated = await buildListQuery().paginate(lastPage, limit)
    }

    const currentPage = Math.min(page, lastPage)

    return response.ok({
      unreadCount: Number(unreadRow?.$extras?.total || 0),
      data: paginated.all().map((n) => ({
        id: n.id,
        category: n.category,
        severity: n.severity,
        title: n.title,
        message: n.message,
        link: n.link,
        readAt: n.readAt,
        createdAt: n.createdAt,
      })),
      meta: {
        total,
        perPage: limit,
        currentPage,
        lastPage,
        firstPage: 1,
        hasMorePages: currentPage < lastPage,
      },
    })
  }

  /**
   * Mark a single notification as read (owned by authenticated user).
   */
  async markAsRead({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const id = Number(params.id)
    if (!Number.isInteger(id) || id <= 0) {
      return response.badRequest({ error: 'ID inválido.', message: 'ID inválido.' })
    }

    const notification = await Notification.query()
      .where('id', id)
      .where('user_id', user.id)
      .first()

    if (!notification) {
      return response.notFound({
        error: 'Notificação não encontrada.',
        message: 'Notificação não encontrada.',
      })
    }

    if (!notification.readAt) {
      notification.readAt = DateTime.now()
      await notification.save()
    }

    return response.ok({
      id: notification.id,
      readAt: notification.readAt,
    })
  }

  /**
   * Mark all unread notifications of the authenticated user as read.
   */
  async markAllAsRead({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const nowSql = DateTime.now().toSQL({ includeOffset: false })

    await Notification.query()
      .where('user_id', user.id)
      .whereNull('read_at')
      .update({ read_at: nowSql })

    return response.ok({ message: 'Todas as notificações foram marcadas como lidas.' })
  }

  /**
   * Delete a single notification owned by the authenticated user.
   */
  async destroy({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const id = Number(params.id)
    if (!Number.isInteger(id) || id <= 0) {
      return response.badRequest({ error: 'ID inválido.', message: 'ID inválido.' })
    }

    const notification = await Notification.query()
      .where('id', id)
      .where('user_id', user.id)
      .first()

    if (!notification) {
      return response.notFound({
        error: 'Notificação não encontrada.',
        message: 'Notificação não encontrada.',
      })
    }

    await notification.delete()
    return response.ok({ message: 'Notificação excluída com sucesso.' })
  }

  /**
   * Return details of a specific release version for the authenticated user's role.
   */
  async showRelease({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const version = String(params.version || '').trim()
    if (!version) {
      return response.badRequest({ error: 'Versão inválida.', message: 'Versão inválida.' })
    }

    const release = NotificationService.getReleaseByVersionForUser(version, user)
    if (!release) {
      return response.notFound({
        error: 'Novidade não encontrada ou expirada.',
        message: 'Novidade não encontrada ou expirada.',
      })
    }

    return response.ok(release)
  }

  /**
   * Mark a release version as seen by the authenticated user (never repeats).
   */
  async markReleaseSeen({ auth, params, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const version = String(params.version || '').trim()
    if (!version) {
      return response.badRequest({ error: 'Versão inválida.', message: 'Versão inválida.' })
    }

    const ok = await NotificationService.markReleaseSeen(user, version)
    if (!ok) {
      return response.notFound({ error: 'Versão não encontrada.', message: 'Versão não encontrada.' })
    }

    return response.ok({ seen: true, version })
  }

  /**
   * Return the public VAPID key so the frontend can register a Web Push subscription.
   */
  async vapidPublicKey({ response }: HttpContext) {
    const publicKey = WebPushService.getPublicKey()
    return response.ok({
      enabled: Boolean(publicKey),
      publicKey,
    })
  }

  /**
   * Save or update a Web Push subscription for the authenticated user & current device.
   */
  async subscribePush({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(subscribePushValidator)

    if (!TenantGuardService.isAllowedPushEndpoint(payload.endpoint)) {
      return response.badRequest({
        error: 'Endpoint de push inválido ou provedor não autorizado.',
        message: 'Endpoint de push inválido ou provedor não autorizado.',
      })
    }

    // Reassign endpoint to current user/company if the device switched accounts (prevents cross-tenant leaks)
    await PushSubscription.updateOrCreate(
      { endpoint: payload.endpoint },
      {
        userId: user.id,
        companyId: user.companyId || null,
        p256dh: payload.keys.p256dh,
        auth: payload.keys.auth,
        userAgent: payload.userAgent || request.header('user-agent')?.slice(0, 255) || null,
        lastUsedAt: DateTime.now(),
      }
    )

    return response.ok({
      subscribed: true,
      message: 'Notificações neste dispositivo ativadas com sucesso.',
    })
  }

  /**
   * Remove a Web Push subscription for the authenticated user.
   */
  async unsubscribePush({ auth, request, response }: HttpContext) {
    const user = auth.getUserOrFail()
    const payload = await request.validateUsing(unsubscribePushValidator)

    await PushSubscription.query()
      .where('user_id', user.id)
      .where('endpoint', payload.endpoint)
      .delete()

    return response.ok({
      subscribed: false,
      message: 'Notificações desativadas neste dispositivo.',
    })
  }

  /**
   * Send a lightweight test push notification to the authenticated user's subscribed devices.
   */
  async sendTestPush({ auth, response }: HttpContext) {
    const user = auth.getUserOrFail()
    if (!WebPushService.isConfigured()) {
      return response.badRequest({
        error: 'Web Push ainda não está configurado no servidor (chaves VAPID ausentes).',
        message: 'Web Push ainda não está configurado no servidor (chaves VAPID ausentes).',
      })
    }

    const result = await WebPushService.sendToUsers([user.id], {
      title: 'FisMovie • Alertas ativos',
      body: 'Tudo certo! Você receberá avisos importantes na tela de bloqueio deste dispositivo.',
      url: '/notifications',
      category: 'system',
      severity: 'success',
      tag: `fismovie-test-${Date.now()}`,
    })

    if (result.totalDevices === 0) {
      return response.badRequest({
        error: 'Nenhum dispositivo inscrito encontrado para sua conta. Ative os alertas primeiro.',
        message: 'Nenhum dispositivo inscrito encontrado para sua conta. Ative os alertas primeiro.',
      })
    }

    return response.ok({
      sent: result.sent > 0,
      deliveredDevices: result.sent,
      totalDevices: result.totalDevices,
      message:
        result.sent > 0
          ? `Notificação de teste enviada para ${result.sent} dispositivo(s).`
          : 'Não foi possível entregar o teste. Tente desativar e ativar novamente os alertas.',
    })
  }
}
