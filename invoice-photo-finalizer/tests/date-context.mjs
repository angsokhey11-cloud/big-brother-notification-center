import fs from 'node:fs';
const s=fs.readFileSync(new URL('../index.ts',import.meta.url),'utf8');
const fn=new Function(s.slice(s.indexOf('function dateConflicts('),s.indexOf('async function processVision'))+'\nreturn dateConflicts;')();
function testDateConflicts(fn){
 const rows=[];let id=0;
 const add=(serial,date,state="ai_proposed",check)=>rows.push({queue_id:++id,invoice_no:String(serial).padStart(6,"0"),invoice_date:date,review_state:state,vision_result:check?{date_check:check}:{}});
 for(const n of [2009,2010,2011,2012,2013,2014,2016,2017])add(n,"2026-11-17");
 add(2015,"2026-11-07");for(const n of [2018,2019,2020])add(n,"2026-11-18");
 for(const n of [2021,2025,2026,2029])add(n,"2026-11-09");
 for(const n of [2022,2023,2024,2028,2030,2031,2032,2033,2035])add(n,"2026-11-19");
 for(let n=2036;n<=2050;n++)add(n,"2026-11-20");
 for(let n=3281;n<=3295;n++)add(n,"2026-11-16");
 for(const n of [7681,7682,7684,7685,7686,7687,7688,7689,7692])add(n,"2026-11-20");
 add(7683,"2026-01-20");add(7691,"2025-11-20","ai_proposed","agreed");
 add(9000,"2026-01-20","confirmed");
 const found=fn(rows).map(r=>Number(r.invoice_no)).sort((a,b)=>a-b),expected=[2015,2021,2025,2026,2029,7683,7691];
 const clean=rows.filter(r=>!expected.includes(Number(r.invoice_no)));
 const checks=[JSON.stringify(found)===JSON.stringify(expected),fn(clean).length===0,fn(rows.filter(r=>r.invoice_no==="002015")).length===0,fn(rows.map(r=>({...r,review_state:"confirmed"}))).length===0,fn(rows).some(r=>r.invoice_no==="007691"&&r.vision_result.date_check==="agreed")];
 return {found,expected,checks,passed:checks.filter(Boolean).length};
}
const r=testDateConflicts(fn);console.log(r);if(r.passed!==r.checks.length)throw Error('Date context regression');
