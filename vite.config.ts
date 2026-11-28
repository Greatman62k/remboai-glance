import { defineConfig, loadEnv } from 'vite'
import { DEFAULT_API_BASE, validateApiBase } from './src/config.ts'
import { injectContentSecurityPolicy, shouldApplyProductionCsp } from './src/security-policy.ts'

export default defineConfig(({ mode, command }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const isLocalDevelopmentServer = command === 'serve' && mode === 'development'
  const apiBase = validateApiBase(env.VITE_GLANCE_API_BASE || DEFAULT_API_BASE, isLocalDevelopmentServer)

  return {
    plugins: [{
      name: 'glance-production-content-security-policy',
      transformIndexHtml: {
        order: 'post' as const,
        handler(html: string): string {
          if (!shouldApplyProductionCsp(command)) return html
          return injectContentSecurityPolicy(html, apiBase)
        },
      },
    }],
  }
})
