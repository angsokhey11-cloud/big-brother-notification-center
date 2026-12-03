import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.49.10";
const cors={"access-control-allow-origin":"https://angsokhey11-cloud.github.io","access-control-allow-methods":"POST,OPTIONS","access-control-allow-headers":"content-type","cache-control":"no-store","vary":"Origin"};
const response=(obj:unknown,status=200)=>Response.json(obj,{status,headers:cors});
const val=(s:unknown)=>String(s??"").trim();
const db=()=>createClient(Deno.env.get("SUPABASE_URL")||"",Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",{auth:{persistSession:false}});
const EDIT_BUCKET="bb-invoice-photo-edits";
const bytes=new TextEncoder();
async function hmac(key:Uint8Array|ArrayBuffer,data:string){
 const k=await crypto.subtle.importKey("raw",key,{name:"HMAC",hash:"SHA-256"},false,["sign"]);
 return new Uint8Array(await crypto.subtle.sign("HMAC",k,bytes.encode(data)));
}
function hex(a:Uint8Array){return Array.from(a,b=>b.toString(16).padStart(2,"0")).join("");}
function eqhex(a:string,b:string){if(a.length!==b.length)return false;let v=0;for(let i=0;i<a.length;i++)v|=a.charCodeAt(i)^b.charCodeAt(i);return v===0;}
async function telegramUser(raw:string):Promise<string>{
 const token=Deno.env.get("TELEGRAM_BOT_TOKEN");
 if(!token||!raw||raw.length>10000)throw Error("Telegram authorization required");
 const p=new URLSearchParams(raw),hash=val(p.get("hash"));
 if(!/^[a-fA-F0-9]{64}$/.test(hash))throw Error("Invalid Telegram authorization");
 p.delete("hash");
 const sorted=[...p.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([k,v])=>k+"="+v).join("\n");
 // Telegram Mini App HMAC: key = HMAC_SHA256('WebAppData', bot_token).
 const secret=await hmac(bytes.encode("WebAppData"),token);
 const digest=hex(await hmac(secret,sorted));
 if(!eqhex(digest,hash.toLowerCase()))throw Error("Telegram signature mismatch");
 const date=Number(p.get("auth_date")),now=Math.floor(Date.now()/1000);
 if(!Number.isSafeInteger(date)||date>now+120||date<now-3600)throw Error("Telegram session expired. Reopen the review from your private bot chat.");
 let u:any;try{u=JSON.parse(val(p.get("user")));}catch{throw Error("Telegram user missing");}
 const id=val(u?.id);
 if(!/^[0-9]{5,20}$/.test(id)||u?.is_bot===true)throw Error("Telegram user invalid");
 return id;
}
async function tgFile(fileId:string):Promise<Response>{
 const token=Deno.env.get("TELEGRAM_BOT_TOKEN")||"";
 const r=await fetch("https://api.telegram.org/bot"+token+"/getFile?file_id="+encodeURIComponent(fileId));
 const j=await r.json().catch(()=>null);
 if(!r.ok||j?.ok!==true||!j.result?.file_path)throw Error("Telegram picture unavailable");
 if(Number(j.result.file_size||0)>20_000_000)throw Error("Picture is too large");
 const file=await fetch("https://api.telegram.org/file/bot"+token+"/"+j.result.file_path);
 if(!file.ok)throw Error("Unable to retrieve Telegram picture");
 // Telegram's file endpoint can return application/octet-stream for real photos.
 // Determine the media type from verified image bytes, never an unreliable HTTP label.
 const declaredSize=Number(file.headers.get("content-length")||0);
 if(declaredSize>20_000_000)throw Error("Picture is too large");
 const content=await file.arrayBuffer();
 if(content.byteLength===0||content.byteLength>20_000_000)throw Error("Picture is too large or empty");
 const b=new Uint8Array(content);
 let mime:string|null=null;
 if(b.length>=3&&b[0]===0xff&&b[1]===0xd8&&b[2]===0xff)mime="image/jpeg";
 else if(b.length>=8&&b[0]===0x89&&b[1]===0x50&&b[2]===0x4e&&b[3]===0x47&&b[4]===0x0d&&b[5]===0x0a&&b[6]===0x1a&&b[7]===0x0a)mime="image/png";
 else if(b.length>=12&&b[0]===0x52&&b[1]===0x49&&b[2]===0x46&&b[3]===0x46&&b[8]===0x57&&b[9]===0x45&&b[10]===0x42&&b[11]===0x50)mime="image/webp";
 if(!mime){
  // Log metadata only, never original photo pixels, file ID, token, or URL.
  console.warn("Invoice photo binary signature unsupported",{
   declaredType:(file.headers.get("content-type")||"unknown").slice(0,80),
   bytes:b.length
  });
  throw Error("Telegram returned unsupported image data. Please contact admin.");
 }
 return new Response(content,{status:200,headers:{...cors,"content-type":mime,"content-length":String(content.byteLength),"x-content-type-options":"nosniff"}});
}
const botToken=()=>Deno.env.get("TELEGRAM_BOT_TOKEN")||"";
const tg=async(method:string,data:Record<string,unknown>)=>{
 const res=await fetch("https://api.telegram.org/bot"+botToken()+"/"+method,{
  method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(data)
 });
 const b=await res.json().catch(()=>null);
 if(!res.ok||b?.ok!==true)throw Error("Telegram "+method+" failed: "+val(b?.description).slice(0,140));
 return b.result;
};
const tgMultipart=async(method:string,form:FormData)=>{
 const res=await fetch("https://api.telegram.org/bot"+botToken()+"/"+method,{method:"POST",body:form});
 const result=await res.json().catch(()=>null);
 if(!res.ok||result?.ok!==true)throw Error("Telegram "+method+" failed: "+val(result?.description).slice(0,140));
 return result.result;
};
const sortInvoice=(a:any,b:any)=>val(a.invoice_date).localeCompare(val(b.invoice_date))||
 // BigInt preserves numeric ordering and leading zeros stay intact as strings.
 (BigInt(val(a.invoice_no))<BigInt(val(b.invoice_no))?-1:BigInt(val(a.invoice_no))>BigInt(val(b.invoice_no))?1:0)||
 Number(a.source_message_id)-Number(b.source_message_id);
// Human-confirmed invoice range report for private Telegram completion.
// Range difference is last minus first (user-facing convention); it is NOT an
// inclusive count. Skip positions are absent serial offsets from first,
// for example 2225 in range 2220–2233 is position "05".
// A gap over 20 numbers starts a separate paper-book range on the same date.
function invoiceRangeReport(rows:any[]):string[]{
 const byDate=new Map<string,any[]>();
 for(const r of rows){
  const date=val(r.invoice_date),no=val(r.invoice_no);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!/^\d{1,16}$/.test(no))continue;
  if(!byDate.has(date))byDate.set(date,[]);
  byDate.get(date)!.push(r);
 }
 const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
 const pretty=(d:string)=>{
  const [y,m,day]=d.split("-");
  return day+"-"+(months[Number(m)-1]||m)+"-"+y;
 };
 const lines:string[]=["📊 BIG BROTHER — INVOICE RANGE SUMMARY",
   "Approved invoice photos: "+rows.length,""];
 for(const date of [...byDate.keys()].sort()){
  const sorted=byDate.get(date)!.slice().sort((a,b)=>{
   const d=BigInt(a.invoice_no)-BigInt(b.invoice_no);
   return d<0n?-1:d>0n?1:Number(a.source_message_id||0)-Number(b.source_message_id||0);
  });
  lines.push("📅 "+pretty(date)+" — "+sorted.length+" invoice"+(sorted.length===1?"":"s"));
  const groups:{first:string,last:string,start:bigint,end:bigint,count:number,numbers:Set<string>}[]=[];
  for(const row of sorted){
   const number=BigInt(row.invoice_no);
   const current=groups[groups.length-1];
   if(!current||number-current.end>20n){
    groups.push({first:row.invoice_no,last:row.invoice_no,start:number,end:number,count:1,numbers:new Set([number.toString()])});
   }else{
    current.last=row.invoice_no;
    current.end=number;
    current.count++;
    current.numbers.add(number.toString());
   }
  }
  for(const [i,group] of groups.entries()){
   const skipped:string[]=[];
   for(let n=group.start+1n;n<group.end;n++){
    if(!group.numbers.has(n.toString()))skipped.push(String(n-group.start).padStart(2,"0"));
   }
   lines.push("  Range "+(i+1)+": "+group.first+"–"+group.last+" = "+String(group.end-group.start));
   lines.push("  "+group.count+" ready invoice"+(group.count===1?"":"s")+" · Skip "+(skipped.length?skipped.join(", "):"None"));
  }
  lines.push("");
 }
 lines.push("Range = last − first; skips are missing positions counted from the first number.");
 return lines;
}
function telegramReportChunks(lines:string[],max=3500):string[]{
 const chunks:string[]=[];let chunk="";
 for(const line of lines){
  if(line.length>max){
   if(chunk){chunks.push(chunk.trimEnd());chunk="";}
   // Overflow protection for very large missing-number lists.
   for(let pos=0;pos<line.length;pos+=max)chunks.push(line.slice(pos,pos+max));
   continue;
  }
  if(chunk.length+line.length+1>max){chunks.push(chunk.trimEnd());chunk="";}
  chunk+=line+"\n";
 }
 if(chunk.trim())chunks.push(chunk.trimEnd());
 return chunks;
}


