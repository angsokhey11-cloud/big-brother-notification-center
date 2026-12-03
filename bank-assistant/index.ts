// BIG BROTHER: inbound Telegram dispatcher. Topic routing and webhook authentication are configured in Supabase.
// Temporarily queues eligible bank-forward messages only to preserve FIFO processing, then deletes each queue item after handling.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const val=(x:unknown)=>String(x??"").trim();
const norm=(x:unknown)=>val(x).normalize("NFKC").toLocaleLowerCase("en").replace(/[\u200b-\u200d\ufeff]/g,"").replace(/[.,\-_]+/g," ").replace(/\s+/g," ").trim();
const amount=(x:unknown)=>Number(val(x).replace(/,/g,""));
const escape=(x:unknown)=>val(x).replace(/[&<>]/g,(c)=>({"&":"&amp;","<":"&lt;",">":"&gt;"}[c]||c));
type Bank={identity_id:number,customer_id:string,bank_name:string,account_holder_name:string,account_number:string|null,alternative_names:string[],active:boolean};
type Customer={customer_id:string,customer_name:string};
type Invoice={invoice_id:string,invoice_no:string,currency:string,outstanding:number};
const allowed=async(id:unknown)=>{if(!val(id))return false;const {data,error}=await db().from("bb_telegram_assistant_admins").select("telegram_user_id").eq("telegram_user_id",val(id)).limit(1);return !error&&!!data?.length;};
type RouteScope={location_code:string|null,access_mode:"legacy"|"staff_location"|"admin_only"};
async function bankScope(m:any):Promise<RouteScope|null>{
 if(!m?.chat?.id)return null;
 const chat=val(m.chat.id),thread=Number(m.message_thread_id||0);
 const client=db();
 const {data:legacy,error:legacyError}=await client.from("bb_telegram_assistant_routes").select("route_id").eq("assistant_key","bank_assistant").eq("telegram_chat_id",chat).eq("telegram_thread_id",thread).eq("active",true).limit(1);
 if(legacyError)throw legacyError;
 if(legacy?.length)return {location_code:null,access_mode:"legacy"};
 const {data:routes,error}=await client.from("bb_telegram_assistant_group_routes").select("location_code,access_mode")
 .eq("assistant_key","bank_assistant").eq("telegram_chat_id",chat).eq("telegram_thread_id",thread).eq("active",true).limit(1);
 if(error)throw error;
 if(!routes?.length)return null;
 return {location_code:routes[0].location_code,access_mode:routes[0].access_mode};
}
async function scopeAllows(m:any,scope:RouteScope){
 if(scope.access_mode==="legacy")return true;
 if(await allowed(m.from?.id))return true;
 if(scope.access_mode!=="staff_location"||!scope.location_code||!m.from?.id)return false;
 // Only explicitly verified personal Telegram/staff links are considered.
 const client=db();
 const {data:links,error}=await client.from("telegram_staff_links").select("staff_id").eq("telegram_chat_id",val(m.from.id)).eq("active",true).not("verified_at","is",null).limit(20);
 if(error||!links?.length)return false;
 const staffIds=links.map((x:any)=>x.staff_id);
 const {data:locations,error:locError}=await client.from("locations").select("location_code").eq("location_code",scope.location_code).in("salesperson_staff_id",staffIds).eq("active",true).limit(1);
 return !locError&&!!locations?.length;
}
const token=()=>val(Deno.env.get("TELEGRAM_BOT_TOKEN"));
const db=()=>createClient(Deno.env.get("SUPABASE_URL")||"",Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"",{auth:{persistSession:false}});
async function tg(method:string,body:Record<string,unknown>){const r=await fetch("https://api.telegram.org/bot"+token()+"/"+method,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});if(!r.ok)throw Error("Telegram request failed: "+r.status);return r.json();}
let commandsReady=false;
async function ensureTelegramCommands(){
 if(commandsReady)return;
 // Telegram keeps separate slash-command menus for 1:1 chats and groups.
 // Preserve the existing Bank Assistant menu and register a private organizer menu.
 const definitions=[
  {scope:{type:"all_group_chats"},commands:[
   {command:"help",description:"Show supported bank notice formats"},
   {command:"bankhelp",description:"Show Bank Assistant help"},
   {command:"checktxn",description:"Check bank transaction ID (Admin only)"},
   {command:"bankadd",description:"Request sender mapping (Admin approval required)"},
    {command:"starttransactionsreview",description:"Begin bank review collection"},
    {command:"canceltransactionsreview",description:"Discard current unapproved collection"},
    {command:"replytransaction",description:"Analyze latest or replied bank text (read-only)"},
    {command:"reviewtransaction",description:"Review active collection"},
   {command:"resumetransaction",description:"Open pending manual bank review"},
   {command:"myid",description:"Show your Telegram user ID"},
   {command:"groupid",description:"Show this group and topic ID for routing"}
  ]},
  {scope:{type:"all_private_chats"},commands:[
   {command:"start",description:"Welcome and show your Telegram ID"},
    {command:"staff",description:"Open BIG BROTHER Staff Assistant"},
    {command:"language",description:"Change Staff Assistant language"},
   {command:"help",description:"Show the private bot command menu"},
   {command:"myid",description:"Show your Telegram User ID"},
   {command:"checktxn",description:"Check bank transaction ID (Admin only)"},
   {command:"photo",description:"Check Invoice Photo Organizer mapping"},
   {command:"phototest",description:"Test group and private message delivery"},
   {command:"review",description:"Open picture review with date and number boxes"},
    {command:"reviewtransaction",description:"Open manual bank transaction review"},
   {command:"done",description:"Finish forwarding pictures and open review"},
   {command:"retryai",description:"Retry failed AI pictures once (may incur API cost)"},
   {command:"cancel",description:"Discard the pending forwarded-photo batch"}
  ]}
 ];
 const results=await Promise.all(definitions.map(d=>tg("setMyCommands",d)));
 if(results.some(x=>x?.ok!==true))throw Error("Telegram rejected command registration");
 commandsReady=true;
}
async function reply(m:any,html:string,extra:Record<string,unknown>={}){
 const destination:Record<string,unknown>={chat_id:m.chat.id,reply_to_message_id:m.message_id,text:html.slice(0,3900),parse_mode:"HTML",disable_web_page_preview:true,...extra};
 if(Number(m.message_thread_id)>0)destination.message_thread_id=m.message_thread_id;
 return tg("sendMessage",destination);
}
// Discover Telegram routing identifiers directly in ANY group/topic, including
// groups not configured yet in Telegram Manager. No finance or membership data used.
async function replyGroupAndTopicIds(m:any):Promise<boolean>{
 const command=val(m?.text);
 if(!/^\/(?:groupid|topicid|chatid)(?:@\w+)?$/i.test(command))return false;
 if(m?.from?.is_bot)return true;
 const type=val(m?.chat?.type);
 if(type!=="group"&&type!=="supergroup"){
  await reply(m,"🏦 Send <code>/groupid</code> inside the Telegram group or topic you want to map. I will reply with its Group ID and Topic ID.");
  return true;
 }
 const chatId=val(m.chat.id),rawTopic=Number(m.message_thread_id||0);
 const topic=Number.isSafeInteger(rawTopic)&&rawTopic>0?rawTopic:0;
 const name=val(m.chat.title);
 const title=name?"\nGroup: <b>"+escape(name)+"</b>":"";
 const answer="🏦 <b>BIG BROTHER — Telegram Routing IDs</b>"+title+
  "\n\n📍 <b>Group ID</b>\n<code>"+escape(chatId)+"</code>"+
  "\n\n🧵 <b>Topic ID</b>\n<code>"+topic+"</code>"+
  (topic===0?"\n<i>0 means this message has no separate topic ID (general group/chat).</i>":"")+
  "\n\nCopy these values into Telegram Manager → Bank Assistant / Personal Review Routes.";
 await reply(m,answer);
 return true;
}
async function clearReplyMarkup(chatId:unknown,messageId:unknown){
 const chat=val(chatId),id=Number(messageId||0);
 if(!chat||!Number.isSafeInteger(id)||id<1)return;
 try{await tg("editMessageReplyMarkup",{chat_id:chat,message_id:id,reply_markup:{inline_keyboard:[]}});}catch(_){}
}
function bankNoticeDate(raw:string):string|null{
 const s=raw.replace(/[\u17e0-\u17e9]/g,d=>String(d.charCodeAt(0)-0x17e0));
 const mon:Record<string,number>={jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,oct:10,nov:11,dec:12};
 const patterns=[
  /(?:^|\n)\s*(?:transaction\s*(?:date|time)|payment\s*(?:date|time)|transfer\s*(?:date|time)|received\s*(?:date|time)|date|time)\s*[:：-]?\s*([^\n]+)/ig,
  /\bpaid\s+by\b[^\n]{0,130}\bon\s+([^\n]+)/ig
 ];
 const candidates=new Set<string>();
 for(const pattern of patterns)for(const hit of s.matchAll(patterns[patterns.indexOf(pattern)])){
  const value=hit[1].trim();
  let y=0,m=0,d=0;
  let v=value.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?!\d)/);
  if(v){y=+v[1];m=+v[2];d=+v[3];}
  else {
   v=value.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})(?!\d)/);
   if(v){d=+v[1];m=+v[2];y=+v[3];}
   else {
    v=value.match(/^(\d{1,2})[\s-]+([a-z]{3,9})[\s,\-/]+(\d{4})/i);
    if(v){d=+v[1];m=mon[v[2].slice(0,3).toLowerCase()]||0;y=+v[3];}
    else {
     // ABA PayWay: "on Oct 04, 10:27 AM" (bank notice has no year).
     v=value.match(/^([a-z]{3,9})\s+(\d{1,2})(?:\s*,|\s|$)/i);
     if(v){m=mon[v[1].slice(0,3).toLowerCase()]||0;d=+v[2];y=+(new Date(Date.now()+7*3600000).toISOString().slice(0,4));}
    }
   }
  }
  const iso=[String(y).padStart(4,"0"),String(m).padStart(2,"0"),String(d).padStart(2,"0")].join("-");
  const test=new Date(Date.UTC(y,m-1,d));
  if(y>=2000&&y<=2100&&test.getUTCFullYear()===y&&test.getUTCMonth()+1===m&&test.getUTCDate()===d&&iso<=new Date(Date.now()+7*3600000).toISOString().slice(0,10))candidates.add(iso);
 }
 return candidates.size===1?[...candidates][0]:null;
}

