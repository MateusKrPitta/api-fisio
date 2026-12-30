import logger from '@adonisjs/core/services/logger'
import Notification, {
  type NotificationCategory,
  type NotificationSeverity,
} from '#models/notification'
import User from '#models/user'
import Patient from '#models/patient'
import Appointment from '#models/appointment'
import FinancialRecord from '#models/financial_record'
import SubscriptionInvoice from '#models/subscription_invoice'
import WebPushService from '#services/web_push_service'
import {
  SYSTEM_RELEASES,
  type ReleaseHighlight,
  type ReleaseTargetRole,
  type SystemRelease,
} from '#data/releases'
import { DateTime } from 'luxon'

interface CreateNotificationInput {
  userId: number
  companyId?: number | null
  category: NotificationCategory
  severity?: NotificationSeverity
  title: string
  message: string
  link?: string | null
  dedupeKey?: string | null
  /** Whether to also dispatch an async Web Push to the recipient's subscribed mobile/desktop devices */
  sendPush?: boolean
}

// Lightweight per-process cache so daily operational checks run at most once per user per day
const dailySyncCache = new Map<string, { todayBirthdayCount: number }>()

export default class NotificationService {
  /**
   * Clear in-memory daily sync cache (useful in automated tests).
   */
  static clearDailySyncCache() {
    dailySyncCache.clear()
  }

  /**
   * Persist one or more notifications in a fail-safe manner.
   */
  static async createMany(items: CreateNotificationInput[]) {
    if (!items.length) return
    try {
      const uniqueByUserAndDedupe = new Map<string, CreateNotificationInput>()
      for (const item of items) {
        if (!item.userId) continue
        const key = item.dedupeKey ? `${item.userId}:${item.dedupeKey}` : `${item.userId}:${Math.random()}`
        uniqueByUserAndDedupe.set(key, item)
      }

      const toInsert: Array<{
        userId: number
        companyId: number | null
        category: NotificationCategory
        severity: NotificationSeverity
        title: string
        message: string
        link: string | null
        dedupeKey: string | null
      }> = []

      for (const item of uniqueByUserAndDedupe.values()) {
        if (item.dedupeKey) {
          const exists = await Notification.query()
            .select('id')
            .where('user_id', item.userId)
            .where('dedupe_key', item.dedupeKey)
            .first()
          if (exists) continue
        }

        toInsert.push({
          userId: item.userId,
          companyId: item.companyId ?? null,
          category: item.category,
          severity: item.severity || 'info',
          title: item.title.slice(0, 160),
          message: item.message.slice(0, 360),
          link: item.link ? item.link.slice(0, 255) : null,
          dedupeKey: item.dedupeKey ? item.dedupeKey.slice(0, 120) : null,
        })
      }

      if (toInsert.length > 0) {
        await Notification.createMany(toInsert)

        // Dispatch Web Push asynchronously (fire-and-forget) for real-time events without blocking HTTP
        const pushItems = Array.from(uniqueByUserAndDedupe.values()).filter(
          (item) =>
            item.sendPush !== false &&
            toInsert.some(
              (ins) =>
                ins.userId === item.userId &&
                (ins.dedupeKey ? ins.dedupeKey === item.dedupeKey : ins.title === item.title.slice(0, 160))
            )
        )

        if (pushItems.length > 0 && WebPushService.isConfigured()) {
          // Group identical payloads across recipients to minimize DB lookups
          const groups = new Map<
            string,
            {
              userIds: number[]
              title: string
              body: string
              url: string | null
              category: NotificationCategory
              severity: NotificationSeverity
            }
          >()

          for (const item of pushItems) {
            const groupKey = `${item.category}|${item.severity || 'info'}|${item.title}|${item.message}|${item.link || ''}`
            const existing = groups.get(groupKey)
            if (existing) {
              existing.userIds.push(item.userId)
            } else {
              groups.set(groupKey, {
                userIds: [item.userId],
                title: item.title,
                body: item.message,
                url: item.link ?? null,
                category: item.category,
                severity: item.severity || 'info',
              })
            }
          }

          for (const g of groups.values()) {
            void WebPushService.sendToUsers(g.userIds, {
              title: g.title,
              body: g.body,
              url: g.url,
              category: g.category,
              severity: g.severity,
            })
          }
        }
      }
    } catch (err) {
      logger.error({ err }, 'NotificationService.createMany failure')
    }
  }

