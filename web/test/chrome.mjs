import puppeteer from 'puppeteer-core'

// launch() owns a fresh temporary Chrome profile and deletes it at close.
export function launchChrome(width,height){
  return puppeteer.launch({channel:'chrome',headless:true,pipe:true,defaultViewport:{width,height},
    args:['--lang=zh-CN','--autoplay-policy=no-user-gesture-required','--use-fake-device-for-media-stream',
      '--disable-background-timer-throttling','--enable-webgl','--enable-unsafe-swiftshader','--mute-audio']})
}

export const waitForText=(page,selector,text,exact=true)=>page.waitForFunction((selector,text,exact)=>
  [...document.querySelectorAll(selector)].some(el=>el.checkVisibility({visibilityProperty:true})&&
    (exact?el.innerText?.trim()===text:el.innerText?.includes(text))),{},selector,text,exact)