// STAND is the merchant QR stand, reused across customers. It is never
// a payment ID or duplicate key; prefer the unique bank Hash/reference.
function safeNoticeReference(raw:string,candidate:string){
 const id=val(candidate).toUpperCase();
 if(!id)return "";
 const normalized=raw.replace(/[\u17e0-\u17e9]/g,x=>String(x.charCodeAt(0)-0x17e0));
 const stands=[...normalized.matchAll(/\bSTAND\s*[:：]\s*([0-9]{4,24})/giu)];
 return stands.some(x=>x[1]===id)?"":id;
}
// Bank-independent Khmer KHQR credit notification. Reads bank notices, never registers funds.
function parseKhmerKhqrNotice(raw:string){
 const t=raw.slice(0,4500).trim().replace(/[\u200b-\u200d\ufeff]/g,"")
   .replace(/[\u17e0-\u17e9]/g,x=>String(x.charCodeAt(0)-0x17e0));
 const h=t.match(/^លោកអ្នកបានទទួលប្រាក់ចំនួន\s*([\d,]+(?:\.\d{1,4})?)\s*(ដុល្លារ|រៀល)\s+ពីឈ្មោះ\s+(.+?)\s+(?:ធនាគារ\s+[^\r\n]{2,120}?\s+)?តាមការស្កេន\s+KHQR(?=\s|$)/iu);
 if(!h)return null;
 const d=t.match(/ថ្ងៃទី\s*([0-9]{1,2})\s*(?:ខែ\s*)?([ក-៿]+)\s*(?:ឆ្នាំ\s*)?([0-9]{4})/u);
 const months:Record<string,number>={"មករា":1,"កុម្ភៈ":2,"មីនា":3,"មេសា":4,"ឧសភា":5,"មិថុនា":6,"កក្កដា":7,"សីហា":8,"កញ្ញា":9,"តុលា":10,"វិច្ឆិកា":11,"ធ្នូ":12};
 if(!d)return null;
 const day=Number(d[1]),month=months[d[2]]||0,year=Number(d[3]);
 const check=new Date(Date.UTC(year,month-1,day));
 const iso=String(year).padStart(4,"0")+"-"+String(month).padStart(2,"0")+"-"+String(day).padStart(2,"0");
 if(!month||year<2000||year>2100||check.getUTCFullYear()!==year||check.getUTCMonth()+1!==month||check.getUTCDate()!==day||iso>new Date(Date.now()+7*3600000).toISOString().slice(0,10))return null;
 const money=Number(h[1].replace(/,/g,"")),currency=h[2]==="រៀល"?"KHR":"USD";
 if(!Number.isFinite(money)||money<=0||(currency==="KHR"&&!Number.isInteger(money))||(currency==="USD"&&Math.abs(Math.round(money*100)-money*100)>0.00001))return null;
 const clock=t.match(/ម៉ោង\s*([0-9]{1,2})\s*[:៖]\s*([0-9]{2})\s*(ព្រឹក|ល្ងាច|រសៀល|យប់)/u);
 const hh=clock?Number(clock[1]):0,mm=clock?Number(clock[2]):0;
 const receivedTime=clock&&hh>=1&&hh<=12&&mm<=59?String(hh).padStart(2,"0")+":"+String(mm).padStart(2,"0")+(clock[3]==="ព្រឹក"?" AM":" PM"):"";
 const hash=t.match(/\bHash\s*[.:：#-]?\s*([0-9a-f]{8,64})\b/iu);
 const stand=t.match(/\bSTAND\s*[:：]\s*([0-9]{4,24})/iu);
 const receiver=t.match(/\sនៅ\s+([^,\r\n]{1,120}?)(?:\s*,\s*STAND\s*[:：]|\s*$)/iu);
 return {
  sender:h[3].replace(/\s+/g," ").trim(),currency,amount:money,
  // Bank's printed Hash is the reference. STAND identifies the terminal, NOT the transaction.
  transactionId:safeNoticeReference(t,hash?.[1]||""),receivedDate:iso,receivedTime,
  channel:"KHQR",senderPhone:"",receiver:receiver?.[1]?.trim()||"",stand:stand?.[1]||""
 };
}

// ACLEDA incoming Khmer notice: read-only extraction, not a bank registration.
function parseAcledaNotice(raw:string){
 const t=raw.trim().replace(/[\u200b-\u200d\ufeff]/g,"").replace(/[\u17e0-\u17e9]/g,x=>String(x.charCodeAt(0)-0x17e0));
 if(!/^បានទទួល\s+/u.test(t))return null;
 const head=t.match(/^បានទទួល\s+([\d,]+(?:\.\d{1,4})?)\s+(ដុល្លារ|រៀល)\s+ពី\s+([0-9]{2,4}[*xX•]{2,}[0-9]{3,6})\s+([^,\r\n]{2,140}?)\s*,/u);
 const d=t.match(/ថ្ងៃទី\s*([0-9]{1,2})\s*(?:ខែ\s*)?([ក-៿]+)\s*(?:ឆ្នាំ\s*)?([0-9]{4})/u);
 const tx=t.match(/លេខយោង\s*[:：#]?\s*([0-9A-Z-]{5,80})/iu);
 if(!head||!d||!tx)return null;
 const months:Record<string,number>={"មករា":1,"កុម្ភៈ":2,"មីនា":3,"មេសា":4,"ឧសភា":5,"មិថុនា":6,"កក្កដា":7,"សីហា":8,"កញ្ញា":9,"តុលា":10,"វិច្ឆិកា":11,"ធ្នូ":12};
 const year=Number(d[3]),month=months[d[2]]||0,day=Number(d[1]);
 const test=new Date(Date.UTC(year,month-1,day));
 const iso=[year,String(month).padStart(2,"0"),String(day).padStart(2,"0")].join("-");
 if(!month||year<2000||year>2100||test.getUTCFullYear()!==year||test.getUTCMonth()+1!==month||test.getUTCDate()!==day||iso>new Date(Date.now()+7*3600000).toISOString().slice(0,10))return null;
 const money=Number(head[1].replace(/,/g,"")),currency=head[2]==="រៀល"?"KHR":"USD";
 if(!Number.isFinite(money)||money<=0||(currency==="KHR"&&!Number.isInteger(money))||(currency==="USD"&&Math.abs(Math.round(money*100)-money*100)>0.00001))return null;
 const clock=t.match(/,\s*([0-9]{1,2}):([0-9]{2})\s*(ព្រឹក|ល្ងាច|រសៀល|យប់)/u);
 const hh=clock?Number(clock[1]):0,mm=clock?Number(clock[2]):0;
 const receivedTime=clock&&hh>=1&&hh<=12&&mm<=59?String(hh).padStart(2,"0")+":"+String(mm).padStart(2,"0")+(clock[3]==="ព្រឹក"?" AM":" PM"):"";
 const terminal=t.match(/(?:^|[,，])\s*នៅ\s*([^,\r\n]+?)\s+STAND\s*[:：]\s*([0-9]{4,24})/iu);
 return {sender:head[4].trim(),currency,amount:money,transactionId:safeNoticeReference(t,tx[1]),receivedDate:iso,receivedTime,senderPhone:head[3],receiver:terminal?.[1]?.trim()||"",stand:terminal?.[2]||"",channel:"ACLEDA"};
}

function parseNotice(raw:string){
 const khmerKhqr=parseKhmerKhqrNotice(raw);
 if(khmerKhqr)return khmerKhqr;
 const acleda=parseAcledaNotice(raw.slice(0,4500));
 if(acleda)return acleda;
 const t=raw.slice(0,4500).trim();
 const grab=(patterns:RegExp[])=>{for(const p of patterns){const x=t.match(p);if(x?.[1])return x[1].trim();}return "";};
 const cleanSender=(value:string)=>val(value)
   .replace(/\s+(?:on|at|via|trx\.?\s*id|transaction\s*(?:id|no\.?|number)|reference\s*(?:id|no\.?|number))\b.*$/i,"")
   .replace(/^[\s:;|,\-–—]+|[\s:;|,\-–—]+$/g,"")
   .trim();

 // High-confidence ABA PayWay parser stays first.
 const payway=t.match(/(?:៛|KHR\b|\bUSD\b|US\$|\$)\s*([\d,]+(?:\.\d{1,4})?)\s+paid\s+by\s+(.+?)\s*\(\s*[*xX•]*\s*\d{2,8}\s*\)\s+on\b/i);

 // Generic money + sender patterns. Transaction ID is optional.
 // Examples:
 // "$50 from Ly Sreyleak"
 // "50$ from Ly Sreyleak"
 // "Received USD 50 from Ly Sreyleak"
 // "Ly Sreyleak paid $50"
 // "Ly Sreyleak transfer 50 USD"
 // "50$ - Ly Sreyleak"
 const moneyToken="(?:USD|US\\$|\\$|KHR|៛)\\s*[\\d,]+(?:\\.\\d{1,4})?|[\\d,]+(?:\\.\\d{1,4})?\\s*(?:USD|US\\$|\\$|KHR|៛)";
 const genericPatterns=[
   new RegExp("(?:received|receive|payment|paid|transfer(?:red)?|sent)?\\s*("+moneyToken+")\\s*(?:from|by|payer|sender)\\s*[:：-]?\\s*([^\\n\\r]+)","i"),
   new RegExp("^\\s*("+moneyToken+")\\s*[-–—|:]\\s*([^\\n\\r]+)","i"),
   new RegExp("^\\s*([^\\n\\r]{2,140}?)\\s+(?:paid|pays|sent|send|transfer(?:red)?|transfers?)\\s*[:：-]?\\s*("+moneyToken+")","i")
 ];

 let genericAmountToken="",genericSender="";
 for(let i=0;i<genericPatterns.length;i++){
   const m=t.match(genericPatterns[i]);
   if(!m)continue;
   if(i<2){genericAmountToken=val(m[1]);genericSender=cleanSender(val(m[2]));}
   else {genericSender=cleanSender(val(m[1]));genericAmountToken=val(m[2]);}
   if(genericAmountToken&&genericSender)break;
 }

 const labelledSender=grab([
   /(?:sender|from|payer|account holder|received from|ឈ្មោះអ្នកផ្ញើ|អ្នកផ្ទេរ)\s*[:：\-]\s*([^\n\r]+)/i,
   /(?:sent by|transfer from|paid by)\s+([^\n\r]+)/i
 ]);
 const sender=cleanSender(payway?.[2]?.trim()||genericSender||labelledSender);

 const moneySource=payway?((t.match(/(?:៛|KHR\b|\bUSD\b|US\$|\$)\s*[\d,]+(?:\.\d{1,4})?/i)||[])[0]||""):genericAmountToken;
 const currency=/(?:៛|\bKHR\b|\briel\b)/i.test(moneySource||t)
   ?"KHR"
   :/(?:\bUSD\b|US\$|\$|\bdollar\b)/i.test(moneySource||t)
     ?"USD"
     :"";

 const rawAmount=payway?.[1]
   ||(genericAmountToken.match(/[\d,]+(?:\.\d{1,4})?/)||[])[0]
   ||grab([
     /(?:amount|received|payment|transfer amount|ចំនួនទឹកប្រាក់)\s*[:：\-]?\s*(?:USD|KHR|US\$|\$|៛)?\s*([\d,]+(?:\.\d{1,4})?)/i,
     /(?:USD|US\$|\$|KHR|៛)\s*([\d,]+(?:\.\d{1,4})?)/i,
     /([\d,]+(?:\.\d{1,4})?)\s*(?:USD|US\$|\$|KHR|៛)/i
   ]);

 const tx=grab([
   /\bTrx\.?\s*ID\s*[:：#\-]?\s*([A-Z0-9\-]{5,80})/i,
   /(?:transaction\s*(?:id|number|no\.?|ref(?:erence)?)|reference\s*(?:id|no\.?|number))\s*[:：#\-]?\s*([A-Z0-9\-]{5,80})/i
 ]);

 return {
   sender,
   currency,
   amount:rawAmount?amount(rawAmount):null,
   transactionId:safeNoticeReference(t,tx),
   receivedDate:bankNoticeDate(t),
   channel:payway?grab([/\bvia\s+(ABA\s+(?:PAY|KHQR))\b/i]):"",
   receivedTime:"",senderPhone:"",receiver:"",stand:""
 };
}
function combos(rows:Invoice[],sum:number,currency:string){
 const exact=rows.filter(x=>norm(x.currency)===norm(currency)&&Number(x.outstanding)>0.000001).slice(0,16);
 const found:Invoice[][]=[];const cents=(n:number)=>Math.round(n*(currency==="KHR"?1:100));
 const goal=cents(sum),v=exact.map(x=>cents(Number(x.outstanding)));
 function walk(at:number,total:number,used:Invoice[]){
  if(found.length>=3)return;
  if(total===goal&&used.length){found.push([...used]);return;}
  if(total>goal||at>=exact.length)return;
  walk(at+1,total+v[at],[...used,exact[at]]);
  walk(at+1,total,used);
 }
 walk(0,0,[]);return found;
}
function noticeDetails(n:ReturnType<typeof parseNotice>){
 let result="\nឈ្មោះអ្នកផ្ទេរ៖ <b>"+escape(n.sender||"មិនមានឈ្មោះ")+"</b>";
 if(n.currency&&n.amount!==null)result+="\nចំនួនទឹកប្រាក់៖ "+escape(n.currency)+" "+escape(n.amount.toLocaleString("en-US",{maximumFractionDigits:2}));
 if(n.transactionId)result+="\nលេខប្រតិបត្តិការ៖ "+escape(n.transactionId);
 if(n.receivedDate)result+="\nកាលបរិច្ឆេទ៖ "+escape(n.receivedDate)+(n.receivedTime?" · "+escape(n.receivedTime):"");
 if(n.senderPhone)result+="\nលេខទូរស័ព្ទ៖ "+escape(n.senderPhone);
 if(n.channel==="ACLEDA")result+="\nប្រភពសារ៖ ACLEDA (មិនមែនជាធនាគាររបស់អ្នកផ្ញើដែលបានផ្ទៀងផ្ទាត់)";
 else if(n.channel)result+="\nប្រភេទផ្ទេរ៖ "+escape(n.channel)+" (មិនមែនជាធនាគាររបស់អ្នកផ្ញើដែលបានផ្ទៀងផ្ទាត់)";
 if(n.receiver)result+="\nទទួលនៅ៖ "+escape(n.receiver)+(n.stand?" · STAND "+escape(n.stand):"");
 return result;
}
// Offer a bank register review, never create any accounting record on detection.
// This is limited to parsed bank notices posted in authorized Bank Assistant routes.
// Silently retain structured bank notice metadata for on-demand review.
// This function never starts a task and never writes to Bank Register.
async function newInvoiceRegisterPrompt(m:any,notice:ReturnType<typeof parseNotice>){
 if(!notice.sender||!notice.currency||notice.amount===null||!Number.isFinite(notice.amount)||notice.amount<=0)return {};
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0),mid=Number(m.message_id);
 if(!chat||!Number.isSafeInteger(mid)||mid<=0)return {};
 const {error}=await db().from("bb_bank_new_invoice_review_drafts").upsert({
  source_chat_id:chat,source_thread_id:thread,source_message_id:mid,
  sender_name:notice.sender,transaction_id:notice.transactionId||null,
  amount:notice.amount,currency:notice.currency,bank_channel:notice.channel||null,
  received_date:notice.receivedDate
 },{onConflict:"source_chat_id,source_thread_id,source_message_id",ignoreDuplicates:true});
 if(error)console.warn("Bank notice review metadata capture failed",error.code||"db");
 return {};
}
async function newInvoiceRegisterClick(cb:any,_scope:RouteScope){
 if(!/^bbnew:/i.test(val(cb.data)))return false;
 await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"Send /reviewtransaction in your Bank Assistant topic to get a private review batch.",show_alert:true});
 return true;
}
// Silent bank intake: parse fields locally; do not query customers or send replies.
function bankDraftRow(m:any){
 const raw=val(m.text||m.caption),parsed=raw?parseNotice(raw):null;
 const onlyId=raw.match(/^(?:លេខយោង\s*[:：]?\s*|Trx\.?\s*ID\s*[:：]?\s*)?([0-9]{5,20})$/iu);
 const id=safeNoticeReference(raw,parsed?.transactionId||onlyId?.[1]||"")||null;
 // Unlabelled 9+ digit numeric references in KHQR are stand-like and must
 // go to manual review; never feed them to automatic registration.
 const safeId=parsed?.channel==="KHQR"&&id&&/^[0-9]{9,24}$/.test(id)?null:id;
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0),mid=Number(m.message_id||0);
 if(!chat||!Number.isSafeInteger(mid)||mid<1)return null;
 return {
   source_chat_id:chat,source_thread_id:thread,source_message_id:mid,
   sender_name:parsed?.sender||null,transaction_id:safeId,
   amount:parsed?.amount!=null&&Number.isFinite(parsed.amount)&&parsed.amount>0?parsed.amount:null,
   currency:parsed?.currency||null,bank_channel:parsed?.channel||null,
   received_date:parsed?.receivedDate||null,
   expires_at:new Date(Date.now()+7*24*3600000).toISOString()
 };
}
// An explicit bank review collection is the only source of review candidates.
const bankCollectButtons=(id:string)=>({inline_keyboard:[[
 {text:"📋 Review Now",callback_data:"bbcollect:review:"+id},
 {text:"➕ Continue More",callback_data:"bbcollect:more:"+id}
]]});
function bankCollectSummary(r:any){
 return "🏦 <b>BIG BROTHER — Bank Review Collection</b>\n\n"+
 "📥 Received: <b>"+Number(r.count||r.notice_count||0)+" transaction notices</b>\n"+
 "💵 USD: <b>$"+Number(r.total_usd||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})+"</b>\n"+
 "៛ KHR: <b>៛"+Number(r.total_khr||0).toLocaleString("en-US",{maximumFractionDigits:0})+"</b>\n"+
 (r.latest_sender||r.latest_amount!=null||r.latest_kind?
   "\n🧾 <b>Latest received:</b> "+escape(val(r.latest_sender)||val(r.latest_kind)||"Unidentified payer")+
   (r.latest_currency&&r.latest_amount!=null?" · "+escape(r.latest_currency)+" "+Number(r.latest_amount).toLocaleString("en-US",{maximumFractionDigits:2}):"")+
   (r.latest_transaction_id?"\nReference: <code>"+escape(r.latest_transaction_id)+"</code>":"")+"\n":"")+
 "\nWould you like to review now, or forward more transactions?\n"+
 "<i>Notice amounts only; not yet registered or verified.</i>";
}
async function startBankCollection(m:any){
 if(!await allowed(m.from?.id))return reply(m,"🔒 Only authorized Bank Assistant admins can start transaction reviews.");
 const {data,error}=await db().rpc("bb_bank_session_begin_v1",{
  p_chat:val(m.chat.id),p_thread:Number(m.message_thread_id||0),p_user:val(m.from.id)
 });
 if(error)return reply(m,"⚠️ Unable to start collection: "+escape(error.message.slice(0,160)));
 if(data?.existing)return reply(m,"♻️ Bank review collection already open: <b>"+Number(data.count||0)+" notices</b>.\nForward more, or use /reviewtransaction.");
 return reply(m,"✅ <b>Okay, I'm Ready.</b>\n\n"+
 "Now forward your chosen bank transaction notifications in this topic. I will count them and show two buttons: <b>Review Now</b> and <b>Continue More</b>.\n"+
 "Other chat messages and notices sent before this command are excluded. No registration is automatic.");
}
async function cancelBankCollection(m:any){
 if(!await allowed(m.from?.id))return reply(m,"🔒 Authorized Bank Assistant admin required.");
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0);
 const {data:deleted,error}=await db().from("bb_bank_review_sessions")
  .delete().eq("source_chat_id",chat).eq("source_thread_id",thread)
  .eq("status","collecting").eq("requested_by_telegram_user_id",val(m.from.id))
  .select("notice_count,prompt_message_id");
 if(error)throw error;
 const row=deleted?.[0];
 if(!row)return reply(m,"🏦 No collecting bank session to cancel. An already-started review must be cancelled from its private review screen.");
 if(Number(row.prompt_message_id||0)>0){
  try{await tg("editMessageText",{
   chat_id:chat,message_id:Number(row.prompt_message_id),
   text:"🗑 <b>Bank collection cancelled</b>\n"+
    Number(row.notice_count||0)+" temporary notices discarded. No bank balances changed.",
   parse_mode:"HTML",reply_markup:{inline_keyboard:[]}
  });}catch(_){}
 }
 return reply(m,"🗑 Cancelled this bank collection and discarded <b>"+Number(row.notice_count||0)+"</b> temporary notices. Bank Register and payments are unchanged.");
}
async function updateBankCollectPrompt(m:any,id:string,r:any){
 const chat=val(m.chat.id),thread=Number(m.message_thread_id||0),
 previous=Number(r.prompt_message_id||0),text=bankCollectSummary(r),
 reply_markup=bankCollectButtons(id);
 if(previous>0){
  try{await tg("editMessageText",{chat_id:chat,message_id:previous,text,parse_mode:"HTML",reply_markup});return;}
  catch(_){/* missing/old bot message; send replacement */ }
 }
 const body:Record<string,unknown>={chat_id:chat,text,parse_mode:"HTML",reply_markup};
 if(thread>0)body.message_thread_id=thread;
 try{
  const sent=await tg("sendMessage",body);
  if(sent?.ok&&sent.result?.message_id){
   let update=db().from("bb_bank_review_sessions")
    .update({prompt_message_id:Number(sent.result.message_id)})
    .eq("session_id",id).eq("status","collecting");
   // Replace a stale prompt only if nobody else has updated it.
   update=previous>0?update.eq("prompt_message_id",previous):update.is("prompt_message_id",null);
   const {error}=await update;
   if(error)console.warn("Bank status prompt pointer not saved",error.code||"db");
  }
 }catch(e){console.warn("Bank collection prompt unavailable",e instanceof Error?e.name:"error");}
}
// /replytransaction is read-only, on-demand analysis.
// Bank messages outside /starttransactionsreview never become review candidates.
// Store only the most recent parsed notice for 20 minutes per admin/topic.
async function rememberReadOnlyBankNotice(m:any):Promise<void>{
 const raw=val(m.text||m.caption);
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0),
   user=val(m.from?.id),messageId=Number(m.message_id||0);
 if(!raw||raw.length>4500||!chat||!user||!Number.isSafeInteger(messageId)||messageId<=0)return;
 if(!await allowed(user))return;
 const parsed=parseNotice(raw);
 if(!parsed.sender||!parsed.currency||!Number.isFinite(Number(parsed.amount))||Number(parsed.amount)<=0)return;
 const {error}=await db().rpc("bb_bank_readonly_cache_notice_v1",{
  p_chat:chat,p_thread:thread,p_user:user,p_message_id:messageId,
  p_notice:parsed
 });
 if(error)throw error;
}
async function latestReadOnlyBankNotice(m:any){
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0),
   user=val(m.from?.id),messageId=Number(m.message_id||0);
 if(!chat||!user)return null;
 const {data,error}=await db().from("bb_bank_readonly_last_notice")
   .select("telegram_message_id,notice").eq("telegram_chat_id",chat)
   .eq("telegram_thread_id",thread).eq("telegram_user_id",user)
   .gt("expires_at",new Date().toISOString())
   .lt("telegram_message_id",messageId).maybeSingle();
 if(error)throw error;
 return data?.notice&&data.notice.sender?data.notice:null;
}
async function stageActiveBankNotice(m:any):Promise<void>{
 // Cache both forwarded and pasted bank TEXT; register/review separately.
 await rememberReadOnlyBankNotice(m);
 if(!m.forward_origin&&!m.forward_date&&!m.photo&&!m.document)return;
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0),user=val(m.from?.id);
 const client=db();
 const {data:session,error:lookupError}=await client.from("bb_bank_review_sessions")
 .select("session_id,requested_by_telegram_user_id")
 .eq("source_chat_id",chat).eq("source_thread_id",thread).eq("status","collecting")
 .gt("expires_at",new Date().toISOString()).maybeSingle();
 if(lookupError)throw lookupError;
 if(!session||val(session.requested_by_telegram_user_id)!==user||!await allowed(user))return;
 const row=bankDraftRow(m);if(!row)return;
 const {data,error}=await client.rpc("bb_bank_session_stage_v1",{
  p_session:session.session_id,p_chat:chat,p_thread:thread,p_user:user,
  p_message_id:row.source_message_id,
  p_notice:{sender:row.sender_name,transaction_id:row.transaction_id,amount:row.amount,
   currency:row.currency,received_date:row.received_date,bank_channel:row.bank_channel}
 });
 if(error)throw error;
 if(data?.accepted&&data?.new)await updateBankCollectPrompt(m,session.session_id,{
  ...data,latest_sender:val(row.sender_name).slice(0,65),
  latest_amount:row.amount,latest_currency:row.currency,
  latest_transaction_id:row.transaction_id,
  latest_kind:m.photo?"Image notice":m.document?"Document notice":""
 });
 else if(data?.reason==="limit_reached")await reply(m,"📋 You have collected 100 bank notices. Tap Review Now before forwarding more.");
}
async function bankCollectCallback(cb:any):Promise<boolean>{
 const m=val(cb?.data).match(/^bbcollect:(review|more):([0-9a-f-]{36})$/i);
 if(!m)return false;
 const user=val(cb.from?.id),chat=val(cb.message?.chat?.id);
 if(!await allowed(user)){
  await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"Admin permission required",show_alert:true});return true;
 }
 const {data:s,error}=await db().from("bb_bank_review_sessions")
  .select("*").eq("session_id",m[2]).eq("source_chat_id",chat).maybeSingle();
 if(error||!s||Number(s.prompt_message_id||0)!==Number(cb.message?.message_id||0)){
  await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"This collection is no longer active.",show_alert:true});return true;
 }
 if(user!==val(s.requested_by_telegram_user_id)&&user!==val(s.reviewer_telegram_user_id)){
  await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"Only this session's authorized reviewer can control it.",show_alert:true});return true;
 }
 if(m[1]==="more"){
  await tg("answerCallbackQuery",{callback_query_id:cb.id,
   text:s.status==="collecting"?"Okay! Continue forwarding transactions.":"This collection is closed for review.",
   show_alert:s.status!=="collecting"});return true;
 }
 await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"Preparing your review..."});
 await beginBankTransactionReview({...cb.message,from:cb.from,message_thread_id:Number(s.source_thread_id||0)},null,m[2]);
 return true;
}
// Explicit trigger only: one private reviewer is assigned to every mapped group/topic.
async function beginBankTransactionReview(m:any,_scope:RouteScope|null,sessionId?:string){
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0),user=val(m.from?.id);
 if(!await allowed(user))return reply(m,"🔒 Only an authorized admin can open bank review.");
 if(val(m.chat?.type)==="private")return reply(m,"🏦 Send /reviewtransaction in your mapped Bank Assistant group/topic.");
 let request=db().from("bb_bank_review_sessions").select("*")
  .eq("source_chat_id",chat).eq("source_thread_id",thread).in("status",["collecting","reviewing"]);
 if(sessionId)request=request.eq("session_id",sessionId);
 else request=request.order("started_at",{ascending:false}).limit(1);
 const {data:session,error:sessionError}=await request.maybeSingle();
 if(sessionError)throw sessionError;
 if(!session)return reply(m,"🏦 Start with <code>/starttransactionsreview</code>. Random earlier forwards are not in a review.");
 const {data:r,error}=await db().rpc("bb_bank_session_review_now_v1",{
  p_session:session.session_id,p_chat:chat,p_thread:thread,p_user:user
 });
 if(error)return reply(m,"⚠️ Cannot create review: "+escape(error.message.slice(0,180)));
 if(!r?.ok){
  const reason=val(r?.reason),msg=reason==="empty"?"Forward a bank notification first.":
   reason==="finish_existing_review_first"?"Finish or cancel your existing bank review first.":reason;
  return reply(m,"⚠️ "+escape(msg));
 }
 const count=Number(r.count||0),batch=val(r.batch_id),reviewer=val(r.reviewer);
 const url="https://angsokhey11-cloud.github.io/big-brother-notification-center/bank-transaction-bulk-review.html?batch="+
   encodeURIComponent(batch)+"&v=bank-review-fast-assign-v3-20261107";
 try{
  const result=await tg("sendMessage",{
   chat_id:reviewer,parse_mode:"HTML",
   text:"🏦 <b>Bank Review Ready</b>\n\n📋 <b>"+count+" notices</b> from your explicitly started collection.\n"+
    "Review and approve manually. No automatic registration.",
   reply_markup:{inline_keyboard:[[{text:"📋 Open Bank Review",web_app:{url}}]]}
  });
  if(result?.ok!==true)throw Error("Telegram did not deliver");
  if(Number(session.prompt_message_id||0)>0)try{
   await tg("editMessageText",{
    chat_id:chat,message_id:Number(session.prompt_message_id),
    text:"📋 <b>Collection closed: "+count+" notices sent to personal review.</b>\n"+
      "Start a new collection to forward more after this review.",
    parse_mode:"HTML",reply_markup:{inline_keyboard:[]}
   });
  }catch(_){}
  await reply(m,"✅ Review prepared for <b>"+count+" notices</b>. Open the private Telegram review. No balances registered yet.");
 }catch(e){
  await reply(m,"⚠️ Review saved, but the private link could not be delivered. Ask the mapped reviewer to open the bot, then retry /reviewtransaction.");
 }
}
async function report(m:any,notice:ReturnType<typeof parseNotice>,scope:RouteScope,captureDraft=true){
 const client=db();
 if(!notice.sender)return reply(m,"🔎 <b>មិនអាចកំណត់អតិថិជនបាន</b>"+noticeDetails(notice)+"\nមិនមានឈ្មោះអ្នកផ្ទេរដែលអាចសម្គាល់បាន។");

 const {data:identityRows,error:identityError}=await client.rpc("bb_bank_identity_customer_ids_by_name",{p_name:notice.sender});
 if(identityError)throw identityError;
 const ids=(identityRows||[]).map((x:any)=>x.customer_id).filter(Boolean).slice(0,8);

 if(!ids.length)return reply(m,"🔎 <b>អានប្រតិបត្តិការបានហើយ ប៉ុន្តែមិនទាន់ស្គាល់អតិថិជន</b>"+noticeDetails(notice)+"\n\nមិនទាន់មានឈ្មោះអ្នកផ្ទេរនេះក្នុងបញ្ជីអតិថិជនទេ។ សូមពិនិត្យឈ្មោះ រួចបន្ថែមដោយប្រើ៖\n<code>/bankadd CUSTOMER_ID | SENDER NAME</code>.\n\n🏦 For a NEW Invoice Generator invoice, an admin can review and register this transfer privately.",captureDraft?await newInvoiceRegisterPrompt(m,notice):{});

 let peopleQuery=client.from("customers").select("customer_id,customer_name").in("customer_id",ids);
 if(scope.location_code)peopleQuery=peopleQuery.eq("location_code",scope.location_code);

 const invoicesQuery=client.from("invoices")
   .select("invoice_id,invoice_no,customer_id,currency,outstanding,invoice_date")
   .in("customer_id",ids)
   .gt("outstanding",0)
   .order("invoice_date",{ascending:true})
   .limit(280);

 const duplicatePromise=notice.transactionId
   ? Promise.all([
      client.from("payments").select("payment_id").ilike("transaction_id",notice.transactionId).limit(1),
      client.from("bb_verified_bank_transactions").select("status").ilike("transaction_id",notice.transactionId).limit(1),
      client.from("company_deposits").select("deposit_id").ilike("collection_transaction_id",notice.transactionId).limit(1),
      client.from("bb_cancelled_bank_transaction_ids").select("transaction_id").ilike("transaction_id",notice.transactionId).limit(1)
     ]).then(([pay,reg,dep,cancelled])=>!!(pay.data?.length||reg.data?.length||dep.data?.length||cancelled.data?.length))
   : Promise.resolve(false);

 const [peopleResult,invoicesResult,isDuplicate]=await Promise.all([
   peopleQuery,
   invoicesQuery,
   duplicatePromise
 ]);

 if(peopleResult.error)throw peopleResult.error;
 if(invoicesResult.error)throw invoicesResult.error;

 const people=(peopleResult.data||[]) as Customer[];
 if(!people.length)return reply(m,"🔎 មិនមានអតិថិជនត្រូវនឹងឈ្មោះនេះនៅក្នុងទីតាំងដែលបានអនុញ្ញាតទេ។",captureDraft?await newInvoiceRegisterPrompt(m,notice):{});

 const invoiceRows=(invoicesResult.data||[]) as (Invoice&{customer_id:string,invoice_date?:string})[];
 const invoiceByCustomer=new Map<string,Invoice[]>();
 for(const row of invoiceRows){
   const list=invoiceByCustomer.get(row.customer_id)||[];
   if(list.length<35)list.push(row);
   invoiceByCustomer.set(row.customer_id,list);
 }

 let head=people.length>1?"⚠️ <b>ឈ្មោះអ្នកផ្ទេរនេះត្រូវនឹងអតិថិជនច្រើននាក់</b>":"✅ <b>រកឃើញអតិថិជនដែលអាចត្រូវនឹងឈ្មោះនេះ</b>";
 head+=noticeDetails(notice);

 if(isDuplicate)head+="\n⚠️ <b>លេខប្រតិបត្តិការនេះមានក្នុងប្រវត្តិទូទាត់ ឬបញ្ជីធនាគាររួចហើយ។ សូមពិនិត្យមុនបន្ត។</b>";

 for(const c of people){
  head+="\n\n👤 <b>"+escape(c.customer_name)+"</b> ("+escape(c.customer_id)+")\nផ្គូផ្គងតាមឈ្មោះអ្នកផ្ទេរ";
  const rows=invoiceByCustomer.get(c.customer_id)||[];
  if(!rows.length){head+="\nមិនមានវិក្កយបត្រជំពាក់។ អាចជាការទូទាត់វិក្កយបត្រថ្មី ឬប្រតិបត្តិការផ្សេង។";continue;}
  head+="\nវិក្កយបត្រមិនទាន់ទូទាត់៖ "+rows.length;
  if(notice.currency&&notice.amount!==null&&notice.amount>0){
   const matches=combos(rows,notice.amount,notice.currency);
   if(matches.length){
    head+="\n<b>វិក្កយបត្រជំពាក់ដែលអាចត្រូវនឹងចំនួនទឹកប្រាក់៖</b>";
    for(const group of matches){
      head+="\n• "+group.map(x=>escape(x.invoice_no)+" ("+escape(x.currency)+" "+escape(x.outstanding)+")").join(" + ");
    }
   }else{
    head+="\nរកមិនឃើញវិក្កយបត្រជំពាក់ដែលមានរូបិយប័ណ្ណ និងចំនួនទឹកប្រាក់ត្រូវគ្នាទាំងស្រុងទេ។ អាចជាការបង់មួយផ្នែក ការបង់ឆ្លងរូបិយប័ណ្ណ វិក្កយបត្រថ្មី ឬប្រតិបត្តិការផ្សេង។";
   }
  }else{
   head+="\nមិនទាន់មានចំនួនទឹកប្រាក់ ឬរូបិយប័ណ្ណច្បាស់លាស់ ដូច្នេះមិនទាន់ផ្គូផ្គងវិក្កយបត្រទេ។";
  }
 }

 head+="\n\n<i>នេះគ្រាន់តែជាការសម្គាល់ និងការណែនាំប៉ុណ្ណោះ។ គ្មានការកែប្រែការទូទាត់ ឬវិក្កយបត្រឡើយ។</i>";
 return reply(m,head+"\n\n🏦 New Invoice registration is admin-review-only. Do not use it for A/R or unrelated payments.",captureDraft?await newInvoiceRegisterPrompt(m,notice):{});
}
function whoIsName(text:string){
 const t=val(text).replace(/[?？!។.]+\s*$/u,"").trim();
 // Deliberately scoped to sender identity questions; normal bank forwards
 // and unrelated conversation continue through the existing handlers.
 const patterns=[
  /^(?:who\s+is|who['’]?s|which\s+customer\s+is|identify(?:\s+sender)?)\s+(.+)$/i,
  /^(?:តើ\s*)?(.+?)\s*(?:ជា\s*នរណា|គឺ\s*ជា\s*នរណា|ជា\s*អ្នកណា|គឺ\s*អ្នកណា)$/u,
  /^(?:តើ\s*)?(?:ឈ្មោះ|អ្នកផ្ទេរ|ម្ចាស់គណនី)\s*(.+?)\s*(?:ជា\s*អតិថិជន\s*(?:ណា|មួយណា)|របស់\s*អតិថិជន\s*(?:ណា|មួយណា))$/u,
  /^(?:តើ\s*)?(.+?)\s*(?:ជា\s*អតិថិជន\s*(?:ណា|មួយណា)|របស់\s*អតិថិជន\s*(?:ណា|មួយណា))$/u,
 ];
 for(const pattern of patterns){
  const match=t.match(pattern);
  if(match?.[1])return val(match[1]).replace(/^ឈ្មោះ\s*/u,"").trim();
 }
 return "";
}
async function answerWhoIs(m:any,rawName:string,scope:RouteScope){
 const queried=norm(rawName);
 if(queried.length<2||queried.length>150)return reply(m,"សូមសួរដោយប្រើឈ្មោះអ្នកផ្ទេរ ឧទាហរណ៍៖ <code>Who is KEO LAKHENA?</code> ឬ <code>តើ KEO LAKHENA ជានរណា?</code>");
 const client=db();
 const {data:rows,error}=await client.from("bb_customer_bank_identities")
   .select("customer_id,account_holder_name,alternative_names").eq("active",true).limit(2000);
 if(error)throw error;
 // Identity is attached to a customer, not an individual's verified identity.
 const ids=new Set<string>();
 for(const entry of rows||[]){
  const names=[entry.account_holder_name,...(entry.alternative_names||[])];
  if(names.some((name:string)=>norm(name)===queried))ids.add(entry.customer_id);
 }
 if(!ids.size)return reply(m,"🔎 <b>មិនមានឈ្មោះអ្នកផ្ទេរនេះក្នុងបញ្ជី</b>\nឈ្មោះ៖ "+escape(rawName)+"\nខ្ញុំមិនទាន់មានព័ត៌មានបញ្ជាក់ថាឈ្មោះនេះភ្ជាប់នឹងអតិថិជនណាទេ។\nបើលោកអ្នកស្គាល់អតិថិជន អ្នកគ្រប់គ្រងដែលមានសិទ្ធិអាចបន្ថែមតាម៖\n<code>/bankadd CUSTOMER_ID | SENDER NAME</code>");
 const customerIds=[...ids].slice(0,12);
 let customersQuery=client.from("customers").select("customer_id,customer_name").in("customer_id",customerIds);
 if(scope.location_code)customersQuery=customersQuery.eq("location_code",scope.location_code);
 const {data:customers,error:peopleError}=await customersQuery;
 if(peopleError)throw peopleError;
 if(!customers?.length)return reply(m,"🔎 មិនមានអតិថិជនត្រូវនឹងឈ្មោះនេះនៅក្នុងទីតាំងដែលបានអនុញ្ញាតទេ។");
 let msg=customers.length>1?"⚠️ <b>ឈ្មោះអ្នកផ្ទេរនេះភ្ជាប់នឹងអតិថិជនច្រើននាក់</b>":"🔎 <b>លទ្ធផលស្វែងរកឈ្មោះអ្នកផ្ទេរ</b>";
 msg+="\nឈ្មោះអ្នកផ្ទេរ៖ <b>"+escape(rawName)+"</b>";
 if(ids.size>12)msg+="\nបង្ហាញត្រឹម ១២ លទ្ធផលដំបូង។ សូមពិនិត្យបញ្ជីឈ្មោះអ្នកផ្ទេរសម្រាប់ព័ត៌មានទាំងអស់។";
 for(const c of customers||[]){
  msg+="\n\n👤 <b>"+escape(c.customer_name)+"</b> ("+escape(c.customer_id)+")";
  const {data:open,error:openError}=await client.from("invoices")
    .select("invoice_no,currency,outstanding").eq("customer_id",c.customer_id)
    .gt("outstanding",0).order("invoice_date",{ascending:true}).limit(100);
  if(openError){msg+="\nមិនអាចទាញយកព័ត៌មានបំណុលបាននៅពេលនេះ។";continue;}
  if(!open?.length){msg+="\nមិនមានវិក្កយបត្រជំពាក់។";continue;}
  const totals=new Map<string,number>();
  for(const invoice of open){
    const currency=val(invoice.currency).toUpperCase()||"USD";
    totals.set(currency,(totals.get(currency)||0)+Number(invoice.outstanding||0));
  }
  msg+="\nវិក្កយបត្រមិនទាន់ទូទាត់៖ "+open.length+(open.length===100?" (បង្ហាញអតិបរមា ១០០)":"");
  for(const [currency,total] of totals)msg+="\nសរុប "+escape(currency)+": "+total.toLocaleString("en-US",{maximumFractionDigits:2});
  for(const invoice of open.slice(0,5)){
   msg+="\n• "+escape(invoice.invoice_no)+" — "+escape(invoice.currency)+" "+Number(invoice.outstanding).toLocaleString("en-US",{maximumFractionDigits:2});
  }
  if(open.length>5)msg+="\n...និងវិក្កយបត្រជំពាក់ "+(open.length-5)+" ផ្សេងទៀត។";
 }
 msg+="\n\n<i>ផ្អែកតាមឈ្មោះដែលបានរក្សាទុក និងទិន្នន័យបំណុលបច្ចុប្បន្នប៉ុណ្ណោះ។ មិនមែនជាការផ្ទៀងផ្ទាត់អត្តសញ្ញាណអ្នកផ្ទេរដោយឯករាជ្យទេ។</i>";
 return reply(m,msg);
}
function addCmd(t:string){
 const content=t.replace(/^\/bankadd(?:@\w+)?\s*/i,"");
 const parts=content.split("|").map(x=>x.trim());
 if(parts.length===2&&parts.every(Boolean))return {customer:parts[0],holder:parts[1]};
 // Previous command format is also accepted, but bank and account details
 // are ignored so this feature never learns masked or bank-specific IDs.
 if(parts.length>=3&&parts[0]&&parts[2])return {customer:parts[0],holder:parts[2]};
 return null;
}
function bankAddReplyData(m:any){
 const replyText=val(m?.reply_to_message?.text||m?.reply_to_message?.caption);
 if(!replyText.includes("BB_BANKADD_PROMPT"))return null;
 const parts=val(m?.text||m?.caption).split("|").map(x=>x.trim());
 if(parts.length===2&&parts.every(Boolean))return {customer:parts[0],holder:parts[1]};
 return null;
}
async function setPendingBankAdd(m:any,promptMessageId?:number){
 const userId=val(m?.from?.id),chat=val(m?.chat?.id),thread=Number(m?.message_thread_id||0);
 if(!userId||!chat)return;
 const {error}=await db().from("bb_bank_assistant_pending_actions").upsert({
   telegram_chat_id:chat,
   telegram_thread_id:thread,
   telegram_user_id:userId,
   action:"bankadd",
   expires_at:new Date(Date.now()+5*60*1000).toISOString(),
   created_at:new Date().toISOString(),
   prompt_message_id:Number(promptMessageId||0)||null
 },{onConflict:"telegram_chat_id,telegram_thread_id,telegram_user_id,action"});
 if(error)throw error;
}
async function takePendingBankAdd(m:any){
 const userId=val(m?.from?.id),chat=val(m?.chat?.id),thread=Number(m?.message_thread_id||0);
 if(!userId||!chat)return null;
 const client=db();
 const {data,error}=await client.from("bb_bank_assistant_pending_actions")
   .select("expires_at,prompt_message_id")
   .eq("telegram_chat_id",chat)
   .eq("telegram_thread_id",thread)
   .eq("telegram_user_id",userId)
   .eq("action","bankadd")
   .maybeSingle();
 if(error)throw error;
 if(!data)return null;
 if(new Date(data.expires_at).getTime()<Date.now()){
   await client.from("bb_bank_assistant_pending_actions")
     .delete()
     .eq("telegram_chat_id",chat)
     .eq("telegram_thread_id",thread)
     .eq("telegram_user_id",userId)
     .eq("action","bankadd");
   return null;
 }
 const parts=val(m?.text||m?.caption).split("|").map(x=>x.trim());
 if(parts.length!==2||!parts.every(Boolean))return null;
 await clearReplyMarkup(chat,data.prompt_message_id);
 await client.from("bb_bank_assistant_pending_actions")
   .delete()
   .eq("telegram_chat_id",chat)
   .eq("telegram_thread_id",thread)
   .eq("telegram_user_id",userId)
   .eq("action","bankadd");
 return {customer:parts[0],holder:parts[1]};
}
async function resumeTransactionReplies(m:any){
 const chat=val(m.chat?.id),thread=Number(m.message_thread_id||0);
 const {count,error}=await db().from("bb_bank_assistant_queue")
  .select("queue_id",{count:"exact",head:true})
  .eq("telegram_chat_id",chat).eq("telegram_thread_id",thread);
 if(error)throw error;
 const pending=Number(count||0);
 if(!pending)return reply(m,"✅ No pending bank transaction identity replies in this topic.");
 await reply(m,"▶️ Resuming "+pending+" pending bank transaction identity repl"+(pending===1?"y":"ies")+" in this topic. Messages will be handled in their original order.");
 const task=drainTopicQueue(chat,thread);
 if((globalThis as any).EdgeRuntime?.waitUntil)(globalThis as any).EdgeRuntime.waitUntil(task);
 else await task;
}
async function handle(m:any,scope:RouteScope){
 const t=val(m.text||m.caption);
 if(/^\/replytransaction(?:@\w+)?$/i.test(t)){
  if(!await allowed(m.from?.id))return reply(m,"🔒 Only authorized admins may analyze bank transaction details.");
  const original=m.reply_to_message;
  const txt=val(original?.text||original?.caption);
  // Prefer the exact Telegram message when the command is a reply.
  // If Telegram omitted its quoted text, fall back to this admin's
  // latest bank notice in this group/topic (20 minute expiration).
  const parsed=txt?parseNotice(txt):null;
  const notice=parsed?.sender&&parsed.currency&&Number(parsed.amount)>0
     ?parsed:await latestReadOnlyBankNotice(m);
  if(!notice){
   return reply(m,"🔎 <b>No recent readable bank notification.</b>\n"+
      "Forward or paste the bank transaction text in this topic, then send <code>/replytransaction</code>.\n"+
      "Or use Telegram <b>Reply</b> on the exact bank message. Recent-text memory expires after 20 minutes; images without captions cannot be analyzed.");
  }
  // No bank balance or review draft is created by transaction analysis.
  return report(m,notice,scope,false);
 }
 if(/^\/starttransactionsreview(?:@\w+)?$/i.test(t))return startBankCollection(m);
 if(/^\/canceltransactionsreview(?:@\w+)?$/i.test(t))return cancelBankCollection(m);
 if(/^\/resumetransaction(?:@\w+)?$/i.test(t))return beginBankTransactionReview(m,scope);
 if(/^\/reviewtransaction(?:@\w+)?$/i.test(t))return beginBankTransactionReview(m,scope);
 const bankAddReply=bankAddReplyData(m);
 const pendingBankAdd=bankAddReply?null:await takePendingBankAdd(m);
 if(/^\/(?:help|bankhelp)(?:@\w+)?$/i.test(t))return reply(m,
"🏦 <b>BIG BROTHER — Bank Payment Assistant</b>\n"+
"ខ្ញុំផ្គូផ្គង <b>ឈ្មោះអ្នកផ្ទេរ + ចំនួនទឹកប្រាក់</b> ទៅអតិថិជន និងវិក្កយបត្រជំពាក់។\n\n"+
"<b>ទម្រង់ដែលគាំទ្រ៖</b>\n"+
"• <code>$50 from Ly Sreyleak</code>\n"+
"• <code>50$ from Ly Sreyleak</code>\n"+
"• <code>Received USD 50 from Ly Sreyleak</code>\n"+
"• <code>Ly Sreyleak paid $50</code>\n"+
"• <code>Ly Sreyleak transfer 50 USD</code>\n"+
"• <code>50$ - Ly Sreyleak</code>\n"+
"• ABA PayWay / KHQR notification format\n• ACLEDA Khmer incoming notifications (USD / KHR)\n\n"+
"<b>Transaction ID:</b> មិនចាំបាច់មានទេ។ បើមាន ខ្ញុំនឹងប្រើវាសម្រាប់ពិនិត្យ duplicate។\n"+
"<b>Admin ID check:</b> <code>/checktxn 886444</code> or send <code>886444</code> alone.\n\n"+
"<b>ស្វែងរកឈ្មោះអ្នកផ្ទេរ៖</b>\n"+
"• <code>Who is KEO LAKHENA?</code>\n"+
"• <code>តើ KEO LAKHENA ជានរណា?</code>\n\n"+
"<b>Request sender name mapping:</b>\n"+
"<code>/bankadd CUSTOMER_ID | SENDER NAME</code>\n"+
"ការរក្សាទុកត្រូវការ Admin អនុម័តជាមុន។\n\n"+
"For read-only bank analysis: forward or paste a bank notice then send <code>/replytransaction</code> within 20 minutes (or reply directly to the notice).\nSend <code>/starttransactionsreview</code> to begin a separate manual bank review collection. Only final approval can register a balance."
);
 if(/^\/myid(?:@\w+)?$/i.test(t))return reply(m,
  "🪪 <b>Your Telegram User ID</b>\n<code>"+escape(m.from?.id)+"</code>\n\nSend this ID to an Admin to enable approval rights."
 );
 const askedName=whoIsName(t);
 if(askedName){
   // Customer balances should only be returned to authorized Telegram administrators.
   if(scope.access_mode==="legacy"&&!await allowed(m.from?.id))return reply(m,"មានតែអ្នកគ្រប់គ្រងដែលបានផ្តល់សិទ្ធិប៉ុណ្ណោះដែលអាចសួរព័ត៌មានបំណុលអតិថិជនបាន។");
   return answerWhoIs(m,askedName,scope);
 }
 if(/^\/bankadd(?:@\w+)?\s*$/i.test(t)){
  const sent=await reply(m,
    "BB_BANKADD_PROMPT\n🏦 <b>Request sender mapping</b>\nSend your next message as:\n<code>CUSTOMER_ID | SENDER NAME</code>\n\nExample:\n<code>CUS-0255 | Him Techchong</code>\n\n⏱ Waiting for 5 minutes."
  );
  await setPendingBankAdd(m,Number(sent?.result?.message_id||0));
  return sent;
 }
 if(/^\/bankadd(?:@\w+)?\b/i.test(t)||bankAddReply||pendingBankAdd){
  const data=pendingBankAdd||bankAddReply||addCmd(t);
  if(!data)return reply(m,"ទម្រង់៖ <code>/bankadd CUSTOMER_ID | SENDER NAME</code>");
  const requestedCustomerId=val(data.customer)
    .normalize("NFKC")
    .replace(/[\u200b-\u200d\ufeff]/g,"")
    .replace(/[‐‑‒–—−]/g,"-")
    .replace(/\s+/g,"")
    .toUpperCase();
  const {data:c,error:customerError}=await db().from("customers")
    .select("customer_id,customer_name")
    .eq("customer_id",requestedCustomerId)
    .eq("active",true)
    .maybeSingle();
  if(customerError)throw customerError;
  if(!c)return reply(m,"រកមិនឃើញលេខសម្គាល់អតិថិជន។ សូមពិនិត្យក្នុង Customer Editor។");
  return reply(m,"🏦 <b>សំណើបន្ថែមឈ្មោះអ្នកផ្ទេរ</b>\nអតិថិជន៖ "+escape(c.customer_name)+"\nលេខសម្គាល់អតិថិជន៖ <code>"+escape(c.customer_id)+"</code>\nឈ្មោះម្ចាស់គណនី៖ <code>"+escape(data.holder)+"</code>\n\n⚠️ <b>មិនទាន់បានរក្សាទុកទេ។ ត្រូវការ Admin អនុម័ត។</b>\nឈ្មោះនេះនឹងត្រូវផ្គូផ្គងដោយមិនប្រកាន់ធនាគារ។",{reply_markup:{inline_keyboard:[[{text:"✅ Admin Approve & Save",callback_data:"bbbank:confirm"},{text:"❌ Reject",callback_data:"bbbank:cancel"}]]}});
 }
 // Only inspect forwarded messages or direct slips/text notifications posted inside our dedicated group.
 if(!t){
  if(m.forward_origin||m.forward_date){
   return reply(m,"❌ <b>REJECTED — មិនស្គាល់ទម្រង់សារធនាគារ</b>\nខ្ញុំមិនអាចអានឈ្មោះអ្នកផ្ទេរ ចំនួនទឹកប្រាក់ ឬលេខប្រតិបត្តិការពីសារនេះបានទេ។ សូមបញ្ជូនសារជូនដំណឹងធនាគារដែលមានអក្សរ (Text/Caption)។");
  }
  if(m.photo?.length)return reply(m,"❌ <b>REJECTED — រូបភាពមិនអាចអានដោយកំណែនេះ</b>\nសូមបញ្ជូនសារជូនដំណឹងពីធនាគារជាអក្សរ ឬបន្ថែម Caption។");
  return;
 }
 if(!m.forward_origin&&!m.forward_date&&!/(?:received|transfer|transaction|sender|payer|payment|amount|\$|៛|បានទទួល)/i.test(t))return;
 const notice=parseNotice(t);
 if((m.forward_origin||m.forward_date)&&!notice.sender){
  return reply(m,"❌ <b>REJECTED — មិនស្គាល់ទម្រង់សារធនាគារ</b>"+noticeDetails(notice)+"\n\nខ្ញុំមិនអាចកំណត់ឈ្មោះអ្នកផ្ទេរពីសារនេះបានទេ។ សូមពិនិត្យទម្រង់សារ ឬបន្ថែម Parser សម្រាប់ធនាគារនេះ។");
 }
 return report(m,notice,scope);
}
async function callback(cb:any){
 const m=cb.message,choice=val(cb.data),id=cb.id;
 if(!m||!await allowed(cb.from?.id)){await tg("answerCallbackQuery",{callback_query_id:id,text:"មានតែអ្នកគ្រប់គ្រងដែលបានអនុញ្ញាតប៉ុណ្ណោះដែលអាចរក្សាទុកឈ្មោះអ្នកផ្ទេរ។",show_alert:true});return;}
 if(choice==="bbbank:cancel"){await tg("answerCallbackQuery",{callback_query_id:id,text:"បានបោះបង់។"});return;}
 if(choice!=="bbbank:confirm")return;
 const t=val(m.text);
 const field=(name:string)=>{const rx=new RegExp("^"+name+":\\s*(.+)$","mi");return val(t.match(rx)?.[1]);};
 const customer=field("លេខសម្គាល់អតិថិជន"),holder=field("ឈ្មោះម្ចាស់គណនី");
 if(!customer||!holder||holder.length>140){await tg("answerCallbackQuery",{callback_query_id:id,text:"មិនអាចផ្ទៀងផ្ទាត់ការបញ្ជាក់បានទេ។",show_alert:true});return;}
 const client=db();
 const {data:existing}=await client.from("bb_customer_bank_identities").select("identity_id").eq("customer_id",customer).ilike("account_holder_name",holder).eq("active",true).limit(1);
 if(existing?.length){await tg("answerCallbackQuery",{callback_query_id:id,text:"ឈ្មោះអ្នកផ្ទេរនេះមានរួចហើយ។"});return;}
 const {error}=await client.from("bb_customer_bank_identities").insert({customer_id:customer,bank_name:"ANY",account_holder_name:holder,account_number:null});
 if(error){await tg("answerCallbackQuery",{callback_query_id:id,text:"មិនអាចរក្សាទុកឈ្មោះអ្នកផ្ទេរបានទេ។",show_alert:true});return;}
 await tg("answerCallbackQuery",{callback_query_id:id,text:"បានរក្សាទុកឈ្មោះអ្នកផ្ទេរហើយ។"});
 await tg("editMessageReplyMarkup",{chat_id:m.chat.id,message_id:m.message_id,reply_markup:{inline_keyboard:[]}});
 await reply(m,"✅ បានរក្សាទុកឈ្មោះអ្នកផ្ទេរហើយ។ សារជូនដំណឹងបន្ទាប់អាចផ្គូផ្គងនឹងអតិថិជននេះបាន។");
}

// Private Telegram ID lookup and photo-organizer routing diagnostics.
// All photo organizer actions here are administrative checks only; invoice intake is NOT active.
async function replyToPrivateIdentity(m:any):Promise<boolean>{
 if(val(m?.chat?.type)!=="private"||m.from?.is_bot===true)return false;
 const id=val(m.from?.id),chat=val(m.chat?.id);
 if(!/^[0-9]{5,20}$/.test(id)||id!==chat)return false;
 const t=val(m.text);
 const start=/^\/start(?:@\w+)?(?:\s+\S{1,64})?$/i.test(t);
 const myid=/^\/myid(?:@\w+)?$/i.test(t)||/^(?:id|my id)$/i.test(t);
 const status=/^(?:\/(?:photo|photostatus)(?:@\w+)?|photo|photo status|organizer)$/i.test(t);
 const test=/^(?:\/phototest(?:@\w+)?|photo test)$/i.test(t);
 const help=/^\/help(?:@\w+)?$/i.test(t);
 const review=/^\/review(?:@\w+)?$/i.test(t);
 if(!start&&!myid&&!status&&!test&&!help&&!review)return false;
 if(help){
   await reply(m,
     "🤖 <b>BIG BROTHER — Private Bot Commands</b>\n\n"+
     "👋 <code>/start</code> — Welcome and show my User ID\n"+
     "🪪 <code>/myid</code> — Show my Telegram User ID\n"+
     "🔎 <code>/checktxn 886444</code> — Read-only payment lookup (Admin)\n"+
     "📸 <code>/photo</code> — Check private reviewer and output mappings\n"+
     "🧪 <code>/phototest</code> — Send harmless tests to mapped destinations\n"+
     "📋 <code>/review</code> — Open photo review with two input boxes\n"+
     "✅ <code>/done</code> — Finish collecting forwarded photos\n"+
     "🤖 <code>/retryai</code> — Retry eligible AI exceptions once (may incur API charges)\n"+
     "🗑 <code>/cancel</code> — Discard an unfinished batch\n"+
     "❓ <code>/help</code> — Show this list\n\n"+
     "Note: Private invoice intake works only when enabled in Telegram Manager. Original pictures are preserved; automatic crop and straighten are not connected yet."
   );
   return true;
 }
 if(start||myid){
   const message=(start?"👋 <b>Welcome to BIG BROTHER Bot!</b>\n\n":"")
     +"🪪 <b>Your Telegram User ID</b>\n<code>"+escape(id)+"</code>\n\n"
     +"Tap <code>/</code> beside the message box for available commands, or send <code>/help</code>.\n"
     +"Use <code>/photo</code> to check mapping and <code>/phototest</code> to test delivery.\n\n"
     +"📸 When enabled, forward chosen invoice pictures here, then use /done or wait for the automatic review task. The bot uses original, unaltered pictures for delivery.";
   await reply(m,message);
   return true;
 }
 // Never reveal routing details or trigger delivery tests for unapproved Telegram accounts.
 if(!await allowed(id)){
   await reply(m,"🔒 Private Invoice Photo Organizer settings are available only to an authorized BIG BROTHER Telegram administrator.");
   return true;
 }
 if(review){
   await reply(m,
     "📸 <b>BIG BROTHER — Invoice Review</b>\n\n"+
     "Tap below to open the one-photo review screen with <b>Invoice Date</b> and <b>Invoice Number</b> boxes, plus <b>Save &amp; Next</b>.\n\n"+
     "If you have already forwarded your chosen photos, tap below to review them. If no batch is pending, the Mini App offers a harmless layout preview.",
     {reply_markup:{inline_keyboard:[[{text:"📸 Open Invoice Review",web_app:{url:"https://angsokhey11-cloud.github.io/big-brother-notification-center/invoice-photo-review.html?v=gemini-pilot-20261203"}}]]}}
   );
   return true;
 }
 const client=db();
 const {data:route,error:routeError}=await client.from("bb_invoice_photo_routes")
   .select("route_id,route_label,active,source_chat_id,source_thread_id,reviewer_telegram_user_id,review_mode,intake_mode")
   .eq("source_chat_id",id).eq("reviewer_telegram_user_id",id).eq("intake_mode","private_forward_only")
   .limit(1).maybeSingle();
 if(routeError)throw routeError;
 if(!route){
   await reply(m,"📸 <b>Invoice Photo Organizer</b>\nYour Telegram account is authorized, but you have no matching private review route yet.\nConfigure your private reviewer account in Telegram Manager → Invoice Photo Organizer.");
   return true;
 }
 const {data:outputs,error:destError}=await client.from("bb_invoice_photo_destinations")
   .select("destination_label,telegram_chat_id,telegram_thread_id,active")
   .eq("route_id",route.route_id).order("destination_id");
 if(destError)throw destError;
 const activeOutputs=(outputs||[]).filter((x:any)=>x.active===true);
 const privateOutput=activeOutputs.some((x:any)=>val(x.telegram_chat_id)===id&&Number(x.telegram_thread_id||0)===0);
 const groupOutputs=activeOutputs.filter((x:any)=>val(x.telegram_chat_id).startsWith("-"));
 const authorized=route.reviewer_telegram_user_id===id&&route.source_chat_id===id&&route.review_mode==="manual_all"&&route.intake_mode==="private_forward_only"&&Number(route.source_thread_id)===0;
 if(test){
   if(!authorized||!groupOutputs.length||!privateOutput){
     await reply(m,"⚠️ The private review mapping or required destinations are incomplete. Send <code>PHOTO</code> to see the setup.");
     return true;
   }
   const results:string[]=[];
   for(const target of activeOutputs){
     const dest:Record<string,unknown>={
       chat_id:target.telegram_chat_id,
       text:"✅ BIG BROTHER — Invoice Photo Organizer\nTest delivery from your mapped private reviewer.\nDestination: "+val(target.destination_label)+"\nThis is a routing test only. No invoice images or accounting records were shared."
     };
     if(Number(target.telegram_thread_id)>0)dest.message_thread_id=Number(target.telegram_thread_id);
     try{
       const res=await tg("sendMessage",dest);
       if(res?.ok!==true)throw Error("Telegram destination rejected test");
       results.push("✅ "+escape(val(target.destination_label)));
     }catch(err){
       results.push("❌ "+escape(val(target.destination_label))+" — unable to deliver");
     }
   }
   await reply(m,"📸 <b>Photo Organizer — Delivery Test</b>\n"+results.join("\n")+"\n\nThis was a harmless routing test. Private photo review and original-image album delivery work only when intake is enabled in Telegram Manager.");
   return true;
 }
 const lines=[
   "📸 <b>BIG BROTHER — Invoice Photo Organizer</b>",
   "👤 Private reviewer linked: "+(authorized?"✅ Yes":"❌ Invalid"),
   "🔐 Reviewer ID: <code>"+escape(id)+"</code>",
   "📥 Input: Private forwarded photos only",
   "📝 Every invoice requires manual number + date approval",
   "📤 Group/topic destinations: "+groupOutputs.length,
   "📩 Your private output: "+(privateOutput?"✅ Mapped":"❌ Not mapped"),
   "⚙️ Private intake: "+(route.active?"✅ Enabled (original-image delivery)":"⏸ Paused"),
   "",
   "<b>Output mappings</b>"
 ];
 for(const output of activeOutputs.slice(0,15)){
   lines.push("• "+escape(val(output.destination_label))+(Number(output.telegram_thread_id)>0?" (topic)":""));
 }
 if(!activeOutputs.length)lines.push("No enabled destinations");
 lines.push("","Use <code>/phototest</code> to test delivery of a harmless message to mapped destinations.",
   "🧾 When enabled, forward selected invoice photos privately. Use /done or wait for an automatic review task. After checking each photo, approve delivery. The current mode sends the original images without automatic crop/deskew.");
 await reply(m,lines.join("\n"));
 return true;
}
// The photo organizer listens ONLY to forwarded photos in the explicitly mapped private chat.
// Groups remain outgoing destinations, never scanned or queued.
async function invoicePhotoApproveCallback(cb:any):Promise<boolean>{
 const m=val(cb?.data).match(/^bbpic:([0-9a-f-]{36}):([0-9]{13})$/i);
 if(!m)return false;
 const user=val(cb.from?.id);
 if(cb.message?.chat?.type!=="private"||val(cb.message?.chat?.id)!==user||cb.from?.is_bot===true||!await allowed(user)){
  await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"Private reviewer only.",show_alert:true});return true;
 }
 const {data,error}=await db().rpc("bb_invoice_photo_quick_approve_v1",{p_batch:m[1],p_reviewer:user,p_notice_ms:Number(m[2])});
 if(error||!data?.ok){await tg("answerCallbackQuery",{callback_query_id:cb.id,text:val(data?.reason)||"Approval unavailable. Open Review Pictures.",show_alert:true});return true;}
 await tg("answerCallbackQuery",{callback_query_id:cb.id,text:"Delivery queued"});
 await tg("editMessageReplyMarkup",{chat_id:user,message_id:cb.message.message_id,reply_markup:{inline_keyboard:[]}}).catch(()=>{});
 await tg("sendMessage",{chat_id:user,text:"✅ "+Number(data.count)+" invoice pictures approved. Delivery is queued in sorted albums; no need to keep a review window open."});
 return true;
}

