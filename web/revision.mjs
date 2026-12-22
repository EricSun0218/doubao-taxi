import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'

// Match the repository's LF text convention across checkouts. Read the
// actual bundle, audio and models. Binary assets must match byte for byte.
export function clientBuild(){
  const hash=createHash('sha256')
  const folders=[
    ['./live/',/\.mjs$/],
    ['./public/',/\.(js|html|css|txt|png|svg)$/],
    ['../美术/模型/',/\.glb$/],
    ['../美术/导航/',/^navigation\.json$/],
    ['../backend/assets/audio/',/\.ogg$/]
  ]
  for(const [dir,include]of folders){
    const root=new URL(dir,import.meta.url)
    for(const name of readdirSync(root).filter(n=>include.test(n)).sort()){
      const raw=readFileSync(new URL(name,root))
      const bytes=/\.(?:glb|png|ogg)$/.test(name)?raw:Buffer.from(raw.toString('utf8').replaceAll('\r\n','\n'))
      hash.update(name+'#'+bytes.length+'#').update(bytes)
    }
  }
  return hash.digest('hex').slice(0,16)
}
