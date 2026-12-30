import { defineConfig } from '@adonisjs/cors'
import env from '#start/env'

const configuredOrigins = (env.get('CORS_ORIGIN') || '')
  .split(',')
  .map((item) => item.trim().replace(/\/+$/, ''))
  .filter(Boolean)

const isProduction = env.get('NODE_ENV') === 'production'

/**
 * Configuration options to tweak the CORS policy.
 * When CORS_ORIGIN is configured (comma-separated list), strictly restricts cross-origin access to those origins.
 */
const corsConfig = defineConfig({
  enabled: true,

  origin: (requestOrigin) => {
    if (!requestOrigin) return true
    if (configuredOrigins.length === 0) {
      // Fallback until CORS_ORIGIN is explicitly configured in the deployment environment
      return true
    }

    const normalized = requestOrigin.trim().replace(/\/+$/, '')
    if (configuredOrigins.includes(normalized)) {
      return true
    }

    if (!isProduction && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(normalized)) {
      return true
    }

    return false
  },

  methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  headers: true,
  exposeHeaders: [],
  credentials: true,
  maxAge: 90,
})

export default corsConfig
