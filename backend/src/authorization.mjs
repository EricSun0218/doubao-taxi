import {numeralPart,numberOf} from './numbers.mjs'

// Compare the speaker's actual words with a service-owned quotation. No
// driver transcript, inferred intent or authorization phrase is involved.
const numbers=new RegExp(numeralPart,'gu')
const normalized=text=>text.normalize('NFKC').replace(/[\p{Cf}\s]/gu,'')
  .replace(numbers,n=>String(numberOf(n)??n))
  .replace(/(?<=\d)\.(?=\d)/gu,'点')
const written=text=>normalized(text).replace(/\p{P}/gu,'')

export function heardVerbatim(spoken,expected,prior=[]){
  if(typeof spoken!=='string'||typeof expected!=='string')return false
  const quote=written(expected)
  let heard=written(spoken)
  if(!quote||!heard.includes(quote))return false
  // A shorter revision may be a literal part of a superseded draft.
  for(const text of prior){
    const old=written(text)
    if(old!==quote&&old.includes(quote))heard=heard.replaceAll(old,' ')
  }
  return heard.includes(quote)
}

// Verbatim reading is only used for content the driver asked to hear in full.
export class PreviewPlayback{
  sequence=0
  last=0
  words=''
  constructor(ride,turn,receipts=[]){
    this.ride=ride
    this.turn=turn
    this.items=receipts
  }
  get pending(){
    const {ride,turn}=this
    if(ride.closed||turn&&(turn!==ride.current||turn.cancelled))return false
    return this.items.some(item=>item?.verbatim&&!heardVerbatim(this.words,item.verbatim))
  }
  segment(){
    return ++this.sequence
  }
  played(sequence,words){
    if(sequence<=this.last||!this.pending)return false
    // A missing, inaudible or cancelled segment breaks the quotation.
    this.words=(sequence===this.last+1?this.words:'')+words
    this.last=sequence
    return !this.pending
  }
}
