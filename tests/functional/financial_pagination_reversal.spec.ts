import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Company from '#models/company'
import User from '#models/user'
import Patient from '#models/patient'
import FinancialRecord from '#models/financial_record'
import { DateTime } from 'luxon'

test.group('Financial — Pagination, Lean Payload & Baixa/Estorno', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('returns camelCase pagination metadata, lean records without PII, and clamps out-of-range pages', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Financeiro Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const admin = await User.create({
      fullName: 'Admin Financeiro',
      email: `fin-admin-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-FIN',
      companyId: company.id,
      active: true,
    })

    const patient = await Patient.create({
      userId: admin.id,
      companyId: company.id,
      name: 'Paciente Paginado',
      cpf: '555.666.777-88',
      phone: '(11) 95555-5555',
      birthdate: DateTime.fromISO('1995-01-10'),
      gender: 'Masculino',
      sessionRate: 150,
    })

    for (let i = 1; i <= 5; i++) {
      await FinancialRecord.create({
        userId: admin.id,
        companyId: company.id,
        patientId: patient.id,
        title: `Sessão ${i}`,
        amount: 150,
        type: 'receita',
        status: i === 1 ? 'baixado' : 'pendente',
        paymentMethod: 'pix',
        date: DateTime.fromISO(`2026-12-0${i}`),
        paidAt: i === 1 ? DateTime.now() : null,
      })
    }

    // Page 1, limit 2
    const page1 = await client
      .get('/api/v1/financial-records?period=all&page=1&limit=2')
      .loginAs(admin)
    page1.assertStatus(200)
    const body1 = page1.body()

    assert.equal(body1.records.length, 2)
    assert.equal(body1.meta.total, 5)
    assert.equal(body1.meta.perPage, 2)
    assert.equal(body1.meta.currentPage, 1)
    assert.equal(body1.meta.lastPage, 3)
    assert.isTrue(body1.meta.hasMorePages)
    assert.equal(body1.summary.totalBaixado, 150)
    assert.equal(body1.summary.totalPendente, 600)

    // Lean payload check: no appointment relation, no patient CPF/phone PII
    const first = body1.records[0]
    assert.isUndefined(first.appointment)
    assert.isUndefined(first.patient?.cpf)
    assert.isUndefined(first.patient?.phone)
    assert.equal(first.patient?.name, 'Paciente Paginado')

    // Clamping check: requesting page=99 returns lastPage (3) with 1 record
    const clamped = await client
      .get('/api/v1/financial-records?period=all&page=99&limit=2')
      .loginAs(admin)
    clamped.assertStatus(200)
    assert.equal(clamped.body().meta.currentPage, 3)
    assert.equal(clamped.body().records.length, 1)
  })

  test('supports Baixa and Estorno (baixado -> pendente) clearing paidAt and recalculating totals', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Estorno Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const admin = await User.create({
      fullName: 'Admin Estorno',
      email: `estorno-admin-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-FIN',
      companyId: company.id,
      active: true,
    })

    const record = await FinancialRecord.create({
      userId: admin.id,
      companyId: company.id,
      title: 'Sessão Avulsa',
      amount: 220,
      type: 'receita',
      status: 'pendente',
      paymentMethod: 'pix',
      date: DateTime.now(),
      paidAt: null,
    })

    // 1. Dar baixa
    const baixaRes = await client
      .put(`/api/v1/financial-records/${record.id}`)
      .json({ status: 'baixado' })
      .loginAs(admin)
    baixaRes.assertStatus(200)
    assert.equal(baixaRes.body().status, 'baixado')
    assert.isNotNull(baixaRes.body().paidAt)

    // 2. Estornar para pendente
    const estornoRes = await client
      .put(`/api/v1/financial-records/${record.id}`)
      .json({ status: 'pendente' })
      .loginAs(admin)
    estornoRes.assertStatus(200)
    assert.equal(estornoRes.body().status, 'pendente')
    assert.isNull(estornoRes.body().paidAt)
  })
})