async function invoicePhotoPrivate(m:any):Promise<boolean>{
 if(val(m?.chat?.type)!=="private"||m.from?.is_bot===true||val(m.chat?.id)!==val(m.from?.id))return false;
 const user=val(m.from?.id),txt=val(m.text);
 const cmdDone=/^\/done(?:@\w+)?$/i.test(txt);
 const cmdCancel=/^\/cancel(?:@\w+)?$/i.test(txt);
 const cmdRetryAI=/^\/retryai(?:@\w+)?$/i.test(txt);
 const forwardedPicture=Array.isArray(m.photo)&&m.photo.length>0&&!!(m.forward_origin||m.forward_date);
 if(!cmdDone&&!cmdCancel&&!cmdRetryAI&&!forwardedPicture)return false;
 if(!await allowed(user))return false;
 const client=db();
 const {data:route,error}=await client.from("bb_invoice_photo_routes").select("route_id,route_label").eq("source_chat_id",user)
   .eq("reviewer_telegram_user_id",user).eq("source_thread_id",0).eq("active",true)
   .eq("intake_mode","private_forward_only").eq("review_mode","manual_all").maybeSingle();
 if(error)throw error;
 if(!route){
   await reply(m,"📸 Invoice Photo Organizer intake is not enabled yet. Check your private reviewer mapping in Telegram Manager.");
   return true;
 }
 if(cmdRetryAI){
   const {data,error:e}=await client.rpc("bb_invoice_photo_retry_ai",{p_reviewer:user,p_route_id:route.route_id});
   if(e)throw e;
   if(!data?.ok){await reply(m,"🤖 "+escape(val(data?.reason)||"No eligible pictures."));return true;}
   await reply(m,"🤖 <b>"+Number(data.count)+" AI exceptions requeued.</b>\n"+Number(data.kept)+" successful pictures preserved. Retry may incur new API charges. Each eligible picture can be retried once. I will send the updated private summary when finished.");
   return true;
 }
 if(forwardedPicture){
   const photo=m.photo[m.photo.length-1];
   const {data,error:err}=await client.rpc("bb_invoice_photo_receive",{
      p_reviewer:user,p_message_id:Number(m.message_id),p_file_id:val(photo.file_id),p_file_unique_id:val(photo.file_unique_id)||null
   });
   if(err)throw err;
   if(data?.duplicate_reason==="same_telegram_picture"){
     await reply(m,"♻️ <b>Duplicate picture skipped.</b>\nReason: This exact Telegram picture already exists in the current collection.\nOriginal message: "+escape(val(data.retained_message_id))+"\nThe original copy is kept; this picture will not be delivered twice.");
     return true;
   }
   if(data?.batch_full){
     await reply(m,"📸 <b>Collection full (150 pictures).</b>\nThis picture was not added. Send /done to finish the current collection, then forward this picture in a new batch.");
     return true;
   }
   if(data?.first&&!data?.duplicate)await reply(m,"📥 <b>Invoice pictures received privately.</b>\nForward the rest of your chosen invoice pictures here.\nTap <code>/done</code> when finished, or wait for the automatic review task.\nNo photos have been sent to any group.");
   return true;
 }
 if(cmdCancel){
   const {data:rows,error:e}=await client.from("bb_invoice_photo_review_batches").select("batch_id,status")
    .eq("reviewer_telegram_user_id",user).eq("route_id",route.route_id).in("status",["collecting","awaiting_review"]).limit(10);
   if(e)throw e;
   for(const row of rows||[]){
    const {error:d}=await client.from("bb_invoice_photo_review_batches").delete().eq("batch_id",row.batch_id)
       .in("status",["collecting","awaiting_review"]);
    if(d)throw d;
   }
   await reply(m,"🗑 Temporary invoice photo review "+(rows?.length?"batch discarded.":"queue is already empty.")+"\nNo pictures were posted to your group.");
   return true;
 }
 if(cmdDone){
   const {data,error:e}=await client.rpc("bb_invoice_photo_close",{p_reviewer:user});
   if(e)throw e;
   if(!data?.ok){
     await reply(m,"📸 "+escape(val(data?.reason)||"No forwarded invoice photos to review."));
     return true;
   }
   if(data.vision_mode==="pilot"){
     await reply(m,"🤖 <b>"+Number(data.count)+" invoice pictures queued for Gemini Vision.</b>\nThe bot will recognize dates/numbers, improve original pictures and notify you when the batch summary is ready. Only exceptions need individual review. Nothing has been delivered yet.");
     return true;
   }
   const {error:markError}=await client.from("bb_invoice_photo_review_batches").update({review_notice_sent_at:new Date().toISOString()}).eq("batch_id",data.batch_id);
   if(markError)throw markError;
   await reply(m,"✅ <b>"+Number(data.count)+" invoice pictures ready for review</b>\nTap below, check both boxes for every invoice, then approve sending to your mapped destinations.",
     {reply_markup:{inline_keyboard:[[{text:"📋 Open Invoice Review",web_app:{url:"https://angsokhey11-cloud.github.io/big-brother-notification-center/invoice-photo-review.html?v=gemini-pilot-20261203"}}]]}});
   return true;
 }
 return false;
}


