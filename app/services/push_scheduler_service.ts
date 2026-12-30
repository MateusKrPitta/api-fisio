import logger from '@adonisjs/core/services/logger'
import PushSubscription from '#models/push_subscription'
import User from '#models/user'
import Appointment from '#models/appointment'
import NotificationService from '#services/notification_service'
import WebPushService from '#services/web_push_service'
import { DateTime } from 'luxon'

const CLINIC_TIMEZONE = 'America/Sao_Paulo'
const REMINDER_WINDOW_MIN = 1
const REMINDER_WINDOW_MAX = 35

export default class PushSchedulerService {
  private static running = false

  /**
   * Parse "HH:mm" or "HH:mm:ss" into minutes since midnight.
   */
  private static parseTimeToMinutes(raw?: string | null): number | null {
    if (!raw) return null
    const parts = String(raw).trim().split(':')
    if (parts.length < 2) return null
    const hours = Number(parts[0])
    const minutes = Number(parts[1])
    if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null
    if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null
    return hours * 60 + minutes
  }

  /**
   * Run a single lightweight cycle of proactive lock-screen reminders ONLY for users
   * who actively subscribed to Web Push on at least one device.
   *
   * 1. Morning daily digest (07:30–11:59 BRT): wakes lock screen once per day with today's agenda & alerts.
   * 2. Upcoming appointment reminder (1–35 min before start_time): wakes lock screen before each session.
   */
  static async runCycle(options: {
    referenceNow?: DateTime
    skipConfigCheck?: boolean
  } = {}): Promise<{ checkedUsers: number; upcomingRemindersSent: number }> {
    if (this.running) return { checkedUsers: 0, upcomingRemindersSent: 0 }
    if (!options.skipConfigCheck && !WebPushService.isConfigured()) {
      return { checkedUsers: 0, upcomingRemindersSent: 0 }
    }

    this.running = true
    let checkedUsers = 0
    let upcomingRemindersSent = 0

    try {
      const subRows = await PushSubscription.query().select('user_id').distinct('user_id')
      const subscribedUserIds = subRows
        .map((r) => Number(r.userId))
        .filter((id) => Number.isInteger(id) && id > 0)

      if (subscribedUserIds.length === 0) {
        return { checkedUsers: 0, upcomingRemindersSent: 0 }
      }

      const users = await User.query()
        .whereIn('id', subscribedUserIds)
        .where('active', true)

      const now = (options.referenceNow || DateTime.now()).setZone(CLINIC_TIMEZONE)
      const todayStr = now.toISODate()!
      const nowMinutes = now.hour * 60 + now.minute
      const isMorningDigestWindow = nowMinutes >= 7 * 60 + 30 && nowMinutes < 12 * 60

      for (const user of users) {
        checkedUsers += 1

        // 1. Morning lock-screen digest (deduplicated once per day per user)
        if (isMorningDigestWindow) {
          await NotificationService.ensureDailyAlerts(user, { sendPush: true })
        }

        // 2. Upcoming appointment push reminders (clinic roles only, NEVER superadmin)
        if (user.role === 'superadmin') continue

        const isClinicWide =
          (user.role === 'clinic_admin' || user.role === 'secretary') && Boolean(user.companyId)

        const apptQuery = Appointment.query()
          .select('id', 'patient_id', 'start_time', 'status')
          .where('date', todayStr)
          .whereIn('status', ['pendente', 'confirmado'])
          .preload('patient', (pq) => pq.select('id', 'name'))

        if (isClinicWide) {
          apptQuery.where((q) => {
            q.where('company_id', user.companyId!).orWhere('user_id', user.id)
          })
        } else {
          apptQuery.where('user_id', user.id)
        }

        const todayAppts = await apptQuery
        const remindersToCreate = []

        for (const app of todayAppts) {
          const startMin = this.parseTimeToMinutes(app.startTime)
          if (startMin === null) continue

          const diffMinutes = startMin - nowMinutes
          if (diffMinutes < REMINDER_WINDOW_MIN || diffMinutes > REMINDER_WINDOW_MAX) continue

          const timeLabel = String(app.startTime).slice(0, 5)
          const patientName = app.patient?.name || 'Paciente'
          const timingText =
            diffMinutes <= 5
              ? `${patientName} começa em instantes.`
              : `${patientName} em ${diffMinutes} min.`

          remindersToCreate.push({
            userId: user.id,
            companyId: user.companyId ?? null,
            category: 'schedule' as const,
            severity: 'info' as const,
            title: `Próximo atendimento · ${timeLabel}`,
            message: timingText,
            link: '/atendimentos',
            dedupeKey: `push_upcoming_appt:${app.id}:user:${user.id}`,
            sendPush: true,
          })
        }

        if (remindersToCreate.length > 0) {
          await NotificationService.createMany(remindersToCreate)
          upcomingRemindersSent += remindersToCreate.length
        }
      }
    } catch (err) {
      logger.error({ err }, 'PushSchedulerService.runCycle failure')
    } finally {
      this.running = false
    }

    return { checkedUsers, upcomingRemindersSent }
  }
}
