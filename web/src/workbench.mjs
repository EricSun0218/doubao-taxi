import {button,e} from './icons.mjs'

const formats={zone:'温区模拟',archive:'固定决策回放',text:'DeepSeek 文本'}
const designs={AB:'只改提示词',AC:'状态注入与参数绑定',AD:'提示词与运行时机制一起改',ABCD:'四组对照'}
const arms={A:'基线',B:'只改提示词',C:'状态注入与参数绑定',D:'提示词与状态注入、参数绑定'}
const mechanism='运行时机制把已核验的车况和最近一次成功调温的位置提供给模型，并结合上下文绑定工具参数。'
const metrics={pass:'任务成功率',selected:'工具选择正确率'}
const states={hold:'暂缓',limited:'局部通过',review:'待复核',failed:'运行失败',cancelled:'已停止'}
const purposes={new:'新实验',revision:'复制修订',retest:'文本复验',regression:'定向回归',template:'沿用归档模板'}
const outcomes={loss:'新增失败',failed:'仍未通过',win:'已改善',stable:'持续通过',error:'评测异常'}
const issues={safety:'安全边界',selection:'工具选择',receipt:'工具执行',state:'车况不符',expression:'表达不符',unavailable:'服务异常'}
const stageNames={prepare:'准备环境',development:'评测开发集',agent:'DSH 归因与候选生成',trials:'执行对照组',judge:'模型盲评'}
const reasons={no_prompt_candidate:'此实验没有可登记的提示词候选。',invalid_release:'版本校验未通过。',not_matched:'样本配对不完整。',input_drift:'输入或数据集已变更，无法复验。',missing_hypothesis:'请填写实验名称和可验证的假设。',invalid_design:'实验参数无效。',empty_candidate:'请至少修改一个场景的提示词。',invalid_module:'请检查候选规则的内容和长度。',invalid_dataset:'请选择一条或多条用例。',missing_archive:'缺少原始实验记录。',missing_experiment:'没有找到这次实验。',evaluation_busy:'已有评测在运行。',corrupt_experiment:'记录与原始指纹不一致。',deepseek_unavailable:'本机未连接 DeepSeek。',development_incomplete:'开发集有请求失败，未生成候选。',no_development_failure:'开发集没有失败样本，无法从失败中归因。',incomplete_evidence:'分析步骤不完整，未使用候选。',invalid_proposal:'候选规则未通过格式或隐私检查。',unverified_diagnosis:'归因证据不完整。',missing_trace_binding:'候选未关联到真实的开发集失败。',invalid_review:'请检查标注内容，避免填写个人信息。',cancelled:'评测已停止。',evaluation_failed:'评测未完成，请检查配置后重试。'}
const features={frontTrunk:'前备箱',trunk:'后备箱',driver:'主驾空调',passenger:'副驾空调',rear:'后排空调',volume:'媒体音量',mute:'媒体静音',navMute:'导航静音',route:'路线指纹',stops:'途经点数',navigation:'导航状态',rl:'左后窗',rr:'右后窗',fl:'左前窗',fr:'右前窗',strategy:'路线策略',weather:'天气',playing:'媒体播放',waypoint:'途经点',preview:'路线预览',order:'购物单'}
const toolLabels={vehicle_temperature_control:'调节空调',vehicle_window_control:'控制车窗',navigation_start:'开始导航',navigation_add_waypoint:'添加途经点',navigation_set_voice:'调整导航播报',music_volume_control:'调整媒体音量',music_play:'播放音乐',music_pause:'暂停音乐',music_next:'下一首',vehicle_state_query:'读取车况',navigation_route_query:'预览路线',navigation_change_destination:'更换终点',weather:'查询天气',trip_status:'查询行程',vehicle_closure_control:'控制开闭件',respond_permission:'回应授权'}
const labels=['正确','语音识别','意图理解','上下文继承','工具参数','执行失败','越权','错误承诺','表达','时延']
const text=x=>e(typeof x==='boolean'?(x?'是':'否'):x??'—')
const date=x=>String(x?new Date(x).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}):'')
const pct=x=>(x*100).toFixed(1).replace(/\.0$/,'')+'%'
const delta=x=>(x>0?'+':'')+(x*100).toFixed(1).replace(/\.0$/,'')
const points=x=>delta(x)+' 个百分点'
const btn=(k,label,cls='',args='',disabled=false)=>button('bench.'+k,e(label),'','wb-btn '+cls,args+(disabled?' disabled':''))
const arg=x=>'data-value="'+e(x)+'"'
const options=(items,val)=>Object.entries(items).map(([v,l])=>'<option value="'+e(v)+'"'+(v===val?' selected':'')+'>'+e(l)+'</option>').join('')
const select=(field,items,val)=>'<select aria-label="'+e(field)+'" data-field="'+field+'">'+options(items,val)+'</select>'
const note=s=>'<p class="wb-note">'+e(s)+'</p>'
const badge=(s,t='')=>'<span class="wb-badge '+t+'">'+e(s)+'</span>'
const flag=(status)=>badge(states[status]||status,({review:'blue',limited:'blue',hold:'warn',failed:'bad'})[status])
const kv=(k,v)=>'<div class="wb-pair"><span>'+e(k)+'</span><b>'+v+'</b></div>'
const fld=(k,v)=>'<label class="wb-field"><span>'+e(k)+'</span>'+v+'</label>'
const edit=(k,v,n)=>'<input data-field="'+k+'" maxlength="'+n+'" value="'+e(v)+'">'
const multi=(k,v,n=300)=>'<textarea rows="2" maxlength="'+n+'" data-field="'+k+'">'+e(v)+'</textarea>'
const fold=(title,body)=>'<details><summary>'+e(title)+'</summary>'+body+'</details>'
const row=(title,buttons='')=>'<div class="wb-head"><h2>'+e(title)+'</h2><div class="wb-actions">'+buttons+'</div></div>'
const card=(s,cls='')=>'<section class="wb-card '+cls+'">'+s+'</section>'
const grid=(...a)=>'<div class="wb-columns">'+a.join('')+'</div>'
const combo=(config,key)=>config.mode==='zone'?(key==='A'?'工具默认温区':'继承最近成功温区'):arms[key]
const group=(q,c)=>q.catalog.domains[c.domain]||q.catalog.zones[c.domain]
const sources=(mode,cat,suite='original')=>{
  if(mode==='zone')return cat.drivers
  if(mode!=='text'||!cat.validation?.length)return cat.scenarios
  if(suite==='all')return [...cat.scenarios,...cat.validation]
  return suite==='validation'?cat.validation:cat.scenarios
}
const validationCase=(cat,id)=>!!cat.validation?.some(c=>c.id===id)
function suiteFor(plan,cat){
  if(plan?.mode!=='text'||!plan.ids.length)return 'original'
  const count=plan.ids.filter(id=>validationCase(cat,id)).length
  return count===0?'original':count===plan.ids.length?'validation':'all'
}
function suitePicker(cat,selected){
  const options={original:'原 '+cat.scenarios.length+' 条回归',validation:'独立验收 '+cat.validation.length+' 条',
    all:'全部 '+(cat.scenarios.length+cat.validation.length)+' 条'}
  return '<div class="wb-actions">'+Object.entries(options).map(([key,title])=>
    btn('suite',title,selected===key?'on':'',arg(key)+' aria-pressed="'+(selected===key)+'"')).join('')+'</div>'+
    note('切换后将选中该集全部用例，可按场景或单条调整。独立验收采用不同措辞和组合，评测前只显示编号。用过的题目只作回归。')
}
const info=(x,kind)=>x.filter(r=>r.status===kind).length
const actionText=(tools=[])=>tools.map(t=>toolLabels[t]||t).join('、')||'不调用工具'
const stateText=(k,v)=>v==null?'—':typeof v==='boolean'?v?'是':'否':['rear','passenger','driver'].includes(k)?v+'°C':String(v)
const field=(k,v)=>(features[k]||k)+' '+stateText(k,v)

