import app from '@adonisjs/core/services/app'
import logger from '@adonisjs/core/services/logger'
import PushSchedulerService from '#services/push_scheduler_service'

/**
 * Lightweight background scheduler for proactive mobile lock-screen Web Push reminders.
 * Runs exclusively in the HTTP server ('web') environment — never during tests, CLI commands, or builds.
 */
if (app.getEnvironment() === 'web') {
  const INTERVAL_MS = 10 * 60 * 1000 // every 10 minutes
  const INITIAL_DELAY_MS = 60 * 1000 // 1 minute after server boot

  const bootTimer = setTimeout(() => {
    void PushSchedulerService.runCycle().catch((err) => {
      logger.warn({ err }, 'Initial push scheduler cycle failed')
    })

    const recurringTimer = setInterval(() => {
      void PushSchedulerService.runCycle().catch((err) => {
        logger.warn({ err }, 'Recurring push scheduler cycle failed')
      })
    }, INTERVAL_MS)

    recurringTimer.unref()
  }, INITIAL_DELAY_MS)

  bootTimer.unref()
}
