import fs from 'node:fs';
const source=fs.readFileSync(new URL('../image-core.js',import.meta.url),'utf8');
const enhance=new Function(source.slice(source.indexOf('export function enhanceDocumentScan')).replace('export ','')+'\nreturn enhanceDocumentScan;')();
function testEnhance(fn){
 const w=320,h=440,src=new Uint8Array(w*h*4);
 for(let y=0;y<h;y++)for(let x=0;x<w;x++){const a=x<w/2?1:.48,ink=y%36===10,red=y%36===20,faint=y%36===30,c=ink?[40,70,125]:red?[130,35,40]:faint?[160,158,150]:[220,213,192];src.set([...c.map(v=>Math.round(v*a)),255],(y*w+x)*4);}
 const before=src.slice(),img={width:w,height:h,data:src,geometry_source:"clipped_paper_mesh",quality:"boundary_uncertain",captured_extent_only:true},out=fn(img);
 const pix=(d,x,y)=>Array.from(d.slice((y*w+x)*4,(y*w+x)*4+3)),l=a=>.299*a[0]+.587*a[1]+.114*a[2],p=(d,x,y)=>l(pix(d,x,y));
 const light=p(out.data,80,100),shadow=p(out.data,240,100),blue=pix(out.data,240,118),red=pix(out.data,240,128),faint=p(out.data,240,138),bg=p(out.data,240,140);
 const assertions=[out.width===w&&out.height===h&&out.quality===img.quality&&out.geometry_source===img.geometry_source&&out.captured_extent_only,src.every((v,i)=>v===before[i]),shadow>p(src,240,100)+65,Math.abs(light-shadow)<18,blue[2]>blue[0]+20,red[0]>red[1]+20,bg-faint>15,out.data.every((v,i)=>i%4!==3||v===255),fn({width:64,height:64,data:new Uint8Array(64*64*4)}).color_enhancement==="skipped_low_paper_evidence"];
 return {passed:assertions.filter(Boolean).length,total:assertions.length,light,shadow,blue,red,faint,bg,assertions};
}
const r=testEnhance(enhance); console.log(r); if(r.passed!==r.total)throw Error('Color regression');
