import { clean, reportActivity, toolResult } from '../shared.mjs'

// Modified for doubao-taxi. Report the service data without choosing or
// composing advice on behalf of the voice assistant.
export async function executeWeatherTool(_name, args, context) {
  const {
    cockpitId,
    onActivity,
    services,
    snapshot,
    store,
  } = context
  const city = clean(args.city) || '杭州'
  reportActivity(onActivity, 'weather', 'weather_querying', '正在查询天气')
  const weather = await services.weather(city)
  if (!weather) return toolResult('天气查询失败', snapshot(), [])
  const state = store.update(cockpitId, ['weather'], next => {
    next.weather = structuredClone(weather)
  })
  reportActivity(onActivity, 'weather', 'weather_ready', '天气已更新')
  return toolResult(JSON.stringify(state.weather), state, ['weather'], { weather: state.weather })
}
