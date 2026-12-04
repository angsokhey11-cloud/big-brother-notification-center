import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import {createClient} from "npm:@supabase/supabase-js@2";
const env=(s:string)=>Deno.env.get(s)||"";
const MODEL="gemini-3.1-flash-lite";
const ORIGIN="https://angsokhey11-cloud.github.io";
const OFFICE=ORIGIN+"/big-brother-admin-work/serey-management.html";
const headers={"cache-control":"no-store","access-control-allow-origin":ORIGIN,"access-control-allow-headers":"authorization,apikey,content-type,x-client-info","access-control-allow-methods":"POST,OPTIONS"};
const reply=(x:any,status=200)=>Response.json(x,{status,headers});
const clean=(x:any,n=200)=>String(x??"").trim().slice(0,n);
const numeric=(x:any)=>/^[0-9]{5,20}$/.test(String(x??""));
const now=()=>new Date().toISOString();
const client=()=>createClient(env("SUPABASE_URL"),env("SUPABASE_SERVICE_ROLE_KEY"),{auth:{persistSession:false}});
async function hookSecret(){const k=await crypto.subtle.digest("SHA-256",new TextEncoder().encode("bb-serey-webhook-v1:"+env("SEREY_BOT_TOKEN")));return Array.from(new Uint8Array(k),b=>b.toString(16).padStart(2,"0")).join("");}
function equal(a:string,b:string){if(a.length!==b.length)return false;let d=0;for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);return d===0;}
async function tg(method:string,body:any={}){
 if(!env("SEREY_BOT_TOKEN"))throw Error("SEREY_TOKEN_NOT_CONFIGURED");
 const r=await fetch("https://api.telegram.org/bot"+env("SEREY_BOT_TOKEN")+"/"+method,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(12000)});
 const j=await r.json().catch(()=>null);if(!r.ok||j?.ok!==true)throw Error("TELEGRAM_"+method+"_FAILED");return j.result;
}
const send=(id:string,text:string,extra:any={})=>tg("sendMessage",{chat_id:id,text:text.slice(0,4000),...extra});
function must(r:any){if(r.error)throw Error("DATABASE_OPERATION_FAILED");return r.data;}
async function eligible(db:any,u:any){
 if(!u?.user_id||u.status!=="active")return false;
 const a=must(await db.from("app_users").select("active,role,staff_id").eq("user_id",u.user_id).maybeSingle());
 if(!a?.active)return false;
 if(u.owner)return a.role==="admin"&&!!must(await db.from("bb_telegram_assistant_admins").select("telegram_user_id").eq("telegram_user_id",u.telegram_user_id).maybeSingle());
 if(!a.staff_id)return false;
 const s=must(await db.from("staff").select("status").eq("staff_id",a.staff_id).maybeSingle());return String(s?.status||"").toLowerCase()==="active";
}
async function admin(req:Request,db:any,body:any){
 const jwt=(req.headers.get("authorization")||"").replace(/^Bearer\s+/i,"");
 if(!jwt)return reply({error:"BIG BROTHER login required"},401);
 const uc=createClient(env("SUPABASE_URL"),env("SUPABASE_ANON_KEY"),{global:{headers:{Authorization:"Bearer "+jwt}},auth:{persistSession:false}});
 const au=await uc.auth.getUser(jwt);if(au.error||!au.data.user)return reply({error:"Login required"},401);
 const pr=await uc.rpc("bb_current_access_profile");if(pr.error||pr.data?.user?.isAdmin!==true)return reply({error:"Admin only"},403);
 const actor=au.data.user.id, app=must(await db.from("app_users").select("active,role").eq("user_id",actor).maybeSingle());
 if(!app?.active||app.role!=="admin")return reply({error:"Admin only"},403);
 const action=body.action,id=clean(body.telegram_user_id,20);
 if(action==="connect"){
  const me=await tg("getMe");if(String(me.username).toLowerCase()!=="bigbrothersereybot")return reply({error:"Token belongs to another bot. No webhook was changed."},409);
  await tg("setWebhook",{url:env("SUPABASE_URL")+"/functions/v1/bb-serey",secret_token:await hookSecret(),allowed_updates:["message"],drop_pending_updates:false});
  return reply({ok:true,message:"Webhook connected. Open @BigBrotherSereyBot and send /start."});
 }
 if(action==="list"){
  const [users,accounts,staff,admins,settings,usage,audit]=await Promise.all([
   db.from("bb_serey_users").select("telegram_user_id,display_name,username,status,user_id,owner,verified_at,created_at").order("created_at",{ascending:false}).limit(500),
   db.from("app_users").select("user_id,email,role,staff_id,active").eq("active",true),
   db.from("staff").select("staff_id,staff_name,status"),
   db.from("bb_telegram_assistant_admins").select("telegram_user_id"),
   db.from("bb_serey_settings").select("*").eq("id",1).single(),
   db.from("bb_serey_usage").select("state,input_tokens,output_tokens,thinking_tokens,cost_usd,created_at").order("created_at",{ascending:false}).limit(5000),
   db.from("bb_serey_audit").select("action,telegram_user_id,created_at").order("created_at",{ascending:false}).limit(30)]);
  const st=must(staff),acc=must(accounts);return reply({ok:true,users:must(users),accounts:acc.filter((a:any)=>a.role==="admin"||st.some((s:any)=>s.staff_id===a.staff_id&&String(s.status).toLowerCase()==="active")).map((a:any)=>({...a,staff_name:st.find((s:any)=>s.staff_id===a.staff_id)?.staff_name||""})),admins:must(admins),settings:must(settings),usage:must(usage),audit:must(audit),configured:!!env("SEREY_BOT_TOKEN")&&!!env("GEMINI_API_KEY"),model:MODEL});
 }
 if(action==="settings"){
  const n=Number(body.monthly_budget);if(typeof body.enabled!=="boolean"||!Number.isFinite(n)||n<0||n>100)return reply({error:"Invalid settings"},400);
  must(await db.from("bb_serey_settings").update({enabled:body.enabled,monthly_budget:n,updated_at:now()}).eq("id",1));must(await db.from("bb_serey_audit").insert({actor,action:"settings"}));return reply({ok:true});
 }
 if(!numeric(id))return reply({error:"Invalid Telegram identity"},400);
 const u=must(await db.from("bb_serey_users").select("*").eq("telegram_user_id",id).maybeSingle());
 if(!u)return reply({error:"User must first contact Serey privately"},404);
 if(action==="verify"){
  if(u.status!=="pending"&&u.status!=="rejected")return reply({error:"Identity already linked"},409);
  const owner=body.owner===true,uid=owner?actor:clean(body.user_id,36);
  const a=must(await db.from("app_users").select("active,role,staff_id").eq("user_id",uid).maybeSingle());
  if(!a?.active)return reply({error:"Active BIG BROTHER account required"},400);
  if(owner){if(!must(await db.from("bb_telegram_assistant_admins").select("telegram_user_id").eq("telegram_user_id",id).maybeSingle()))return reply({error:"Owner Telegram ID must match existing verified Admin recipient"},403);}
  else {if(a.role==="admin"||!a.staff_id)return reply({error:"Select an active staff account"},400);const s=must(await db.from("staff").select("status").eq("staff_id",a.staff_id).maybeSingle());if(String(s?.status).toLowerCase()!=="active")return reply({error:"Staff inactive"},400);}
  const chat=await tg("getChat",{chat_id:id});if(chat.type!=="private"||String(chat.id)!==id)return reply({error:"Private Telegram chat required"},400);
  const out=await db.from("bb_serey_users").update({user_id:uid,owner,status:"verified",verified_by:actor,verified_at:now(),updated_at:now(),context:[]}).eq("telegram_user_id",id).in("status",["pending","rejected"]).select("telegram_user_id");
  if(out.error||!out.data?.length)return reply({error:"Account already linked or identity changed"},409);
 }else if(action==="activate"){
  if(!["verified","suspended"].includes(u.status)||!await eligible(db,{...u,status:"active"}))return reply({error:"Verify an active linked account first"},400);
  must(await db.from("bb_serey_users").update({status:"active",updated_at:now(),context:[]}).eq("telegram_user_id",id).in("status",["verified","suspended"]));
 }else if(action==="suspend"||action==="reject"){
  if(action==="reject"&&u.user_id)return reply({error:"Suspend linked accounts instead"},400);
  must(await db.from("bb_serey_users").update({status:action==="reject"?"rejected":"suspended",updated_at:now(),context:[]}).eq("telegram_user_id",id));
 }else return reply({error:"Unknown action"},400);
 must(await db.from("bb_serey_audit").insert({actor,telegram_user_id:id,action}));
 return reply({ok:true});
}
async function handle(db:any,update:any){
 const m=update?.message;if(!m||m.chat?.type!=="private"||!numeric(m.from?.id)||String(m.chat.id)!==String(m.from.id)||m.from.is_bot||!Number.isSafeInteger(update.update_id))return;
 const id=String(m.from.id),msg=clean(m.text,2000),command=msg.split(/\s+/)[0].toLowerCase();
 const claim=await db.from("bb_serey_updates").insert({update_id:update.update_id});if(claim.error){if(claim.error.code==="23505")return;throw Error("CLAIM_FAILED");}
 let u=must(await db.from("bb_serey_users").select("*").eq("telegram_user_id",id).maybeSingle());
 if(!u){
  const created=await db.from("bb_serey_users").insert({telegram_user_id:id,display_name:clean([m.from.first_name,m.from.last_name].filter(Boolean).join(" ")),username:clean(m.from.username,80)}).select("*").single();
  if(created.error?.code==="23505")return;u=must(created);
  const owners=must(await db.from("bb_serey_users").select("*").eq("owner",true).eq("status","active"));
  for(const o of owners)if(await eligible(db,o))await send(o.telegram_user_id,"New Serey access request\nName: "+u.display_name+"\nUsername: "+(u.username?"@"+u.username:"—")+"\nTelegram ID: "+id+"\nVerify the identity independently before linking.",{reply_markup:{inline_keyboard:[[{text:"Verify in Serey Management",url:OFFICE}]]}}).catch(()=>{});
 }
 if(!await eligible(db,u)){await send(id,u.status==="verified"?"បងត្រូវបានផ្ទៀងផ្ទាត់។ សូមរង់ចាំ Admin បើកសិទ្ធិ។ / Verified; awaiting activation.": "សួស្តីបង! សូមរង់ចាំ Admin ផ្ទៀងផ្ទាត់គណនី។ / Access is not enabled.").catch(()=>{});return;}
 const cfg=must(await db.from("bb_serey_settings").select("enabled").eq("id",1).single());if(!cfg.enabled){await send(id,"សេរីត្រូវបានផ្អាកជាបណ្ដោះអាសន្ន។\nSerey is temporarily disabled.");return;}
 if(command==="/new"){must(await db.from("bb_serey_users").update({context:[],context_at:now()}).eq("telegram_user_id",id));await send(id,"បានបង! ចាប់ផ្ដើមការសន្ទនាថ្មី។ / New conversation.");return;}
 if(command==="/start"||command==="/help"||command==="/status"){await send(id,"សួស្តីបង! ខ្ញុំឈ្មោះ សេរី ជាជំនួយការឌីជីថលរបស់ BIG BROTHER។ 😁\nខ្ញុំនឹងឆ្លើយជាភាសាខ្មែរ និងអង់គ្លេស។\nI reply in both Khmer and English. Company data, voice and reports are not connected yet. /new clears context.\nទិន្នន័យក្រុមហ៊ុន សារជាសំឡេង និងរបាយការណ៍មិនទាន់បានភ្ជាប់ទេ។ /new សម្រាប់ចាប់ផ្ដើមការសន្ទនាថ្មី។");return;}
 if(!msg||msg.startsWith("/")){await send(id,"សូមផ្ញើសារជាអក្សរ។ / Please send a text message.");return;}
 if(!env("GEMINI_API_KEY")){await send(id,"ប្រព័ន្ធបញ្ញារបស់ខ្ញុំមិនទាន់បានភ្ជាប់ទេបង។\nMy brain is not connected yet.");return;}
 const reserve=must(await db.rpc("bb_serey_reserve",{p_update:update.update_id,p_telegram:id}));
 if(reserve!=="ok"){await send(id,reserve==="budget"?"ថវិកាប្រចាំខែរបស់សេរីបានដល់កម្រិតកំណត់ហើយ។\nMonthly Serey budget reached.":"សេរីកំពុងរវល់ ឬសិទ្ធិប្រើប្រាស់ត្រូវបានផ្អាក។ សូមព្យាយាមម្ដងទៀតនៅពេលក្រោយ។\nSerey is busy or access is disabled. Please try later.");return;}
 try{
  // Context is isolated by Telegram ID; only 4 short messages, expires after 30 minutes.
  const history=u.context_at&&Date.now()-Date.parse(u.context_at)<1800000&&Array.isArray(u.context)?u.context.slice(-4):[];
  const contents=[...history,{role:"user",parts:[{text:msg}]}];
  const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/"+MODEL+":generateContent",{method:"POST",headers:{"x-goog-api-key":env("GEMINI_API_KEY"),"content-type":"application/json"},body:JSON.stringify({systemInstruction:{parts:[{text:"You are Serey (សេរី), BIG BROTHER's virtual teammate, not a human. Always reply in BOTH Khmer and English, regardless of the language of the user's message, including greetings, follow-ups, clarifications, refusals, and short answers. Write natural Khmer first, respectfully addressing the user as បង when appropriate, then a blank line and a faithful English version of the same answer. Keep both versions concise and equivalent in meaning, numbers, names and dates. Do not omit either language, even when the user writes only one language. Preserve exact identifiers and proper names. Never return unfinished placeholders. You have NO access to business records, tools, balances, private company data, files or reports in V1. Never claim you checked them; explain that accounting tools are not connected. Do not ask for passwords or confidential details. Do not invent company policies."}]},contents,generationConfig:{maxOutputTokens:600,thinkingConfig:{thinkingLevel:"minimal"}}}),signal:AbortSignal.timeout(25000)});
  const j=await r.json();if(!r.ok)throw Error("MODEL_FAILED");
  const answer=clean(j.candidates?.[0]?.content?.parts?.filter((p:any)=>!p.thought).map((p:any)=>p.text||"").join("\n"),2400);if(!answer)throw Error("EMPTY_MODEL_REPLY");
  const t=j.usageMetadata||{},i=Number(t.promptTokenCount||0),o=Number(t.candidatesTokenCount||0),h=Number(t.thoughtsTokenCount||0),cost=(i*.25+(o+h)*1.5)/1e6;
  must(await db.from("bb_serey_usage").update({state:"completed",input_tokens:i,output_tokens:o,thinking_tokens:h,cost_usd:cost}).eq("update_id",update.update_id));
  u=must(await db.from("bb_serey_users").select("*").eq("telegram_user_id",id).maybeSingle());
  if(!await eligible(db,u)||!must(await db.from("bb_serey_settings").select("enabled").eq("id",1).single()).enabled)return;
  must(await db.from("bb_serey_users").update({context:[...contents,{role:"model",parts:[{text:answer}]}].slice(-4),context_at:now()}).eq("telegram_user_id",id).eq("status","active"));
  await send(id,answer);
 }catch(_){await db.from("bb_serey_usage").update({state:"failed"}).eq("update_id",update.update_id).eq("state","reserved");await send(id,"សូមអភ័យទោសបង! / I couldn't complete that request. Please try again.").catch(()=>{});}
}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response(null,{status:204,headers});
 if(req.method!=="POST")return reply({error:"POST required"},405);
 try{
  const hook=req.headers.get("x-telegram-bot-api-secret-token")||"";
  if(hook){if(!env("SEREY_BOT_TOKEN")||!equal(hook,await hookSecret()))return reply({error:"Forbidden"},403);
   const update=await req.json();await handle(client(),update);return reply({ok:true});
  }
  if(!req.headers.get("authorization"))return reply({error:"Forbidden"},403);
  return await admin(req,client(),await req.json());
 }catch(e){console.warn("Serey request failed",e instanceof Error?e.message.replace(/[^A-Z_a-z0-9 -]/g,"").slice(0,80):"ERROR");return reply({error:"Serey operation failed"},500);}
});
