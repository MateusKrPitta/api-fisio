import FormTemplate from '#models/form_template'
import User from '#models/user'

const ALLOWED_PUSH_HOSTS = [
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
]

const ALLOWED_PUSH_SUFFIXES = [
  '.push.apple.com',
  '.notify.windows.com',
  '.push.samsungosp.com',
]

export default class TenantGuardService {
  /**
   * Verify that a FormTemplate belongs to the caller or to a colleague in the same clinic.
   * Prevents cross-tenant IDOR via arbitrary templateId attachment.
   */
  static async canAccessTemplate(
    templateId: number | string | null | undefined,
    user: User
  ): Promise<boolean> {
    if (!templateId) return true
    const id = Number(templateId)
    if (!Number.isInteger(id) || id <= 0) return false
    if (user.role === 'superadmin') return true

    const template = await FormTemplate.query().select('id', 'user_id').where('id', id).first()
    if (!template) return false
    if (template.userId === user.id) return true
    if (!user.companyId) return false

    const owner = await User.query().select('id', 'company_id').where('id', template.userId).first()
    return Boolean(owner && owner.companyId === user.companyId)
  }

  /**
   * Return all user IDs belonging to the same company (used to scope CustomModule hydration safely).
   */
  static async getCompanyUserIds(user: User): Promise<number[]> {
    if (!user.companyId) return [user.id]
    const users = await User.query().select('id').where('company_id', user.companyId)
    const ids = users.map((u) => u.id)
    if (!ids.includes(user.id)) ids.push(user.id)
    return ids
  }

  /**
   * Validate that a Web Push subscription endpoint points exclusively to an official browser push gateway.
   * Prevents blind SSRF against internal or arbitrary HTTPS servers.
   */
  static isAllowedPushEndpoint(rawEndpoint: string): boolean {
    try {
      const parsed = new URL(rawEndpoint)
      if (parsed.protocol !== 'https:') return false
      if (parsed.username || parsed.password) return false
      if (parsed.port && parsed.port !== '443') return false

      const host = parsed.hostname.toLowerCase()
      if (ALLOWED_PUSH_HOSTS.includes(host)) return true
      return ALLOWED_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)
    } catch {
      return false
    }
  }
}
