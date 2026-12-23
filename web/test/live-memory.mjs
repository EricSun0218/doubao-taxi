// Independent game and voice processes. Only this temporary driver survives.
import {execFileSync} from 'node:child_process'
import {mkdtempDisposableSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,join} from 'node:path'
import {fileURLToPath} from 'node:url'

const [name]=process.argv.slice(2)
if(!/^live-memory-[a-z0-9-]+$/.test(name))throw Error('invalid_run')
const dialogue=fileURLToPath(new URL('./live-dialogue.mjs',import.meta.url))
const driver=mkdtempDisposableSync(join(tmpdir(),'taxi-memory-'))
try{
  for(const scenario of ['learn','recall','erased']){
    execFileSync(process.execPath,[dialogue,'live-dialogue-'+name+'-'+scenario,scenario,basename(driver.path)],
      {windowsHide:true,stdio:'inherit'})
  }
}finally{
  driver.remove()
}
