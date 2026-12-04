import {isOriginalDemo} from './lib/wallet/legacy-demo';
import './style.css';
import {demoBio} from './lib/wallet/demo';
import {baselinesCoveredBy,benefitUsage,creditMovement,overCapPostings} from './lib/wallet/statement-credits';
import {CREDITS,creditAmount,creditPeriod} from './lib/credits';
import {CARDS,CATEGORY_SHORT,TERMS} from './lib/engine/catalog';
import {todayIso,isValidIsoDate,addYears} from './lib/engine/dates';
import {formatUsd,formatCpp,parseUsdToCents} from './lib/engine/money';
import {recommend} from './lib/engine/rank';
import {STORAGE_KEY,MAX_BACKUP_BYTES,writeStore,loadStore,recordBenefits,storeSchema,demoWallet,emptyPersonalWallet,toEngineWallet,exportWallet,parseWalletExport,chaseRemainingCents,creditEventsApplied} from './lib/wallet/schema';
import {testModelConnection} from './lib/advisor/provider';
import {runModelAgent} from './lib/advisor/model-agent';
import {formatAdvisorMessage} from './lib/advisor/format';
import {ingestStatement, mergeImportedHistory} from './lib/csv/ingest-statement';
import {demoTopUpCsv} from './lib/csv/sample';

