import {withBrowser} from './browser.mjs'
await withBrowser(async({page,shot,notes})=>{
  const metrics=await page.evaluate(()=>{const canvas=document.getElementById('world'),gl=canvas.getContext('webgl2');return [canvas.width,canvas.height,gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL)]})
  console.log(metrics,notes)
  await shot('01-接单',660)
  if(process.argv[2]==='first')return
  await page.setViewportSize({width:1920,height:1080})
  await shot('02-座舱',450)
  await page.setViewportSize({width:390,height:844})
  await shot('03-竖屏',430)
  await page.setViewportSize({width:1024,height:660})
  await shot('04-小窗',370)
})
