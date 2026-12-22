import {parentPort,workerData} from 'node:worker_threads'
import {recheck} from './recheck.mjs'

try{
  const progress=count=>parentPort.postMessage({count})
  if(workerData.zone){
    const {zonePairs}=await import('./pairs.mjs')
    const {metrics,fingerprint}=await zonePairs(progress)
    const {a,b,losses}=metrics.match
    parentPort.postMessage({result:{n:a.n,ok:b.passes===b.n&&!losses,metrics,fingerprint}})
  }else parentPort.postMessage({result:await recheck(workerData.name,progress)})
}catch(error){
  parentPort.postMessage({fault:error.message==='input_drift'?'input_drift':'regression_unavailable'})
}
