import vine from '@vinejs/vine'

/**
 * Shared rules for email and password.
 */
const email = () => vine.string().email().maxLength(254)
const password = () => vine.string().minLength(8).maxLength(32)

/**
 * Validator to use when performing self-signup (7-day free trial)
 */
export const signupValidator = vine.create({
  fullName: vine.string().trim().minLength(3).maxLength(120),
  clinicName: vine.string().trim().minLength(2).maxLength(120).optional(),
  crefito: vine.string().trim().minLength(3).maxLength(40).unique({ table: 'users', column: 'crefito' }),
  phone: vine.string().trim().minLength(10).maxLength(25).optional(),
  cnpj: vine.string().trim().maxLength(24).optional(),
  address: vine.string().trim().maxLength(240).optional(),
  referralSource: vine.string().trim().maxLength(60).optional(),
  teamSize: vine.string().trim().maxLength(40).optional(),
  primaryGoal: vine.string().trim().maxLength(80).optional(),
  email: email().unique({ table: 'users', column: 'email' }),
  password: password(),
  passwordConfirmation: password().sameAs('password'),
})

/**
 * Validator to use before validating user credentials
 * during login
 */
export const loginValidator = vine.create({
  email: email(),
  password: vine.string(),
})
