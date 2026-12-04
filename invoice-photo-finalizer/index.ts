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

// Date context identifies exceptions, never supplies a replacement date.
function dateConflicts(rows){
 const day=s=>{if(!/^\d{4}-\d{2}-\d{2}$/.test(s||""))return NaN;const d=Date.parse(s+"T00:00:00Z");return Number.isFinite(d)&&new Date(d).toISOString().slice(0,10)===s?d/86400000:NaN;};
 const dated=rows.filter(r=>["confirmed","ai_proposed"].includes(r.review_state)&&/^\d{1,16}$/.test(r.invoice_no||"")).map(r=>({...r,day:day(r.invoice_date),serial:BigInt(r.invoice_no)})).filter(r=>Number.isFinite(r.day));
 const days=dated.map(r=>r.day).sort((a,b)=>a-b),median=days[Math.floor(days.length/2)],cluster=days.length>=5&&days.filter(d=>Math.abs(d-median)<=14).length/days.length>=.75;
 const results=[];
 for(const r of dated){
  if(r.review_state!=="ai_proposed")continue;
  const nearby=dated.filter(p=>p.queue_id!==r.queue_id&&p.serial!==r.serial&&p.serial>=r.serial-6n&&p.serial<=r.serial+6n&&p.vision_result?.error!=="DATE_OUTLIER_REVIEW").sort((a,b)=>{const da=a.serial>r.serial?a.serial-r.serial:r.serial-a.serial,db=b.serial>r.serial?b.serial-r.serial:r.serial-b.serial;return da<db?-1:da>db?1:0;});
  // Unique serials only, and separate print-number lengths. Duplicate photos are not independent evidence.
  const seen=new Set(),peers=nearby.filter(p=>{const k=p.serial.toString();if(seen.has(k)||p.invoice_no.length!==r.invoice_no.length)return false;seen.add(k);return true;});
  const [y,m,d]=r.invoice_date.split("-").map(Number),candidates=[];
  const add=(yy,mm,dd)=>{const s=[String(yy).padStart(4,"0"),String(mm).padStart(2,"0"),String(dd).padStart(2,"0")].join("-"),v=day(s);if(Number.isFinite(v)&&v!==r.day)candidates.push(v);};
  add(y,m,d+10);add(y,m,d-10);if(m===1)add(y,11,d);if(m===11)add(y,1,d);add(y+1,m,d);add(y-1,m,d);
  const support=v=>peers.filter(p=>Math.abs(p.day-v)<=2);
  const original=support(r.day);
  const likely=candidates.map(v=>({v,peers:support(v)})).sort((a,b)=>b.peers.length-a.peers.length)[0];
  const local=likely&&likely.peers.length>=2&&likely.peers.length>original.length+1;
  const far=cluster&&Math.abs(r.day-median)>45;
  if(local||far)results.push({...r,date_conflict_reason:local?"NEARBY_SERIAL_DATE_CONFLICT":"BATCH_DATE_OUTLIER"});
 }
 return results;
}