function safeCopySource(destinations,ledger,d,i,parts,reviewer,approvedAt){
 if(String(d.telegram_chat_id)!==String(reviewer)||Number(d.telegram_thread_id)!==0)return null;
 const source=destinations.find(x=>String(x.telegram_chat_id).startsWith("-")&&x.active&&
  Number.isFinite(Date.parse(x.updated_at))&&Date.parse(x.updated_at)<=Date.parse(approvedAt)&&
  ledger.some(a=>Number(a.destination_id)===Number(x.destination_id)&&Number(a.album_index)===i&&a.status==="sent"));
 if(!source)return null;
 const a=ledger.find(a=>Number(a.destination_id)===Number(source.destination_id)&&Number(a.album_index)===i&&a.status==="sent");
 const ids=a?.telegram_message_ids;
 if(!Array.isArray(ids)||ids.length!==parts.length||!ids.every((n,j)=>Number.isSafeInteger(n)&&n>0&&(j===0||n>ids[j-1])))return null;
 return {from_chat_id:source.telegram_chat_id,message_ids:ids};
}
async function parallelFiles(parts,download){
 const files=new Array(parts.length).fill(null);
 let cursor=0;
 await Promise.all(Array.from({length:Math.min(4,parts.length)},async()=>{
  while(cursor<parts.length){const j=cursor++;if(parts[j].edited_image_path)files[j]=await download(parts[j]);}
 }));
 return files;
}

