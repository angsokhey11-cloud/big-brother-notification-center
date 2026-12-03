import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2.49.10";
const db=()=>createClient(Deno.env.get("SUPABASE_URL")||"",Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",{auth:{persistSession:false}});
const clean=(s:unknown)=>String(s??"").trim();
async function tg(method:string,body:unknown){
 const endpoint="https://api.telegram.org/bot"+Deno.env.get("TELEGRAM_BOT_TOKEN")+"/"+method;
 const payload=JSON.stringify(body);
 const delays=[1000,2000,3000];
 for(let attempt=0;attempt<=delays.length;attempt++){
   let r:Response;
   try{
     r=await fetch(endpoint,{method:"POST",headers:{"Content-Type":"application/json"},body:payload});
   }catch(_){
     throw Error("TG_NETWORK_UNCERTAIN");
   }
   const j=await r.json().catch(()=>null);
   if(r.ok&&j?.ok===true)return j.result;
   if((r.status!==429&&r.status<500)||attempt===delays.length)
     throw Error("Telegram API error: "+clean(j?.description).slice(0,120));
   const retryAfter=Math.max(0,Number(j?.parameters?.retry_after||0)*1000); if(retryAfter>4000)throw Error("TG_RATE_LIMIT_WAIT");
   await new Promise(resolve=>setTimeout(resolve,Math.max(delays[attempt],retryAfter)));
 }
}

async function visionCall(body:any){
 const key=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
 const r=await fetch((Deno.env.get("SUPABASE_URL")||"")+"/functions/v1/bb-invoice-photo-vision",{method:"POST",headers:{Authorization:"Bearer "+key,apikey:key,"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(65000)});
 const data=await r.json().catch(()=>({error:"VISION_RESPONSE_UNAVAILABLE"}));
 return {http:r.status,...data};
}
async function processVision(client:any){
 const {data:batches,error}=await client.from("bb_invoice_photo_review_batches").select("batch_id,route_id,reviewer_telegram_user_id").eq("status","ai_processing").gt("expires_at",new Date().toISOString()).order("created_at").limit(1);
 if(error)throw error;
 const b=batches?.[0];if(!b)return;
 const {data:route,error:re}=await client.from("bb_invoice_photo_routes").select("vision_mode,active").eq("route_id",b.route_id).maybeSingle();
 if(re)throw re;
 // Recover interrupted requests without repeating a possibly billed AI call.
 const {error:stale}=await client.from("bb_invoice_photo_queue").update({status:"failed",vision_result:{provider:"gemini",error:"VISION_REQUEST_INTERRUPTED"}}).eq("review_batch_id",b.batch_id).eq("status","processing").lt("vision_started_at",new Date(Date.now()-180000).toISOString());
 if(stale)throw stale;
 if(!route?.active||route.vision_mode!=="pilot"){
  await client.from("bb_invoice_photo_queue").update({status:"failed",vision_result:{provider:"gemini",error:"VISION_PAUSED"}}).eq("review_batch_id",b.batch_id).eq("review_state","pending_review").eq("status","pending");
 }else{
  const {data:jobs,error:qe}=await client.from("bb_invoice_photo_queue").select("queue_id").eq("review_batch_id",b.batch_id).eq("review_state","pending_review").eq("status","pending").is("vision_started_at",null).order("source_message_id").limit(6);
  if(qe)throw qe;
  const results=await Promise.allSettled((jobs||[]).map((j:any)=>visionCall({action:"process",queue_id:j.queue_id})));
  const stop=results.some(x=>x.status==="fulfilled"&&["GEMINI_KEY_MISSING","GEMINI_HTTP_400","GEMINI_HTTP_401","GEMINI_HTTP_403","GEMINI_HTTP_429"].includes(x.value.error));
  if(stop){
   const {error:pauseError}=await client.from("bb_invoice_photo_queue").update({status:"failed",vision_result:{provider:"gemini",error:"VISION_PROVIDER_UNAVAILABLE"}}).eq("review_batch_id",b.batch_id).eq("review_state","pending_review").eq("status","pending");
   if(pauseError)throw pauseError;
  }
 }
 const {data:rows,error:qe}=await client.from("bb_invoice_photo_queue").select("queue_id,source_message_id,review_state,status,invoice_no,invoice_date,vision_result,edited_image_path").eq("review_batch_id",b.batch_id).order("source_message_id").limit(150);
 if(qe)throw qe;
 if(!rows?.length||rows.some((r:any)=>r.status==="processing"||(r.review_state==="pending_review"&&r.status==="pending")))return;
 // Distinct photos with the same date and number require attention; never silently drop a financial document.
 const byKey=new Map<string,any[]>();
 for(const r of rows){if(!r.invoice_no||!r.invoice_date)continue;const k=r.invoice_date+"/"+BigInt(r.invoice_no).toString();if(!byKey.has(k))byKey.set(k,[]);byKey.get(k)!.push(r);}
 for(const group of byKey.values()){
  if(group.length<2)continue;
  for(const r of group){
   if(r.review_state!=="ai_proposed")continue;
   const {error:e}=await client.from("bb_invoice_photo_queue").update({review_state:"pending_review",status:"failed",vision_result:{...r.vision_result,error:"SAME_SERIAL_CHECK_PICTURES"}}).eq("queue_id",r.queue_id).eq("review_batch_id",b.batch_id).eq("review_state","ai_proposed");
   if(e)throw e;
  }
 }
 // No AI results are represented as human confirmations. Approval remains a single batch-level pilot gate.
 const {error:done}=await client.from("bb_invoice_photo_review_batches").update({status:"awaiting_review",review_notice_sent_at:null}).eq("batch_id",b.batch_id).eq("status","ai_processing");
 if(done)throw done;
}

Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return Response.json({error:"POST required"},{status:405});
 const client=db();
 const {data:cfg,error:e}=await client.from("bb_telegram_inbound_config").select("secret").eq("config_key","telegram_main").maybeSingle();
 if(e||!cfg||!cfg.secret||clean(req.headers.get("X-Telegram-Bot-Api-Secret-Token"))!==cfg.secret)
  return Response.json({error:"Unauthorized"},{status:401});
 try{
   const body=await req.json().catch(()=>({}));
   if(body.action==="vision_smoke")return Response.json(await visionCall({action:"smoke"}));
   // Remove abandoned edited image copies after 48h; batches/queue expire after 24h.
   // Storage API deletion clears actual objects (SQL row deletion alone would not).
   try{
     const {data:stale,error:staleError}=await client.rpc("bb_invoice_photo_expired_edits");
     if(staleError)console.warn("Invoice edit expiry listing failed",staleError.name);
     else if(stale?.length){
       const paths=stale.map((x:any)=>clean(x.path)).filter(Boolean);
       if(paths.length){
         const {error:purgeError}=await client.storage.from("bb-invoice-photo-edits").remove(paths);
         if(purgeError)console.warn("Invoice edit expiry removal failed",purgeError.name);
       }
     }
   }catch(err){console.warn("Invoice edit expiry housekeeping failed",err instanceof Error?err.name:"unknown");}
   const {error:closeError}=await client.rpc("bb_invoice_photo_auto_close");
   if(closeError)throw closeError;
   await processVision(client);
   const {data:rows,error:fetchError}=await client.from("bb_invoice_photo_review_batches")
      .select("batch_id,reviewer_telegram_user_id").eq("status","awaiting_review")
      .is("review_notice_sent_at",null).gt("expires_at",new Date().toISOString()).order("created_at").limit(15);
   if(fetchError)throw fetchError;
   let sent=0,failed=0;
   for(const b of rows||[]){
     // Conditional notice-claim prevents duplicated reminders when cron overlaps.
     const {data:claimed,error:claimError}=await client.from("bb_invoice_photo_review_batches")
       .update({review_notice_sent_at:new Date().toISOString()}).eq("batch_id",b.batch_id)
       .eq("status","awaiting_review").is("review_notice_sent_at",null).select("batch_id");
     if(claimError)throw claimError;
     if(!claimed?.length)continue;
     const {data:items,error:itemError}=await client.from("bb_invoice_photo_queue").select("review_state,vision_result,source_message_id,invoice_no").eq("review_batch_id",b.batch_id).limit(150);
     if(itemError)throw itemError;
     const count=items?.length||0;
     const usedAI=items?.some((x:any)=>!!x.vision_result);
     const ready=items?.filter((x:any)=>x.review_state==="ai_proposed"||x.review_state==="confirmed").length||0;
     const exceptions=items?.filter((x:any)=>x.review_state==="pending_review"&&x.vision_result)||[];
     const cropped=items?.filter((x:any)=>x.vision_result?.geometry==="perspective_crop").length||0;
     const fullFrame=items?.filter((x:any)=>x.vision_result?.geometry==="full_frame_enhancement").length||0;
     const description=(x:any)=>x.vision_result?.error==="SAME_SERIAL_CHECK_PICTURES"?"Same date/serial on another picture; compare originals":x.vision_result?.error?"AI processing unavailable or failed":String(x.vision_result?.proposal?.reason||"Uncertain number or date").slice(0,100);
     const details=exceptions.slice(0,12).map((x:any)=>"• "+(x.invoice_no?"INV-"+x.invoice_no:"Message "+x.source_message_id)+" — "+description(x)).join("\n");
     const notice=usedAI?"📸 BIG BROTHER — Gemini Invoice Pilot\n\n"+count+" pictures processed. "+ready+" ready; "+(count-ready)+" need attention.\n"+cropped+" perspective crops; "+fullFrame+" full-frame enhancements. Original pictures remain available.\n"+(details?"\n"+details+"\n":"")+"Open the summary, review exceptions only, then approve the batch once. Nothing has been posted to the group yet.":"📸 BIG BROTHER — Invoice Photo Review\n\n"+count+" forwarded pictures are ready. Open the review screen, confirm each invoice number and date, then approve sending.\n\nNothing has been posted to the group yet.";
     try{
       await tg("sendMessage",{
         chat_id:b.reviewer_telegram_user_id,
         text:notice,
         reply_markup:{inline_keyboard:[[{text:"📋 Review Pictures",web_app:{url:"https://angsokhey11-cloud.github.io/big-brother-notification-center/invoice-photo-review.html?v=gemini-pilot-20261203"}}]]}
       });
       sent++;
     }catch(err){
       failed++;
       await client.from("bb_invoice_photo_review_batches").update({review_notice_sent_at:null})
         .eq("batch_id",b.batch_id).eq("status","awaiting_review");
       console.error("Review notice delivery failed",err instanceof Error?err.message:"unknown");
     }
   }
   return Response.json({ok:true,sent,failed});
 }catch(err){console.error("Invoice photo idle finalizer failed",err instanceof Error?err.message:"unknown");return Response.json({ok:false},{status:500});}
});