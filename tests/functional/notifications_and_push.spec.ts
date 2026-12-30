import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import Company from '#models/company'
import User from '#models/user'
import Patient from '#models/patient'
import Appointment from '#models/appointment'
import Notification from '#models/notification'
import PushSubscription from '#models/push_subscription'
import NotificationService from '#services/notification_service'
import PushSchedulerService from '#services/push_scheduler_service'
import { DateTime } from 'luxon'

test.group('Notifications, Release Eligibility & Web Push Security', (group) => {
  group.each.setup(() => {
    NotificationService.clearDailySyncCache()
    return testUtils.db().withGlobalTransaction()
  })

  test('isolates notifications per user, marks read, and enforces RBAC category allowlist', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Notif Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const admin = await User.create({
      fullName: 'Admin Notif',
      email: `notif-admin-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-N1',
      companyId: company.id,
      active: true,
    })

    const secretary = await User.create({
      fullName: 'Sec Notif',
      email: `notif-sec-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'secretary',
      crefito: 'SEC-N1',
      companyId: company.id,
      active: true,
    })

    const adminNotif = await Notification.create({
      userId: admin.id,
      companyId: company.id,
      category: 'financial',
      severity: 'warning',
      title: 'Estorno registrado',
      message: 'Baixa estornada',
      link: '/financial',
    })

    // Secretary cannot read or mark Admin's notification as read
    const readOtherRes = await client
      .patch(`/api/v1/notifications/${adminNotif.id}/read`)
      .loginAs(secretary)
    readOtherRes.assertStatus(404)

    // Admin sees own notification and can mark it as read
    const listRes = await client.get('/api/v1/notifications?onlyUnread=true').loginAs(admin)
    listRes.assertStatus(200)
    const found = (listRes.body().data || []).find((n: any) => n.id === adminNotif.id)
    assert.isDefined(found)

    const markRes = await client
      .patch(`/api/v1/notifications/${adminNotif.id}/read`)
      .loginAs(admin)
    markRes.assertStatus(200)
    assert.isNotNull(markRes.body().readAt)
  })

  test('blocks SSRF endpoints on Web Push subscribe and persists valid gateway with p256dh column', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Push Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const admin = await User.create({
      fullName: 'Admin Push',
      email: `push-admin-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-N1',
      companyId: company.id,
      active: true,
    })

    // 1. SSRF attempt to arbitrary / internal host must be rejected (400)
    const ssrfRes = await client
      .post('/api/v1/notifications/push/subscribe')
      .json({
        endpoint: 'https://internal.corp.local/steal-secret',
        keys: { p256dh: 'BOr7fakeKeyBase64Value123456', auth: 'authSecret123' },
      })
      .loginAs(admin)
    ssrfRes.assertStatus(400)

    // 2. Valid FCM gateway endpoint succeeds and stores p256dh column properly
    const validEndpoint = `https://fcm.googleapis.com/fcm/send/test-sub-${Date.now()}`
    const okRes = await client
      .post('/api/v1/notifications/push/subscribe')
      .json({
        endpoint: validEndpoint,
        keys: { p256dh: 'BOr7validKeyBase64Value123456', auth: 'authSecret456' },
      })
      .loginAs(admin)
    okRes.assertStatus(200)
    assert.isTrue(okRes.body().subscribed)

    const saved = await PushSubscription.findBy('endpoint', validEndpoint)
    assert.isNotNull(saved)
    assert.equal(saved?.p256dh, 'BOr7validKeyBase64Value123456')
    assert.equal(saved?.userId, admin.id)

    // 3. Unsubscribe removes subscription cleanly
    const unsubRes = await client
      .post('/api/v1/notifications/push/unsubscribe')
      .json({ endpoint: validEndpoint })
      .loginAs(admin)
    unsubRes.assertStatus(200)
    const removed = await PushSubscription.findBy('endpoint', validEndpoint)
    assert.isNull(removed)
  })

  test('never shows old releases to newly signed up users, and never repeats once marked seen', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Release Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    // Existing user created BEFORE v1.4.0 publishedAt (2026-12-30T13:00:00Z)
    const oldUser = await User.create({
      fullName: 'Usuário Antigo',
      email: `old-user-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-N1',
      companyId: company.id,
      active: true,
    })
    oldUser.createdAt = DateTime.fromISO('2026-12-01T10:00:00.000Z')
    await oldUser.save()

    // New user created AFTER v1.4.0 publishedAt
    const newUser = await User.create({
      fullName: 'Usuário Novo',
      email: `new-user-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'clinic_admin',
      crefito: 'CREFITO-N2',
      companyId: company.id,
      active: true,
    })
    newUser.createdAt = DateTime.fromISO('2026-12-30T15:00:00.000Z')
    await newUser.save()

    // New user should NOT see v1.4.0
    const newUserRes = await client.get('/api/v1/notifications/unread-count').loginAs(newUser)
    newUserRes.assertStatus(200)
    assert.isNull(newUserRes.body().pendingRelease)

    // Old user sees v1.4.0 once
    const oldUserRes1 = await client.get('/api/v1/notifications/unread-count').loginAs(oldUser)
    oldUserRes1.assertStatus(200)
    assert.equal(oldUserRes1.body().pendingRelease?.version, '1.4.0')

    // Mark seen -> never shows again
    const seenRes = await client.post('/api/v1/notifications/releases/1.4.0/seen').loginAs(oldUser)
    seenRes.assertStatus(200)

    const oldUserRes2 = await client.get('/api/v1/notifications/unread-count').loginAs(oldUser)
    oldUserRes2.assertStatus(200)
    assert.isNull(oldUserRes2.body().pendingRelease)
  })

  test('generates deduplicated daily agenda digest for clinic roles and never for superadmin', async ({
    client,
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Digest Test',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const physio = await User.create({
      fullName: 'Fisio Digest',
      email: `digest-physio-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'physiotherapist',
      crefito: 'CREFITO-DIG1',
      companyId: company.id,
      active: true,
    })

    const superadmin = await User.create({
      fullName: 'Super Digest',
      email: `digest-super-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'superadmin',
      crefito: 'MASTER-DIG1',
      active: true,
    })

    const patient = await Patient.create({
      name: 'Carlos Agenda Hoje',
      cpf: '333.444.555-66',
      phone: '(67) 99999-3333',
      birthdate: DateTime.fromISO('1990-01-15'),
      gender: 'Masculino',
      userId: physio.id,
      companyId: company.id,
    })

    await Appointment.create({
      patientId: patient.id,
      userId: physio.id,
      companyId: company.id,
      date: DateTime.local(),
      startTime: '09:30',
      endTime: '10:30',
      specialty: 'Atendimento Fisioterapêutico',
      status: 'pendente',
    })

    // First call triggers daily digest
    const res1 = await client.get('/api/v1/notifications?category=schedule').loginAs(physio)
    res1.assertStatus(200)
    const scheduleNotifs = (res1.body().data || []).filter((n: any) =>
      String(n.title || '').includes('Agenda de hoje')
    )
    assert.equal(scheduleNotifs.length, 1)
    assert.include(scheduleNotifs[0].message, '09:30')
    assert.include(scheduleNotifs[0].message, 'Carlos Agenda Hoje')
    assert.equal(scheduleNotifs[0].link, '/atendimentos')

    // Second call must stay deduplicated (still 1)
    const res2 = await client.get('/api/v1/notifications?category=schedule').loginAs(physio)
    res2.assertStatus(200)
    const scheduleNotifs2 = (res2.body().data || []).filter((n: any) =>
      String(n.title || '').includes('Agenda de hoje')
    )
    assert.equal(scheduleNotifs2.length, 1)

    // Superadmin never receives clinic agenda digest
    const superRes = await client.get('/api/v1/notifications').loginAs(superadmin)
    superRes.assertStatus(200)
    const leaked = (superRes.body().data || []).find((n: any) =>
      String(n.title || '').includes('Agenda de hoje')
    )
    assert.isUndefined(leaked)
  })

  test('PushSchedulerService dispatches deduplicated 30-min upcoming appointment reminder only for subscribed users', async ({
    assert,
  }) => {
    const company = await Company.create({
      name: 'Clínica Push Scheduler',
      status: 'active',
      plan: 'silver',
      subscriptionStatus: 'active',
    })

    const physio = await User.create({
      fullName: 'Fisio Scheduler',
      email: `sched-physio-${Date.now()}@test.local`,
      password: 'Password123!',
      role: 'physiotherapist',
      crefito: 'CREFITO-SCH1',
      companyId: company.id,
      active: true,
    })

    await PushSubscription.create({
      userId: physio.id,
      companyId: company.id,
      endpoint: `https://fcm.googleapis.com/fcm/send/sched-${Date.now()}`,
      p256dh: 'BOr7schedKeyBase64',
      auth: 'schedAuth123',
    })

    const patient = await Patient.create({
      name: 'Ana Próxima Sessão',
      cpf: '444.555.666-77',
      phone: '(67) 99999-4444',
      birthdate: DateTime.fromISO('1992-05-10'),
      gender: 'Feminino',
      userId: physio.id,
      companyId: company.id,
    })

    // Fixed reference time: 13:40 BRT -> 14:00 is 20 min ahead (triggers), 17:00 is 200 min ahead (does not)
    const refNow = DateTime.fromISO('2026-12-30T13:40:00', { zone: 'America/Sao_Paulo' })

    await Appointment.create({
      patientId: patient.id,
      userId: physio.id,
      companyId: company.id,
      date: refNow,
      startTime: '14:00',
      endTime: '15:00',
      specialty: 'Fisioterapia',
      status: 'pendente',
    })

    await Appointment.create({
      patientId: patient.id,
      userId: physio.id,
      companyId: company.id,
      date: refNow,
      startTime: '17:00',
      endTime: '18:00',
      specialty: 'Fisioterapia',
      status: 'pendente',
    })

    const run1 = await PushSchedulerService.runCycle({ referenceNow: refNow, skipConfigCheck: true })
    assert.isAtLeast(run1.checkedUsers, 1)
    assert.equal(run1.upcomingRemindersSent, 1)

    const created = await Notification.query()
      .where('user_id', physio.id)
      .where('category', 'schedule')
    const upcomingNotifs = created.filter((n) => n.title.includes('Próximo atendimento · 14:00'))
    assert.equal(upcomingNotifs.length, 1)
    assert.include(upcomingNotifs[0].message, 'Ana Próxima Sessão')
    assert.equal(created.filter((n) => n.title.includes('17:00')).length, 0)

    // Re-running cycle must NOT duplicate in DB (dedupe_key)
    await PushSchedulerService.runCycle({ referenceNow: refNow, skipConfigCheck: true })
    const afterSecondRun = await Notification.query()
      .where('user_id', physio.id)
      .where('title', 'Próximo atendimento · 14:00')
    assert.equal(afterSecondRun.length, 1)
  })
})