// Read-only BIG BROTHER transaction detector. Admins only; no financial writes.
// Standalone numeric IDs, or explicit /checktxn ID, never forwarded notices.
// Display-only date: YYYY-MM-DD -> DD-Mmm-YYYY. Preserve storage and form input.
function bbShownDate(input:unknown){
 const str=val(input);
 const m=str.match(/^(\d{4})-(\d{2})-(\d{2})(?=$|T|\s)/);
 if(!m)return str||"-";
 const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
 const month=Number(m[2]),day=Number(m[3]);
 if(month<1||month>12||day<1||day>31)return str;
 return m[3]+"-"+months[month-1]+"-"+m[1];
}

async function bbTransactionDetect(m:any):Promise<boolean>{
 if(!m?.chat?.id || m?.from?.is_bot || m.forward_origin || m.forward_date)return false;
 const t=val(m.text),cmd=t.match(/^\/checktxn(?:@\w+)?(?:\s+(\S+))?\s*$/i);
 if(!cmd && !/^[0-9]{5,20}$/.test(t))return false;
 const tx=val(cmd?cmd[1]:t).toUpperCase();
 const privateChat=val(m.chat.type)==="private"&&val(m.from?.id)===val(m.chat.id);
 if(!privateChat){
   const route=await bankScope(m);
   if(!route)return false;
 }
 if(!await allowed(m.from?.id)){
   await reply(m,"🔒 Bank transaction lookup is available to authorized Telegram admins only.");
   return true;
 }
 if(!/^[A-Z0-9-]{4,32}$/.test(tx)){
   await reply(m,"🔎 Enter <code>/checktxn 886444</code> or just <code>886444</code>.");
   return true;
 }
 const client=db();
 const queries=[
   client.from("payments").select("payment_id,invoice_id,invoice_no_snapshot,payment_date,customer_id,customer_name_snapshot,payment_method,bank_payment,bank_reference,location_code,currency,amount,payment_source,entered_by_name_snapshot").eq("transaction_id",tx).limit(10),
   client.from("bb_verified_bank_transactions").select("customer_id,amount,currency,bank_name,status,received_date,used_payment_id,payer_name").eq("transaction_id",tx).limit(10),
   client.from("bb_bank_balance_snapshot").select("customer_id,currency,original_amount,used_amount,remaining_amount,status").eq("transaction_id",tx).limit(10),
   client.from("bb_bank_balance_allocations").select("payment_id,applied_bank_amount,invoice_currency,reversed_at").eq("transaction_id",tx).limit(16),
   client.from("ar_payment_requests").select("request_id,customer_name_snapshot,customer_id,status,payment_id,request_date").eq("transaction_id",tx).limit(10),
   client.from("bb_bank_new_invoice_review_drafts").select("amount,currency,received_date,status,review_decision").or("transaction_id.eq."+tx+",registered_transaction_id.eq."+tx).limit(10),
   client.from("bb_cancelled_bank_transaction_ids").select("transaction_id,cancelled_at").eq("transaction_id",tx).limit(2),
   client.from("purchase_payments").select("purchase_payment_id,client_name_snapshot,amount,currency,payment_date").eq("transaction_id",tx).limit(10)
 ];
 const responses:any[]=await Promise.all(queries);
 if(responses.some(x=>x.error)){
   console.error("Bank transaction lookup unavailable",responses.map((x,i)=>x.error?i:-1).filter(x=>x>=0));
   await reply(m,"⚠️ Lookup temporarily unavailable. No payment records were changed.");
   return true;
 }
 const [payments,banks,balances,allocations,requests,drafts,cancelled,purchases]:any[][]=responses.map(x=>x.data||[]);
 const fm=(n:any,c:any)=>escape(val(c)||"USD")+" "+Number(n||0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});
 const lines=["🔎 <b>BIG BROTHER — Bank Transaction Check</b>","ID: <code>"+escape(tx)+"</code>"];
 if(!responses.some(x=>x.data?.length)){
   lines.push("","⚪ Not found in BIG BROTHER Cloud payment/bank registers.","<i>This does not confirm whether an actual bank transfer exists.</i>");
   await reply(m,lines.join("\n"));return true;
 }
 const customerIds=new Set<string>();
 for(const p of payments){
   if(p.customer_id)customerIds.add(val(p.customer_id));
   lines.push("","💵 <b>"+(val(p.payment_source).toLowerCase()==="receivable"?"Receivable Clear":"Invoice / Other Payment")+"</b>",
     "Customer: "+escape(p.customer_name_snapshot||p.customer_id||"-"),
     "Amount: <b>"+fm(p.amount,p.currency)+"</b> · "+escape(p.bank_payment||p.payment_method||"-"),
     "Invoice: <code>"+escape(p.invoice_no_snapshot||"-")+"</code> · Payment: <code>"+escape(p.payment_id)+"</code>",
     "Payment date: "+escape(bbShownDate(p.payment_date))+" · Location: "+escape(p.location_code||"-"));
   if(p.bank_reference){
     lines.push("Reference: "+escape(val(p.bank_reference).slice(0,150)));
     const stated=val(p.bank_reference).match(/\$\s*([\d,]+(?:\.\d{1,2})?)/);
     if(stated && val(p.currency).toUpperCase()==="USD"){
       const num=Number(stated[1].replace(/,/g,""));
       if(Number.isFinite(num)&&Math.abs(num-Number(p.amount||0))>=0.01)
         lines.push("⚠️ Reference says $"+num.toFixed(2)+" but registered payment is "+fm(p.amount,p.currency));
     }
   }
 }
 if(payments.length){
   const invoiceIds=[...new Set(payments.map(p=>val(p.invoice_id)).filter(Boolean))].slice(0,10);
   if(invoiceIds.length){
     const {data,error}=await client.from("invoices").select("invoice_id,invoice_no,invoice_date,status,outstanding,currency").in("invoice_id",invoiceIds);
     if(!error)for(const inv of data||[])lines.push("Invoice "+escape(inv.invoice_no)+
       "\n📅 <b>Original invoice date: "+escape(bbShownDate(inv.invoice_date))+"</b>"+
       "\nStatus: "+escape(inv.status||"-")+" · Outstanding "+fm(inv.outstanding,inv.currency));
   }
 }
 for(const b of banks){
   if(b.customer_id)customerIds.add(val(b.customer_id));
   lines.push("","🏦 <b>Bank Register</b>: "+fm(b.amount,b.currency),
     "Customer ID: "+escape(b.customer_id||"-")+" · Status: "+escape(b.status||"-"),
     "Received: "+escape(bbShownDate(b.received_date))+(b.used_payment_id?" · Linked payment: "+escape(b.used_payment_id):""));
 }
 for(const b of balances){
   if(b.customer_id)customerIds.add(val(b.customer_id));
   lines.push("","💼 Bank balance: Original "+fm(b.original_amount,b.currency)+" · Used "+fm(b.used_amount,b.currency),
     "Remaining: "+fm(b.remaining_amount,b.currency)+" · "+escape(b.status||"-"));
 }
 if(allocations.length)lines.push("","🔗 Linked bank balance allocations: "+allocations.length+" (not automatically duplicate transactions)");
 for(const r of requests.slice(0,5)){
   if(r.customer_id)customerIds.add(val(r.customer_id));
   lines.push("","📝 A/R request "+escape(r.request_id||"-")+" · "+escape(r.status||"-"),"Customer: "+escape(r.customer_name_snapshot||r.customer_id||"-"));
 }
 if(drafts.length)lines.push("","📋 Bank review tasks: "+drafts.length+" ("+drafts.slice(0,3).map(x=>escape(x.status||"-")).join(", ")+")");
 if(cancelled.length)lines.push("","🚫 <b>Transaction ID is marked cancelled.</b>");
 for(const p of purchases.slice(0,5))lines.push("","🧾 Purchase payment "+escape(p.purchase_payment_id)+" · "+fm(p.amount,p.currency),"Supplier: "+escape(p.client_name_snapshot||"-"));
 if(payments.length+purchases.length>1||customerIds.size>1)
   lines.push("","🚨 <b>Multiple uses/customers detected.</b> Verify whether this ID was submitted more than once.");
 else if(payments.length||banks.length)
   lines.push("","✅ <b>Already registered in BIG BROTHER.</b> Do not enter it again without checking the original payment.");
 else lines.push("","⚠️ A related pending/cancelled record exists; do not assume this ID is unused.");
 lines.push("","<i>Read-only Cloud lookup. No changes or bank verification.</i>");
 await reply(m,lines.join("\n"));
 return true;
}

