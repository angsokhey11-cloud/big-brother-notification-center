// Pure validation. AI output is a proposal, not a human confirmation.
export const schema={
 type:"object",additionalProperties:false,
 properties:{
  invoice_no:{type:["string","null"]},
  invoice_date:{type:["string","null"]},
  readable:{type:"boolean"},
  needs_review:{type:"boolean"},
  reason:{type:"string"},
  rotation:{type:"integer",enum:[0,90,180,270]},
  corners:{type:["array","null"],items:{type:"object",additionalProperties:false,properties:{x:{type:"number"},y:{type:"number"}},required:["x","y"]}},
  page_complete:{type:"boolean"}
 },
 required:["invoice_no","invoice_date","readable","needs_review","reason","rotation","corners","page_complete"]
};
export function normalize(v){
 const no=typeof v?.invoice_no==="string"?v.invoice_no.trim():"";
 const date=typeof v?.invoice_date==="string"?v.invoice_date.trim():"";
 const d=new Date(date+"T00:00:00Z");
 const validDate=/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===date&&date>="2000-01-01"&&date<=new Date(Date.now()+86400000).toISOString().slice(0,10);
 const validNo=/^\d{1,16}$/.test(no);
 const review=v?.readable!==true||v?.needs_review!==false||!validDate||!validNo;
 const c=v?.corners;
 let safeCorners=null;
 if(v?.page_complete===true&&Array.isArray(c)&&c.length===4&&c.every(p=>Number.isFinite(p?.x)&&Number.isFinite(p?.y)&&p.x>=0&&p.x<=1000&&p.y>=0&&p.y<=1000)){
  const cross=(a,b,c)=>(b.x-a.x)*(c.y-b.y)-(b.y-a.y)*(c.x-b.x);
  const area=Math.abs(c.reduce((sum,p,i)=>sum+p.x*c[(i+1)%4].y-p.y*c[(i+1)%4].x,0))/2;
  if(c.every((p,i)=>cross(p,c[(i+1)%4],c[(i+2)%4])>0)&&area>=450000) safeCorners=c.map(p=>({x:p.x,y:p.y}));
 }
 return {invoice_no:validNo?no:null,invoice_date:validDate?date:null,needs_review:review,reason:review?String(v?.reason||"Uncertain invoice metadata").slice(0,240):"",rotation:[0,90,180,270].includes(v?.rotation)?v.rotation:0,corners:safeCorners,page_complete:v?.page_complete===true};
}
export function extractOutput(r){
 if(r?.status!=="completed")throw Error("VISION_INCOMPLETE");
 const parts=(r.output||[]).filter(x=>x.type==="message").flatMap(x=>x.content||[]);
 if(parts.some(x=>x.type==="refusal"))throw Error("VISION_REFUSAL");
 const text=parts.filter(x=>x.type==="output_text").map(x=>x.text).join("");
 if(!text)throw Error("VISION_EMPTY");
 return normalize(JSON.parse(text));
}

export function extractGemini(r){
 const c=r?.candidates?.[0];
 if(c?.finishReason!=="STOP")throw Error("VISION_INCOMPLETE");
 const t=(c.content?.parts||[]).filter(p=>p.thought!==true&&typeof p.text==="string").map(p=>p.text).join("");
 if(!t)throw Error("VISION_EMPTY");
 return normalize(JSON.parse(t));
}
export function geminiRequest(instruction,parts){
 return {store:false,systemInstruction:{parts:[{text:instruction}]},contents:[{role:"user",parts}],generationConfig:{candidateCount:1,maxOutputTokens:900,thinkingConfig:{thinkingLevel:"MINIMAL"},responseMimeType:"application/json",responseJsonSchema:schema}};
}