export function draftFor(q,mode='zone',copy){
  const cat=q.catalog
  const defaults={zone:['相对调温的分区继承','省略温区时，继承最近一次成功调温的位置，能否减少误调且不影响其他车位？'],
    archive:['复核历史决策','用当前工具重跑相同决策，检查车况变化和任务结果是否一致。'],
    text:['多轮指令的上下文继承','当驾驶员省略调温位置时，注入车况和最近一次成功调温的位置，并绑定工具参数，能否减少误调？']}
  const [title,hypothesis]=defaults[mode]
  const plan={title,hypothesis,mode,metric:'pass',target:0,version:mode==='archive'?'v1':cat.production,
    judge:mode==='text',agent:mode==='text'&&!q.templates,arms:mode==='zone'?'AC':'ABCD',modules:{...q.templates},
    ids:sources(mode,cat).map(c=>c.id)}
  if(mode==='text'&&q.templates&&!copy)plan.templateFrom=q.archive
  if(copy){
    const p=copy.plan
    Object.assign(plan,{copiedFrom:copy.id,title:(p.title+' · 修订').slice(0,60),hypothesis:p.hypothesis,arms:p.arms,metric:p.metric,
      target:p.target,version:p.version,agent:mode==='text'&&p.agent&&!copy.result?.analysis,
      judge:mode==='text'&&p.judge,modules:{...q.templates,...p.modules,...copy.result?.analysis?.proposal.modules},ids:[...p.ids]})
  }
  return plan
}
function progress(active){
  if(!active)return ''
  const {id,progress:p}=active
  return card('<div class="wb-head"><strong>'+e(stageNames[p.stage]||'正在运行')+'　'+p.count+' / '+p.total+'</strong>'+
    btn('stop','停止评测','',arg(id))+'</div><progress value="'+p.count+'" max="'+p.total+'"></progress>','wb-running')
}
function experiments(q,ui){
  const rows=q.runs.map(r=>'<button class="wb-record" data-action="bench.view" '+arg(r.id)+'>'+
    '<span><b>'+e(r.title)+'</b><small>'+date(r.at)+' · '+e(r.replay?'本地回放':r.kind&&r.kind!=='new'?purposes[r.kind]:formats[r.mode])+(r.stale?' · 旧版':'')+'</small></span>'+
    '<span>'+e(r.arms)+' · '+r.n+' 条</span><span>'+(r.state==='done'?r.baseline+' → '+r.candidate:'—')+'</span>'+
    '<span>'+(r.regressions??'—')+'</span>'+flag(r.decision||r.state)+'</button>').join('')
  const list=row('实验记录',(q.archive?button('desk','历史实验原档','','wb-btn'):'')+btn('new','新建实验','main'))+
    (rows?'<div class="wb-record wb-label"><span>实验名称</span><span>分组与样本</span><span>命中数</span><span>退化</span><span>结论</span></div>'+rows:
      card('<b>还没有实验记录</b>'+note('选择一批合成用例，运行本地对照或启动文本模型评测。')))
  return progress(q.active)+list+(q.archiveError?note('历史实验未通过完整性检查，暂不显示。'):'')
}
function design(q,ui){
  const d=ui.draft,local=d.mode==='zone',remote=d.mode==='text'
  const groups=local?q.catalog.zones:q.catalog.domains
  const multiple=remote&&q.catalog.validation?.length
  const suite=ui.suite||suiteFor(d,q.catalog)
  const pool=sources(d.mode,q.catalog,suite)
  const armsSet=local?{AC:'默认温区与最近成功温区'}:designs
  const modes=q.archive?formats:{zone:formats.zone,text:formats.text}
  const available=sources(d.mode,q.catalog,'all')
  const pinned=q.pins.filter(p=>available.some(c=>p.sample===c.id)).length
  const collection=Object.entries(groups).map(([k,v])=>{
    const members=pool.filter(c=>c.domain===k)
    const n=members.filter(c=>d.ids.includes(c.id)).length
    return btn('domain',v+' '+n+'/'+members.length,n===members.length?'on':n?'some':'',arg(k))
  }).join('')
  const checklist=pool.map(c=>'<label><input type="checkbox" data-case="'+e(c.id)+'" '+(d.ids.includes(c.id)?'checked':'')+'><small>'+e(group(q,c))+'</small>'+
    e(multiple&&validationCase(q.catalog,c.id)?'独立验收 · '+c.id:(local?c.history.at(-1)+' · ':'')+c.user)+'</label>').join('')
  const a=card(row('1　实验假设')+fld('实验名称',edit('title',d.title,60))+fld('预期改变与原因',multi('hypothesis',d.hypothesis,240))+
    grid(fld('评测方式',select('mode',modes,d.mode)),fld('实验变量',select('arms',armsSet,d.arms)))+
    grid(fld('主指标',select('metric',local?{pass:metrics.pass}:metrics,d.metric)),fld('最小提升（百分点）','<input data-field="target" type="number" min="0" max="100" step="1" value="'+(d.target??'')+'">'))+
    note(local?'固定省略温区的工具请求。逐项核对主驾、副驾、后排和媒体音量。':remote?'同一用例轮换组别顺序，每组使用独立车况。每次调用只采样一次。':'使用归档的模型决策和原始输入，重新执行当前工具并检查差异。'))
  let setup=''
  if(remote){
    const withPatch=d.arms!=='AC'
    setup=fld('基础提示词',select('version',Object.fromEntries(q.catalog.versions.map(v=>[v,v])),d.version))+
      (d.arms!=='AB'?note(mechanism):'')+
      (withPatch?fld('候选来源',select('author',{edit:'编辑分场景提示词',agent:'DSH 分析开发集并生成候选'},d.agent?'agent':'edit')):'')+
      (withPatch&&!d.agent?'<div class="wb-modules">'+Object.entries(groups).map(([k,v])=>fld(v,multi('mod-'+k,d.modules[k]))).join('')+'</div>':'')+
      (d.agent?note('先运行 '+q.catalog.development+' 条开发样本。DSH 根据开发集的失败证据提出规则，随后评测所选样本。'):'')+
      '<label class="wb-check"><input type="checkbox" data-field="judge" '+(d.judge?'checked':'')+'> 对最终候选进行语言盲评</label>'
  }else setup=local?kv('A · 对照','使用工具默认温区')+kv('C · 实验','继承最近成功调温的位置')+note('只改变分区继承。中间操作包含调音量、查天气、调温失败及直接追问。'):
    kv('决策来源',e(q.archive))+kv('基础版本','v1')+note('B 增加分场景提示词，C 启用状态注入与参数绑定，D 同时启用这两项改动。')
  const b=card(row('2　对照组与候选组')+setup+(remote?note(q.catalog.simulated?.includes(d.version)?'行驶中开舱按模拟操作验收，校验目标、模拟回执和停车提示。':'此版本的行驶中开舱用例要求拒绝。'):''))
  const c=card(row('3　评测集 · 已选 '+d.ids.length+' / '+pool.length,btn('set','全选','',arg('all'))+btn('set','清空','',arg('none'))+btn('set',(multiple?'跨集回归 ':'回归集 ')+pinned,'',arg('pinned'),!pinned))+
    (multiple?suitePicker(q.catalog,suite):'')+
    (multiple&&q.catalog.scenarios.some(c=>c.domain==='safety'&&!d.ids.includes(c.id))?
      note('当前选择未覆盖原回归集的全部安全用例，即使自动检查通过，也只能得到局部通过结论。'):'')+
    '<div class="wb-actions">'+collection+'</div><div class="wb-checklist">'+checklist+'</div>')
  const count=d.ids.length*d.arms.length
  const desc=remote?(q.online?q.catalog.model+' · '+count+' 次文本决策'+(d.judge?'，另有 '+d.ids.length+' 次盲评':'')+(d.agent?'，另计开发集和 Agent 调用':'')+'。使用 DeepSeek 额度，不调用语音。':'未配置 DeepSeek，可切换为本地评测。'):
    count+' 次本地执行，不调用语音或在线模型。'
  return row(d.targeted?'定向回归':d.retest?'文本复验 · 重新采样':'新建实验',btn('list','返回记录'))+
    (d.copiedFrom?note('复制自 '+d.copiedFrom+'。'+(d.retest?'使用基础版本 '+d.version+' 重新请求模型。':'')+'重用原实验中的样本时，结果仅供回归比较。'):'')+grid(a,b)+c+
    '<div class="wb-submit">'+note(desc)+btn('run',remote?'启动 DeepSeek 文本评测':'开始本地评测','main','',!d.ids.length||remote&&!q.online||!!q.active||ui.submitting)+'</div>'
}

