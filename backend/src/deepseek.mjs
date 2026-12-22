import { DeepSeekAdapter, PUBLIC_BASE_URL, resolveAdapterOptions } from '@deepseek-ai/dsh-llm-deepseek'
import { randomUUID } from 'node:crypto'

export const currentModel = () => process.env.DEEPSEEK_MODEL || 'deepseek-flash'

// Use DSH's Messages transport and tool loop. Supply an ephemeral per-trip id instead of
// creating an account profile or loading developer settings into a game process.
export function mountDeepSeek(ctx, onRequest = () => {}) {
  const userId = randomUUID()
  const options = resolveAdapterOptions({ baseURL: PUBLIC_BASE_URL })
  const adapter = new DeepSeekAdapter({
    providerName: 'DeepSeek',
    options: () => options,
    resolveUserId: () => userId,
    resolveAuth: async (_, endpoint) => {
      const key = process.env.DEEPSEEK_API_KEY
      if (!key || endpoint !== 'https://api.deepseek.com/anthropic') throw Error('deepseek_unavailable')
      onRequest()
      return { headers: { 'x-api-key': key } }
    },
    prepareExtensions: async () => ({ fields: {}, accept: async () => {} })
  })
  ctx.llm.registerAdapter(['deepseek'], adapter)
}

/** Restrict authorization to the configured official endpoint. Never log provider bodies. */
export async function completion({ messages, tools, signal, model = currentModel(), json = false, transport = fetch }) {
  const token = process.env.DEEPSEEK_API_KEY
  if (!token) throw Error('deepseek_unavailable')
  const timeout = AbortSignal.timeout(90000)
  const response = await transport('https://api.deepseek.com/chat/completions', {
    method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, messages, stream: false,
      ...(tools?.length ? { tools: tools.map(({ name, description, parameters }) =>
        ({ type: 'function', function: { name, description, parameters } })) } : {}),
      ...(json ? { response_format: { type: 'json_object' } } : {})
    })
  })
  if (!response.ok) throw Error('deepseek_http_' + response.status)
  const body = await response.json()
  const choice = body.choices?.[0]
  if (!choice?.message || !['stop', 'tool_calls'].includes(choice.finish_reason)) throw Error('deepseek_incomplete')
  return { message: choice.message, model: body.model, usage: body.usage }
}
