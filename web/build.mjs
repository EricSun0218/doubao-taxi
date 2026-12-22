import {build} from 'esbuild'
import {fileURLToPath} from 'node:url'
import {readFile,writeFile} from 'node:fs/promises'

const root=fileURLToPath(new URL('.',import.meta.url))
const info=await build({entryPoints:['src/main.mjs'],bundle:true,outfile:'public/taxi.js',
  format:'esm',target:'chrome120',minify:true,legalComments:'inline',charset:'utf8',metafile:true,
  absWorkingDir:root,nodePaths:[fileURLToPath(new URL('node_modules',import.meta.url))]})
const credits='青湾出租车\n\n客户端三维渲染使用 Three.js\n'+await readFile(new URL('node_modules/three/LICENSE',import.meta.url),'utf8')+
  '\n\n实时音频传输 · node-webrtc\n'+await readFile(new URL('node_modules/@roamhq/wrtc/LICENSE.md',import.meta.url),'utf8')+
  '\n\n座舱领域与语音组件\n'+await readFile(new URL('../backend/vendor/qaa/NOTICE',import.meta.url),'utf8')+
  '\n'+await readFile(new URL('../backend/vendor/qaa/LICENSE',import.meta.url),'utf8')+
  '\n\n青湾出租车\n'+await readFile(new URL('../LICENSE',import.meta.url),'utf8')
await writeFile(new URL('public/credits.txt',import.meta.url),credits)
console.log('Client ready',Object.keys(info.metafile.inputs).length,'modules')