  /**
   * Helper to resolve active clinic_admin IDs for a given company.
   */
  private static async getClinicAdminIds(companyId?: number | null): Promise<number[]> {
    if (!companyId) return []
    const admins = await User.query()
      .select('id')
      .where('company_id', companyId)
      .where('role', 'clinic_admin')
      .where('active', true)
    return admins.map((u) => u.id)
  }

  /**
   * Helper to resolve active superadmin IDs.
   */
  private static async getSuperAdminIds(): Promise<number[]> {
    const admins = await User.query()
      .select('id')
      .where('role', 'superadmin')
      .where('active', true)
    return admins.map((u) => u.id)
  }

  /**
   * Trigger: Patient signed an evaluation via public signature link.
   * RBAC: Evaluator (physiotherapist/admin) + clinic_admins of the clinic (NEVER secretary).
   */
  static async notifyEvaluationSigned(params: {
    companyId?: number | null
    evaluatorUserId?: number | null
    patientName: string
    signedByName?: string | null
    recordId: number
  }) {
    try {
      const recipientIds = new Set<number>()
      if (params.evaluatorUserId) {
        const evaluator = await User.query()
          .select('id', 'role', 'active')
          .where('id', params.evaluatorUserId)
          .first()
        if (evaluator && evaluator.active !== false && evaluator.role !== 'secretary') {
          recipientIds.add(evaluator.id)
        }
      }
      const adminIds = await this.getClinicAdminIds(params.companyId)
      adminIds.forEach((id) => recipientIds.add(id))

      const signer = params.signedByName || params.patientName
      await this.createMany(
        Array.from(recipientIds).map((userId) => ({
          userId,
          companyId: params.companyId ?? null,
          category: 'clinical' as const,
          severity: 'success' as const,
          title: 'Avaliação assinada digitalmente',
          message: `${signer} assinou a avaliação clínica de ${params.patientName}.`,
          link: '/evaluations',
          dedupeKey: `eval_signed:${params.recordId}:user:${userId}`,
        }))
      )
    } catch (err) {
      logger.error({ err }, 'NotificationService.notifyEvaluationSigned failure')
    }
  }

  /**
   * Trigger: Patient submitted an NPS satisfaction survey.
   * RBAC: Responsible physio + clinic_admins (NEVER secretary).
   */
  static async notifySatisfactionAnswered(params: {
    companyId?: number | null
    therapistUserId?: number | null
    patientName: string
    npsScore: number
    surveyId: number
  }) {
    try {
      const recipientIds = new Set<number>()
      if (params.therapistUserId) {
        const therapist = await User.query()
          .select('id', 'role', 'active')
          .where('id', params.therapistUserId)
          .first()
        if (therapist && therapist.active !== false && therapist.role !== 'secretary') {
          recipientIds.add(therapist.id)
        }
      }
      const adminIds = await this.getClinicAdminIds(params.companyId)
      adminIds.forEach((id) => recipientIds.add(id))

      const severity: NotificationSeverity =
        params.npsScore <= 6 ? 'danger' : params.npsScore <= 8 ? 'warning' : 'success'
      const title =
        params.npsScore <= 6
          ? `Atenção: pesquisa NPS baixa (${params.npsScore}/10)`
          : `Nova pesquisa NPS recebida (${params.npsScore}/10)`

      await this.createMany(
        Array.from(recipientIds).map((userId) => ({
          userId,
          companyId: params.companyId ?? null,
          category: 'clinical' as const,
          severity,
          title,
          message: `${params.patientName} respondeu a pesquisa de satisfação com nota ${params.npsScore}/10.`,
          link: '/reports',
          dedupeKey: `nps_answered:${params.surveyId}:user:${userId}`,
        }))
      )
    } catch (err) {
      logger.error({ err }, 'NotificationService.notifySatisfactionAnswered failure')
    }
  }

  /**
   * Trigger: Appointment created by another team member (e.g., secretary/admin) for a physiotherapist.
   * RBAC: Assigned professional only (when actor !== assigned user).
   */
  static async notifyAppointmentAssigned(params: {
    companyId?: number | null
    assignedUserId: number
    actorUserId: number
    actorName: string
    patientName: string
    dateStr: string
    startTime: string
    appointmentId: number
  }) {
    if (!params.assignedUserId || params.assignedUserId === params.actorUserId) return
    try {
      const formattedDate = params.dateStr.includes('-')
        ? params.dateStr.split('T')[0].split('-').reverse().join('/')
        : params.dateStr

      await this.createMany([
        {
          userId: params.assignedUserId,
          companyId: params.companyId ?? null,
          category: 'schedule',
          severity: 'info',
          title: `Novo agendamento · ${params.startTime}`,
          message: `${params.patientName} em ${formattedDate} (por ${params.actorName}).`,
          link: '/appointments',
          dedupeKey: `appt_assigned:${params.appointmentId}:user:${params.assignedUserId}`,
        },
      ])
    } catch (err) {
      logger.error({ err }, 'NotificationService.notifyAppointmentAssigned failure')
    }
  }

