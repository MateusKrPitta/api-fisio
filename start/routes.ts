/*
|--------------------------------------------------------------------------
| Routes file
|--------------------------------------------------------------------------
|
| The routes file is used for defining the HTTP routes.
|
*/

import { middleware } from '#start/kernel'
import router from '@adonisjs/core/services/router'
import { controllers } from '#generated/controllers'
import { loginLimiter, signupLimiter, publicSignatureLimiter, aiReportLimiter, webhookLimiter } from '#start/limiter'



router.get('/', () => {
  return { hello: 'world' }
})

router
  .group(() => {
    // Public evaluation preview & digital signature endpoints (no login required, rate-limited)
    const PatientFormRecordsController = () => import('#controllers/patient_form_records_controller')
    const SatisfactionSurveysController = () => import('#controllers/satisfaction_surveys_controller')
    const CommercialLeadsController = () => import('#controllers/commercial_leads_controller')
    router.get('public/evaluations/:token', [PatientFormRecordsController, 'showPublic']).use(publicSignatureLimiter)
    router.post('public/evaluations/:token/sign', [PatientFormRecordsController, 'signPublic']).use(publicSignatureLimiter)
    router.get('public/satisfaction-surveys/:token', [SatisfactionSurveysController, 'showPublic']).use(publicSignatureLimiter)
    router.post('public/satisfaction-surveys/:token', [SatisfactionSurveysController, 'submitPublic']).use(publicSignatureLimiter)
    router.post('public/leads', [CommercialLeadsController, 'storePublic']).use(publicSignatureLimiter)

    // Initial database seeding trigger endpoint (Protected: explicit local dev or constant-time SEED_SECRET_KEY)
    router.get('system-init-seed', async ({ request, response }) => {
      const crypto = await import('node:crypto')
      const isDev = process.env.NODE_ENV === 'development'
      const isLocalhost = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.ip())
      const secretKey = process.env.SEED_SECRET_KEY || ''
      const providedKey = request.header('x-seed-key') || ''

      let authorizedWithKey = false
      if (secretKey && providedKey) {
        const expectedBuf = Buffer.from(secretKey, 'utf8')
        const providedBuf = Buffer.from(providedKey, 'utf8')
        authorizedWithKey =
          expectedBuf.length === providedBuf.length && crypto.timingSafeEqual(expectedBuf, providedBuf)
      }
      const authorizedInLocalDev = Boolean(isDev && isLocalhost)

      if (!authorizedWithKey && !authorizedInLocalDev) {
        return response.status(403).json({
          error: 'Acesso negado. A rota de inicialização do sistema é restrita a ambiente local de desenvolvimento ou requer SEED_SECRET_KEY válida.',
        })
      }

      const User = (await import('#models/user')).default
      const Company = (await import('#models/company')).default

      const company = await Company.updateOrCreate(
        { name: 'Clínica Fisioterapia FisMovie' },
        {
          name: 'Clínica Fisioterapia FisMovie',
          cnpj: '12.345.678/0001-90',
          crefito: '1234-SP',
          email: 'contato@fismovie.com.br',
          phone: '(11) 99999-9999',
          address: 'Av. Paulista, 1000 - São Paulo, SP',
          status: 'active',
        }
      )

      const existingAdmin = await User.findBy('email', 'admin@sistema.com.br')
      if (!existingAdmin) {
        await User.create({
          fullName: 'Administrador Master',
          email: 'admin@sistema.com.br',
          password: 'admin',
          crefito: 'ADMIN-MASTER',
          role: 'superadmin',
          active: true,
        })
      }

      const existingMilene = await User.findBy('email', 'milene@crefito.com.br')
      if (!existingMilene) {
        await User.create({
          fullName: 'Dra. Milene Salmazo',
          email: 'milene@crefito.com.br',
          crefito: '123456-F',
          password: 'admin',
          role: 'clinic_admin',
          companyId: company.id,
          active: true,
        })
      }

      return { success: true, message: 'Seeds executados com sucesso no banco de dados!' }
    }).use(publicSignatureLimiter)

    router
      .group(() => {
        router.post('signup', [controllers.NewAccount, 'store']).use(signupLimiter)
        router.post('login', [controllers.AccessTokens, 'store']).use(loginLimiter)
      })
      .prefix('auth')
      .as('auth')

    router
      .group(() => {
        router.get('profile', [controllers.Profile, 'show'])
        router.post('onboarding', [controllers.Profile, 'updateOnboarding'])
        router.post('logout', [controllers.AccessTokens, 'destroy'])
      })
      .prefix('account')
      .as('profile')
      .use(middleware.auth())

    router
      .group(() => {
        const DashboardController = () => import('#controllers/dashboard_controller')
        const PatientsController = () => import('#controllers/patients_controller')
        const EvaluationsController = () => import('#controllers/evaluations_controller')
        const AppointmentsController = () => import('#controllers/appointments_controller')

        // Dashboard Metrics
        router.get('dashboard', [DashboardController, 'metrics'])

        // Birthdays & Patients CRUD
        router.get('birthdays', [PatientsController, 'birthdays'])
        router.get('patients', [PatientsController, 'index'])
        router.get('patients/:id', [PatientsController, 'show'])
        router.get('patients/:id/evolutions', [PatientsController, 'evolutions'])
        router.post('patients', [PatientsController, 'store'])
        router.put('patients/:id', [PatientsController, 'update'])
        router.delete('patients/:id', [PatientsController, 'destroy'])

        // Evaluations
        router.get('patients/:patientId/evaluations', [EvaluationsController, 'index'])
        router.post('patients/:patientId/evaluations', [EvaluationsController, 'store'])
        router.delete('evaluations/:id', [EvaluationsController, 'destroy'])

        // Appointments CRUD & Baixa
        router.get('appointments', [AppointmentsController, 'index'])
        router.get('appointments/:id', [AppointmentsController, 'show'])
        router.post('appointments', [AppointmentsController, 'store'])
        router.put('appointments/:id', [AppointmentsController, 'update'])
        router.post('appointments/:id/baixa', [AppointmentsController, 'baixa'])
        router.delete('appointments/:id', [AppointmentsController, 'destroy'])

        const CustomModulesController = () => import('#controllers/custom_modules_controller')
        const FormTemplatesController = () => import('#controllers/form_templates_controller')
        const FinancialRecordsController = () => import('#controllers/financial_records_controller')

        // Custom Modules & Fields
        router.get('custom-modules', [CustomModulesController, 'index'])
        router.get('custom-modules/:id', [CustomModulesController, 'show'])
        router.post('custom-modules', [CustomModulesController, 'store'])
        router.put('custom-modules/:id', [CustomModulesController, 'update'])
        router.delete('custom-modules/:id', [CustomModulesController, 'destroy'])

        // Form Templates ("Fichas Técnicas")
        router.get('form-templates', [FormTemplatesController, 'index'])
        router.get('form-templates/:id', [FormTemplatesController, 'show'])
        router.post('form-templates', [FormTemplatesController, 'store'])
        router.put('form-templates/:id', [FormTemplatesController, 'update'])
        router.delete('form-templates/:id', [FormTemplatesController, 'destroy'])

        // Patient Form Records
        router.get('patients/:patientId/form-records', [PatientFormRecordsController, 'index']).as('patient_form_records.index')
        router.get('form-records/:id', [PatientFormRecordsController, 'show']).as('form_records.show')
        router.get('patients/:patientId/form-records/:id', [PatientFormRecordsController, 'show']).as('patient_form_records.show_nested')
        router.post('patients/:patientId/form-records', [PatientFormRecordsController, 'store']).as('patient_form_records.store')
        router.put('form-records/:id', [PatientFormRecordsController, 'update']).as('form_records.update')
        router.put('patients/:patientId/form-records/:id', [PatientFormRecordsController, 'update']).as('patient_form_records.update_nested')
        router.delete('form-records/:id', [PatientFormRecordsController, 'destroy']).as('form_records.destroy')
        router.delete('patients/:patientId/form-records/:id', [PatientFormRecordsController, 'destroy']).as('patient_form_records.destroy_nested')

        // AI Clinical Report Analysis & Saved Reports
        const AiReportsController = () => import('#controllers/ai_reports_controller')
        router.post('patients/:patientId/ai-report', [AiReportsController, 'generate']).use(aiReportLimiter)
        router.post('patients/:patientId/evolution-ai-report', [AiReportsController, 'generateEvolutionReport']).use(aiReportLimiter)
        router.get('patients/:patientId/saved-reports', [AiReportsController, 'index'])

        router.post('patients/:patientId/saved-reports', [AiReportsController, 'store'])
        router.delete('saved-reports/:id', [AiReportsController, 'destroy'])

        // Satisfaction Surveys (NPS)
        router.get('patients/:patientId/satisfaction-surveys', [SatisfactionSurveysController, 'index'])
        router.post('patients/:patientId/satisfaction-surveys', [SatisfactionSurveysController, 'store'])
        router.delete('satisfaction-surveys/:id', [SatisfactionSurveysController, 'destroy'])

        // Financial Records & Payroll (Prata & Ouro)
        router.get('financial-records', [FinancialRecordsController, 'index'])
        router.get('financial-records/payroll/preview', [FinancialRecordsController, 'payrollPreview'])
        router.post('financial-records/payroll/generate', [FinancialRecordsController, 'payrollGenerate'])
        router.post('financial-records', [FinancialRecordsController, 'store'])
        router.put('financial-records/:id', [FinancialRecordsController, 'update'])
        router.delete('financial-records/:id', [FinancialRecordsController, 'destroy'])

        const CompaniesController = () => import('#controllers/companies_controller')
        const TeamController = () => import('#controllers/team_controller')
        const SubscriptionInvoicesController = () => import('#controllers/subscription_invoices_controller')
        const SystemSettingsController = () => import('#controllers/system_settings_controller')

        // Companies Management (Super Admin & Clinic Admin)
        router.get('companies', [CompaniesController, 'index'])
        router.get('companies/:id', [CompaniesController, 'show'])
        router.post('companies', [CompaniesController, 'store'])
        router.put('companies/:id', [CompaniesController, 'update'])
        router.delete('companies/:id', [CompaniesController, 'destroy'])

        // Team Management
        router.get('team', [TeamController, 'index'])
        router.get('team/quota', [TeamController, 'quota'])
        router.get('team/:id', [TeamController, 'show'])
        router.post('team', [TeamController, 'store'])
        router.put('team/:id', [TeamController, 'update'])
        router.delete('team/:id', [TeamController, 'destroy'])

        // SaaS Subscriptions & Invoices (Super Admin & Clinic)
        router.get('subscription-invoices/summary', [SubscriptionInvoicesController, 'summary'])
        router.post('subscription-invoices/batch-generate', [SubscriptionInvoicesController, 'generateMonthlyBatch'])
        router.get('subscription-invoices', [SubscriptionInvoicesController, 'index'])
        router.post('subscription-invoices', [SubscriptionInvoicesController, 'store'])
        router.post('subscription-invoices/:id/pix', [SubscriptionInvoicesController, 'generatePix'])
        router.post('subscription-invoices/:id/checkout', [SubscriptionInvoicesController, 'generateCheckout'])
        router.post('subscription-invoices/:id/mark-as-paid', [SubscriptionInvoicesController, 'markAsPaid'])
        router.put('subscription-invoices/:id/status', [SubscriptionInvoicesController, 'updateStatus'])
        router.put('subscription-invoices/:id', [SubscriptionInvoicesController, 'update'])
        router.delete('subscription-invoices/:id', [SubscriptionInvoicesController, 'destroy'])

        // SuperAdmin System Settings & Mercado Pago API Keys
        router.get('system-settings', [SystemSettingsController, 'index'])
        router.post('system-settings', [SystemSettingsController, 'update'])
        router.post('system-settings/test-mercadopago', [SystemSettingsController, 'testConnection'])

        // SuperAdmin Acquisition Intelligence & Site Leads CRM
        router.get('admin/acquisition', [CommercialLeadsController, 'analytics'])
        router.patch('admin/leads/:id', [CommercialLeadsController, 'update'])

        // Notifications Center (Multi-Tenant & RBAC) + Web Push (VAPID)
        const NotificationsController = () => import('#controllers/notifications_controller')
        router.get('notifications/unread-count', [NotificationsController, 'unreadCount'])
        router.get('notifications/push/vapid-key', [NotificationsController, 'vapidPublicKey'])
        router.post('notifications/push/subscribe', [NotificationsController, 'subscribePush']).use(publicSignatureLimiter)
        router.post('notifications/push/unsubscribe', [NotificationsController, 'unsubscribePush'])
        router.post('notifications/push/test', [NotificationsController, 'sendTestPush']).use(publicSignatureLimiter)
        router.get('notifications/releases/:version', [NotificationsController, 'showRelease'])
        router.post('notifications/releases/:version/seen', [NotificationsController, 'markReleaseSeen'])
        router.get('notifications', [NotificationsController, 'index'])
        router.patch('notifications/read-all', [NotificationsController, 'markAllAsRead'])
        router.patch('notifications/:id/read', [NotificationsController, 'markAsRead'])
        router.delete('notifications/:id', [NotificationsController, 'destroy'])
      })
      .use(middleware.auth())

    // Public Mercado Pago Webhook (no auth token required, rate limited)
    const MercadoPagoWebhooksController = () => import('#controllers/mercadopago_webhooks_controller')
    router.post('webhooks/mercadopago', [MercadoPagoWebhooksController, 'handleWebhook']).use(webhookLimiter).as('webhooks.mercadopago.post')

  })
  .prefix('/api/v1')

