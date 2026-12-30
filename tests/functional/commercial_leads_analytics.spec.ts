import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import User from '#models/user'
import Company from '#models/company'

test.group('Commercial Leads & SuperAdmin Acquisition Analytics', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('captures public website lead, blocks non-superadmin analytics, and returns BI breakdown + CRM update for superadmin', async ({
    client,
    assert,
  }) => {
    const unique = Date.now()
    const superadmin = await User.create({
      fullName: 'Superadmin BI',
      email: `super-bi-${unique}@test.local`,
      password: 'Password123!',
      role: 'superadmin',
      crefito: `SUP-BI-${unique}`,
      active: true,
    })

    const company = await Company.create({
      name: 'Clínica Origem Instagram',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'trial',
      referralSource: 'Instagram',
      teamSize: '2 a 4 profissionais',
      primaryGoal: 'Agenda e WhatsApp',
    })

    const clinicAdmin = await User.create({
      fullName: 'Admin Clínica',
      email: `clinic-bi-${unique}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: `CLI-BI-${unique}`,
      companyId: company.id,
      active: true,
    })

    // 1. Public visitor submits contact/WhatsApp lead from site
    const leadRes = await client.post('/api/v1/public/leads').json({
      name: 'Dra. Juliana Contato',
      phone: '(67) 99888-7766',
      clinicName: 'Clínica Vida Ativa',
      subject: 'Quero demonstração',
      sourcePage: '/ferramentas',
      utmSource: 'instagram',
    })

    leadRes.assertStatus(201)
    const createdLeadId = leadRes.body().lead.id
    assert.isNumber(createdLeadId)

    // 2. Clinic admin must be forbidden from SuperAdmin acquisition BI
    const clinicToken = (await User.accessTokens.create(clinicAdmin, ['*'])).value!.release()
    const forbiddenRes = await client
      .get('/api/v1/admin/acquisition')
      .header('Authorization', `Bearer ${clinicToken}`)
    forbiddenRes.assertStatus(403)

    // 3. SuperAdmin receives aggregated analytics + paginated leads
    const superToken = (await User.accessTokens.create(superadmin, ['*'])).value!.release()
    const biRes = await client
      .get('/api/v1/admin/acquisition')
      .header('Authorization', `Bearer ${superToken}`)
    biRes.assertStatus(200)

    const body = biRes.body() as unknown as {
      summary: { leads: { total: number; new: number } }
      breakdowns: { referralSources: Array<{ label: string }> }
      leads: Array<{ id: number }>
    }
    assert.isAtLeast(body.summary.leads.total, 1)
    assert.isAtLeast(body.summary.leads.new, 1)
    assert.isArray(body.breakdowns.referralSources)
    assert.isTrue(
      body.breakdowns.referralSources.some((r) => r.label === 'Instagram')
    )
    assert.isTrue(body.leads.some((l) => l.id === createdLeadId))

    // 4. SuperAdmin updates lead status & notes
    const patchRes = await client
      .patch(`/api/v1/admin/leads/${createdLeadId}`)
      .header('Authorization', `Bearer ${superToken}`)
      .json({
        status: 'contacted',
        notes: 'Enviada demonstração pelo WhatsApp.',
      })
    patchRes.assertStatus(200)
    const patchBody = patchRes.body() as unknown as { lead: { status: string; notes: string | null } }
    assert.equal(patchBody.lead.status, 'contacted')
    assert.equal(patchBody.lead.notes, 'Enviada demonstração pelo WhatsApp.')
  })
})