  /**
   * Trigger: Financial record reversed from baixado to pendente.
   * RBAC: clinic_admins of the clinic ONLY (never secretary or physiotherapist).
   */
  static async notifyFinancialReversal(params: {
    companyId?: number | null
    actorName: string
    recordId: number
    title: string
    amount: number
  }) {
    try {
      const adminIds = await this.getClinicAdminIds(params.companyId)
      if (!adminIds.length) return

      const formattedAmount = Number(params.amount || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      })

      await this.createMany(
        adminIds.map((userId) => ({
          userId,
          companyId: params.companyId ?? null,
          category: 'financial' as const,
          severity: 'warning' as const,
          title: 'Baixa financeira estornada',
          message: `${params.actorName} estornou "${params.title}" (${formattedAmount}) para Pendente.`,
          link: '/financial',
        }))
      )
    } catch (err) {
      logger.error({ err }, 'NotificationService.notifyFinancialReversal failure')
    }
  }

  /**
   * Trigger: SaaS subscription invoice paid via Mercado Pago webhook.
   * RBAC: clinic_admins of that clinic + superadmins.
   */
  static async notifySubscriptionPaid(params: {
    companyId?: number | null
    companyName: string
    invoiceId: number
    invoiceTitle: string
    amount: number
  }) {
    try {
      const [clinicAdminIds, superAdminIds] = await Promise.all([
        this.getClinicAdminIds(params.companyId),
        this.getSuperAdminIds(),
      ])

      const formattedAmount = Number(params.amount || 0).toLocaleString('pt-BR', {
        style: 'currency',
        currency: 'BRL',
      })

      const items: CreateNotificationInput[] = [
        ...clinicAdminIds.map((userId) => ({
          userId,
          companyId: params.companyId ?? null,
          category: 'financial' as const,
          severity: 'success' as const,
          title: 'Pagamento de assinatura confirmado',
          message: `A fatura "${params.invoiceTitle}" (${formattedAmount}) foi confirmada e sua assinatura está ativa.`,
          link: '/financial',
          dedupeKey: `sub_paid:${params.invoiceId}:user:${userId}`,
        })),
        ...superAdminIds.map((userId) => ({
          userId,
          companyId: null,
          category: 'financial' as const,
          severity: 'success' as const,
          title: `Fatura paga: ${params.companyName}`,
          message: `${params.companyName} quitou "${params.invoiceTitle}" (${formattedAmount}) via Mercado Pago.`,
          link: '/admin',
          dedupeKey: `sub_paid:${params.invoiceId}:user:${userId}`,
        })),
      ]

      await this.createMany(items)
    } catch (err) {
      logger.error({ err }, 'NotificationService.notifySubscriptionPaid failure')
    }
  }

  /**
   * Filter highlights of a release according to the user's RBAC role.
   */
  private static formatReleaseForRole(release: SystemRelease, role: string) {
    const allowedHighlights: ReleaseHighlight[] = release.highlights.filter(
      (h) => !h.roles || h.roles.includes(role as ReleaseTargetRole)
    )
    return {
      version: release.version,
      publishedAt: release.publishedAt,
      expiresAt: release.expiresAt,
      title: release.title,
      summary: release.summary,
      showModal: Boolean(release.showModal),
      highlights: allowedHighlights.map((h) => ({
        title: h.title,
        description: h.description,
        tag: h.tag || 'melhoria',
        link: h.link || null,
      })),
    }
  }

  /**
   * Returns the single newest eligible unseen release for a user, enforcing:
   * 1. RBAC (`targetRoles`)
   * 2. Active validity window (`publishedAt <= now <= expiresAt`)
   * 3. Never show old releases to newly registered users (`user.createdAt < publishedAt`)
   * 4. Never repeat once seen (`user.lastSeenReleaseVersion`)
   */
  static getPendingReleaseForUser(user: User) {
    const now = DateTime.now()
    const role = user.role as ReleaseTargetRole

    const lastSeenRelease = user.lastSeenReleaseVersion
      ? SYSTEM_RELEASES.find((r) => r.version === user.lastSeenReleaseVersion)
      : null
    const lastSeenPublishedAt = lastSeenRelease ? DateTime.fromISO(lastSeenRelease.publishedAt) : null

    const eligible = SYSTEM_RELEASES.filter((release) => {
      if (!release.targetRoles.includes(role)) return false

      const publishedAt = DateTime.fromISO(release.publishedAt)
      const expiresAt = DateTime.fromISO(release.expiresAt)
      if (!publishedAt.isValid || !expiresAt.isValid) return false
      if (now < publishedAt || now > expiresAt) return false

      // Critical rule: never show releases published BEFORE the user signed up
      if (user.createdAt && user.createdAt >= publishedAt) return false

      // Never repeat if already seen (or if user already saw a newer release)
      if (user.lastSeenReleaseVersion === release.version) return false
      if (lastSeenPublishedAt && lastSeenPublishedAt.isValid && publishedAt <= lastSeenPublishedAt) {
        return false
      }

      return true
    }).sort((a, b) => DateTime.fromISO(b.publishedAt).toMillis() - DateTime.fromISO(a.publishedAt).toMillis())

    if (eligible.length === 0) return null
    const latest = eligible[0]
    const formatted = this.formatReleaseForRole(latest, role)
    return formatted.highlights.length > 0 ? formatted : null
  }

  /**
   * Fetch a specific release version for on-demand viewing (e.g. clicking bell notification).
   */
  static getReleaseByVersionForUser(version: string, user: User) {
    const release = SYSTEM_RELEASES.find((r) => r.version === version)
    if (!release) return null

    const role = user.role as ReleaseTargetRole
    if (!release.targetRoles.includes(role)) return null

    const now = DateTime.now()
    const publishedAt = DateTime.fromISO(release.publishedAt)
    const expiresAt = DateTime.fromISO(release.expiresAt)
    if (!publishedAt.isValid || !expiresAt.isValid) return null
    if (now < publishedAt || now > expiresAt) return null
    if (user.createdAt && user.createdAt >= publishedAt) return null

    const formatted = this.formatReleaseForRole(release, role)
    return formatted.highlights.length > 0 ? formatted : null
  }

  /**
   * Persist that the user has seen a release version so it never repeats across devices.
   */
  static async markReleaseSeen(user: User, version: string) {
    const release = SYSTEM_RELEASES.find((r) => r.version === version)
    if (!release) return false

    if (user.lastSeenReleaseVersion !== version) {
      user.lastSeenReleaseVersion = version
      await user.save()
    }

    const nowSql = DateTime.now().toSQL({ includeOffset: false })
    await Notification.query()
      .where('user_id', user.id)
      .where('dedupe_key', `release:${version}:user:${user.id}`)
      .whereNull('read_at')
      .update({ read_at: nowSql })

    return true
  }

  /**
   * Ensure daily operational alerts exist once per day per user, respecting strict RBAC & tenant scope.
   * Cached in-memory by `${user.id}:${todayStr}` so subsequent polls cost ZERO extra DB queries.
   * When triggered by the background scheduler (`sendPush: true`), also wakes the user's mobile lock screen.
   */
  static async ensureDailyAlerts(
    user: User,
    options: { sendPush?: boolean } = {}
  ): Promise<{ todayBirthdayCount: number }> {
    const now = DateTime.now().setZone('America/Sao_Paulo')
    const todayStr = now.toISODate()!
    const cacheKey = `${user.id}:${todayStr}`

    const cached = dailySyncCache.get(cacheKey)
    if (cached) {
      return cached
    }

    // Evict stale keys periodically to keep memory bounded
    if (dailySyncCache.size > 5000) {
      dailySyncCache.clear()
    }

    let todayBirthdayCount = 0
    const alerts: CreateNotificationInput[] = []

    try {
      const isSuper = user.role === 'superadmin'
      const isClinicAdmin = user.role === 'clinic_admin'
      const isPhysio = user.role === 'physiotherapist'
      const isSecretary = user.role === 'secretary'

      // 0. Daily Agenda Digest for today's active sessions (clinic_admin, physiotherapist, secretary — NEVER superadmin)
      if (!isSuper) {
        const agendaQuery = Appointment.query()
          .select('id', 'patient_id', 'start_time', 'status')
          .where('date', todayStr)
          .whereNotIn('status', [
            'cancelado',
            'desmarcado',
            'ausente',
            'finalizado',
            'concluido',
            'concluído',
            'atendido',
          ])
          .orderBy('start_time', 'asc')
          .preload('patient', (pq) => pq.select('id', 'name'))

        if ((isClinicAdmin || isSecretary) && user.companyId) {
          agendaQuery.where((q) => {
            q.where('company_id', user.companyId!).orWhere('user_id', user.id)
          })
        } else {
          agendaQuery.where('user_id', user.id)
        }

        const todayAppointments = await agendaQuery
        const todayAgendaCount = todayAppointments.length

        if (todayAgendaCount > 0) {
          const firstApp = todayAppointments[0]
          const firstTime = firstApp.startTime ? String(firstApp.startTime).slice(0, 5) : ''
          const firstPatient = firstApp.patient?.name || 'Paciente'
          const firstPreview = firstTime
            ? `Primeiro às ${firstTime} com ${firstPatient}.`
            : `Primeiro atendimento: ${firstPatient}.`

          alerts.push({
            userId: user.id,
            companyId: user.companyId ?? null,
            category: 'schedule',
            severity: 'info',
            title:
              todayAgendaCount === 1
                ? 'Agenda de hoje · 1 atendimento'
                : `Agenda de hoje · ${todayAgendaCount} atendimentos`,
            message: firstPreview,
            link: '/atendimentos',
            dedupeKey: `daily_today_agenda:${todayStr}:user:${user.id}`,
          })
        }
      }

      // 1. Birthdays today (clinic_admin, physiotherapist, secretary — NEVER superadmin)
      if (!isSuper) {
        const bQuery = Patient.query().select('id', 'name', 'birthdate').whereNotNull('birthdate')
        if ((isClinicAdmin || isSecretary) && user.companyId) {
          bQuery.where((q) => {
            q.where('company_id', user.companyId!).orWhere('user_id', user.id)
          })
        } else {
          bQuery.where('user_id', user.id)
        }
        const patientsWithBday = await bQuery
        const todayBirthdays = patientsWithBday.filter(
          (p) => p.birthdate?.month === now.month && p.birthdate?.day === now.day
        )
        todayBirthdayCount = todayBirthdays.length

        if (todayBirthdayCount > 0) {
          const namesPreview = todayBirthdays
            .slice(0, 2)
            .map((p) => p.name)
            .join(', ')
          const extraText = todayBirthdayCount > 2 ? ` e +${todayBirthdayCount - 2}` : ''
          alerts.push({
            userId: user.id,
            companyId: user.companyId ?? null,
            category: 'birthday',
            severity: 'info',
            title:
              todayBirthdayCount === 1
                ? '1 aniversariante hoje'
                : `${todayBirthdayCount} aniversariantes hoje`,
            message: `${namesPreview}${extraText} faz(em) aniversário hoje. Envie uma mensagem de parabéns!`,
            link: '/aniversariantes',
            dedupeKey: `daily_bday:${todayStr}:user:${user.id}`,
          })
        }
      }

      // 2. Pending clinical evolutions (clinic_admin & physiotherapist ONLY — NEVER secretary or superadmin)
      if (isClinicAdmin || isPhysio) {
        const evolQuery = Appointment.query()
          .whereRaw(`(notes IS NULL OR trim(notes) = '' OR notes LIKE 'Sessão %')`)
          .whereRaw(`(images IS NULL OR images = '[]' OR trim(images) = '')`)
          .whereNotIn('status', ['cancelado', 'desmarcado', 'ausente'])
          .where((q) => {
            q.where('date', '<=', todayStr).orWhereIn('status', [
              'finalizado',
              'concluido',
              'concluído',
              'atendido',
            ])
          })
          .count('* as total')

        if (isClinicAdmin && user.companyId) {
          evolQuery.where((q) => {
            q.where('company_id', user.companyId!).orWhere('user_id', user.id)
          })
        } else {
          evolQuery.where('user_id', user.id)
        }

        const evolRes = await evolQuery.first()
        const pendingEvolCount = Number(evolRes?.$extras?.total || 0)

        if (pendingEvolCount > 0) {
          alerts.push({
            userId: user.id,
            companyId: user.companyId ?? null,
            category: 'clinical',
            severity: 'warning',
            title:
              pendingEvolCount === 1
                ? '1 evolução pendente'
                : `${pendingEvolCount} evoluções pendentes`,
            message:
              pendingEvolCount === 1
                ? 'Você tem 1 atendimento aguardando registro de evolução.'
                : `Você tem ${pendingEvolCount} atendimentos aguardando registro de evolução.`,
            link: '/evolutions',
            dedupeKey: `daily_evol:${todayStr}:user:${user.id}`,
          })
        }
      }

      // 3. Pending financial receivables due up to today (clinic_admin ONLY)
      if (isClinicAdmin) {
        const finQuery = FinancialRecord.query()
          .where('type', 'receita')
          .where('status', 'pendente')
          .where('date', '<=', todayStr)
          .count('* as total')
          .sum('amount as sum_amount')

        if (user.companyId) {
          finQuery.where((q) => {
            q.where('company_id', user.companyId!).orWhere('user_id', user.id)
          })
        } else {
          finQuery.where('user_id', user.id)
        }

        const finRes = await finQuery.first()
        const pendingFinCount = Number(finRes?.$extras?.total || 0)
        const pendingFinSum = Number(finRes?.$extras?.sum_amount || 0)

        if (pendingFinCount > 0) {
          const formattedSum = pendingFinSum.toLocaleString('pt-BR', {
            style: 'currency',
            currency: 'BRL',
          })
          alerts.push({
            userId: user.id,
            companyId: user.companyId ?? null,
            category: 'financial',
            severity: 'warning',
            title:
              pendingFinCount === 1
                ? '1 recebimento financeiro pendente'
                : `${pendingFinCount} recebimentos financeiros pendentes`,
            message: `Você possui ${formattedSum} em receitas aguardando confirmação de baixa até hoje.`,
            link: '/financial',
            dedupeKey: `daily_fin:${todayStr}:user:${user.id}`,
          })
        }

        // 4. Clinic's own overdue SaaS subscription invoices (clinic_admin ONLY)
        if (user.companyId) {
          const invRes = await SubscriptionInvoice.query()
            .where('company_id', user.companyId)
            .where((q) => {
              q.where('status', 'overdue').orWhere((sub) => {
                sub.where('status', 'pending').where('due_date', '<=', todayStr)
              })
            })
            .count('* as total')
            .first()
          const overdueSubCount = Number(invRes?.$extras?.total || 0)
          if (overdueSubCount > 0) {
            alerts.push({
              userId: user.id,
              companyId: user.companyId,
              category: 'financial',
              severity: 'danger',
              title: 'Fatura da assinatura pendente',
              message:
                overdueSubCount === 1
                  ? 'Existe 1 fatura da assinatura da clínica vencida ou vencendo hoje.'
                  : `Existem ${overdueSubCount} faturas da assinatura da clínica vencidas ou vencendo hoje.`,
              link: '/profile',
              dedupeKey: `daily_clinic_sub:${todayStr}:user:${user.id}`,
            })
          }
        }
      }

      // 5. Superadmin: overdue SaaS subscription invoices across clinics
      if (isSuper) {
        const superInvRes = await SubscriptionInvoice.query()
          .where((q) => {
            q.where('status', 'overdue').orWhere((sub) => {
              sub.where('status', 'pending').where('due_date', '<', todayStr)
            })
          })
          .count('* as total')
          .first()
        const overdueAll = Number(superInvRes?.$extras?.total || 0)
        if (overdueAll > 0) {
          alerts.push({
            userId: user.id,
            companyId: null,
            category: 'financial',
            severity: 'danger',
            title:
              overdueAll === 1
                ? '1 fatura SaaS em atraso'
                : `${overdueAll} faturas SaaS em atraso`,
            message: 'Confira o painel administrativo para acompanhar as assinaturas em aberto.',
            link: '/admin',
            dedupeKey: `daily_super_sub:${todayStr}:user:${user.id}`,
          })
        }
      }

      // 6. Latest eligible release notification (once per release, never for users created after publishedAt)
      const pendingRelease = this.getPendingReleaseForUser(user)
      if (pendingRelease) {
        alerts.push({
          userId: user.id,
          companyId: user.companyId ?? null,
          category: 'system',
          severity: 'info',
          title: pendingRelease.title,
          message: pendingRelease.summary,
          link: `release:${pendingRelease.version}`,
          dedupeKey: `release:${pendingRelease.version}:user:${user.id}`,
        })
      }

      if (alerts.length > 0) {
        const shouldSendPush = Boolean(options.sendPush)
        await this.createMany(alerts.map((a) => ({ ...a, sendPush: shouldSendPush })))
      }

      dailySyncCache.set(cacheKey, { todayBirthdayCount })
    } catch (err) {
      logger.error({ err }, 'NotificationService.ensureDailyAlerts failure')
    }

    return { todayBirthdayCount }
  }
}
