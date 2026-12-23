import { AutoDrive } from './drive.mjs'
import { Ride } from './ride.mjs'
import { tracks } from './music.mjs'

export const passengers=[
  {name:'林小姐',model:'Traveler',seat:0},
  {name:'周阿姨',model:'Aunt',seat:1},
  {name:'陈先生',model:'Office',seat:2}
]
export const trip=Object.freeze({id:'station',title:'三人同行',destination:'青湾站'})

export class Shift {
  started=false
  constructor(ride){
    this.ride=ride
    this.fare=trip
    this.drive=new AutoDrive(ride,{pickup:true})
    ride.motion=()=>this.drive.frame()
  }
  static async open(config={}){
    const ride=await Ride.open({...config,town:true})
    ride.service.store.update(ride.owner,['music','weather'],s=>{
      s.weather=ride.world.services.weather('青湾镇')
      s.music.playlist=structuredClone(tracks)
      s.music.source='usb'
    })
    const shift=new Shift(ride)
    try{
      const state=await ride.command('出发',[
        ['navigation_start',{destination:trip.destination}],['music_play',{}]
      ],'setup')
      if(!state.every(x=>x.ok))throw Error('setup_failed')
      return shift
    }catch(error){await shift.close();throw error}
  }
  start(){this.started=true}
  tick(dt){return this.started?this.drive.advance(dt):this.drive.frame()}
  async close(){
    this.drive.close()
    await this.ride.close()
  }
}
