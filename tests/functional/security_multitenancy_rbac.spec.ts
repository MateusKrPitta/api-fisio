import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Company from '#models/company'
import User from '#models/user'
import Patient from '#models/patient'
import Appointment from '#models/appointment'
import FinancialRecord from '#models/financial_record'
import FormTemplate from '#models/form_template'
import { DateTime } from 'luxon'

test.group('Security — Multi-Tenancy & RBAC Isolation', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('prevents cross-clinic IDOR on patients, financial records, and FormTemplate attachment', async ({
    client,
    assert,
  }) => {
    const companyA = await Company.create({
      name: 'Clínica A Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })
    const companyB = await Company.create({
      name: 'Clínica B Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const adminA = await User.create({
      fullName: 'Admin A',
      email: `admin-a-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-A1',
      companyId: companyA.id,
      active: true,
    })
    const adminB = await User.create({
      fullName: 'Admin B',
      email: `admin-b-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-B1',
      companyId: companyB.id,
      active: true,
    })

    const patientB = await Patient.create({
      userId: adminB.id,
      companyId: companyB.id,
      name: 'Paciente Secreto B',
      cpf: '111.222.333-44',
      phone: '(11) 99999-1111',
      birthdate: DateTime.fromISO('1990-05-10'),
      gender: 'Feminino',
      sessionRate: 200,
    })

    const finB = await FinancialRecord.create({
      userId: adminB.id,
      companyId: companyB.id,
      patientId: patientB.id,
      title: 'Receita Clínica B',
      amount: 200,
      type: 'receita',
      status: 'pendente',
      paymentMethod: 'pix',
      date: DateTime.now(),
    })

    const templateB = await FormTemplate.create({
      userId: adminB.id,
      title: 'Protocolo Exclusivo Clínica B',
      description: 'Privado',
      moduleIds: '[]',
      isActive: true,
    })

    // 1. Admin A cannot read Clinic B patient
    const getPatientRes = await client.get(`/api/v1/patients/${patientB.id}`).loginAs(adminA)
    getPatientRes.assertStatus(404)

    // 2. Admin A cannot update Clinic B financial record
    const putFinRes = await client
      .put(`/api/v1/financial-records/${finB.id}`)
      .json({ status: 'baixado' })
      .loginAs(adminA)
    putFinRes.assertStatus(404)

    // 3. Admin A cannot attach Clinic B's FormTemplate to a new patient
    const idorTemplateRes = await client
      .post('/api/v1/patients')
      .json({
        name: 'Paciente Clínica A',
        cpf: '222.333.444-55',
        phone: '(11) 98888-2222',
        birthdate: '1992-03-15',
        gender: 'Masculino',
        templateId: templateB.id,
      })
      .loginAs(adminA)
    idorTemplateRes.assertStatus(403)

    // 4. Admin A financial listing never leaks Clinic B records
    const listFinRes = await client.get('/api/v1/financial-records?period=all').loginAs(adminA)
    listFinRes.assertStatus(200)
    const ids = (listFinRes.body().records || []).map((r: any) => r.id)
    assert.notInclude(ids, finB.id)
  })

  test('blocks secretary from financial records, clinical evaluations, and clinical notes/images', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica RBAC Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const admin = await User.create({
      fullName: 'Admin Clínica',
      email: `rbac-admin-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-ADM',
      companyId: company.id,
      active: true,
    })

    const secretary = await User.create({
      fullName: 'Secretária',
      email: `rbac-sec-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'secretary',
      crefito: 'SEC-001',
      companyId: company.id,
      active: true,
    })

    const patient = await Patient.create({
      userId: admin.id,
      companyId: company.id,
      name: 'Paciente Clínico',
      cpf: '333.444.555-66',
      phone: '(11) 97777-3333',
      birthdate: DateTime.fromISO('1988-08-20'),
      gender: 'Masculino',
      notes: 'Diagnóstico sigiloso LGPD',
      sessionRate: 180,
    })

    const appt = await Appointment.create({
      userId: admin.id,
      companyId: company.id,
      patientId: patient.id,
      specialty: 'Ortopedia',
      date: DateTime.now(),
      startTime: '14:00',
      endTime: '15:00',
      status: 'finalizado',
      notes: 'Evolução clínica confidencial do paciente com conduta detalhada.',
      images: ['data:image/png;base64,iVBORw0KGgo='],
    })

    // 1. Secretary blocked from Financial Records
    const finRes = await client.get('/api/v1/financial-records').loginAs(secretary)
    finRes.assertStatus(403)

    // 2. Secretary blocked from Clinical Evaluations
    const evalRes = await client.get(`/api/v1/patients/${patient.id}/evaluations`).loginAs(secretary)
    evalRes.assertStatus(403)

    // 3. Secretary receives scrubbed clinical fields on Patient & Appointment show
    const patShowRes = await client.get(`/api/v1/patients/${patient.id}`).loginAs(secretary)
    patShowRes.assertStatus(200)
    assert.isNull(patShowRes.body().notes)

    const apptShowRes = await client.get(`/api/v1/appointments/${appt.id}`).loginAs(secretary)
    apptShowRes.assertStatus(200)
    assert.isNull(apptShowRes.body().notes)
    assert.deepEqual(apptShowRes.body().images, [])
    assert.isNull(apptShowRes.body().financialRecord)

    // 4. Secretary cannot overwrite clinical notes via PUT /appointments/:id
    const apptPutRes = await client
      .put(`/api/v1/appointments/${appt.id}`)
      .json({ notes: 'Tentativa de apagar evolução', status: 'finalizado' })
      .loginAs(secretary)
    apptPutRes.assertStatus(200)
    await appt.refresh()
    assert.include(appt.notes || '', 'Evolução clínica confidencial')

    // 5. Secretary cannot view SaaS billing / invoices in GET /companies/:id
    const compRes = await client.get(`/api/v1/companies/${company.id}`).loginAs(secretary)
    compRes.assertStatus(200)
    assert.isUndefined(compRes.body().subscriptionInvoices)
    assert.isUndefined(compRes.body().monthlyPrice)
  })

  test('enforces intra-clinic isolation between physiotherapists', async ({ client }) => {
    const company = await Company.create({
      name: 'Clínica Multi-Fisio',
      status: 'active',
      plan: 'gold',
      subscriptionStatus: 'active',
    })

    const physioA = await User.create({
      fullName: 'Fisio A',
      email: `physio-a-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'physiotherapist',
      crefito: 'CREFITO-FA',
      companyId: company.id,
      active: true,
    })

    const physioB = await User.create({
      fullName: 'Fisio B',
      email: `physio-b-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'physiotherapist',
      crefito: 'CREFITO-FB',
      companyId: company.id,
      active: true,
    })

    const patientOfB = await Patient.create({
      userId: physioB.id,
      companyId: company.id,
      name: 'Paciente Exclusivo Fisio B',
      cpf: '444.555.666-77',
      phone: '(11) 96666-4444',
      birthdate: DateTime.fromISO('1991-02-14'),
      gender: 'Feminino',
      sessionRate: 150,
    })

    // Physio A cannot read clinic financials
    const finRes = await client.get('/api/v1/financial-records').loginAs(physioA)
    finRes.assertStatus(403)

    // Physio A cannot read form records of Physio B's patient
    const formRes = await client
      .get(`/api/v1/patients/${patientOfB.id}/form-records`)
      .loginAs(physioA)
    formRes.assertStatus(404)

    // Physio A cannot create an appointment for Physio B's patient
    const apptRes = await client
      .post('/api/v1/appointments')
      .json({
        patientId: patientOfB.id,
        date: '2026-12-31',
        startTime: '10:00',
        endTime: '11:00',
      })
      .loginAs(physioA)
    apptRes.assertStatus(404)
  })
})
