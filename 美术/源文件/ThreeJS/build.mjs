// Run from a working directory containing three and esbuild.
import { createRequire } from 'node:module'
import { resolve, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
const require=createRequire(resolve('package.json'))
const src=dirname(fileURLToPath(import.meta.url))
const root=resolve(src,'../..')
const read=(p,enc='utf8')=>readFileSync(join(root,p),enc)
const layout=JSON.parse(read('模型/scene.json'))
const nav=JSON.parse(read(join('模型',layout.navigation)))
const files={}
for(const {file} of layout.objects)files[file.slice(0,-4)]=read(join('模型',file),'base64')
const script=require('esbuild').buildSync({
  entryPoints:[join(src,'preview.js')],bundle:true,minify:true,write:false,
  nodePaths:[resolve('node_modules')],platform:'browser'
}).outputFiles[0].text
const license=readFileSync(join(dirname(require.resolve('three')),'../LICENSE'),'utf8')
const data=JSON.stringify({files,layout,nav}).replaceAll('<','\\u003c')
const html=readFileSync(join(src,'shell.html'),'utf8').replace(/^\ufeff/,'')
  .replace('/*DATA*/',()=> 'window.content='+data)
  .replace('/*BUNDLE*/',()=>script+'\n/*\n'+license+'\n*/')
mkdirSync(join(root,'预览'),{recursive:true})
writeFileSync(join(root,'预览/看模型.html'),html)
