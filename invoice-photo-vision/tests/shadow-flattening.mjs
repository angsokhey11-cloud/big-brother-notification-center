import fs from 'node:fs';
const source=fs.readFileSync(new URL('../image-core.js',import.meta.url),'utf8');
const enhance=new Function(source.slice(source.indexOf('export function flattenDocumentLighting')).replace('export ','')+'\nreturn flattenDocumentLighting;')();
function test(fn){
 const w=400,h=500,src=new Uint8Array(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){let t=Math.max(0,Math.min(1,(x+y*.7-290)/24)),a=1-.54*t;let c=y%45===10||y%45===11?[40,65,120]:y%45===20||y%45===21?[140,38,44]:y%45===30||y%45===31?[175,171,163]:[223,216,198];src.set([...c.map(v=>Math.round(v*a)),255],(y*w+x)*4);}
 const img={width:w,height:h,data:src,geometry_source:"clipped_paper_mesh",quality:"boundary_uncertain",captured_extent_only:true},copy=src.slice(),out=fn(img),pix=(d,x,y)=>Array.from(d.slice((y*w+x)*4,(y*w+x)*4+3)),l=a=>.299*a[0]+.587*a[1]+.114*a[2],p=(d,x,y)=>l(pix(d,x,y));
 const light=p(out.data,50,50),shadow=p(out.data,350,365),faint=p(out.data,350,390),bg=p(out.data,350,395),blue=pix(out.data,350,370),red=pix(out.data,350,380);const along=[];for(let x=180;x<310;x++)along.push(p(out.data,x,185));const spread=Math.max(...along)-Math.min(...along);
 const checks=[out.width===w&&out.height===h&&out.geometry_source===img.geometry_source&&out.quality===img.quality&&out.captured_extent_only,src.every((v,i)=>v===copy[i]),shadow>p(src,350,365)+75,Math.abs(light-shadow)<15,bg-faint>20,blue[2]>blue[0]+20,red[0]>red[1]+20,spread<35,out.data.every((v,i)=>i%4!==3||v===255),fn({width:64,height:64,data:new Uint8Array(64*64*4)}).color_enhancement==="skipped_low_paper_evidence"];
 return {passed:checks.filter(Boolean).length,total:checks.length,checks,light,shadow,faint,bg,blue,red,spread};
}
const r=test(enhance);console.log(r);if(r.passed!==r.total)throw Error('V14 lighting regression');