const $=s=>document.querySelector(s),A="amex_platinum",C="chase_sapphire_reserve", ids=[A,C], day=todayIso();
const esc=x=>String(x??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const name=id=>CARDS[id].name,link=id=>`<a href="${CARDS[id].source}" target="_blank" rel="noreferrer">Issuer terms ↗</a>`;
let raw=null,offline=false;try{raw=localStorage.getItem(STORAGE_KEY)}catch{offline=true}
let {store,warning}=loadStore(raw,day),plan=null,timer;
let purchase={amountCents:40000,date:day,category:"airfare",travelEligibility:"yes"};
let conversation=[];
let apiKey="", apiProvider="openai", parleyModel="bedrock/claude-sonnet-4-6", historyDraft=null;
let setupStage=null;
try { if(localStorage.getItem('reward-route:setup-complete')!=='yes') setupStage='welcome'; } catch { setupStage='welcome'; }
let creditCardFilter="all", creditStatusFilter="all", statementCardFilter="all";
const wallet=()=>store[store.active], route=()=>location.hash==='#import'?'config':location.hash==='#rules'?'wallet':["wallet","credits","statements","config"].includes(location.hash.slice(1))?location.hash.slice(1):"advisor";
const field=(label,input)=>`<label class="field">${label}${input}</label>`;
const input=(key,val,type="text",attrs="")=>`<input id="${key}" name="${key}" type="${type}" value="${esc(val)}" ${attrs}>`;
const intro=(title,sub)=>`<h1>${title}</h1><p class="sub">${sub}</p>`;
function notify(s){$("#toast").textContent=s;clearTimeout(timer);timer=setTimeout(()=>$("#toast").textContent="",6500)}
function save(next){const r=storeSchema.safeParse(next);if(!r.success)throw Error("Check your wallet values and account nickname.");offline=writeStore(()=>localStorage,r.data)==="unavailable";store=r.data}
function on(id,event,fn){$(id)?.addEventListener(event,async e=>{if(event==="submit")e.preventDefault();try{await fn(e)}catch(err){notify(err.message)}})}
function download(s,file,type){const u=URL.createObjectURL(new Blob([s],{type})),a=document.createElement("a");a.href=u;a.download=file;a.click();setTimeout(()=>URL.revokeObjectURL(u),3000)}
function outcome(){
 const r=recommend(toEngineWallet(wallet()),purchase),best=r.outcomes[0];if(!best)return '<div class="panel"><h2>Select your cards</h2><a href="#wallet">Open wallet</a></div>';
 return `<section class="result"><p class="eyebrow">${r.flips?"Conditional recommendation":r.status==="tie"?"Equal value":"Recommended card"}</p><h2>${r.status==="tie"?"Both cards earn the same":name(best.cardId)}</h2><div class="row"><span class="money">${formatUsd(best.netBenefitCents)}</span>${r.status==="winner"?`<span class="gain">+${formatUsd(r.differenceCents)} vs. next card</span>`:""}</div><p>Estimated value on ${formatUsd(purchase.amountCents)} in ${CATEGORY_SHORT[purchase.category].toLowerCase()}</p><div class="metrics"><div><small>Points earned</small><b>${best.points.toLocaleString()}</b></div><div><small>Points value</small><b>${formatUsd(best.pointsValueCents)}</b></div><div><small>Statement credit</small><b>${formatUsd(best.creditCents)}</b></div></div></section>
 <section class="panel block"><h3>Card comparison</h3>${r.outcomes.map(o=>`<div class="comp"><i class="mini ${o.cardId===A?"silver":""}"></i><div><b>${name(o.cardId)}</b><small>${o.points.toLocaleString()} pts at ${formatCpp(o.cppHundredths)} per point</small></div><strong>${formatUsd(o.netBenefitCents)}</strong></div>`).join("")}<details><summary>Calculation and sources</summary>${r.outcomes.map(o=>`<div class="notice"><b>${name(o.cardId)}</b>${o.lines.map(l=>`<p>${esc(l.label)}${l.points==null?"":" · "+l.points+" pts"}</p>`).join("")}${link(o.cardId)}</div>`).join("")}</details>${r.reasons.length?`<div class="notice"><b>Assumptions</b>${r.reasons.map(s=>`<p>${esc(s)}</p>`).join("")}${(r.flips?r.alternates:[]).map(s=>`<p>${esc(s.label)}: ${s.ranking.winner?name(s.ranking.winner):"Tie"}.</p>`).join("")}<a href="#wallet">Update wallet</a></div>`:""}</section>`;
}
function advisor(){
 $("#main").innerHTML=`<div class="advisor-shell"><div class="intro-chat"><p class="eyebrow credit-label">YOUR REWARDS ADVISOR</p><h1>Make every purchase count.</h1><p class="sub">Tell me what you’re buying and I’ll compare the cards in your wallet.</p></div><section class="chat-panel" aria-label="Advisor conversation"><div class="chat-messages" id="messages" aria-live="polite"></div><form id="ask" class="chat-compose"><label class="sr-only" for="question">Ask about a purchase or benefit</label><input id="question" maxlength="350" required autocomplete="off" placeholder="Ask about a $400 flight, dinner, or your credits"><button class="primary" type="submit">Send</button></form><p class="chat-footnote">Estimates use your wallet and supported card terms.</p></section><p class="advisor-links"><a href="#wallet">Manage wallet</a> · <a href="#credits">View credits</a> · <a href="#config">Upload statements</a></p></div>`;
 function draw(){
  const messages=conversation.length?conversation:[{role:'assistant',paragraphs:['Hi! What are you planning to buy? Tell me the amount and whether it’s a direct flight, direct hotel, dining, or an everyday purchase.']}];
  $("#messages").innerHTML=messages.map(message=>`<article class="chat-message ${message.role}"><span class="chat-avatar" aria-hidden="true">${message.role==='user'?'Y':'R'}</span><div class="chat-bubble">${message.paragraphs.map(text=>message.role==='assistant'?formatAdvisorMessage(text):`<p>${esc(text)}</p>`).join('')}${message.trace?.length?`<details><summary>See tools used</summary>${message.trace.map(t=>`<p><strong>${esc(t.name)}</strong> · ${esc(JSON.stringify(t.args))}</p>`).join('')}</details>`:''}${message.outcomes?.length?`<div class="chat-comparison"><small>Card Compass calculation</small>${message.outcomes.map(o=>`<div class="chat-card-row"><div><b>${esc(name(o.cardId))}</b><small>${o.points.toLocaleString()} points · ${formatUsd(o.creditCents)} credit</small></div><strong>${formatUsd(o.netBenefitCents)}</strong></div>`).join('')}</div>`:''}${message.citations?.length?`<div class="chat-sources">${[...new Set(message.citations.map(c=>c.cardId))].map(id=>link(id)).join(' · ')}</div>`:''}</div></article>`).join('');
  $("#messages").scrollTop=$("#messages").scrollHeight;
 }
 draw();
 on("#ask","submit",async()=>{
  const input=$("#question"),question=input.value.trim();if(!question)return;const activeProfile=store.active;
  conversation.push({role:'user',paragraphs:[question]});
  input.value='';draw();input.disabled=true;const agentSend=$('#ask button');agentSend.disabled=true;
  try {
   if(!apiKey)throw Error('Connect an AI provider in Configuration to use the advisor.');
   const result=await runModelAgent({provider:apiProvider,key:apiKey,model:parleyModel,conversation,wallet:structuredClone(wallet()),today:day});
   const engine=[...result.trace].reverse().find(t=>t.name==='compare_cards'&&t.result?.outcomes?.length)?.result;
   if(store.active===activeProfile)conversation.push({role:'assistant',paragraphs:[result.text],trace:result.trace,outcomes:engine?.outcomes,citations:engine?.outcomes.map(o=>({cardId:o.cardId}))});
  } catch(error) {
   if(store.active===activeProfile)conversation.push({role:'assistant',paragraphs:[`I couldn't complete that request: ${error.message}`],citations:[]});
  } finally {
   input.disabled=false;agentSend.disabled=false;
   if(route()==='advisor'&&$('#messages')){draw();$('#question')?.focus({preventScroll:true})}
  }

 });
}

function walletPage(){
 const w=wallet(),cap=w[A].cap,credit=w[C].credit;
 const selected=ids.filter(id=>w[id].selected).length;
 const creditIsCurrent=credit.status==='confirmed'&&day>=credit.benefitYearStart&&day<addYears(credit.benefitYearStart,1);
 const remaining=creditIsCurrent?chaseRemainingCents(w):null;
 const events=creditEventsApplied(w);
 const sourceDetails=events.length?`${events.length} imported credit${events.length===1?'':'s'} applied since ${credit.asOf}.`:'Later statement postings are included automatically.';
 const capSummary=cap.status==='known'&&cap.year===Number(day.slice(0,4))?`${formatUsd(cap.openingUsedCents)} recorded as of ${cap.asOf}`:'Not confirmed for this year';
 const travelSummary=remaining===null?'Balance not confirmed for this benefit year':`${formatUsd(remaining)} remaining`;
 $("#main").innerHTML=intro("Your wallet", "Choose the cards you carry and set the values used in your recommendations.")+`
 <div class="wallet-summary"><div><strong>${selected}</strong><span>card${selected===1?'':'s'} selected</span></div><div><strong>${store.active==='demo'?'Demo':'Personal'}</strong><span>wallet · saved in this browser</span></div><a href="#credits">View credit balances</a></div>
 <form id="settings"><details class="wallet-backup wallet-manage" ${selected===0?'open':''}><summary><span><strong>Manage cards</strong><small>Select the cards to show, then save your wallet</small></span><span aria-hidden="true">⌄</span></summary><div class="setup-card-options">${ids.map(id=>`<label class="setup-card-option"><input type="checkbox" name="${id}" ${w[id].selected?'checked':''}><span><strong>${esc(name(id))}</strong><small>${esc(CARDS[id].program)}</small></span></label>`).join('')}</div></details>${selected===0?'<p class="notice">Select a card and save your wallet to add it.</p>':''}<div class="cards wallet-cards">${ids.filter(id=>w[id].selected).map(id=>`<section class="panel wallet-card"><div class="art ${id===A?'silver':''}"><span>${esc(CARDS[id].program)}</span><h3>${esc(name(id))}</h3></div><div class="wallet-value">${field("Value of one point (¢)",input(id+"cpp",w[id].cppHundredths/100,"number",'required min=".01" max="5" step=".01"'))}<p class="hint">An estimate you choose. At 1¢ per point, 1,000 points are worth $10.</p></div>
 ${id===A?`<details class="wallet-details"><summary><span><strong>Flight rewards limit</strong><small>${esc(capSummary)}</small></span><span aria-hidden="true">⌄</span></summary><p class="hint">Amex awards 5× on eligible airfare up to $500,000 per calendar year. Enter the eligible spending already recorded through the date below.</p>${field("Eligible airfare spent ($)",input("used",cap.status==='known'?cap.openingUsedCents/100:'',"number",'min="0" max="500000" step=".01" placeholder="Unknown"'))}${field("Spending recorded through",input("capDate",cap.asOf??day,"date",`max="${day}"`))}<small>Leave the amount blank if you don’t know it.</small></details>`:
 `<details class="wallet-details"><summary><span><strong>Travel credit and account</strong><small>${esc(travelSummary)}</small></span><span aria-hidden="true">⌄</span></summary><p class="hint">Chase’s travel credit can change which card wins. Enter the balance shown by Chase as of a specific date. Later imported credits are subtracted automatically.</p>${field("Card nickname",input("account",w[C].account,"text",'maxlength="40" required'))}${field("Credit remaining on that date ($)",input("credit",credit.status==='confirmed'?credit.openingRemainingCents/100:'',"number",'min="0" max="300" step=".01" placeholder="Unknown"'))}${field("Balance confirmed through",input("asof",credit.asOf??day,"date",`max="${day}"`))}${field("Benefit year began",input("start",credit.benefitYearStart??'',"date",`max="${day}"`))}<small>${creditIsCurrent?esc(sourceDetails):'Leave the amount blank if you don’t know it. Check your issuer for the exact reset date.'}</small><div class="wallet-detail-links"><a href="#credits">See all credits</a><a href="#config">Import statement</a></div></details>`}<details class="wallet-details wallet-rules"><summary><span><strong>Card rules</strong><small>Rewards rates, conditions, and issuer terms</small></span><span aria-hidden="true">⌄</span></summary><div class="wallet-rule-list">${TERMS.filter(term=>term.cardId===id).map(term=>`<article class="rule"><h3>${esc(term.title)}</h3><p>${esc(term.applied)}</p><a href="${esc(term.url)}" target="_blank" rel="noreferrer">Issuer terms ↗</a></article>`).join('')}<p class="hint">Estimates assume payment in full. Portal rates, fees, interest and welcome offers are outside this comparison.</p></div></details></section>`).join('')}</div><div class="wallet-save"><button class="primary">Save wallet</button><span>Changes stay in this browser on this device.</span></div></form>
 <details class="wallet-backup"><summary><span><strong>Backup and reset</strong><small>Export, restore, or reset this wallet</small></span><span aria-hidden="true">⌄</span></summary><div class="wallet-backup-content"><p class="hint">Export a backup before moving to another browser or device.</p><div class="actions"><button id="export" type="button">Export backup</button><button id="reset" type="button">Reset ${store.active} wallet</button></div>${field("Restore a wallet backup",'<input type="file" id="restore" accept=".json">')}</div></details>`;
 on("#settings","submit",()=>{const f=new FormData($("#settings")),n=structuredClone(w);for(const id of ids){n[id].selected=f.has(id);if(f.has(id+"cpp"))n[id].cppHundredths=Math.round(Number(f.get(id+"cpp"))*100)}const used=f.get("used"),amount=f.get("credit"),date=f.get("capDate"),asof=f.get("asof"),start=f.get("start");if(used&&!isValidIsoDate(date))throw Error("Set the airfare confirmation date.");if(amount&&(!isValidIsoDate(asof)||!isValidIsoDate(start)||start>asof||asof>=addYears(start,1)))throw Error("Set the confirmation date within the selected benefit year.");if(f.has("used"))n[A].cap=used===""?{status:"unknown"}:{status:"known",openingUsedCents:Math.round(Number(used)*100),asOf:date,year:Number(date.slice(0,4))};if(f.has("account")){n[C].account=f.get("account").trim();n[C].credit=amount===""?{status:"unknown"}:{status:"confirmed",openingRemainingCents:Math.round(Number(amount)*100),asOf:asof,benefitYearStart:start}}save({...store,[store.active]:n});plan=null;render();notify("Wallet updated.")});
 on("#export","click",()=>download(exportWallet(w,store.active,day),"card-compass-wallet.json","application/json"));on("#reset","click",()=>{if(confirm("Reset this wallet and its import history?")){save({...store,[store.active]:store.active==="demo"?demoWallet(day):emptyPersonalWallet()});plan=null;conversation=[];render()}});on("#restore","change",async()=>{const f=$("#restore").files[0],profile=store.active;if(!f)return;if(f.size>MAX_BACKUP_BYTES)throw Error("Choose a backup under 10 MB.");const r=parseWalletExport(await f.text());if(!r.ok)throw Error(r.error);if(profile===store.active&&confirm("Replace this wallet with the backup?")){save({...store,[profile]:r.wallet});plan=null;render();notify("Wallet restored.")}});
}

function creditsPage(){
 const w=wallet(), selected=ids.filter(id=>w[id].selected);
 if(!selected.includes(creditCardFilter))creditCardFilter='all';
 function card(benefit){
  const period=creditPeriod(benefit.period,day), saved=benefitUsage(w,benefit,day), limit=creditAmount(benefit,day);
  const current=period?(saved?.periodKey===period.key?saved:null):(saved?.periodKey>=day?saved:null);
  const chase=benefit.id==='travel'?w[C].credit:null;
  const chaseValid=chase?.status==='confirmed'&&day>=chase.benefitYearStart&&day<addYears(chase.benefitYearStart,1);
  const remaining=benefit.id==='travel'?(chaseValid?chaseRemainingCents(w):null):current?Math.max(0,limit-current.usedCents):null;
  const status=remaining===null?'Unconfirmed':remaining===0?'Used':remaining===limit?'Available':'Partially used';
  const timing=period?`Resets ${period.reset}`:benefit.period==='travel'&&chaseValid?`Benefit year began ${chase.benefitYearStart}; confirm your statement-cycle reset with Chase`:current?`Period ends ${current.periodKey}`:'Confirm eligibility and reset date with issuer';
  const evidence=(w.history||[]).filter(r=>r.creditId===benefit.id && r.cardId===benefit.card && (period?r.date>=period.key&&r.date<period.reset:benefit.id==='travel'&&chaseValid?r.date>=chase.benefitYearStart&&r.date<addYears(chase.benefitYearStart,1):true)).sort((a,b)=>b.date.localeCompare(a.date));
  const postings=evidence.length?`<details class="posting-list"><summary>Statement activity (${evidence.length})</summary>${evidence.map(r=>`<p><span>${esc(r.date)} · ${esc(r.description)}</span><b>${formatUsd(creditMovement(r),{signed:true})}</b></p>`).join('')}</details>`:'';
  return `<details class="credit-item" data-status="${status}"><summary class="credit-row"><span class="credit-name">${esc(benefit.name)}<small>${esc(timing)}</small></span><span class="credit-row-right"><span class="credit-balance">${remaining===null?'—':formatUsd(remaining)}<small>of ${formatUsd(limit)}</small></span><span class="credit-status">${status}</span><span class="credit-chevron" aria-hidden="true">⌄</span></span></summary><div class="credit-details"><p class="credit-amount">${remaining===null?'Balance unknown':`${formatUsd(remaining)} remaining`} <span>of up to ${formatUsd(limit)}</span></p>${benefit.id==='travel'?`<p class="hint">${chaseValid?`Balance confirmed ${esc(chase.asOf)}. Imported credits are included.`:'Set your balance and benefit year in Wallet.'}</p><a href="#wallet">Update travel balance</a>`:`<form class="credit-form" data-credit="${benefit.id}"><label>Amount used this period ($) <input name="used" type="number" min="0" max="${limit/100}" step="0.01" value="${current?current.usedCents/100:''}" placeholder="Unknown" required></label>${period?"":`<label>Period ends <input name="end" type="date" min="${day}" value="${current?.periodKey||''}" required></label>`}<button aria-label="Save ${esc(benefit.name)} amount used">Save</button></form>${current?`<small>${current.fromStatements?'From statement postings through':'Confirmed through'} ${esc(current.confirmedOn)} ${w.credits?.[benefit.id]?'· <button type="button" class="clear-credit" data-credit="'+esc(benefit.id)+'" aria-label="Clear manual amount for '+esc(benefit.name)+'">Clear manual amount</button>':''}</small>`:''}`}${postings}<p class="terms">${link(benefit.card)}</p></div></details>`;
 }
 const all=selected.flatMap(id=>CREDITS.filter(c=>c.card===id));
 const confirmed=all.filter(benefit=>{if(benefit.id==='travel'){const c=w[C].credit;return c.status==='confirmed'&&day>=c.benefitYearStart&&day<addYears(c.benefitYearStart,1)}const period=creditPeriod(benefit.period,day),saved=benefitUsage(w,benefit,day);return period?saved?.periodKey===period.key:!!saved&&saved.periodKey>=day}).length;
 $('#main').innerHTML=intro('Your credits','Posted benefit credits and reversals from your statements update these balances automatically.')+(selected.length?`<div class="credits-toolbar"><div class="credits-overview"><strong>${all.length}</strong><span>credits across ${selected.length} card${selected.length===1?'':'s'}</span><span class="overview-divider"></span><strong>${confirmed}</strong><span>tracked</span><span class="overview-divider"></span><strong>${all.length-confirmed}</strong><span>unconfirmed</span></div><div class="credit-filters"><label>Card <select id="credit-card-filter"><option value="all">All cards</option>${selected.map(id=>`<option value="${id}" ${creditCardFilter===id?'selected':''}>${esc(name(id))}</option>`).join('')}</select></label><label>Status <select id="credit-status-filter"><option value="all">All statuses</option>${['Unconfirmed','Available','Partially used','Used'].map(status=>`<option ${creditStatusFilter===status?'selected':''}>${status}</option>`).join('')}</select></label></div></div><div id="credit-groups">${selected.map(id=>`<section class="credit-group" data-card="${id}"><div class="credit-group-header"><span class="mini ${id===A?'silver':''}" aria-hidden="true"></span><div><h2>${esc(name(id))}</h2><p>${CREDITS.filter(c=>c.card===id).length} credits</p></div></div><div class="credit-list">${CREDITS.filter(c=>c.card===id).map(card).join('')}</div></section>`).join('')}</div><p id="credit-empty" class="notice" hidden>No credits match those filters.</p><p class="hint credit-footer">Statement-based balances reflect the activity you imported. Open a benefit to see its postings or enter an issuer-confirmed balance.</p>`:'<section class="panel"><h2>No cards selected</h2><p class="sub">Choose a card in your wallet to see its credits.</p><a class="button" href="#wallet">Open wallet</a></section>');
 function filterCredits(){let total=0;document.querySelectorAll('.credit-group').forEach(group=>{let visible=0;group.querySelectorAll('.credit-item').forEach(item=>{const show=(creditCardFilter==='all'||group.dataset.card===creditCardFilter)&&(creditStatusFilter==='all'||item.dataset.status===creditStatusFilter);item.hidden=!show;if(show)visible++});group.hidden=!visible;total+=visible});$('#credit-empty').hidden=total>0}
 on('#credit-card-filter','change',()=>{creditCardFilter=$('#credit-card-filter').value;filterCredits()});on('#credit-status-filter','change',()=>{creditStatusFilter=$('#credit-status-filter').value;filterCredits()});if(selected.length)filterCredits();
 document.querySelectorAll('.credit-form').forEach(form=>form.addEventListener('submit',event=>{event.preventDefault();const benefit=CREDITS.find(c=>c.id===form.dataset.credit),parsed=parseUsdToCents(form.elements.used.value,{allowZero:true,max:creditAmount(benefit,day)}),period=creditPeriod(benefit.period,day);if(!parsed.ok){notify(parsed.error);return}try{const next=structuredClone(wallet());next.credits={...next.credits,[benefit.id]:{usedCents:parsed.value,periodKey:period?.key||form.elements.end.value,confirmedOn:day}};save({...store,[store.active]:next});render();notify('Credit updated.')}catch(error){notify(error.message)}}));
 document.querySelectorAll('.clear-credit').forEach(button=>button.addEventListener('click',()=>{const next=structuredClone(wallet());delete next.credits[button.dataset.credit];save({...store,[store.active]:next});render();notify('Manual balance cleared.')}));
}
let statementKind="all",statementLimit=30;
function statementsPage(){
 const history=wallet().history||[];
 const selected=ids.filter(id=>wallet()[id].selected);
 if(!selected.includes(statementCardFilter))statementCardFilter='all';
 const kind=statementKind;
 const rows=history.filter(r=>kind==='all'||(kind==='benefits'?Boolean(r.creditId):r.type===kind)).filter(row=>wallet()[row.cardId].selected&&(statementCardFilter==='all'||statementCardFilter===row.cardId)).slice().sort((a,b)=>b.date.localeCompare(a.date));
 $('#main').innerHTML=intro('Statements',store.active==='demo'?'Explore purchases, payments, refunds and posted benefits in this synthetic wallet.':'Review purchases imported from your year-to-date statements.')+`<div class="statement-top"><label>Card <select id="statement-card"><option value="all">All cards</option>${selected.map(id=>`<option value="${id}" ${statementCardFilter===id?'selected':''}>${esc(name(id))}</option>`).join('')}</select></label><label>Activity <select id="statement-kind">${[['all','All activity'],['benefits','Benefit postings'],...[...new Set(history.map(r=>r.type).filter(Boolean))].sort().map(t=>[t,t])].map(([v,label])=>`<option value="${esc(v)}" ${v===kind?'selected':''}>${esc(label)}</option>`).join('')}</select></label><a class="button" href="#config">Upload statements</a></div><p class="hint statement-note">${store.active==='demo'?'Synthetic statement activity. A dash means points were not reported.': 'Points and credits appear when recorded or confirmed. Imported CSVs may not include earned points.'}</p>${rows.length?`<div class="statement-table"><div class="statement-head"><span>Transaction</span><span>Amount</span><span>Points</span><span>Credits</span></div>${rows.slice(0,statementLimit).map(row=>`<article class="statement-row"><div class="statement-merchant"><strong>${esc(row.description)}</strong><small>${esc(row.date)} · ${esc(name(row.cardId))} · ${esc([row.type,row.category].filter(Boolean).join(' · ') || 'Activity')}</small></div><strong class="statement-spend">${row.signedCents<0?'−':''}${formatUsd(Math.abs(row.signedCents))}</strong><span class="statement-points">${row.points===undefined?'—':`${row.points>0?'+':''}${row.points.toLocaleString()} pts`}</span><span class="statement-credit">${row.creditCents!==undefined?(row.creditCents?`${formatUsd(row.creditCents)} used${row.creditId?'':' (not matched to a credit)'}`:'—'):row.creditId?`${formatUsd(Math.abs(row.signedCents))} ${row.signedCents>0?'reversed':'posted'}`:'—'}</span></article>`).join('')}</div>`:'<div class="panel"><h2>No transactions yet</h2><p class="sub">Upload a year-to-date statement to add transactions.</p><a href="#config" class="button">Upload statements</a></div>'}`;
 if(rows.length)$('#main').insertAdjacentHTML('beforeend',`<div class="actions"><small>Showing ${Math.min(statementLimit,rows.length)} of ${rows.length} transactions</small>${rows.length>statementLimit?'<button id="more-rows">Show 30 more</button>':''}</div>`);
 const hidden=history.filter(r=>!wallet()[r.cardId].selected).length;
 if(!rows.length && history.length)$('#main .panel').innerHTML='<p>No transactions match these filters.</p>';
 if(hidden)$('#main .panel').insertAdjacentHTML('beforeend',`<p class="hint">${hidden} transaction${hidden===1?' is':'s are'} hidden because the card is not in your wallet. <a href="#wallet">Manage cards</a></p>`);
 on('#statement-card','change',()=>{statementCardFilter=$('#statement-card').value;statementLimit=30;statementsPage()});
 on('#statement-kind','change',()=>{statementKind=$('#statement-kind').value;statementLimit=30;statementsPage()});
 on('#more-rows','click',()=>{statementLimit+=30;statementsPage();$('#more-rows')?.focus()});

}
function configPage(){
 const history=wallet().history||[];
 $("#main").innerHTML=intro("Configuration","Connect the advisor and import year-to-date statement activity.")+`<section class="panel"><h2>AI provider</h2><p class="sub">Optional. Your key stays in this browser tab’s memory until it is closed or refreshed; requests go to the selected API provider through the local app connection when available. When enabled, your questions and relevant wallet, credit and statement details requested by the advisor are sent to the selected provider. Usage may incur charges.</p><form id="api-form">${field("Provider",`<select name="provider"><option value="openai" ${apiProvider==='openai'?'selected':''}>OpenAI</option><option value="gemini" ${apiProvider==='gemini'?'selected':''}>Google Gemini</option></select>`)}${field("API key",'<input name="key" type="password" autocomplete="off" placeholder="Enter your provider API key" required>')}<div class="actions"><button class="primary">Connect and test</button><button type="button" id="remove-key">Remove key</button><span class="hint" id="api-status">${apiKey?'Key set for this session':'No key set'}</span></div></form></section><section class="panel block"><h2>Year-to-date statements</h2><p class="sub">Upload Amex and Chase activity CSVs from this calendar year. Saving activity automatically applies recognizable issuer reimbursements and reversals. With a session key, candidate files are checked by your provider using column headers and card-format indicators. Transaction rows are parsed in this browser. Standard issuer exports can also be verified locally if the provider is offline.</p>${field("Statement card",'<select id="upload-card"><option value="">Detect from file</option><option value="amex_platinum">Amex Platinum</option><option value="chase_sapphire_reserve">Chase Sapphire Reserve</option></select>')}${field("Select one or more CSV files",'<input id="history-files" type="file" accept=".csv,text/csv" multiple>')}<div id="history-review"></div><p class="hint">${history.length.toLocaleString()} saved transactions in this wallet.${history.length?` Years: ${[...new Set(history.map(row=>row.date.slice(0,4)))].sort().join(', ')}.`:""}</p></section>`;
 const providerSelect=$('#api-form').elements.provider;
 providerSelect.add(new Option('MIT Parley (Claude)','parley',false,apiProvider==='parley'));
 const modelField=document.createElement('label');modelField.className='field';modelField.textContent='Parley model ID';
 const modelInput=document.createElement('input');modelInput.name='parley-model';modelInput.value=parleyModel;modelInput.maxLength=120;modelInput.autocomplete='off';modelField.append(modelInput);
 providerSelect.closest('label').after(modelField);
 const toggleModel=()=>{modelField.hidden=providerSelect.value!=='parley'};
 const keyStatus=()=>{$('#api-status').textContent=apiKey?'Key set for this session':'No key set'};
 toggleModel();providerSelect.addEventListener('change',()=>{toggleModel();keyStatus()});
 on('#api-form','submit',async()=>{
   const form = $('#api-form'), key = form.elements.key.value.trim(), provider = providerSelect.value;
   const model = modelInput.value.trim(), status = $('#api-status'), button = form.querySelector('button');
   keyStatus();
   if (!key) throw Error('Enter an API key.');
   if (provider === 'parley' && !model) throw Error('Enter a Parley model ID.');
   button.disabled = true;
   status.textContent = 'Testing connection…';
   try {
     await testModelConnection({provider,key,model});
     apiProvider = provider; apiKey = key;
     if (provider === 'parley') parleyModel = model;
     form.elements.key.value = '';
     status.textContent = 'Connected · ' + (provider === 'parley' ? 'MIT Parley' : provider);
     notify('Connection tested successfully.');
   } catch (error) {
     status.textContent = 'Connection failed. ' + error.message;
   } finally {button.disabled = false}
 });

 if(store.active==='demo' && wallet().demoAsOf){
   $('#history-files').closest('label').insertAdjacentHTML('afterend','<button id="sample-statement" type="button">Try a sample statement</button>');
   on('#sample-statement','click',()=>previewFiles([new File([demoTopUpCsv(wallet().demoAsOf)],'maya-travel.csv')]));
 }
 if(!setupStage){$('#main').insertAdjacentHTML('beforeend','<div class="setup-finish"><button id="reopen-setup">Open setup</button></div>');on('#reopen-setup','click',()=>{setupStage='welcome';render();window.scrollTo(0,0)})}
 on('#remove-key','click' ,()=>{apiKey='';$('#api-form').elements.key.value='';$('#api-status').textContent='No key set';notify('API key removed.')});
 on('#history-files','change',event=>{
   const files = Array.from(event.target.files);
   event.target.value = '';
   return previewFiles(files);
 });
 const review = $('#history-review');
 let pending;
 async function previewFiles(files) {
   pending?.abort();
   pending = new AbortController();
   const {signal} = pending;
   historyDraft = null;
   if (!files.length) {review.replaceChildren(); return}
   const profile = store.active, card = $('#upload-card').value;
   const connection = {provider:apiProvider, key:apiKey, model:parleyModel, signal};
   const rows = [], errors = [], reports = [], notices = [];
   let repeated = 0, identical = 0;
   const active = () => !signal.aborted && review.isConnected && store.active === profile;
   for (const file of files) {
     if (!active()) return;
     review.textContent = 'Reading ' + file.name + (connection.key ? ' and checking statement type and mapping columns with your provider…' : '…');
     try {
       const result = await ingestStatement(file, day, connection, card);
       if (!wallet()[result.cardId].selected) throw Error('This file is for ' + name(result.cardId) + ', which is not in your wallet. Add the card in Wallet first.');
       rows.push(...result.rows);
       repeated += result.repeated; identical += result.identical;
       if (result.notice) notices.push(file.name + ': ' + result.notice);
       errors.push(...result.errors.map(error => file.name + ', ' + error));
       const fields = Object.entries(result.columns).filter(([,i]) => Number.isInteger(i))
         .map(([key,i]) => key + ' ← ' + result.header[i]).join(' · ');
       reports.push('<p><strong>' + esc(file.name) + '</strong> · ' + esc(name(result.cardId)) + ' · ' + esc(result.method) +
         '<br>' + esc(fields) + (result.columns.chargeSign ? ' · Purchases are ' + result.columns.chargeSign : '') +
         (result.outsideYear ? '<br>' + result.outsideYear + ' outside this year' : '') + '</p>');
     } catch (error) {errors.push(file.name + ': ' + error.message)}
   }
   if (!active()) return;
   recordBenefits(rows,wallet());
   const preview = mergeImportedHistory(wallet().history || [],rows);
   const changes = preview.changed;
   historyDraft = changes.length ? {profile,rows:changes} : null;
   const matches = changes.filter(r => r.creditId);
   const warnings = [
     ...(repeated ? [repeated + ' repeated row' + (repeated===1?'':'s') + ' with the same issuer reference skipped.'] : []),
     ...(identical ? [identical + ' identical row' + (identical===1?'':'s') + ' without a reference imported as separate purchases. Check the file if that is unexpected.'] : []),
     ...overCapPostings(wallet().history || [], matches).map(o => o.row.date + ' · ' + o.row.description + ' takes ' + o.benefit.name + ' to ' + formatUsd(o.totalCents) + ', above its ' + formatUsd(o.limitCents) + ' limit. Check the statement; balances count at most the limit.'),
   ];
   review.innerHTML = `<div class="notice"><strong>${preview.added} new year-to-date transactions</strong>
     <p>${preview.updated} existing transactions enriched · ${rows.length-changes.length} unchanged or repeated · ${errors.length} import issue${errors.length===1?'':'s'}</p>
     ${notices.map(message=>'<p>'+esc(message)+'</p>').join('')}
     ${warnings.length ? '<details open><summary>Warnings</summary>'+warnings.map(w=>'<p>'+esc(w)+'</p>').join('')+'</details>' : ''}
     ${reports.length ? '<details><summary>Column mapping</summary>'+reports.join('')+'</details>' : ''}
     ${errors.length ? '<details open><summary>Import issues</summary>'+errors.slice(0,50).map(e=>'<p>'+esc(e)+'</p>').join('')+'</details>' : ''}
     ${changes.length ? '<details open><summary>Preview transactions</summary>'+changes.slice(0,3).map(r=>'<p>'+esc(r.date)+' · '+esc(r.description)+' · '+formatUsd(r.signedCents)+(r.points===undefined?'':' · '+r.points+' pts')+'</p>').join('')+'</details>' : ''}
     ${matches.length ? '<details><summary>'+matches.length+' recognized benefit postings</summary>'+matches.map(r=>'<p>'+esc(r.date)+' · '+esc(r.description)+' · '+formatUsd(creditMovement(r),{signed:true})+'</p>').join('')+'</details>' : ''}
     <div class="actions"><button type="button" id="save-history" ${changes.length?'':'disabled'}>Save transactions</button><button type="button" id="cancel-history">Cancel</button></div></div>`;
   on('#cancel-history','click',()=>{historyDraft=null;review.replaceChildren();$('#history-files').value=''});
   on('#save-history','click',()=>{
     if (!historyDraft || historyDraft.profile !== store.active) return;
     const w = wallet(), merged = mergeImportedHistory(w.history || [],historyDraft.rows);
     const replaced = baselinesCoveredBy(w, historyDraft.rows), credits = {...w.credits};
     for (const id of replaced) delete credits[id];
     save({...store,[store.active]:{...w,history:merged.history,credits}});
     historyDraft=null;render();
     notify('Transactions saved and credit balances updated.' + (replaced.length ? ' Statement postings replaced the manual amount for ' + replaced.map(id => CREDITS.find(c => c.id === id).name).join(', ') + '.' : ''));
   });
 }

}

function setupPage(){
 if(setupStage==='welcome'){
  $('#main').innerHTML=`<section class="setup-hero"><div><p class="eyebrow credit-label">WELCOME TO CARD COMPASS</p><h1>Make more of the cards you already carry.</h1><p class="setup-intro">Compare rewards before you pay, see your card credits in one place, and use your statement activity to keep track of benefits.</p><div class="setup-highlights"><div><strong>Ask about a purchase</strong><span>Get a card recommendation with the math behind it.</span></div><div><strong>Track your credits</strong><span>Review balances and upcoming resets across your cards.</span></div><div><strong>Bring your statements</strong><span>Import year-to-date CSVs and track posted benefit credits.</span></div></div></div><div class="setup-choice"><h2>Get started</h2><p class="sub">Choose a wallet to begin. You can switch wallets later.</p><button id="choose-personal" class="setup-option"><strong>Use my cards</strong><span>Upload statements and set up your own wallet.</span></button><button id="choose-demo" class="setup-option"><strong>Try the demo wallet</strong><span>Explore Maya’s cards and year-to-date statements.</span></button></div></section>`;
  for(const [id,profile] of [['#choose-personal','personal'],['#choose-demo','demo']])on(id,'click',()=>{save({...store,active:profile});setupStage='details';render();window.scrollTo(0,0)});
  return;
 }
 configPage();
 const heading=$('#main > h1');if(heading)heading.textContent='Set up your wallet';
 const sub=$('#main > .sub');if(sub)sub.textContent='Add a model connection and review statement activity before you start.';
 $('#main').insertAdjacentHTML('afterbegin',store.active==='demo'?`<div class="notice setup-demo"><strong>Demo wallet</strong><p>${wallet().demoAsOf?esc(demoBio)+' Synthetic activity through '+esc(wallet().demoAsOf)+'.':'Your saved demo wallet. Reset it in Wallet to load Maya’s statement history.'}</p></div>`:`<div class="notice setup-demo"><strong>Your wallet</strong><p>Upload year-to-date Amex or Chase activity below. Posted benefit credits update automatically. You can also continue and add statements later.</p></div>`);
 if(store.active==='personal'){
  const cardSection=document.createElement('section');
  cardSection.className='panel block setup-cards';
  cardSection.innerHTML=`<h2>Choose your cards</h2><p class="sub">Select the cards you have. You can change these later in Wallet.</p><div class="setup-card-options">${ids.map(id=>`<label class="setup-card-option"><input type="checkbox" name="setup-card" value="${id}" ${wallet()[id].selected?'checked':''}><span><strong>${esc(name(id))}</strong><small>${esc(CARDS[id].program)}</small></span></label>`).join('')}</div><p class="hint">These are the cards currently supported.</p>`;
  const apiSection=$('#api-form').closest('section');
  const statementsSection=$('#history-files').closest('section');
  apiSection.before(cardSection);
  apiSection.after(statementsSection);
  cardSection.querySelectorAll('input[name="setup-card"]').forEach(box=>box.addEventListener('change',()=>{
   const next=structuredClone(wallet());
   cardSection.querySelectorAll('input[name="setup-card"]').forEach(option=>{next[option.value].selected=option.checked});
   try{save({...store,personal:next})}catch(error){box.checked=!box.checked;notify(error.message)}
  }));
 }
 $('#main').insertAdjacentHTML('beforeend',`<div class="setup-finish"><button id="setup-back">Back</button><button class="primary" id="setup-finish">Continue to advisor</button></div>`);
 on('#setup-back','click',()=>{setupStage='welcome';historyDraft=null;render()});
 on('#setup-finish','click',()=>{if(store.active==='personal'&&!ids.some(id=>wallet()[id].selected)){notify('Select at least one card before continuing.');return}if(historyDraft&& !confirm('You have an unreviewed statement import. Continue without saving it?'))return;historyDraft=null;try{localStorage.setItem('reward-route:setup-complete','yes')}catch{offline=true}setupStage=null;location.hash='#advisor';render();window.scrollTo(0,0)});
}
function demoGuide(){
 const w=wallet();
 if(store.active!=='demo')return '';
 if(!w.demoAsOf)return '<p class="notice">You have a customized demo. Reset the demo in Wallet to load Maya’s synthetic statements.</p>';
 return `<details class="demo-guide"><summary>Maya Chen’s demo wallet <small>Synthetic · through ${esc(w.demoAsOf)}</small></summary>
 <p>${esc(demoBio)}</p><p>In <a href="#config">Configuration</a>, try the sample statement. On a fresh demo, its $30 travel reimbursement uses the last $30 of Chase travel credit. Save the same sample twice to check duplicate handling.</p>
 <p>In <a href="#statements">Statements</a>, compare merchant refunds with benefit reversals. Check the two $6.25 coffee purchases on the same day and the bookshop charge with unreported points. Reset the demo in <a href="#wallet">Wallet</a> to start over.</p></details>`;
}
function render(){const p=route();$("#profile").value=store.active;$("#profile").disabled=!!setupStage;document.querySelector("nav").hidden=!!setupStage;document.querySelectorAll("nav a").forEach(a=>a.hash==="#"+p?a.setAttribute("aria-current","page"):a.removeAttribute("aria-current"));if(setupStage)setupPage();else ({advisor,wallet:walletPage,credits:creditsPage,statements:statementsPage,config:configPage})[p]();if(!setupStage&&store.active==='demo'&&['credits','statements','wallet'].includes(p))$('#main > .sub')?.insertAdjacentHTML('afterend',demoGuide());if(warning||offline)$("#main").insertAdjacentHTML("afterbegin",`<p class="notice">${esc(warning||"Storage is unavailable. Export your wallet before closing this tab.")}</p>`)}
if(isOriginalDemo(store.demo))try{save({...store,demo:demoWallet(day)})}catch(error){warning=error.message}
on("#profile","change",()=>{const profile=$("#profile").value;save({...store,active:profile});plan=null;conversation=[];creditCardFilter='all';creditStatusFilter='all';statementCardFilter='all';statementKind='all';statementLimit=30;render()});addEventListener("hashchange",()=>{render();scrollTo(0,0)});addEventListener("storage",e=>{if(e.key===STORAGE_KEY){const r=loadStore(e.newValue,day);store=r.store;warning=r.warning;plan=null;render()}});render();