async function processVision(client:any){
 const {data:batches,error}=await client.from("bb_invoice_photo_review_batches").select("batch_id,route_id,reviewer_telegram_user_id").eq("status","ai_processing").gt("expires_at",new Date().toISOString()).order("created_at").limit(1);
 if(error)throw error;
 const b=batches?.[0];if(!b)return;
 const {data:route,error:re}=await client.from("bb_invoice_photo_routes").select("vision_mode,active").eq("route_id",b.route_id).maybeSingle();
 if(re)throw re;
 // Recover interrupted requests. Never repeat a potentially billed recognition.
 const {data:stale,error:staleError}=await client.from("bb_invoice_photo_queue").select("queue_id,review_state,vision_result,vision_started_at").eq("review_batch_id",b.batch_id).eq("status","processing").lt("vision_started_at",new Date(Date.now()-180000).toISOString());
 if(staleError)throw staleError;
 for(const r of stale||[]){
  const patch=r.vision_result?.date_check==="running"?{status:"failed",review_state:"pending_review",vision_result:{...r.vision_result,date_check:"failed",error:"DATE_OUTLIER_REVIEW"}}:r.review_state==="ai_proposed"?{status:"pending",vision_result:{...r.vision_result,geometry:r.vision_result?.correction_retry?"original":"correction_pending",correction_retry:true,correction_error:Boolean(r.vision_result?.correction_retry),correction_reason:"CORRECTION_INTERRUPTED"}}:{status:"failed",vision_result:{provider:"gemini",error:"VISION_REQUEST_INTERRUPTED"}};
  const {error:e}=await client.from("bb_invoice_photo_queue").update(patch).eq("queue_id",r.queue_id).eq("status","processing").eq("vision_started_at",r.vision_started_at);
  if(e)throw e;
 }
 if(!route?.active||route.vision_mode!=="pilot"){
  const {error:e}=await client.from("bb_invoice_photo_queue").update({status:"failed",vision_result:{provider:"gemini",error:"VISION_PAUSED"}}).eq("review_batch_id",b.batch_id).eq("review_state","pending_review").eq("status","pending");
  if(e)throw e;
  const {data:pending,error:pe}=await client.from("bb_invoice_photo_queue").select("queue_id,vision_result").eq("review_batch_id",b.batch_id).eq("review_state","ai_proposed").eq("status","pending").eq("vision_result->>geometry","correction_pending");
  if(pe)throw pe;
  for(const r of pending||[]){const {error:e}=await client.from("bb_invoice_photo_queue").update({vision_result:{...r.vision_result,geometry:"original",correction_error:true,correction_reason:"VISION_PAUSED"}}).eq("queue_id",r.queue_id).eq("status","pending").eq("vision_result->>geometry","correction_pending");if(e)throw e;}
 }else{
  // A bounded rolling pool, rather than a single fixed six-photo round.
  // Cron is the durable continuation; per-row atomic claims prevent repeated paid calls.
  const deadline=Date.now()+38000;
  const {data:jobs,error:qe}=await client.from("bb_invoice_photo_queue").select("queue_id,review_state,vision_result").eq("review_batch_id",b.batch_id).eq("status","pending").or("and(review_state.eq.pending_review,vision_started_at.is.null),and(review_state.eq.ai_proposed,vision_result->>geometry.eq.correction_pending)").order("source_message_id").limit(24);
  if(qe)throw qe;
  let cursor=0,stop=false;
  async function lane(){
   while(!stop&&Date.now()<deadline&&cursor<(jobs||[]).length){
    const j=jobs[cursor++],action=j.review_state==="ai_proposed"?"correct":"process";
    try{
     const result=await visionCall({action,queue_id:j.queue_id});
     if(action==="process"&&["GEMINI_KEY_MISSING","GEMINI_HTTP_400","GEMINI_HTTP_401","GEMINI_HTTP_403","GEMINI_HTTP_429"].includes(result.error))stop=true;
     // Resource-limit response may arrive after a paid result: inspect the persisted phase before recovery.
     if(result.http===546){
      const {data:r}=await client.from("bb_invoice_photo_queue").select("review_state,status,vision_result,vision_started_at").eq("queue_id",j.queue_id).maybeSingle();
      if(r?.status==="processing"){
       const patch=r.review_state==="ai_proposed"?{status:"pending",vision_result:{...r.vision_result,geometry:r.vision_result?.correction_retry?"original":"correction_pending",correction_retry:true,correction_error:Boolean(r.vision_result?.correction_retry),correction_reason:"WORKER_RESOURCE_LIMIT"}}:{status:"failed",vision_result:{provider:"gemini",error:"VISION_REQUEST_INTERRUPTED"}};
       await client.from("bb_invoice_photo_queue").update(patch).eq("queue_id",j.queue_id).eq("status","processing").eq("vision_started_at",r.vision_started_at);
      }
     }
     // If recognition was saved, run correction separately, with no second Gemini call.
     if(action==="process"&&result.geometry==="correction_pending"&&Date.now()<deadline){
      const correction=await visionCall({action:"correct",queue_id:j.queue_id});
      if(correction.http===546){
       const {data:r}=await client.from("bb_invoice_photo_queue").select("review_state,status,vision_result,vision_started_at").eq("queue_id",j.queue_id).maybeSingle();
       if(r?.review_state==="ai_proposed"&&r.status==="processing")await client.from("bb_invoice_photo_queue").update({status:"pending",vision_result:{...r.vision_result,geometry:r.vision_result?.correction_retry?"original":"correction_pending",correction_retry:true,correction_error:Boolean(r.vision_result?.correction_retry),correction_reason:"WORKER_RESOURCE_LIMIT"}}).eq("queue_id",j.queue_id).eq("status","processing").eq("vision_started_at",r.vision_started_at);
      }
     }
    }catch(_){/* recovery checks the persistent claim; no automatic AI retry */}
   }
  }
  await Promise.all(Array.from({length:3},()=>lane()));
  if(stop){
   const {error:pauseError}=await client.from("bb_invoice_photo_queue").update({status:"failed",vision_result:{provider:"gemini",error:"VISION_PROVIDER_UNAVAILABLE"}}).eq("review_batch_id",b.batch_id).eq("review_state","pending_review").eq("status","pending");
   if(pauseError)throw pauseError;
  }
 }
 const {data:rows,error:qe}=await client.from("bb_invoice_photo_queue").select("queue_id,source_message_id,review_state,status,invoice_no,invoice_date,vision_result,edited_image_path").eq("review_batch_id",b.batch_id).order("source_message_id").limit(150);
 if(qe)throw qe;
 if(!rows?.length)return;
 if(rows.some((r:any)=>r.status==="processing"||(r.review_state==="pending_review"&&r.status==="pending")||(r.review_state==="ai_proposed"&&r.vision_result?.geometry==="correction_pending"))){
  // Private progress at most once per two minutes; reuse the notice timestamp only while processing.
  const now=new Date().toISOString(),cutoff=new Date(Date.now()-120000).toISOString();
  const {data:claim}=await client.from("bb_invoice_photo_review_batches").update({review_notice_sent_at:now}).eq("batch_id",b.batch_id).eq("status","ai_processing").or("review_notice_sent_at.is.null,review_notice_sent_at.lt."+cutoff).select("batch_id");
  if(claim?.length){
   const ready=rows.filter((r:any)=>r.review_state==="ai_proposed"&&r.status!=="processing"&&r.vision_result?.geometry!=="correction_pending").length;
   const exceptions=rows.filter((r:any)=>r.status==="failed").length;
   try{await tg("sendMessage",{chat_id:b.reviewer_telegram_user_id,text:"🤖 Invoice Vision progress\n"+(ready+exceptions)+"/"+rows.length+" finished · "+ready+" ready · "+exceptions+" exceptions. No need to resend your pictures."});}catch(_){}
  }
  return;
 }
 // A second independent reading for suspicious months, preserving the first proposal and crop.
 const conflicts=dateConflicts(rows);
 const outliers=conflicts.filter(r=>!r.vision_result?.date_check).slice(0,2);
 if(outliers.length){
  for(const r of outliers){
   try{const result=await visionCall({action:"verify_date",queue_id:r.queue_id});
    if(!result.ok){
     const {data:current}=await client.from("bb_invoice_photo_queue").select("status,review_state,vision_result").eq("queue_id",r.queue_id).maybeSingle();
     if(current?.status==="pending"&&current.review_state==="ai_proposed"&&!current.vision_result?.date_check){
      const {error:e}=await client.from("bb_invoice_photo_queue").update({status:"failed",review_state:"pending_review",vision_result:{...current.vision_result,date_check:"failed",error:"DATE_OUTLIER_REVIEW"}}).eq("queue_id",r.queue_id).eq("status","pending").eq("review_state","ai_proposed").is("vision_result->>date_check",null);
      if(e)throw e;
     }
    }
   }catch(_){/* persistent claim recovered by the next run */}
  }
  return;
 }
 // Two agreeing readings are not enough if strong independent batch context still conflicts.
 for(const r of conflicts){
  if(r.vision_result?.date_check!=="agreed")continue;
  const {error:e}=await client.from("bb_invoice_photo_queue").update({status:"failed",review_state:"pending_review",vision_result:{...r.vision_result,error:"DATE_OUTLIER_REVIEW",date_conflict_reason:r.date_conflict_reason}}).eq("queue_id",r.queue_id).eq("review_batch_id",b.batch_id).eq("review_state","ai_proposed").eq("status","pending").eq("vision_result->>date_check","agreed");
  if(e)throw e;
 }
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
     const noticeAt=new Date();
     const {data:claimed,error:claimError}=await client.from("bb_invoice_photo_review_batches")
       .update({review_notice_sent_at:noticeAt.toISOString()}).eq("batch_id",b.batch_id)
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
     const framed=items?.filter((x:any)=>x.vision_result?.scan_mode==="framed_original").length||0;
     const gridScans=items?.filter((x:any)=>x.vision_result?.geometry_source==="grid_paper_edges").length||0;
     const meshScans=items?.filter((x:any)=>x.vision_result?.geometry_source==="curved_paper_mesh").length||0;
     const foldScans=items?.filter((x:any)=>x.vision_result?.geometry_source==="fold_mesh_full_frame").length||0;
     const clippedScans=items?.filter((x:any)=>Number(x.vision_result?.scan_missing_fraction)>0).length||0;
     const partialScans=items?.filter((x:any)=>["clipped_paper_mask","clipped_paper_mesh","observed_paper_box"].includes(x.vision_result?.geometry_source)).length||0;
     const fullFrame=items?.filter((x:any)=>x.vision_result?.geometry==="full_frame_enhancement").length||0;
     const deskewed=items?.filter((x:any)=>x.vision_result?.geometry==="deskewed_full_frame").length||0;
     const boundaryWarnings=items?.filter((x:any)=>["boundary_uncertain","deskewed_boundary_uncertain"].includes(x.vision_result?.image_quality))||[];
     const uncropped=boundaryWarnings.filter((x:any)=>x.vision_result?.geometry==="full_frame_enhancement");
     const reasons:Record<string,string>={BOUNDARY_CONFLICT:"paper boundary estimates disagree",NO_SAFE_BOUNDARY:"no safe four-corner boundary",WARP_SIZE_GUARD:"crop size safety guard",PAPER_CONTINUES_OUTSIDE:"paper continues beyond proposed crop",POSSIBLE_INK_OUTSIDE:"possible handwriting or printed marks outside crop"};
     const cropDetails=boundaryWarnings.slice(0,8).map((x:any)=>"• "+(x.invoice_no?"INV-"+x.invoice_no:"Message "+x.source_message_id)+" — "+(["clipped_paper_mask","clipped_paper_mesh","observed_paper_box"].includes(x.vision_result?.geometry_source)?(x.vision_result?.geometry_source==="observed_paper_box"?"verified exterior trimmed; inspect remaining edges":"partial scan; captured margins only, inspect original"):reasons[x.vision_result?.geometry_reason]||"uncertain paper boundary")).join("\n");
     const qualityNote=boundaryWarnings.length?"\n"+uncropped.length+" photos enhanced without cropping; "+(boundaryWarnings.length-uncropped.length-partialScans)+" other crops with possible residual tilt; "+partialScans+" partial scans (paper may extend outside photo). No content was intentionally removed when a safe crop could not be established.\n"+(cropDetails?cropDetails+"\n":""):"";
     const inspectorRejected=items?.filter((x:any)=>["crop_rejected","lighting_rejected"].includes(x.vision_result?.quality_inspection)).length||0;
     const originalFallback=items?.filter((x:any)=>x.vision_result?.correction_error).length||0;
     const description=(x:any)=>x.vision_result?.error==="DATE_OUTLIER_REVIEW"?"Handwritten date conflicts with batch/serial context or independent reading; verify original":x.vision_result?.error==="SAME_SERIAL_CHECK_PICTURES"?"Same date/serial on another picture; compare originals":x.vision_result?.error?"AI processing unavailable or failed":String(x.vision_result?.proposal?.reason||"Uncertain number or date").slice(0,100);
     const details=exceptions.slice(0,12).map((x:any)=>"• "+(x.invoice_no?"INV-"+x.invoice_no:"Message "+x.source_message_id)+" — "+description(x)).join("\n");
     const notice=usedAI?"📸 BIG BROTHER — Gemini Invoice Pilot\n\n"+count+" pictures processed. "+ready+" data ready; "+(count-ready)+" data exceptions.\n"+(boundaryWarnings.length+originalFallback)+" scan-quality warnings (separate from data readiness).\n"+(inspectorRejected?inspectorRejected+" unsafe edits rejected by quality inspector; safer versions retained.\n":"")+framed+" framed original scans ("+gridScans+" grid-rectified, "+meshScans+" curved-edge mesh); "+(cropped-framed)+" other perspective crops; "+partialScans+" partial captured-paper scans; "+deskewed+" deskewed; "+fullFrame+" full-frame enhancements ("+foldScans+" partial fold corrections); "+originalFallback+" original-photo fallbacks. Original pictures remain available.\n"+(clippedScans?clippedScans+" scans reach beyond the captured photo edge; missing margins are blank, never reconstructed.\n":"")+qualityNote+(details?"\n"+details+"\n":"")+"Open the summary, review exceptions only, then approve the batch once. Nothing has been posted to the group yet.":"📸 BIG BROTHER — Invoice Photo Review\n\n"+count+" forwarded pictures are ready. Open the review screen, confirm each invoice number and date, then approve sending.\n\nNothing has been posted to the group yet.";
     const quick=usedAI&&count>0&&ready===count;
     const buttons:any[][]=[];
     if(quick)buttons.push([{text:partialScans?"✅ Send incl. partial scans":fullFrame||originalFallback?"✅ Send incl. uncropped":"✅ Approve & Send",callback_data:"bbpic:"+b.batch_id+":"+noticeAt.getTime()}]);
     buttons.push([{text:"📋 Review Pictures",web_app:{url:"https://angsokhey11-cloud.github.io/big-brother-notification-center/invoice-photo-review.html?v=scanner-v12-20261204"}}]);
     try{
       await tg("sendMessage",{
         chat_id:b.reviewer_telegram_user_id,
         text:quick?notice+(boundaryWarnings.length||originalFallback?"\nInvoice details are ready, but some pictures need visual review. Use Review Pictures or explicitly send including partial or uncropped photos.":"\nAll invoice details are ready. Approve directly here, or open Review Pictures."):notice,
         reply_markup:{inline_keyboard:buttons}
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