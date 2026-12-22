import {parentPort,workerData} from 'node:worker_threads'
import {evaluate,archiveData} from './bench.mjs'

const {plan,name,previous}=workerData
try{
  const archive=plan.mode==='archive'&&!previous?archiveData(name):null
  const progress=value=>parentPort.postMessage({progress:value})
  const result=await evaluate(plan,{archive,previous,progress})
  parentPort.postMessage({result})
}catch(error){
  const allowed=/^(input_drift|corrupt_experiment|missing_archive|development_incomplete|no_development_failure|missing_trace_binding|incomplete_evidence|invalid_proposal|unverified_diagnosis|deepseek_[a-z_0-9]+)$/
  parentPort.postMessage({error:allowed.test(error.message)?error.message:'evaluation_failed'})
}