async function deliverBatch(batchId:string,reviewer:string){
 const client=db();
 const {data:batch,error:be}=await client.from("bb_invoice_photo_review_batches").select("*")
  .eq("batch_id",batchId).eq("reviewer_telegram_user_id",reviewer).maybeSingle();
 if(be||!batch||!["approved","delivering"].includes(batch.status)||new Date(batch.expires_at).getTime()<=Date.now()||batch.approved_by_telegram_user_id!==reviewer||!batch.approved_at)throw Error("Approved review batch not available");
 const {data:photos,error:pe}=await client.from("bb_invoice_photo_queue").select("queue_id,source_message_id,telegram_file_id,edited_image_path,invoice_no,invoice_date,review_state")
   .eq("review_batch_id",batchId).order("source_message_id").limit(300);
 if(pe||!photos?.length)throw Error("No invoice photos in this batch");
 if(photos.some((x:any)=>!["confirmed","ai_proposed"].includes(x.review_state)||!x.invoice_no||!x.invoice_date))
   throw Error("Unverified pictures cannot be delivered");
 const ordered=[...photos].sort(sortInvoice);
 const {data:destinations,error:de}=await client.from("bb_invoice_photo_destinations")
  .select("destination_id,destination_label,telegram_chat_id,telegram_thread_id,active,updated_at")
  .eq("route_id",batch.route_id).eq("active",true).order("destination_id");
 if(de||!destinations?.length)throw Error("No delivery destinations configured");
 const privateOk=destinations.some((x:any)=>val(x.telegram_chat_id)===reviewer&&Number(x.telegram_thread_id)===0);
 const groupOk=destinations.some((x:any)=>val(x.telegram_chat_id).startsWith("-"));
 if(!privateOk||!groupOk)throw Error("Both a group/topic and your private chat must be mapped before delivery");
 const albums:Array<any[]>=[];
 for(let i=0;i<ordered.length;i+=10)albums.push(ordered.slice(i,i+10));
 const plan=destinations.flatMap(d=>albums.map((_,i)=>({batch_id:batchId,destination_id:d.destination_id,album_index:i,status:"pending"})));
 if(batch.status==="approved"){
  const {error:insertError}=await client.from("bb_invoice_photo_delivery_albums").upsert(plan,{onConflict:"batch_id,destination_id,album_index",ignoreDuplicates:true});
  if(insertError)throw insertError;
 }
 if(batch.status==="approved"){
 const {error:inProgress}=await client.from("bb_invoice_photo_review_batches").update({status:"delivering",delivery_started_at:new Date().toISOString(),delivery_error:null}).eq("batch_id",batchId).eq("status","approved");
 if(inProgress)throw inProgress;
 }
 const {data:ledger,error:le}=await client.from("bb_invoice_photo_delivery_albums").select("destination_id,album_index,status,updated_at,telegram_message_ids").eq("batch_id",batchId).order("destination_id").order("album_index");
 if(le)throw le;
 if(!ledger||ledger.length!==plan.length||plan.some(p=>!ledger.some(a=>Number(a.destination_id)===Number(p.destination_id)&&Number(a.album_index)===p.album_index)))throw Error("Delivery mapping changed; administrator review required");
 const target=ledger.find((r:any)=>r.status!=="sent");
 if(target?.status==="sending"){
   if(Date.now()-new Date(target.updated_at).getTime()<180000)return {ok:true,queued:true,completed:false};
   const {data:paused}=await client.from("bb_invoice_photo_review_batches").update({status:"failed",delivery_error:"An album delivery is uncertain. Verify the Telegram group before retrying."}).eq("batch_id",batchId).eq("status","delivering").select("batch_id");
   if(paused?.length)await tg("sendMessage",{chat_id:reviewer,text:"⚠️ Invoice delivery paused: an album was interrupted. Contact admin before retrying to avoid duplicates."}).catch(()=>{});
   return {ok:false,completed:false,ambiguous:1};
 }
 if(target?.status==="failed"){
   const {data:paused}=await client.from("bb_invoice_photo_review_batches").update({status:"failed",delivery_error:"Album failed. Reopen /review to retry the remaining delivery."}).eq("batch_id",batchId).eq("status","delivering").select("batch_id");
   if(paused?.length)await tg("sendMessage",{chat_id:reviewer,text:"⚠️ Invoice delivery paused. Reopen /review to retry failed albums; sent albums will not be repeated."}).catch(()=>{});
   return {ok:false,completed:false};
 }
 let sent=0,failed=0,ambiguous=0;
 for(const d of destinations){
  for(let i=0;i<albums.length;i++){
   if(!target||Number(target.destination_id)!==Number(d.destination_id)||Number(target.album_index)!==i)continue;
   const {data:row,error:readError}=await client.from("bb_invoice_photo_delivery_albums")
    .select("status").eq("batch_id",batchId).eq("destination_id",d.destination_id).eq("album_index",i).single();
   if(readError)throw readError;
   if(row.status!=="pending")return {ok:true,queued:true,completed:false};
   const {data:claimed,error:claimErr}=await client.from("bb_invoice_photo_delivery_albums")
     .update({status:"sending",error_text:null,updated_at:new Date().toISOString()})
     .eq("batch_id",batchId).eq("destination_id",d.destination_id).eq("album_index",i)
     .eq("status","pending").select("status");
   if(claimErr)throw claimErr;
   if(!claimed?.length)return {ok:true,queued:true,completed:false};
   const parts=albums[i];
   const dst:Record<string,unknown>={chat_id:d.telegram_chat_id};
   if(Number(d.telegram_thread_id)>0)dst.message_thread_id=d.telegram_thread_id;
   let telegramAccepted=false;
   try{
    const caption=(x:any)=>"🧾 "+val(x.invoice_no)+" • "+val(x.invoice_date);
    let result:any;
    const copy=safeCopySource(destinations,ledger,d,i,parts,reviewer,batch.approved_at);
    // Only copy a fully confirmed album from the same mapped group, with unchanged source mapping.
    if(copy){
      // Explicit Telegram rejection means no successful copy result; fall back to upload.
      // Ambiguous transport errors and partial copies must never trigger an automatic resend.
      const res=await fetch("https://api.telegram.org/bot"+botToken()+"/copyMessages",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({...dst,...copy}),signal:AbortSignal.timeout(30000)});
      const copied=await res.json().catch(()=>null);
      if(!res.ok||copied?.ok!==true){
        if(copied?.ok===false&&[400,403].includes(Number(copied.error_code))&&/not found|can't be copied|cannot be copied|protected content|message to copy|chat not found|forbidden/i.test(val(copied.description)))result=undefined;
        else if(copied?.ok===false&&Number(copied.error_code)===429)throw Error("Telegram copy rate limited");
        else throw Error("Telegram copy response uncertain");
      }else{
        result=copied.result;
        if(!Array.isArray(result))throw Error("Telegram copy response uncertain");
        if(result.length===0)result=undefined;
        else {telegramAccepted=true;if(result.length!==parts.length)throw Error("Telegram copied only part of album; verify before retrying");}
      }
    }
    // The untouched path retains the original Telegram file IDs.
    if(result!==undefined){/* already copied */}
    else if(!parts.some((x:any)=>Boolean(x.edited_image_path))){
      if(parts.length===1)result=await tg("sendPhoto",{...dst,photo:parts[0].telegram_file_id,caption:caption(parts[0])});
      else result=await tg("sendMediaGroup",{...dst,media:parts.map((x:any)=>({type:"photo",media:x.telegram_file_id,caption:caption(x)}))});
    }else{
      // Telegram needs a new file upload for edited pixels; file IDs always refer to the original.
      // Mixed albums can contain original file IDs and attached edited JPEGs in exact sorted order.
      const form=new FormData();
      form.set("chat_id",val(d.telegram_chat_id));
      if(Number(d.telegram_thread_id)>0)form.set("message_thread_id",String(d.telegram_thread_id));
      const media:any[]=[];
      const downloaded=await parallelFiles(parts,async(item:any)=>{
        const {data:file,error:storageError}=await client.storage.from(EDIT_BUCKET).download(item.edited_image_path);
        if(storageError||!file)throw Error("Edited invoice image unavailable; refusing to substitute original");
        if(!file.size||file.size>6_000_000)throw Error("Edited invoice image exceeds allowed size");
        return file;
      });
      for(let j=0;j<parts.length;j++){
        const item=parts[j];
        if(!item.edited_image_path){
          media.push({type:"photo",media:item.telegram_file_id,caption:caption(item)});
          continue;
        }
        const file=downloaded[j];
        if(!file)throw Error("Edited invoice download missing");
        const key="edited_"+j;
        form.append(key,file,key+".jpg");
        media.push({type:"photo",media:"attach://"+key,caption:caption(item)});
      }
      if(parts.length===1){
        const single=parts[0];
        if(single.edited_image_path){
          form.set("photo","attach://edited_0");
          form.set("caption",caption(single));
          // For sendPhoto the uploaded image must be in the 'photo' multipart field.
          const attachment=form.get("edited_0");
          form.delete("edited_0");
          if(!(attachment instanceof File))throw Error("Edited upload missing");
          form.delete("photo");
          form.append("photo",attachment,"invoice.jpg");
          result=await tgMultipart("sendPhoto",form);
        }else{
          result=await tg("sendPhoto",{...dst,photo:single.telegram_file_id,caption:caption(single)});
        }
      }else{
        form.set("media",JSON.stringify(media));
        result=await tgMultipart("sendMediaGroup",form);
      }
    }
    telegramAccepted=true;
    const mids=(Array.isArray(result)?result:[result]).map((x:any)=>x?.message_id).filter((x:any)=>Number.isSafeInteger(x));
    if(mids.length!==parts.length)throw Error("Telegram message count uncertain");
    const {error:okError}=await client.from("bb_invoice_photo_delivery_albums")
      .update({status:"sent",telegram_message_ids:mids,updated_at:new Date().toISOString()})
      .eq("batch_id",batchId).eq("destination_id",d.destination_id).eq("album_index",i);
    if(okError)throw okError;
    sent++;
   }catch(e){
    failed++;
    const message=e instanceof Error?e.message:"Unable to send album";
    // A transport timeout can be ambiguous: mark as sending, do not automatically duplicate.
    const uncertain=telegramAccepted||/fetch failed|network|timeout|connection|internal server|response uncertain/i.test(message);
    await client.from("bb_invoice_photo_delivery_albums").update({status:uncertain?"sending":"failed",error_text:message.slice(0,200),updated_at:new Date().toISOString()})
     .eq("batch_id",batchId).eq("destination_id",d.destination_id).eq("album_index",i);
    console.error("Invoice album delivery failed",message);
    if(uncertain)ambiguous++;
   }
  }
 }
 if(sent>0)return {ok:true,queued:true,completed:false,sent};
 if(failed===0&&target)return {ok:true,queued:true,completed:false};
 const {data:pending,error:pendingError}=await client.from("bb_invoice_photo_delivery_albums")
  .select("status").eq("batch_id",batchId).neq("status","sent");
 if(pendingError)throw pendingError;
 if(!pending?.length){
  const {data:finished,error:finishError}=await client.from("bb_invoice_photo_review_batches").update({status:"completed",completed_at:new Date().toISOString()}).eq("batch_id",batchId).eq("status","delivering").select("batch_id");
  if(finishError)throw finishError;
  if(!finished?.length)return {ok:true,completed:true,sent:0};
  // Drop all private processing metadata on verified delivery to all targets.
  // The report goes only to the mapped private reviewer, never to staff groups.
  // Do not turn an already-successful album delivery into an error if the
  // informational text can't be posted; never resend already-delivered albums.
  for(const chunk of telegramReportChunks(invoiceRangeReport(ordered))){
   try{await tg("sendMessage",{chat_id:reviewer,text:chunk});}
   catch(e){console.warn("Private invoice range summary message failed",e instanceof Error?e.name:"unknown");}
  }
  await tg("sendMessage",{chat_id:reviewer,text:"✅ BIG BROTHER — Invoice photo albums delivered to your mapped group/topic and private chat. Temporary review files are now cleared."}).catch(()=>{});
  // Edited photos are short-lived working copies; original Telegram photos remain untouched.
  const editPaths=ordered.map((x:any)=>val(x.edited_image_path)).filter(Boolean);
  if(editPaths.length){
    const {error:removeError}=await client.storage.from(EDIT_BUCKET).remove(editPaths);
    if(removeError)console.warn("Edited photo cleanup failed",removeError.name);
  }
  const {error:cleanup}=await client.from("bb_invoice_photo_review_batches").delete().eq("batch_id",batchId);
  if(cleanup)throw cleanup;
  return {ok:true,completed:true,sent};
 }
 await client.from("bb_invoice_photo_review_batches").update({
    status:"failed",delivery_error:ambiguous?
       "At least one album delivery is uncertain. Contact admin before resending.":
       failed+" album delivery attempts failed; successful albums will not be resent."
 }).eq("batch_id",batchId);
 await tg("sendMessage",{chat_id:reviewer,text:"⚠️ BIG BROTHER invoice delivery needs attention. Some destinations failed. Previously delivered albums will not be sent again. Reopen /review to check details."}).catch(()=>{});
 return {ok:false,completed:false,sent,failed,ambiguous};
}

Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(req.method!=="POST")return response({error:"POST required"},405);
 try{
  const form=(req.headers.get("content-type")||"").startsWith("multipart/form-data")?await req.formData():null;
  const body=form?Object.fromEntries([...form.entries()].filter(([k])=>k!=="edited_image")):await req.json().catch(()=>({}));
  const client=db();
  if(body.action==="delivery_tick"){
    const {data:cfg,error:ce}=await client.from("bb_telegram_inbound_config").select("secret").eq("config_key","telegram_main").maybeSingle();
    if(ce||!cfg?.secret||!eqhex(val(req.headers.get("X-Telegram-Bot-Api-Secret-Token")),cfg.secret))return response({error:"Unauthorized"},401);
    const {data:job,error:je}=await client.from("bb_invoice_photo_review_batches").select("batch_id,reviewer_telegram_user_id").in("status",["approved","delivering"]).gt("expires_at",new Date().toISOString()).order("created_at").limit(1).maybeSingle();
    if(je)throw je;if(!job)return response({ok:true,idle:true});
    const {data:admin,error:ae}=await client.from("bb_telegram_assistant_admins").select("telegram_user_id").eq("telegram_user_id",job.reviewer_telegram_user_id).maybeSingle();
    if(ae||!admin)return response({error:"Reviewer no longer authorized"},403);
    return response(await deliverBatch(job.batch_id,job.reviewer_telegram_user_id));
  }
  const user=await telegramUser(val(body.init_data));
  const {data:admin,error:adminError}=await client.from("bb_telegram_assistant_admins").select("telegram_user_id").eq("telegram_user_id",user).maybeSingle();
  if(adminError||!admin)return response({error:"Private reviewer access required"},403);
  const {data:routes,error:routeError}=await client.from("bb_invoice_photo_routes").select("route_id,route_label,reviewer_telegram_user_id").eq("reviewer_telegram_user_id",user).eq("source_chat_id",user).eq("source_thread_id",0).eq("intake_mode","private_forward_only").eq("review_mode","manual_all").limit(10);
  if(routeError||!routes?.length)return response({error:"No private reviewer mapping found"},403);
  const routeIds=routes.map((r:any)=>r.route_id);
  const action=val(body.action);
  const getBatch=async(batchId:unknown)=>{
    const id=val(batchId);
    const q=client.from("bb_invoice_photo_review_batches").select("batch_id,route_id,status,created_at,expires_at,delivery_error").eq("reviewer_telegram_user_id",user).in("route_id",routeIds).gt("expires_at",new Date().toISOString());
    const {data,error}=id?await q.eq("batch_id",id).maybeSingle():await q.in("status",["collecting","ai_processing","awaiting_review","approved","delivering","failed"]).order("created_at",{ascending:false}).limit(1).maybeSingle();
    if(error)throw error;
    if(!data)throw Error("No active review batch found");
    return data;
  };
  if(action==="load"){
    let batch;
    try{batch=await getBatch(body.batch_id);}catch(e){return response({ok:true,empty:true,reason:e instanceof Error?e.message:"No review tasks"});}
    const {data,error}=await client.from("bb_invoice_photo_queue").select("queue_id,source_message_id,review_state,invoice_no,invoice_date,received_at,edited_image_path,vision_result").eq("review_batch_id",batch.batch_id).order("source_message_id",{ascending:true}).limit(300);
    if(error)throw error;
    return response({ok:true,batch,items:(data||[]).map(({edited_image_path,vision_result,...rest}:any)=>({...rest,has_edit:!!edited_image_path,vision_reason:vision_result?.error||vision_result?.proposal?.reason||null,vision_geometry:vision_result?.geometry||null,image_quality:vision_result?.image_quality||null})),delivery_connected:true});
  }
  if(action==="approve"||action==="retry"){
    const batch=await getBatch(body.batch_id);
    if(action==="approve"&&batch.status!=="awaiting_review")return response({error:"Review batch is not awaiting approval"},409);
    if(action==="retry"&&batch.status!=="failed")return response({error:"Only failed delivery attempts may be retried"},409);
    if(action==="retry"){
      const {data:uncertain,error:ue}=await client.from("bb_invoice_photo_delivery_albums")
        .select("album_index").eq("batch_id",batch.batch_id).eq("status","sending").limit(1);
      if(ue)throw ue;
      if(uncertain?.length)return response({error:"At least one Telegram delivery result is uncertain. Ask admin to verify before retrying; we must not risk duplicate invoice albums."},409);
    }
    const {data:photos,error:pe}=await client.from("bb_invoice_photo_queue")
      .select("review_state,invoice_no,invoice_date,confirmed_by_telegram_user_id")
      .eq("review_batch_id",batch.batch_id);
    if(pe)throw pe;
    if(!photos?.length||photos.some((x:any)=>!x.invoice_no||!x.invoice_date||!(x.review_state==="confirmed"&&x.confirmed_by_telegram_user_id===user||x.review_state==="ai_proposed"&&x.confirmed_by_telegram_user_id==null)))
      return response({error:"Resolve all invoice exceptions before approving the batch"},409);
    const {data:destinations,error:de}=await client.from("bb_invoice_photo_destinations")
      .select("telegram_chat_id,telegram_thread_id").eq("route_id",batch.route_id).eq("active",true);
    if(de)throw de;
    if(!destinations?.some((x:any)=>val(x.telegram_chat_id)===user&&Number(x.telegram_thread_id)===0)
     ||!destinations?.some((x:any)=>val(x.telegram_chat_id).startsWith("-")))
       return response({error:"Map both your group/topic and private chat before approving"},409);
    if(action==="approve"){
      const {data:approved,error:ae}=await client.from("bb_invoice_photo_review_batches")
        .update({status:"approved",approved_at:new Date().toISOString(),approved_by_telegram_user_id:user})
        .eq("batch_id",batch.batch_id).eq("status","awaiting_review").select("batch_id");
      if(ae)return response({error:ae.message},409);
      if(!approved?.length)return response({error:"Batch already approved or changed"},409);
    }
    if(action==="retry"){
      const {error:re}=await client.from("bb_invoice_photo_delivery_albums").update({status:"pending",error_text:null}).eq("batch_id",batch.batch_id).eq("status","failed");
      if(re)throw re;
      const {data:resumed,error:ae}=await client.from("bb_invoice_photo_review_batches").update({status:"approved",delivery_error:null}).eq("batch_id",batch.batch_id).eq("status","failed").select("batch_id");
      if(ae)throw ae;if(!resumed?.length)return response({error:"Batch changed"},409);
    }
    return response({ok:true,queued:true,completed:false});
  }
  if(!["save","photo"].includes(action))return response({error:"Unsupported operation"},400);
  const batch=await getBatch(body.batch_id);
  if(!["collecting","awaiting_review"].includes(batch.status))return response({error:"Batch is not editable"},409);
  const itemId=Number(body.queue_id);
  if(!Number.isSafeInteger(itemId)||itemId<=0)return response({error:"Invalid invoice item"},400);
  const {data:item,error:itemError}=await client.from("bb_invoice_photo_queue").select("queue_id,telegram_file_id,edited_image_path").eq("review_batch_id",batch.batch_id).eq("route_id",batch.route_id).eq("queue_id",itemId).maybeSingle();
  if(itemError||!item)return response({error:"Invoice picture not found"},404);
  if(action==="photo"){
    if(item.edited_image_path && body.original!==true){
      const {data:edited,error:downloadError}=await client.storage.from(EDIT_BUCKET).download(item.edited_image_path);
      if(downloadError||!edited)throw Error("Edited invoice picture is missing. Do not approve this batch.");
      const content=await edited.arrayBuffer();
      return new Response(content,{status:200,headers:{...cors,"content-type":"image/jpeg","content-length":String(content.byteLength),"x-content-type-options":"nosniff"}});
    }
    return await tgFile(item.telegram_file_id);
  }
  if(batch.status!=="awaiting_review")return response({error:"Wait until photo collection has finished"},409);
  const no=val(body.invoice_no),date=val(body.invoice_date);
  if(!/^[0-9]{1,16}$/.test(no))return response({error:"Enter a numeric invoice number (keep leading zeros)"},400);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return response({error:"Choose an invoice date"},400);
  const valid=new Date(date+"T00:00:00Z");
  if(!Number.isFinite(valid.getTime())||valid.toISOString().slice(0,10)!==date)return response({error:"Invalid invoice date"},400);
  const newFile=form?.get("edited_image")||null;
  const resetOriginal=body.reset_original===true||body.reset_original==="true";
  if(newFile&&resetOriginal)return response({error:"Cannot upload and reset the same picture"},400);
  const oldPath=val(item.edited_image_path);
  let uploadedPath="";
  if(newFile){
    if(!(newFile instanceof File)||newFile.type!=="image/jpeg"||newFile.size<100||newFile.size>5_000_000)
      return response({error:"Edited picture must be a JPEG under 5 MB"},400);
    const pixels=new Uint8Array(await newFile.arrayBuffer());
    if(pixels[0]!==255||pixels[1]!==216||pixels[2]!==255)return response({error:"Edited image content is not a JPEG"},400);
    uploadedPath=val(batch.batch_id)+"/"+itemId+"-"+crypto.randomUUID()+".jpg";
    const {error:uploadError}=await client.storage.from(EDIT_BUCKET).upload(uploadedPath,newFile,{contentType:"image/jpeg",upsert:false});
    if(uploadError)throw Error("Could not save edited picture: "+uploadError.message);
  }
  const updates:any={invoice_no:no,invoice_date:date,review_state:"confirmed",
    confirmed_by_telegram_user_id:user,confirmed_at:new Date().toISOString()};
  if(uploadedPath)updates.edited_image_path=uploadedPath;
  else if(resetOriginal)updates.edited_image_path=null;
  const {data:updated,error:upError}=await client.from("bb_invoice_photo_queue")
    .update(updates).eq("queue_id",itemId).eq("review_batch_id",batch.batch_id)
    .select("queue_id,invoice_no,invoice_date,review_state,edited_image_path").maybeSingle();
  if(upError||!updated){
    if(uploadedPath)await client.storage.from(EDIT_BUCKET).remove([uploadedPath]);
    if(upError)throw upError;
    return response({error:"Item was changed or expired"},409);
  }
  if(oldPath&&(uploadedPath||resetOriginal)&&oldPath!==uploadedPath){
    const {error:removeError}=await client.storage.from(EDIT_BUCKET).remove([oldPath]);
    if(removeError)console.warn("Old edited invoice cleanup failed",removeError.name);
  }
  const {edited_image_path,...saved}=updated;
  return response({ok:true,item:{...saved,has_edit:!!edited_image_path}});
 }catch(e){console.error("Private invoice review API failed",e instanceof Error?e.name:"unknown");return response({error:e instanceof Error?e.message:"Unable to process review request"},400);}
});