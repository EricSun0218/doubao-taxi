import {parse} from 'acorn'
import {readFileSync,readdirSync} from 'node:fs'

// The full text belongs to voice transport, conversation history and
// provenance checks. Tool execution only consumes the model's arguments.
const readers=new Map([
  ['backend/src/voice-timeline.mjs','audio alignment'],
  ['backend/src/codex-live.mjs','provider transport'],
  ['backend/src/realtime.mjs','voice transport'],
  ['backend/src/voice-context.mjs','conversation history'],
  ['backend/src/companion.mjs','conversation history'],
  ['backend/src/evidence.mjs','privacy and quotations'],
  ['backend/src/public-reference.mjs','public query provenance']
])
const raw=new Set(['utterance','transcript'])
const method=new Set(['test','match','matchAll','exec','search','startsWith','endsWith','indexOf','includes','replace','replaceAll','split','has','some','find','every','filter'])
const key=n=>n?.computed?n.property?.value:n?.property?.name
const han=value=>typeof value==='string'&&/\p{Script=Han}/u.test(value)
const isFunction=n=>['FunctionDeclaration','FunctionExpression','ArrowFunctionExpression'].includes(n.type)

// Collect both direct and variable-bound predicates, including ones that
// veto an operation. No sample sentence or expected tool call is used.
export function inspectSource(source,file){
  const root=parse(source,{ecmaVersion:'latest',sourceType:'module',locations:true})
  const reads=[],predicates=[],issues=[]
  const accessors=new Set(['speechOf'])
  for(const n of root.body)if(n.type==='ImportDeclaration')for(const spec of n.specifiers){
    if(spec.imported?.name==='speechOf')accessors.add(spec.local.name)
  }
  function visit(n,parent,scope){
    if(!n?.type)return {}
    if(isFunction(n)){
      scope={bindings:new Map(scope.bindings),name:n.id?.name||parent?.key?.name||parent?.id?.name||scope.name}
      for(const p of n.params){
        const arg=p.type==='AssignmentPattern'?p.left:p
        if(arg.type==='Identifier')scope.bindings.set(arg.name,{input:raw.has(arg.name)})
      }
    }
    const ref=n.type==='CallExpression'&&(accessors.has(n.callee.name)||key(n.callee)==='speechOf')||
      n.type==='MemberExpression'&&raw.has(key(n))&&
      !(parent.type==='AssignmentExpression'&&parent.left===n)||
      n.type==='ObjectPattern'&&n.properties.some(p=>raw.has(p.key?.name??p.key?.value))
    const record={file,line:n.loc.start.line,fn:scope.name}
    if(ref){
      reads.push({...record,purpose:readers.get(file)})
      if(!readers.has(file))issues.push({...record,reason:'raw speech outside of voice or evidence modules'})
    }
    if(n.type==='Identifier')return scope.bindings.get(n.name)||{}
    if(n.type==='Literal'){
      if(han(n.regex?.pattern))predicates.push({...record,op:'regexp',language:true})
      return {language:han(n.value)||han(n.regex?.pattern)}
    }
    if(n.type==='TemplateElement')return {language:han(n.value.cooked)}
    const flags={input:!!ref,language:false}
    if(n.type==='SwitchStatement')scope={...scope,selector:visit(n.discriminant,n,scope)}
    if(n.type==='SwitchCase'&&n.test){
      const match=visit(n.test,n,scope)
      if(scope.selector?.input&&match.language)issues.push({...record,reason:'speech matched against switch label'})
    }
    for(const value of Object.values(n)){
      for(const child of Array.isArray(value)?value:[value]){
        if(!child?.type)continue
        if(n.type==='SwitchStatement'&&child===n.discriminant||n.type==='SwitchCase'&&child===n.test)continue
        const r=visit(child,n,scope)
        if(!isFunction(child)||n.type==='CallExpression'&&method.has(key(n.callee))){flags.input||=r.input;flags.language||=r.language}
      }
    }
    if(n.type==='ObjectPattern')for(const p of n.properties){
      if(!raw.has(p.key?.name??p.key?.value))continue
      const target=p.value.type==='AssignmentPattern'?p.value.left:p.value
      if(target.type==='Identifier')scope.bindings.set(target.name,{input:true})
    }
    if(n.type==='VariableDeclarator'){
      if(n.id.type==='Identifier')scope.bindings.set(n.id.name,flags)
    }
    if(n.type==='AssignmentExpression'&&n.left.type==='Identifier')scope.bindings.set(n.left.name,flags)
    // Localized data and error reports are legitimate too. Include text
    // composed by tools in the review even if no transcript was accessed.
    const append=n.type==='CallExpression'&&key(n.callee)==='push'||
      n.type==='AssignmentExpression'&&n.operator==='+='
    if(flags.language&&(append||n.type==='ConditionalExpression'))
      predicates.push({...record,op:append?'text append':'conditional text',language:true})
    const call=n.type==='CallExpression'&&method.has(key(n.callee))
    if(call||n.type==='BinaryExpression'&&['===','!==','==','!='].includes(n.operator)){
      if(flags.language||flags.input){
        const hit={...record,op:call?key(n.callee):n.operator||'case',input:!!flags.input,language:!!flags.language}
        predicates.push(hit)
        if(flags.input&&flags.language)issues.push({...hit,reason:'speech matched against language in code'})
      }
    }
    return flags
  }
  visit(root,null,{name:'',bindings:new Map()})
  return {reads,predicates,issues}
}
export function audit(){
  const result={files:0,sources:[],reads:[],predicates:[],issues:[]}
  for(const dir of ['backend/src','web/src','web/live','backend/vendor/qaa/examples/smart-cockpit/service/tools']){
    const base=new URL('../../'+dir+'/',import.meta.url)
    for(const name of readdirSync(base,{recursive:true}).sort()){
      if(!/\.[cm]?js$/.test(name))continue
      const f=name.replaceAll('\\','/')
      const entry=inspectSource(readFileSync(new URL(f,base),'utf8'),dir+'/'+f)
      result.sources.push(dir+'/'+f)
      result.files++
      for(const key of Object.keys(entry))result[key].push(...entry[key])
    }
  }
  return result
}
if(import.meta.main){
  const report=audit()
  if(process.argv.includes('--json'))console.log(JSON.stringify(report))
  else {
    const groups=Map.groupBy(report.predicates,p=>p.file)
    console.log(report.files,'个源码文件。以下位置需复核用途，匹配本身不代表错误。')
    for(const [file,items] of groups)console.log(file,[...new Set(items.map(p=>p.line+' '+p.fn))].join('，'))
    for(const issue of report.issues)console.error(issue.file,issue.line,issue.reason)
  }
  if(report.issues.length)process.exitCode=1
}
