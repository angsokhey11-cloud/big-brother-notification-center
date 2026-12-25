/* Location-based Telegram topic manager; legacy staff routes remain unchanged. */
(function(){
 const endpoint=SUPABASE_URL+'/functions/v1/bb-location-telegram-routing';
 let data={locations:[],routes:[]};
 async function call(body){await ensureSession();const request=()=>fetch(endpoint,{method:'POST',headers:{apikey:SUPABASE_KEY,Authorization:'Bearer '+session.access_token,'Content-Type':'application/json'},body:JSON.stringify(body)});let r=await request();if(r.status===401){await refreshSession();r=await request()}return parseResponse(r)}
 const page=document.createElement('section');page.className='page';page.id='page-locationRouting';page.innerHTML='<div class="panel section-card"><div class="section-head"><div><p class="eyebrow">LOCATION-BASED ROUTING</p><h2>Location Telegram Topics</h2><p>Link each existing location to a different Telegram topic for each report type. Staff routing stays unchanged.</p></div><button class="btn secondary" id="locRefresh">Refresh</button></div><form id="locForm" class="form-grid"><label>Existing Location<select id="locCode" required></select></label><label>Notification Type<select id="locType"><option value="STOCK_ALLOCATION">Stock Allocation</option><option value="STOCK">Stock & Calculator</option><option value="AR">Receivable</option><option value="DELIVERY">Delivery</option><option value="DAILY_CASH_COLLECTION">Daily Sale Cash Collection</option><option value="DAILY_SALES">Daily Sales</option><option value="OVERDUE">Overdue</option></select></label><label>Group Chat ID<input id="locChat" required placeholder="-100..." inputmode="text"></label><label>Topic ID<input id="locThread" placeholder="Forum topic number" inputmode="numeric"></label><label>Topic Label<input id="locLabel" placeholder="Report and location"></label><label><input type="checkbox" id="locActive" checked> Active</label><div><button class="btn primary" type="submit">Save Location Route</button></div></form><p class="hint" id="cashHint" hidden>Closing receipts only. Enter a negative Telegram group ID and the cash collection topic ID. Leave Topic ID blank only for the main group. No stock topic will be used.</p><p id="locStatus" class="hint"></p><div id="locList"></div></div></section>';
 document.querySelector('main')?.appendChild(page);
 const nav=document.querySelector('.nav-item[data-page="staff"]');if(nav){const btn=nav.cloneNode(true);btn.dataset.page='locationRouting';btn.classList.remove('active');btn.textContent='Location Telegram Topics';nav.after(btn);btn.addEventListener('click',()=>{document.querySelectorAll('.nav-item').forEach(x=>x.classList.toggle('active',x===btn));document.querySelectorAll('.page').forEach(x=>x.classList.toggle('active',x===page));pageTitle.textContent='Location Telegram Topics';location.hash='locationRouting';load()})}
 function el(id){return document.getElementById(id)}
 const cash='DAILY_CASH_COLLECTION';
 function typeName(type){return type===cash?'Daily Sale Cash Collection':type}
 function fillRoute(){
   const type=el('locType').value;
   const r=data.routes.find(x=>x.location_code===el('locCode').value&&x.notification_type===type);
   el('cashHint').hidden=type!==cash;
   el('locChat').value=r?.telegram_chat_id??'';
   el('locThread').value=r?.telegram_thread_id??'';
   el('locLabel').value=r?.topic_label??'';
   el('locActive').checked=r?.active??true;
   el('locStatus').textContent='';
 }
 el('locType').onchange=el('locCode').onchange=fillRoute;
 function render(){const saved=el('locCode').value;el('locCode').innerHTML=data.locations.filter(x=>x.active).map(x=>'<option value="'+escapeHtml(x.location_code)+'">'+escapeHtml(x.location_name)+' ('+escapeHtml(x.location_code)+')</option>').join('');if(data.locations.some(l=>l.active&&l.location_code===saved))el('locCode').value=saved;fillRoute();el('locList').innerHTML='<h3>Configured Location Routes</h3>'+(data.routes.length?data.routes.map((r,i)=>'<div class="rule-row"><div><strong>'+escapeHtml(data.locations.find(x=>x.location_code===r.location_code)?.location_name||r.location_code)+' — '+escapeHtml(typeName(r.notification_type))+'</strong><small>'+escapeHtml(r.topic_label||'')+' · Topic '+escapeHtml(r.telegram_thread_id||'Main group')+' · '+(r.active?'Active':'Inactive')+'</small></div><div><button type="button" class="btn secondary" data-edit="'+i+'">Edit</button> <button type="button" class="btn secondary" data-test="'+i+'">Test</button></div></div>').join(''):'<p>No routes configured yet.</p>')}
 async function load(){try{el('locStatus').textContent='Loading…';data=await call({action:'bootstrap'});render();el('locStatus').textContent=''}catch(e){el('locStatus').textContent=e.message}}
 el('locRefresh').onclick=load;
 el('locList').onclick=async e=>{const edit=e.target.closest('[data-edit]'),test=e.target.closest('[data-test]');if(edit){const r=data.routes[Number(edit.dataset.edit)];el('locCode').value=r.location_code;el('locType').value=r.notification_type;if(!el('locType').value){el('locType').add(new Option(r.notification_type,r.notification_type));el('locType').value=r.notification_type}fillRoute();el('locForm').scrollIntoView({behavior:'smooth'});}if(test){const r=data.routes[Number(test.dataset.test)];if(!confirm('Send a test message to '+r.location_code+' / '+typeName(r.notification_type)+'?'))return;try{await call({action:'test',location_code:r.location_code,notification_type:r.notification_type});showToast('Telegram topic test sent','success')}catch(err){showToast(err.message,'error')}}};
 el('locForm').onsubmit=async e=>{e.preventDefault();
 if(el('locType').value===cash){
   const chat=el('locChat').value.trim(),topic=el('locThread').value.trim();
   if(!/^-[1-9]\d*$/.test(chat)||topic&&(!/^[1-9]\d*$/.test(topic)||!Number.isSafeInteger(Number(topic)))){
     el('locStatus').textContent='Use a negative group ID and a positive topic number, or leave Topic ID blank for the main group.';return;
   }
   if(el('locActive').checked&&data.routes.some(r=>r.notification_type==='STOCK_ALLOCATION'&&String(r.telegram_chat_id)===chat&&Number(r.telegram_thread_id||0)===Number(topic))){
     el('locStatus').textContent='This destination belongs to Stock Allocation. Choose a separate cash collection topic.';return;
   }
 }
 try{await call({action:'save',location_code:el('locCode').value,notification_type:el('locType').value,telegram_chat_id:el('locChat').value,telegram_thread_id:el('locThread').value,topic_label:el('locLabel').value,active:el('locActive').checked});showToast('Location route saved','success');await load()}catch(err){el('locStatus').textContent=err.message}};
 if(location.hash==='#locationRouting'){setTimeout(()=>{document.querySelector('.nav-item[data-page="locationRouting"]')?.click()},300)}
})();