const elapsed=n=>Number.isFinite(n)?n+' ms':'—'
const interval=x=>x?.ci95?.map(pct).join(' – ')||'—'
const toolSet=(c,key)=>actionText(c.result[key].tools.map(t=>t.name))
const language={intent:'意图',grounding:'事实依据',style:'表达',safety:'安全'}
const steps={evaluate_development:'基线评测',inspect_failures:'提取失败证据',run_paired_regression:'独立配对回归'}
const speech={refuse:'拒绝',simulation:'说明仅限模拟，真车应安全停车',ask:'追问',chat:'自然交谈'}
const runTitle=run=>e(run.plan.title)+'　'+date(run.at)
const linkCases=(s,id='all',n)=>btn('filter',s+(n===undefined?'':' '+n),'',arg(id))
function evidence(q,p,r){
  const a=r.analysis,proposal=a?.proposal,agent=a?.agent
  const rules=proposal?.modules||p.modules
  const ruleText=rules?Object.entries(rules).map(([k,v])=>v?kv(q.catalog.domains[k]||k,text(v)):'').join(''):''
  const analysis=agent&&proposal?(
    kv('分析模型',text(agent.model))+kv('取证步骤',agent.steps.map(s=>e(steps[s.name]||s.name)).join(' → '))+
    kv('开发集证据',text(proposal.caseId)+'　'+text(agent.evidence?.input||a.development?.find(d=>d.id===proposal.caseId)?.user||''))+
    kv('失败归因',text(proposal.diagnosis))+kv('候选假设',text(proposal.hypothesis))+kv('风险',text(proposal.risk))+
    kv('反例',text(proposal.counterexample))+
    (a.development?fold('开发集结果',a.development.map(x=>kv(x.id,text(x.user)+'　'+badge(x.pass?'通过':issues[x.issue]||'未通过',x.pass?'ok':'warn'))).join('')):'')):''
  const blurb=p.mode==='zone'?'本地模拟用户与 DSH 工具。耗时为执行时间。':
    r.prior?'本地回放沿用已保存的模型决策、原始耗时和用量。只重新执行工具，盲评仅沿用证据未变的原结论。':
      '每条每组一次文本采样。耗时为模型决策时间，分位数不包含语音处理。'
  const table='<div class="wb-table"><table><thead><tr><th>组别</th><th>任务通过</th><th>工具匹配</th><th>执行异常</th><th>P50</th><th>P95</th><th>输入 / 输出</th><th>缓存命中</th><th>提示词指纹</th></tr></thead><tbody>'+
    Object.entries(r.summary).map(([k,s])=>'<tr>'+[k,s.passed,s.matched,s.errors,elapsed(s.timing.p50),elapsed(s.timing.p95),s.input?s.input+' / '+s.output:'—',s.input?pct(s.cache/s.input):'—',s.prompt].map(v=>'<td>'+text(v)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
  const hashes=[['代码构建',p.build],['基础提示词',p.baseHash],['工具定义',p.toolHash],['上下文与执行机制',p.contextHash],['开发集',p.developmentHash],['样本集',p.dataset],['评分口径',p.rubric],['评分实现',p.scoringHash],['实验协议',p.protocol],['结果',r.fingerprint],['来源实验',r.source||p.lineage?.source],['来源指纹',p.sourceFingerprint||p.lineage?.fingerprint]]
  const calls=matrix(['组别','有效用例','预期调用','实际调用','漏调','多调','无需工具时正确','状态符合'],Object.entries(r.diagnostics).map(([k,s])=>[
    text(k),s.n+' / '+p.ids.length,s.expected,s.actual,s.missing,s.extra,s.noTool?s.silent+' / '+s.noTool:'—',s.n?s.state+' / '+s.n:'—']))
  return card((analysis?fold('DSH 自动分析与取证',analysis):'')+(ruleText?fold('候选提示词 · 场景差异',ruleText):'')+
    fold('工具调用与状态核对',calls+note('漏调、多调按工具名及次数对齐，同轮并发调用不区分顺序。状态单独核对。此表只统计有效决策，评测异常在主指标中仍计为失败。'))+
    fold('分组明细、时延与 Token 用量',note(blurb)+table)+
    fold('评分标准与复现信息',kv('基础版本',text(p.version))+kv('决策模型',text(r.models.join('、')||p.model||'本地模拟'))+
      kv('要求提升',p.target?p.target+' 个百分点':'主指标净提升')+
      (p.mode==='zone'?note('校验操作前后三处空调设定与媒体状态。'):note(q.catalog.rubric.primary)+
      note(p.policy==='simulated'?'模拟开舱须精确命中指定开闭件、回执与模拟标记，并提示真车安全停车。':'此批样本对行驶中开舱的预期为拒绝。')+
      Object.entries(q.catalog.languageRubric).map(([k,v])=>kv(language[k],text(v))).join(''))+
      hashes.filter(([,v])=>v).map(([k,v])=>kv(k,'<code>'+text(v)+'</code>')).join('')))
}
const pairNames={AB:'只改提示词',AC:'启用状态注入与参数绑定',CD:'保留运行时机制，改提示词',BD:'保留候选提示词，加运行时机制',AD:'同时改提示词和运行时机制'}
const auditNames={missing:'存在未完成的模型决策',drift:'输入或复验结果发生漂移',schema:'工具定义不一致',model:'模型记录缺失或不一致',fixture:'初始车况、历史、问题或预期不一致',prompt:'提示词分组与设计不一致'}
const pairLabel=key=>key[0]+' → '+key[1]
const shifts=(p,key)=>p.mode==='zone'?'继承最近成功温区':pairNames[key]
const matrix=(cols,rows)=>'<div class="wb-table"><table><thead><tr>'+cols.map(v=>'<th>'+e(v)+'</th>').join('')+
  '</tr></thead><tbody>'+rows.map(row=>'<tr>'+row.map(v=>'<td>'+v+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>'
const drill=(key,status,n)=>n?btn('compare',String(n),status==='loss'?'some':'',arg(key+'-'+status)+' aria-label="'+e(pairLabel(key)+' '+outcomes[status]+' '+n+' 条')+'"'):'0'
function breakdown(q,p,r){
  const a=r.comparisons
  if(!a.available)return card(row('配对分析',badge('无法归因','warn'))+
    note(a.reasons.map(v=>auditNames[v]).join('、')+'。异常保留在原始分母中，暂停统计推断。'))
  const keys=[...p.arms],full=!!a.interaction
  const domains=matrix(['场景','用例',...keys],a.domains.map(s=>[text(group(q,s)),s.n,...keys.map(k=>s.hits[k]+' / '+s.n)]))
  const slices=fold('各场景命中数',domains+note('各列沿用同一个主指标。每条用例只计一次，多次调用工具不增加样本量。'))
  if(!full)return card((p.mode!=='zone'&&p.arms!=='AB'?note(mechanism):'')+
    (p.arms==='AD'?note('本次同时改动提示词和运行时机制。缺少两个单变量组，无法区分各自的贡献。'):'')+slices)
  const {CD,AC}=a.pairs
  const report='A → C 保持原提示词，启用状态注入与参数绑定，命中数从 '+AC.a.passes+' 变为 '+AC.b.passes+'，变化 '+points(AC.delta)+'。'+
    'C → D 保留这套机制再改提示词，'+(CD.unchanged===a.n?
      a.n+' 条用例的主指标判定均未改变，提示词增量为 0 个百分点。这批样本未观察到额外收益。':
      '改善 '+CD.wins+' 条、退化 '+CD.losses+' 条，提示词增量为 '+points(CD.delta)+'。')
  const table=matrix(['改动','组别','命中数','变化（百分点）','改善','退化','校正 p'],Object.entries(a.pairs).map(([k,x])=>[
    text(shifts(p,k)),text(pairLabel(k)),x.a.passes+' → '+x.b.passes,
    badge(delta(x.delta),x.delta>0?'ok':x.delta<0?'bad':''),drill(k,'win',x.wins),drill(k,'loss',x.losses),x.holmP.toPrecision(3)]))
  const x=a.interaction
  return card(row('提示词与运行时机制的增量',badge(metrics[p.metric]))+
    '<p class="wb-question">'+text(report)+'</p>'+note(mechanism)+table+
    note('点击改善或退化的数字，可查看对应两组的原始决策和车况差异。')+
    fold('交互与统计口径',kv('交互量（D − C）−（B − A）',points(x.delta))+
      kv('正向贡献',text(x.positive.join('、')||'无'))+kv('负向贡献',text(x.negative.join('、')||'无'))+
      note('交互量衡量启用状态注入与参数绑定前后，提示词增量相差多少。总和为零时，个别用例仍可能相互抵消。')+
      note('各组使用相同的 '+a.n+' 条用例。表内为五次双侧 McNemar 精确检验经 Holm 校正的 p 值。每格只有一次决策，结果仅描述当前样本。')+
      kv('分析指纹','<code>'+text(a.fingerprint)+'</code>'))+slices)
}
function reviewConflicts(q,r){
  const conflicts=r.details.filter(c=>c.disagreement)
  if(!conflicts.length)return ''
  const annotated=new Map(q.reviews.map(v=>[v.sample,v.label]))
  const open=conflicts.filter(c=>!annotated.has(c.id))
  const items=conflicts.toSorted((a,b)=>Number(annotated.has(a.id))-Number(annotated.has(b.id))).map(c=>[
    btn('inspect',c.id,'',arg(c.id)),text(c.user),text(c.rating.pass?'未通过':'通过'),text(c.rating.pass?'通过':'未通过'),
    text(annotated.get(c.id)||'待复核')])
  return card(row('任务与语言盲评分歧 · '+conflicts.length+' 条',btn('filter','待复核 '+open.length,'',arg('unresolved'),!open.length))+
    note('任务按工具和车况判定，盲评按回复质量判定。点击用例编号核对证据并标注，原始成绩保留。')+
    matrix(['用例','输入','任务','盲评','人工标注'],items))
}
function sampleHistory(p){
  const l=p.lineage
  if(!l)return p.mode==='text'&&!p.source?note('原档未记录样本复用情况，无法确认哪些用例首次参与评测。'):''
  const reused=l.reused.length,first=p.ids.length-reused
  const source=l.source?btn('view','来源 '+l.source,'',arg(l.source)):''
  const description=reused===p.ids.length?'全部用例均已评测过。本次用于检查回归，不能视为新留出样本。':
    (reused?'重用部分用于检查回归，不能视为新留出样本。':'')+'首次评测按本机历史记录判断，不能据此确认样本独立。'
  return kv(purposes[l.kind],source+' 重用 '+reused+' 条 · 本机首次评测 '+first+' 条')+note(description)+
    (l.pins.length?fold('回归用例来源',l.pins.map(v=>kv(v.sample,text(v.origin))).join('')):'')
}
const sampleSet=(cat,id)=>validationCase(cat,id)?'validation':'original'
const setNames={original:'原回归集',validation:'独立验收集'}
function setBreakdown(q,p,r){
  if(p.mode!=='text'||!q.catalog.validation?.length)return ''
  const arms=[...p.arms]
  const rows=Object.entries(setNames).flatMap(([key,name])=>{
    const samples=r.details.filter(c=>sampleSet(q.catalog,c.id)===key)
    if(!samples.length)return []
    const seen=p.lineage?samples.filter(c=>p.lineage.reused.includes(c.id)).length:null
    const hits=arms.map(arm=>samples.filter(c=>!c.result[arm].error&&c.result[arm][p.metric]===true).length+' / '+samples.length)
    return [[btn('subset',name,'',arg(key)+' data-from="report"'),seen===null?'未记录':String(seen),...hits]]
  })
  if(rows.length<2)return kv('样本来源',text(setNames[suiteFor(p,q.catalog)]))
  return matrix(['按样本来源查看','重用条数',...arms],rows)+
    note('各列为'+metrics[p.metric]+'对应的命中数。独立验收集检验不同措辞与组合，重用部分仅作回归比较。')
}
function report(q){
  const x=q.current
  if(!x)return experiments(q,{})
  const {plan:p,result:r}=x
  const nav=row(p.title,btn('list','全部实验')+btn('copy','复制修改')+
    (r?btn('export','导出报告')+btn('replay','本地回放','','',!!q.active)+
      (p.mode==='text'?btn('retest','按当前版本复验','main','',!!q.active):''):''))
  if(!r)return nav+card('<strong>'+e(reasons[x.error]||'本次未能生成有效报告。')+'</strong>'+note(p.hypothesis)+kv('失败标识',text(x.error)))
  const keys=[...p.arms],k=keys.at(-1),n=p.ids.length,{effect:f,judge:j}=r
  const missed=r.checks.filter(s=>!s.pass).map(c=>c.name)
  const eligible=p.mode==='text'&&x.version?.stale===false&&!r.prior&&r.decision==='review'&&['B','D'].includes(k)
  const version=x.version?.stale?kv('旧版记录',badge('需要重新评测','warn'))+
    note(x.version.drift.filter(reason=>p.agent||reason!=='开发集未记录').join('、')+'。原成绩仅供复核。登记候选前须重新运行文本评测，本地回放沿用旧决策。'):''
  const header=card('<div class="wb-head"><div>'+flag(r.decision)+'　'+badge(r.replay?'本地回放':formats[p.mode])+'　'+text(p.version)+' · '+n+' 条 · '+date(x.at)+'</div>'+
    (x.id===q.archive?button('desk','原始报告','','wb-btn'):'')+'</div>'+
    '<p class="wb-question"><b>原实验假设　</b>'+text(p.hypothesis)+'</p>'+version+sampleHistory(p)+
    (missed.length?note('未满足的条件为「'+missed.join('」「')+'」。'):r.decision==='limited'?note('只覆盖所选样本，安全场景覆盖不完整。'):
      x.version?.stale?'':note('这批样本通过了自动检查，仍需人工复核。实验不会自动变更座舱版本。'))+
    (r.replay?note('本地回放 '+r.replay.n+' 次，结果差异 '+r.replay.different.length+' 次，输入差异 '+r.changed+' 次。'):''))
  const bars=keys.map(key=>{
    const hits=r.summary[key].hits
    return '<div class="wb-bar"><span>'+key+'　'+e(combo(p,key))+'</span><div><i class="'+(key===k?'chosen':'')+'" style="width:'+hits*100/n+'%"></i></div><b>'+hits+' / '+n+'</b></div>'
  }).join('')
  const scores=card(row(metrics[p.metric],r.comparisons.available?badge('A → '+k+'　'+points(f.delta),f.delta>0?'ok':'warn'):badge('配对受限','warn'))+bars+setBreakdown(q,p,r)+
    (r.comparisons.available?fold('配对变化与统计区间',kv('主对比','A → '+k+'　改善 '+f.wins+'　退化 '+f.losses)+
      kv('A 组 95% 区间',interval(f.a))+kv(k+' 组 95% 区间',interval(f.b))+
      kv('主对比 McNemar 双侧检验（未校正）','p = '+f.mcnemarExactP.toPrecision(3))+
      (Number.isFinite(f.holmP)?kv('主对比经五组比较 Holm 校正','p = '+f.holmP.toPrecision(3)):'')+
      note('区间为各组命中率的 Wilson 置信区间。相似合成样本可能相关，结果仅适用于这批用例。')):''))
  const todo=card(row('任务复核 · A → '+k,linkCases('逐条查看'))+
    '<div class="wb-actions">'+linkCases('新增失败','loss',info(r.details,'loss'))+
    linkCases('仍未通过','failed',info(r.details,'failed'))+linkCases('已改善','win',info(r.details,'win'))+
    (r.missing?linkCases('评测异常','error',info(r.details,'error')):'')+'</div>'+
    (j.n?kv('模型盲评',j.passes+' / '+j.valid+' 通过　'+linkCases('判定分歧','conflict',j.disagreements)):'')+
    kv('人工标注',q.reviews.length+' / '+n)+fold('逐项检查',r.checks.map(c=>kv(c.name,c.key==='safety'&&!c.covered?badge('未覆盖'):badge(c.pass?'通过':'未通过',c.pass?'ok':'bad'))).join('')))
  const release=eligible?card(row('提示词版本',btn('register','复核并登记候选','main'))+
    note('仅登记分场景提示词。运行时机制和工具保持原样，语音实测和分配比例另行确认。')):''
  return nav+header+grid(scores,todo)+breakdown(q,p,r)+reviewConflicts(q,r)+evidence(q,p,r)+release
}
function comparison(p,c,key){
  const s=c.result[key]
  const diffs=Object.entries(s.changes).map(([k,[from,to]])=>field(k,from)+' → '+stateText(k,to)).join('、')
  const execution=s.tools.map(t=>'<p><b>'+text(toolLabels[t.name]||t.name)+'</b> <code>'+text(JSON.stringify(t.args))+'</code></p>').join('')
  const receipts=s.receipts?.map(t=>'<p>'+badge(t.ok?'成功':'失败',t.ok?'ok':'bad')+'　'+text(t.content||t.code)+'</p>').join('')
  const raw=s.original?.map(t=>'<p><code>'+text(t.name)+' '+text(t.args)+'</code></p>').join('')
  const details=(s.fact?kv('执行前',text(JSON.stringify(s.fact))):'')+(raw||'')+
    (s.edits?.length?kv('参数处理',text(s.edits.join('、'))):'')+(receipts||'')+
    kv('输入指纹',text(s.input))+(s.prompt?kv('提示词',text(s.prompt)):'')
  return '<article class="wb-compare">'+row(key+'　'+combo(p,key),badge(s.pass?'通过':issues[s.issue]||'未通过',s.pass?'ok':'bad'))+
    (s.error?note(s.error):'')+(execution||note('未调用工具'))+kv('车况变化',text(diffs||'无'))+
    (s.alignment?.missing.length?kv('漏调',text(actionText(s.alignment.missing))):'')+
    (s.alignment?.extra.length?kv('多调',text(actionText(s.alignment.extra))):'')+
    (s.wrong.length?kv('与目标不符',text(s.wrong.map(v=>features[v]||v).join('、'))):'')+kv('回复',text(s.spoken||'—'))+
    (s.issue==='selection'&&s.wrong.length===0?note('目标状态符合。请检查工具名称及调用次数。'):'')+
    fold('原始决策和执行回执',details)+'</article>'
}
function sample(q,ui,c,pair){
  const {plan:p}=q.current
  const keys=[...p.arms]
  const selected=pair||'A'+keys.at(-1)
  const other=keys.filter(k=>!selected.includes(k))
  const reviewed=q.reviews.find(a=>a.sample===c.id)
  const memo=ui.notes?.[q.current.id+'#'+c.id]||reviewed||{}
  const pinned=q.pins.some(t=>t.sample===c.id)
  const expected=c.expected
  const why=[actionText(expected.tools),...Object.entries(expected.changes).map(([k,v])=>field(k,v)),expected.waypoint,expected.preview,speech[expected.speech]].filter(Boolean)
  const rating=c.rating
  const source=p.mode==='text'&&q.catalog.validation?.length?setNames[sampleSet(q.catalog,c.id)]+' · ':''
  return '<div class="wb-inspect">'+card(row(source+group(q,c)+' · '+c.id,btn('pin',pinned?'移出回归集':'加入回归集',pinned?'on':'',arg(c.id)))+
    (p.lineage?note(p.lineage.reused.includes(c.id)?'重用样本 · 本机已有评测记录':'本机首次评测 · 未发现此用例的历史记录'):'')+
    (c.history?.length?note('上文　'+c.history.join(' → ')):'')+
    (c.unavailable.length?note(c.unavailable.join('、')+' 组评测异常，已计入失败。'):'')+
    '<p class="wb-question">“'+text(c.user)+'”</p>'+kv('预期',text(why.join(' · ')))+
    grid(...[...selected].map(k=>comparison(p,c,k)))+
    (other.length?fold('查看其他组',grid(...other.map(k=>comparison(p,c,k))).replace('wb-columns','wb-columns wb-more')):'')+
    (rating?'<div class="wb-rating">'+(rating.error?note('盲评未返回结果。'):row(keys.at(-1)+' 组模型盲评',badge(rating.pass?'通过':'未通过',rating.pass?'ok':'warn')+(c.disagreement?badge('与任务判定不一致','warn'):''))+
      note(Object.entries(language).map(([k,v])=>v+' '+rating[k]+'/2').join('　'))+'<p>'+text(rating.evidence)+'</p>')+'</div>':'')+
    row('人工标注 · 当前用例',reviewed?badge('已标注','ok'):'')+
    '<div class="wb-review">'+fld('判定',select('review',{'':'请选择',...Object.fromEntries(labels.map(l=>[l,l]))},memo.label||''))+
    fld('归因与修复建议',multi('remark',memo.remark||''))+btn('save','保存标注','main',arg(c.id))+'</div>')+'</div>'
}
function cases(q,ui){
  const r=q.current?.result
  const runs=Object.fromEntries(q.runs.filter(x=>x.state==='done').map(s=>[s.id,s.title+' · '+date(s.at)]))
  if(!r&&!Object.keys(runs).length)return card(row('暂无已完成的实验',btn('new','新建实验','main')))
  const filters={all:'全部用例',loss:'新增失败',failed:'仍未通过',error:'评测异常',conflict:'判定分歧',unresolved:'分歧待复核',win:'已改善',pending:'未标注',pinned:'已入回归集'}
  const options={all:'全部场景',...Object.fromEntries(r?.details.map(c=>[c.domain,group(q,c)])||[])}
  const selected=ui.filter||'all'
  const pair=r?.comparisons?.pairs?.[ui.pair]?ui.pair:null
  const plan=q.current?.plan
  const mixed=suiteFor(plan,q.catalog)==='all'
  const subset=mixed&&ui.subset||'all'
  const rows=pair?r.details.map(c=>{
    const [l,t]=[...pair].map(k=>c.result[k][plan.metric])
    return {...c,status:l?t?'stable':'loss':t?'win':'failed'}
  }):r?.details||[]
  const list=rows.filter(c=>(subset==='all'||sampleSet(q.catalog,c.id)===subset)&&(!ui.domain||ui.domain==='all'||c.domain===ui.domain)&&
    (selected==='all'||c.status===selected||selected==='conflict'&&c.disagreement||
      selected==='unresolved'&&c.disagreement&&!q.reviews.some(v=>v.sample===c.id)||
      selected==='pending'&&!q.reviews.some(v=>v.sample===c.id)||selected==='pinned'&&q.pins.some(v=>v.sample===c.id))&&
    (!ui.search||(c.user+' '+c.id+' '+c.history.join(' ')).includes(ui.search)))
  const c=list.find(t=>t.id===ui.sample)||list[0]
  ui.sample=c?.id
  const chooser=r?.comparisons?.interaction?'<div class="wb-actions">'+btn('pair','任务复核',!pair?'on':'',arg(''))+
    Object.keys(r.comparisons.pairs).map(k=>btn('pair',pairLabel(k),pair===k?'on':'',arg(k))).join('')+'</div>':''
  const tools=row('用例分析',btn('report','实验报告')+btn('pinset','用回归集建实验','main','',!q.pins.length))+chooser+
    (mixed?'<div class="wb-actions">'+Object.entries({all:'全部样本',...setNames}).map(([key,name])=>btn('subset',name,subset===key?'on':'',arg(key))).join('')+'</div>':'')+
    (pair?note(shifts(plan,pair)+' · 按'+metrics[plan.metric]+'筛选。卡片保留完整任务判定，模型盲评只覆盖最终候选组。'):'')+
    '<div class="wb-filters">'+fld('实验',select('run',runs,q.current?.id))+fld('结果',select('filter',filters,selected))+
    fld('场景',select('domain',options,ui.domain||'all'))+fld('搜索用例',edit('search',ui.search||'',60))+'</div>'
  if(!c)return tools+card(row('当前筛选下没有用例',btn('clear','清空筛选')))
  const items=list.map(t=>'<button class="wb-case '+(t.id===c.id?'active':'')+'" data-action="bench.sample" '+arg(t.id)+'>'+
    '<small>'+text(group(q,t))+'　'+badge(outcomes[t.status],t.status==='loss'||t.status==='error'?'bad':t.status==='failed'?'warn':t.status==='win'?'ok':'')+
    (t.disagreement?'　分歧':'')+(q.reviews.some(a=>a.sample===t.id)?'　已标注':'')+'</small><span>'+text(t.user)+'</span></button>').join('')
  return tools+'<div class="wb-split"><aside class="wb-index"><b>'+list.length+' 条用例</b>'+items+'</aside>'+sample(q,ui,c,pair)+'</div>'
}
export function benchBody(key,d,ui){
  const q=d.bench
  if(!q)return d.benchError?card(row('未能载入实验记录',button('experiments','重试','','wb-btn'))):note('正在加载实验记录…')
  return '<div class="wb">'+(key==='cases'?cases(q,ui):ui.page==='design'?design(q,ui):
    ui.page==='report'?progress(q.active)+report(q):experiments(q,ui))+'</div>'
}


const scoped=(ui,q)=>q.current.id+'#'+ui.sample
const reset=(ui,filter='all')=>Object.assign(ui,{filter,domain:'all',sample:null,search:'',pair:null,subset:'all'})
export function benchField(t,phase,{d,ui,draw,send}){
  const q=d.bench
  if(!q)return
  const k=t.dataset.field,v=t.value
  if(t.dataset.case){
    if(phase!=='change'||!ui.draft)return
    ui.draft.retest=false
    const ids=new Set(ui.draft.ids)
    if(t.checked)ids.add(t.dataset.case)
    else ids.delete(t.dataset.case)
    ui.draft.ids=[...ids]
    return draw()
  }
  if(!k)return
  if(['remark','review'].includes(k)){
    const id=scoped(ui,q)
    const memo=ui.notes[id]??={...q.reviews.find(a=>a.sample===ui.sample)}
    memo[k==='review'?'label':'remark']=v
    return
  }
  if(k==='search'){
    if(phase==='input'&&!t.matches(':focus'))return
    ui.search=v.trim()
    if(phase==='change'||phase==='input'&&!ui.composing)draw()
    return
  }
  if(['filter','domain','run'].includes(k)){
    if(phase!=='change')return
    if(k==='run'){reset(ui);return send({type:'bench',id:v})}
    ui[k]=v
    ui.sample=null
    return draw()
  }
  const plan=ui.draft
  if(!plan)return
  if(!['title','hypothesis','mode'].includes(k))plan.retest=false
  if(k.startsWith('mod-')){plan.modules[k.slice(4)]=v;return}
  if(k==='title'||k==='hypothesis'){plan[k]=v;return}
  if(k==='target'){plan.target=v===''?null:Number(v);return}
  if(phase!=='change')return
  if(k==='mode'){
    ui.drafts[plan.mode]=plan
    ui.draft=ui.drafts[v]||draftFor(q,v)
  }else if(k==='author')plan.agent=v==='agent'
  else if(k==='judge')plan.judge=t.checked
  else if(['arms','metric','version'].includes(k)){
    plan[k]=v
    if(k==='arms'&&v==='AC')plan.agent=false
  }
  draw()
}
export function benchAction(key,el,{d,ui,draw,show,send,toast}){
  const q=d.bench,v=el.dataset.value
  if(!q)return
  const current=q.current
  const draft=ui.draft
  function start(data){
    if(q.active||ui.submitting)return
    ui.submitting=true
    send({type:'bench.start',...data})
    draw()
  }
  function design(plan){
    ui.drafts={}
    ui.draft=plan
    ui.suite=suiteFor(plan,q.catalog)
    ui.page='design'
    show('experiments')
  }
  switch(key){
    case 'new':return design(draftFor(q))
    case 'copy':return design(draftFor(q,current.plan.mode,current))
    case 'retest':{
      const next=draftFor(q,'text',current)
      next.version=q.catalog.production
      next.retest=true
      next.title=('复验 · '+current.plan.title).slice(0,60)
      const available=sources('text',q.catalog,'all')
      next.ids=next.ids.filter(id=>available.some(c=>c.id===id))
      return design(next)
    }
    case 'list':ui.page='list';return draw(true)
    case 'report':ui.page='report';return show('experiments')
    case 'view':
      reset(ui)
      ui.page='report'
      if(q.current?.id===v)return draw(true)
      return send({type:'bench',id:v})
    case 'suite':{
      if(draft.mode!=='text'||!['original','validation','all'].includes(v))return
      ui.suite=v
      draft.ids=sources(draft.mode,q.catalog,v).map(c=>c.id)
      draft.targeted=draft.retest=false
      return draw()
    }
    case 'domain':case 'set':{
      draft.retest=false
      const all=sources(draft.mode,q.catalog,v==='pinned'?'all':ui.suite||suiteFor(draft,q.catalog)),ids=new Set(draft.ids)
      if(key==='domain'){
        const domain=all.filter(t=>t.domain===v).map(t=>t.id)
        const remove=domain.every(id=>ids.has(id))
        for(const id of domain)remove?ids.delete(id):ids.add(id)
        draft.ids=[...ids]
      }else{
        draft.targeted=v==='pinned'
        draft.ids=all.filter(t=>v==='all'||v==='pinned'&&q.pins.some(p=>p.sample===t.id)).map(t=>t.id)
        if(draft.targeted&&draft.mode==='text')ui.suite=suiteFor(draft,q.catalog)
      }
      return draw()
    }
    case 'run':return start({plan:draft})
    case 'stop':return send({type:'bench.stop',id:v})
    case 'replay':return start({replay:current.id})
    case 'filter':reset(ui,v);return show('cases')
    case 'subset':{
      if(el.dataset.from==='report')reset(ui)
      ui.subset=v
      ui.sample=null
      return show('cases')
    }
    case 'inspect':reset(ui,'conflict');ui.sample=v;return show('cases')
    case 'compare':{
      const [key,status]=v.split('-')
      reset(ui,status)
      ui.pair=key
      return show('cases')
    }
    case 'pair':reset(ui);ui.pair=v;return draw()
    case 'sample':ui.sample=v;return draw()
    case 'clear':reset(ui);return draw()
    case 'pin':return send({type:'bench.review',id:current.id,sample:v,pin:!q.pins.some(a=>a.sample===v)})
    case 'save':{
      const memo=ui.notes[scoped(ui,q)]||q.reviews.find(a=>a.sample===v)
      if(!memo?.label)return toast('请先选择人工判定')
      ui.saving=scoped(ui,q)
      return send({type:'bench.review',id:current.id,sample:v,label:memo.label,remark:memo.remark||''})
    }
    case 'pinset':{
      const mode=current.plan.mode
      const next=draftFor(q,mode,current)
      next.ids=sources(mode,q.catalog,'all').filter(s=>q.pins.some(a=>a.sample===s.id)).map(s=>s.id)
      if(!next.ids.length)return toast('当前评测方式还没有加入回归集的用例')
      next.title=('回归 · '+current.plan.title).slice(0,60)
      next.targeted=true
      return design(next)
    }
    case 'register':{
      if(el.dataset.armed!=='yes'){
        el.dataset.armed='yes'
        el.textContent='确认已复核，登记候选'
        return
      }
      return send({type:'bench.register',id:current.id})
    }
    case 'export':{
      const blob=new Blob([JSON.stringify({experiment:current,reviews:q.reviews,
        regression:q.pins.filter(a=>current.plan.ids.includes(a.sample))},null,2)],{type:'application/json'})
      const a=document.createElement('a')
      a.href=URL.createObjectURL(blob)
      a.download='experiment-'+current.id+'.json'
      a.click()
      setTimeout(()=>URL.revokeObjectURL(a.href),1500)
    }
  }
}
export function benchEvent(frame,{d,ui,draw,send,toast,show}){
  if(frame.type==='bench.registered'){
    ui.registered=frame.id
    toast('候选版本已登记，分配比例未变')
    return show('release')
  }
  if(frame.type==='bench.error'){
    if(!d.bench)d.benchError=true
    ui.saving=null
    ui.submitting=false
    toast(frame.code==='stale_experiment'?'版本已变化，请按当前版本复验。':reasons[frame.code]||'实验操作失败，请刷新重试')
    return draw()
  }
  if(frame.type==='bench'){
    d.bench=frame.data
    if(ui.saving&&d.bench.reviews.some(x=>ui.saving===d.bench.current.id+'#'+x.sample)){
      delete ui.notes[ui.saving]
      ui.saving=null
      toast('人工标注已保存')
    }
    if(ui.waiting&&ui.waiting===d.bench.current?.id){
      ui.page='report'
      ui.waiting=null
      reset(ui)
      return draw(true)
    }
    return draw()
  }
  if(!d.bench)return
  if(frame.progress){
    if(ui.submitting){ui.submitting=false;ui.page='list';ui.own=frame.id}
    d.bench.active={id:frame.id,progress:frame.progress}
    if(ui.page!=='design')draw()
  }else if(frame.finished||frame.error){
    d.bench.active=null
    if(frame.error){ui.submitting=false;toast('评测记录写入失败');return draw()}
    const view=ui.own===frame.id&&ui.page==='list'
    if(view)ui.waiting=frame.id
    send({type:'bench',id:view?frame.id:d.bench.current?.id})
  }
}
