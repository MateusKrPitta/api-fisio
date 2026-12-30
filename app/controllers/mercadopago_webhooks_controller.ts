import type { HttpContext } from '@adonisjs/core/http'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import SubscriptionInvoice from '#models/subscription_invoice'
import { MercadoPagoService } from '#services/mercadopago_service'
import NotificationService from '#services/notification_service'
import { DateTime } from 'luxon'
import crypto from 'node:crypto'

export default class MercadoPagoWebhooksController {
  private verifySignature(request: HttpContext['request'], dataId: string): boolean {
    const secret = env.get('MP_WEBHOOK_SECRET') || process.env.MP_WEBHOOK_SECRET
    if (!secret) {
      // Se o segredo não estiver configurado no ambiente, confia na consulta direta à API oficial do MP
      return true
    }

    const xSignature = request.header('x-signature') || ''
    const xRequestId = request.header('x-request-id') || ''
    if (!xSignature || !xRequestId) return false

    const parts = Object.fromEntries(
      xSignature.split(',').map((part) => {
        const [k, v] = part.split('=').map((s) => s.trim())
        return [k, v]
      })
    )

    const ts = parts.ts
    const v1 = parts.v1
    if (!ts || !v1) return false

    // Anti-replay window: reject timestamps older/newer than 5 minutes (supports seconds or ms)
    const numericTs = Number(ts)
    if (!Number.isFinite(numericTs)) return false
    const tsMs = numericTs > 1e12 ? numericTs : numericTs * 1000
    if (Math.abs(Date.now() - tsMs) > 5 * 60 * 1000) {
      logger.warn({ dataId, ts }, 'Mercado Pago webhook rejected: timestamp outside 5m replay window')
      return false
    }

    const manifest = `id:${dataId};request-id:${xRequestId};ts:${ts};`
    const expected = crypto.createHmac('sha256', secret).update(manifest).digest('hex')

    const expectedBuf = Buffer.from(expected, 'utf8')
    const providedBuf = Buffer.from(v1, 'utf8')
    if (expectedBuf.length !== providedBuf.length) return false

    return crypto.timingSafeEqual(expectedBuf, providedBuf)
  }

  /**
   * Handle incoming notifications/webhooks from Mercado Pago
   */
  public async handleWebhook({ request, response }: HttpContext) {
    const query = request.qs()
    const body = request.body()

    // Mercado Pago sends action / type / topic either in query or body
    const type = query.type || query.topic || body.type || body.action
    const rawDataId = query['data.id'] || query.id || body.data?.id || body.id
    const dataId = rawDataId ? String(rawDataId).trim() : ''

    // Validate strictly numeric payment ID to prevent path traversal
    if (!/^\d+$/.test(dataId)) {
      return response.status(200).send('OK')
    }

    // Validate HMAC signature when MP_WEBHOOK_SECRET is configured
    if (!this.verifySignature(request, dataId)) {
      return response.unauthorized({ error: 'Assinatura do webhook inválida.' })
    }

    // Only process payment events
    if ((type === 'payment' || body.action?.startsWith('payment.')) && dataId) {
      try {
        const paymentData: any = await MercadoPagoService.checkPaymentStatus(dataId)

        if (paymentData && paymentData.status === 'approved') {
          const externalRef = paymentData.external_reference // e.g. "invoice_42"
          let invoice: SubscriptionInvoice | null = null

          if (externalRef && externalRef.startsWith('invoice_')) {
            const invoiceId = Number(externalRef.replace('invoice_', ''))
            if (!isNaN(invoiceId) && invoiceId > 0) {
              invoice = await SubscriptionInvoice.query().where('id', invoiceId).preload('company').first()
            }
          }

          if (!invoice) {
            invoice = await SubscriptionInvoice.query()
              .where('mpPaymentId', dataId)
              .preload('company')
              .first()
          }

          const paidAmount = Number(paymentData.transaction_amount || 0)
          const expectedAmount = Number(invoice?.amount || 0)
          const currencyValid = !paymentData.currency_id || paymentData.currency_id === 'BRL'

          const settleableStatuses = ['pending', 'overdue']
          if (
            invoice &&
            settleableStatuses.includes(invoice.status) &&
            currencyValid &&
            paidAmount >= expectedAmount - 0.01
          ) {
            invoice.status = 'paid'
            invoice.paidAt = DateTime.now()
            invoice.paymentMethod = (paymentData.payment_type_id as any) || 'pix'
            invoice.mpPaymentId = dataId
            await invoice.save()

            // Update & Reactivate Company
            const company = invoice.company
            if (company) {
              company.subscriptionStatus = 'active'
              company.status = 'active'
              company.lastPaymentDate = DateTime.now()

              const dueDay = company.dueDay || 10
              const nextMonth = DateTime.now().plus({ months: 1 })
              company.nextBillingDate = nextMonth.set({
                day: Math.min(dueDay, nextMonth.daysInMonth!),
              })
              await company.save()
            }

            await NotificationService.notifySubscriptionPaid({
              companyId: invoice.companyId,
              companyName: company?.name || 'Clínica',
              invoiceId: invoice.id,
              invoiceTitle: invoice.title,
              amount: Number(invoice.amount || 0),
            })
          }
        }
      } catch (err: any) {
        logger.error({ err }, 'Erro ao processar Webhook Mercado Pago')
      }
    }

    // Always return 200 OK to Mercado Pago so it does not retry needlessly
    return response.status(200).send('OK')
  }
}
