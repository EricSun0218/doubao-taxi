import { Context } from '@deepseek-ai/cordis'
import LlmRuntime from '@deepseek-ai/dsh-llm'
import SessionStore from '@deepseek-ai/dsh-session-store'
import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import FsLocal from '@deepseek-ai/dsh-fs-local'
import WorkingDirectory from '@deepseek-ai/dsh-working-directory'
import ToolRuntime, { projectToolSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import * as NativeToolRegistry from '@deepseek-ai/dsh-tool-registry-native'
import AgentRegistry from '@deepseek-ai/dsh-agent'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import SubagentService from '@deepseek-ai/dsh-subagent'
import * as Spawn from '@deepseek-ai/dsh-subagent-spawn-in-process'
import * as Timeouts from '@deepseek-ai/dsh-tool-call-timeout-policy'
import { randomUUID } from 'node:crypto'
import { currentModel } from './deepseek.mjs'

export function registerTools(scoped, definitions, dispatch) {
  for (const spec of definitions) {
    const { name, description, inputSchema } = spec
    const parameters = { ...inputSchema, additionalProperties: false }
    scoped.tools.register({
      name, description, host: 'independent',isConcurrencySafe:spec.isConcurrencySafe,
      parameters,
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
      },
      execute: (args, exec) => {
        if (validateJsonSchemaValue(parameters,args).length) {
          return {ok:false,code:'invalid_arguments',content:'参数不完整或无效，请确认后再试。'}
        }
        return dispatch(name, args, exec)
      }
    })
  }
}

export async function mountHarness({ definitions, dispatch, model = currentModel(), configure } = {}) {
  const ctx = new Context()
  try {
    for (const plugin of [
      LlmRuntime, SessionStore, PersistedSessionDataService, SessionProjectionRegistry, SystemPrompt,
      FsLocal, WorkingDirectory, ToolRuntime, NativeToolRegistry, AgentRegistry, AgentLoop, Timeouts,
      SubagentService, Spawn,
    ]) await ctx.plugin(plugin, {})
    await configure?.(ctx)
    const handle = await ctx.agents.create({
      sessionId: randomUUID(),
      agentOptions: { provider: 'deepseek', model },
      // Ride orders writes per shared resource, across batches and callers.
      setup: scoped => registerTools(scoped,definitions.map(spec=>({...spec,isConcurrencySafe:()=>true})),dispatch)
    })
    const { agent } = handle
    const toolStep = ToolStep.capture(ctx.tools, agent)
    const schemas = ctx.tools.getAll(agent).map(d => projectToolSchema(d, true))
    return {
      ctx, agent, schemas,
      execute(calls, signal = new AbortController().signal) {
        return ctx.tools.execute({ agent, toolStep, signal, calls })
      },
      async close() { await ctx.fiber.dispose() },
    }
  } catch (error) {
    await ctx.fiber.dispose()
    throw error
  }
}