function queueableNotice(m:any){
 const t=val(m?.text||m?.caption);
 // Slash commands always route to command handlers, never bank-notice ingestion.
 if(/^\//.test(t))return false;
 if(/^\/(?:reviewtransaction|resumetransaction)(?:@\w+)?$/i.test(t))return false;
 if(/^\/bank(?:help|add)\b/i.test(t)||whoIsName(t))return false;
 // Forwarded bank notices are silently staged until the administrator requests batch review.
 if(m?.forward_origin||m?.forward_date||Array.isArray(m?.photo)&&m.photo.length>0||m?.document)return true;
 if(!t)return false;
 return /(?:received|transfer|transaction|sender|payer|payment|amount|\$|៛|paid\s+by|Trx\.?\s*ID|បានទទួល)/i.test(t);
}
async function enqueueNotice(updateId:number,m:any){
 const client=db();
 const {error}=await client.from("bb_bank_assistant_queue").upsert({
   telegram_update_id:updateId,
   telegram_chat_id:val(m.chat?.id),
   telegram_thread_id:Number(m.message_thread_id||0),
   telegram_message_id:Number(m.message_id||0),
   payload:m
 },{onConflict:"telegram_update_id",ignoreDuplicates:true});
 if(error)throw error;
}
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function drainTopicQueue(chat:string,thread:number):Promise<boolean>{
 const client=db(),owner=crypto.randomUUID();
 let acquired=false;
 for(let attempt=0;attempt<90;attempt++){
   const {data,error}=await client.rpc("bb_bank_assistant_try_lock",{
     p_chat:chat,p_thread:thread,p_owner:owner,p_seconds:45
   });
   if(error)throw error;
   if(data===true){acquired=true;break;}
   await sleep(150);
 }
 if(!acquired)return false;
 try{
   // One bulk intake pass. No DB lookup or Telegram reply per forwarded notice.
   const {data:rows,error:loadError}=await client.from("bb_bank_assistant_queue")
     .select("queue_id,payload").eq("telegram_chat_id",chat)
     .eq("telegram_thread_id",thread).lt("attempts",3)
     .order("queue_id",{ascending:true}).limit(100);
   if(loadError)throw loadError;
   if(!rows?.length)return true;
   const drafts:any[]=[];
   for(const entry of rows){
     const m=entry.payload;
     if(val(m?.chat?.id)!==chat||Number(m?.message_thread_id||0)!==thread)continue;
     const row=bankDraftRow(m);
     if(row)drafts.push(row);
   }
   if(drafts.length){
     const {error:insertError}=await client.from("bb_bank_new_invoice_review_drafts")
       .upsert(drafts,{onConflict:"source_chat_id,source_thread_id,source_message_id",
         ignoreDuplicates:true});
     if(insertError)throw insertError;
   }
   const {error:removeError}=await client.from("bb_bank_assistant_queue")
     .delete().in("queue_id",rows.map((r:any)=>r.queue_id));
   if(removeError)throw removeError;
   return true;
 }finally{
   // PostgrestBuilder is PromiseLike: it cannot be chained with .catch().
   try{
     const {error:unlockError}=await client.rpc("bb_bank_assistant_unlock",{
       p_chat:chat,p_thread:thread,p_owner:owner
     });
     if(unlockError)console.warn("Bank queue unlock failed",unlockError.code||"rpc");
   }catch(error){
     console.warn("Bank queue unlock request failed",error instanceof Error?error.name:"error");
   }
 }
}
// V3 private Staff Assistant handoff: do not persist incoming updates.
// Group bank topics and invoice photo-review callbacks stay on original handlers.
async function forwardPrivateStaffV3(update:any,webhookSecret:string):Promise<boolean>{
 const cb=update?.callback_query,m=cb?.message||update?.message;
 if(!m||val(m.chat?.type)!=="private"||val(m.chat?.id)!==val(cb?.from?.id||m.from?.id))return false;
 if(cb&&!val(cb.data).startsWith("v3:"))return false;
 if(!cb){
  if(!val(m.text)||m.photo||m.document||m.video)return false;
  if(/^\/(?:myid|help|photo|photostatus|phototest|review|done|cancel|reviewtransaction|resumetransaction|checktxn|bankhelp|bankadd)(?:@\w+)?\b/i.test(val(m.text)))return false;
 }
 try{
  const endpoint=(Deno.env.get("SUPABASE_URL")||"")+"/functions/v1/bb-staff-assistant-v3";
  const service=Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")||"";
  if(!service)return false;
  const response=await fetch(endpoint,{method:"POST",headers:{"content-type":"application/json","authorization":"Bearer "+service,"apikey":service,"x-bb-forwarded-secret":webhookSecret},body:JSON.stringify(update)});
  if(!response.ok){console.warn("Private Staff V3 handoff failed:",response.status);return false;}
  const result=await response.json();
  return result?.handled===true;
 }catch(_){console.warn("Private Staff V3 handoff unavailable");return false;}
}
Deno.serve(async(req:Request)=>{
 if(req.method!=="POST")return new Response("Method not allowed",{status:405});
 if(!token())return new Response("Bot not configured",{status:503});
 const {data:cfg,error}=await db().from("bb_telegram_inbound_config").select("secret").eq("config_key","telegram_main").maybeSingle();
 if(error||!cfg?.secret)return new Response("Webhook not configured",{status:503});
 if(val(req.headers.get("X-Telegram-Bot-Api-Secret-Token"))!==cfg.secret)return new Response("Unauthorized",{status:401});
 try{
  try{await ensureTelegramCommands();}catch(e){console.warn("Telegram command menu setup failed",e instanceof Error?e.message:"error");}
  const u=await req.json(),m=u.message;
  if(u?.bb_queue_recovery===true){
   // Old unscoped queue recovery is intentionally disabled in explicit-session mode.
   // Only /starttransactionsreview can create new review candidates.
   return Response.json({ok:true,mode:"explicit_collection_only",pending_topics:0});
  }
  if(m){
    // Route discovery works before any Bank Assistant group/topic mapping exists.
    if(await replyGroupAndTopicIds(m))return Response.json({ok:true});
    if(await bbTransactionDetect(m))return Response.json({ok:true});
    if(await forwardPrivateStaffV3(u,cfg.secret))return Response.json({ok:true});
    // Reply privately and stop; mapped group Bank Assistant handling remains untouched.
    if(await replyToPrivateIdentity(m))return Response.json({ok:true});
    if(m.chat?.type==="private"&&val(m.chat.id)===val(m.from?.id)&&
     /^\/reviewtransaction(?:@\w+)?$/i.test(val(m.text))){
      await beginBankTransactionReview(m,null);
      return Response.json({ok:true});
    }
    if(await invoicePhotoPrivate(m))return Response.json({ok:true});
    const scope=await bankScope(m);
    if(scope){
      if(await scopeAllows(m,scope)){
        if(queueableNotice(m)){
          // Messages outside an explicit session create no review candidates.
          await stageActiveBankNotice(m);
        }else{
          await handle(m,scope);
        }
      }else if(val(m.text).startsWith("/bankhelp")||val(m.text).startsWith("/bankadd")){
        await reply(m,"⛔ អ្នកមិនទាន់មានសិទ្ធិប្រើ Assistant ក្នុងក្រុមនេះទេ។ សូមទាក់ទង Admin។");
      }
    }
  }
  if(u.callback_query){
    if(await invoicePhotoApproveCallback(u.callback_query))return Response.json({ok:true});
    if(await forwardPrivateStaffV3(u,cfg.secret))return Response.json({ok:true});
    const scope=await bankScope(u.callback_query.message);
    if(scope&&await scopeAllows({from:u.callback_query.from},scope)){
      if(!await bankCollectCallback(u.callback_query)){
       if(!await newInvoiceRegisterClick(u.callback_query,scope))await callback(u.callback_query);
      }
    }
  }
  return Response.json({ok:true});
 }catch(e){console.error("Incoming Telegram handling failed", e instanceof Error?e.name:"error");return Response.json({ok:false},{status:500});}
});