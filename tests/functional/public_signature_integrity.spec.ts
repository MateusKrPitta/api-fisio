import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Company from '#models/company'
import User from '#models/user'
import Patient from '#models/patient'
import Notification from '#models/notification'
import { DateTime } from 'luxon'

const VALID_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

test.group('Public Signature Integrity & Payroll Leak Prevention', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('signs evaluation publicly once, notifies evaluator, blocks post-signature tampering, and hides user payroll fields', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Assinatura Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const admin = await User.create({
      fullName: 'Dra. Avaliadora',
      email: `sign-admin-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-SIGN',
      companyId: company.id,
      active: true,
      pixKey: 'chave-pix-secreta@banco.com',
      baseSalary: 9500,
    })

    const patient = await Patient.create({
      userId: admin.id,
      companyId: company.id,
      name: 'Paciente Assinatura',
      cpf: '777.888.999-00',
      phone: '(11) 94444-7777',
      birthdate: DateTime.fromISO('1985-04-02'),
      gender: 'Feminino',
      sessionRate: 160,
    })

    // 1. Create form record and verify user payroll fields are NOT leaked in response
    const createRes = await client
      .post(`/api/v1/patients/${patient.id}/form-records`)
      .json({
        recordDate: '2026-12-30',
        answers: { dor: 3 },
        notes: 'Avaliação inicial',
      })
      .loginAs(admin)
    createRes.assertStatus(201)
    const created = createRes.body()
    assert.isUndefined(created.user?.pixKey)
    assert.isUndefined(created.user?.baseSalary)
    assert.isString(created.signatureToken)

    // 2. Public signature succeeds once
    const signRes = await client
      .post(`/api/v1/public/evaluations/${created.signatureToken}/sign`)
      .json({
        signatureImage: VALID_PNG_DATA_URL,
        signedByName: 'Paciente Assinatura',
      })
    signRes.assertStatus(200)
    assert.equal(signRes.body().signatureStatus, 'assinado')

    // Automatic clinical notification created for evaluator
    const notif = await Notification.query()
      .where('user_id', admin.id)
      .where('category', 'clinical')
      .first()
    assert.isNotNull(notif)

    // 3. Re-signing returns 409 Conflict
    const resignRes = await client
      .post(`/api/v1/public/evaluations/${created.signatureToken}/sign`)
      .json({
        signatureImage: VALID_PNG_DATA_URL,
        signedByName: 'Outro Nome',
      })
    resignRes.assertStatus(409)

    // 4. Attempting to tamper with signed evaluation via PUT returns 409 Conflict
    const tamperRes = await client
      .put(`/api/v1/form-records/${created.id}`)
      .json({ answers: { dor: 10 }, notes: 'Alterado após assinatura' })
      .loginAs(admin)
    tamperRes.assertStatus(409)
  })
})
