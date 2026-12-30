import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Company from '#models/company'
import { DateTime } from 'luxon'

test.group('Trial Signup & Expiration Guard', (group) => {
  group.each.setup(() => testUtils.db().withGlobalTransaction())

  test('self-signup creates an isolated silver 7-day trial clinic and returns working token', async ({
    client,
    assert,
  }) => {
    const unique = Date.now()
    const res = await client.post('/api/v1/auth/signup').json({
      fullName: 'Dra. Carla Teste',
      clinicName: 'Clínica Movimento Teste',
      crefito: `CREFITO-TRIAL-${unique}`,
      phone: '(67) 99999-1234',
      cnpj: '12.345.678/0001-90',
      address: 'Av. Afonso Pena, 1200 - Campo Grande/MS',
      referralSource: 'Instagram',
      teamSize: '2 a 4 profissionais',
      primaryGoal: 'Agenda e WhatsApp',
      email: `trial-${unique}@fismovie.local`,
      password: 'Password123!',
      passwordConfirmation: 'Password123!',
    })

    res.assertStatus(201)
    const body = res.body()
    assert.isString(body.token)
    assert.equal(body.user.role, 'clinic_admin')
    assert.equal(body.user.company.name, 'Clínica Movimento Teste')
    assert.equal(body.user.company.address, 'Av. Afonso Pena, 1200 - Campo Grande/MS')
    assert.equal(body.user.company.referralSource, 'Instagram')
    assert.equal(body.user.company.teamSize, '2 a 4 profissionais')
    assert.equal(body.user.company.primaryGoal, 'Agenda e WhatsApp')
    assert.equal(body.user.company.plan, 'silver')
    assert.equal(body.user.company.subscriptionStatus, 'trial')
    assert.equal(body.user.company.maxPhysios, 3)
    assert.equal(body.user.company.maxSecretaries, 1)
    assert.isString(body.user.company.trialEndsAt)

    const endsAt = DateTime.fromISO(String(body.user.company.trialEndsAt))
    const diffDays = endsAt.diff(DateTime.now(), 'days').days
    assert.isAbove(diffDays, 6.5)
    assert.isBelow(diffDays, 7.2)

    // Active trial can access clinical endpoints
    const patientsRes = await client
      .get('/api/v1/patients')
      .header('Authorization', `Bearer ${body.token}`)
    patientsRes.assertStatus(200)
  })

  test('expired 7-day trial blocks clinical routes but keeps profile and subscription invoices accessible', async ({
    client,
    assert,
  }) => {
    const unique = Date.now() + 1
    const signupRes = await client.post('/api/v1/auth/signup').json({
      fullName: 'Dr. Bruno Expirado',
      crefito: `CREFITO-EXP-${unique}`,
      email: `expired-${unique}@fismovie.local`,
      password: 'Password123!',
      passwordConfirmation: 'Password123!',
    })

    signupRes.assertStatus(201)
    const { token, user } = signupRes.body()

    // Force trial expiration in the past
    const company = await Company.findOrFail(user.companyId)
    company.trialEndsAt = DateTime.now().minus({ hours: 2 })
    await company.save()

    // Clinical route must be blocked with trial_expired
    const blockedRes = await client
      .get('/api/v1/patients')
      .header('Authorization', `Bearer ${token}`)
    blockedRes.assertStatus(403)
    const blockedBody = blockedRes.body() as { error?: string }
    assert.equal(blockedBody.error, 'trial_expired')

    // Profile and subscription invoices remain accessible for activation/logout
    const profileRes = await client
      .get('/api/v1/account/profile')
      .header('Authorization', `Bearer ${token}`)
    profileRes.assertStatus(200)
    const profileCompany = profileRes.body().company
    assert.isNotNull(profileCompany)
    assert.equal(profileCompany?.subscriptionStatus, 'trial')
    assert.isNotNull(profileCompany?.trialEndsAt)

    const invoicesRes = await client
      .get('/api/v1/subscription-invoices')
      .header('Authorization', `Bearer ${token}`)
    invoicesRes.assertStatus(200)
  })
})
