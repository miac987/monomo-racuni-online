/* MONOMO – PDF documents. Layout and UPN QR generation. */
let pdfFontCache=null;
async function loadPdfFonts(pdf){
  if(!pdfFontCache){
    const files=[['NotoSans-Regular','normal'],['NotoSans-Bold','bold']];
    pdfFontCache=Promise.all(files.map(async ([name,style])=>{
      const response=await fetch('https://cdn.jsdelivr.net/gh/googlefonts/noto-fonts@main/hinted/ttf/NotoSans/'+name+'.ttf');
      if(!response.ok)throw new Error('Pisave ni bilo mogoče naložiti.');
      const bytes=new Uint8Array(await response.arrayBuffer());
      let binary='';
      for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
      return {name,style,data:btoa(binary)};
    })).catch(e=>{pdfFontCache=null;throw e});
  }
  for(const f of await pdfFontCache){
    pdf.addFileToVFS(f.name+'.ttf',f.data);
    pdf.addFont(f.name+'.ttf','NotoSans',f.style);
  }
}
async function loadDocumentFonts(pdf){
  const fonts=[
    {file:'eina03-bold.ttf',family:'Eina03Bold',label:'Eina 03 Bold'},
    {file:'aptos-regular.ttf',family:'Aptos',label:'Aptos Regular'}
  ];
  const loaded=await Promise.all(fonts.map(async f=>{
    try{
      const path=user.id+'/assets/'+companyId+'/'+f.file;
      const {data,error}=await sb.storage.from('documents').createSignedUrl(path,90);
      if(error||!data?.signedUrl)return false;
      const response=await fetch(data.signedUrl);
      if(!response.ok)return false;
      const bytes=new Uint8Array(await response.arrayBuffer());
      let binary='';
      for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
      pdf.addFileToVFS(f.file,btoa(binary));
      // Physical bold face, not synthetic bold.
      pdf.addFont(f.file,f.family,'normal');
      const registered=pdf.getFont(f.family,'normal');
      if(!registered||registered.fontName!==f.family||!registered.metadata?.Unicode)throw new Error(f.label);
      return true;
    }catch(e){console.warn('PDF font unavailable: '+f.label,e);return false}
  }));
  const [eina,aptos]=loaded;
  if(!eina&&!confirm('Pisava Eina 03 Bold ni na voljo ali je ni mogoče prebrati. Želiš začasni testni izvoz z nadomestnim poudarkom Noto Sans Bold?'))return null;
  if(!eina||!aptos)await loadPdfFonts(pdf);
  return {normal:aptos?'Aptos':'NotoSans',bold:eina?'Eina03Bold':'NotoSans',boldStyle:eina?'normal':'bold'};
}
async function loadBrandFont(pdf){
  const path=user.id+'/assets/'+companyId+'/brand-twcen-bold.ttf';
  const {data,error}=await sb.storage.from('documents').createSignedUrl(path,90);
  if(error||!data?.signedUrl)return false;
  const response=await fetch(data.signedUrl);
  if(!response.ok)return false;
  const bytes=new Uint8Array(await response.arrayBuffer());
  let binary='';
  for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode(...bytes.subarray(i,i+0x8000));
  pdf.addFileToVFS('TwCenMT-Bold.ttf',btoa(binary));
  pdf.addFont('TwCenMT-Bold.ttf','TwCenMT','bold');
  return true;
}
async function assetData(p){
  if(!p)return null;
  try{
    const {data}=await sb.storage.from('documents').createSignedUrl(p,90);
    if(!data?.signedUrl)return null;
    const r=await fetch(data.signedUrl);
    if(!r.ok)return null;
    const blob=await r.blob();
    return await new Promise((ok,fail)=>{const fr=new FileReader();fr.onload=()=>ok(fr.result);fr.onerror=fail;fr.readAsDataURL(blob)});
  }catch(e){console.warn('PDF asset unavailable',e);return null}
}
function displayDate(v){
  const m=String(v||'').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m?m[3]+'.'+m[2]+'.'+m[1]:String(v||'');
}
function paymentReference(d){return 'SI00 '+d.year+'-'+String(d.seq).padStart(4,'0')}
function paymentPurpose(d){return String(d.purpose||('Plačilo '+(d.doc_type==='invoice'?'računa':'predračuna')+' '+d.number)).replace(/\s+/g,' ').trim().slice(0,42)}
function upnBytes(text){
  // ISO-8859-2, not UTF-8. Reverse the browser's standard single-byte decoder.
  const decoder=new TextDecoder('iso-8859-2');
  const map=new Map();
  for(let i=0;i<256;i++)map.set(decoder.decode(Uint8Array.of(i)),i);
  return Array.from(text,ch=>{
    const n=map.get(ch);
    if(n===undefined)throw new Error('UPN QR vsebuje nepodprt znak: '+ch);
    return n;
  });
}
function upnPayload(d,cl,c,total){
  const clean=(v,max)=>String(v||'').normalize('NFC').replace(/\s+/g,' ').trim().slice(0,max);
  const amount=Math.round(Number(total)*100);
  if(!Number.isSafeInteger(amount)||amount<0||amount>99999999999)throw new Error('Neveljaven znesek UPN.');
  const iban=String(c.iban||'').replace(/\s/g,'').toUpperCase();
  if(!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(iban))throw new Error('V nastavitvah preveri TRR.');
  const code=String(d.purpose_code||'OTHR').toUpperCase();
  if(!/^[A-Z]{4}$/.test(code))throw new Error('Koda namena mora imeti štiri črke.');
  const ref=paymentReference(d).replace(/\s/g,'');
  const fields=['UPNQR','','','','',
    clean(cl.name,33),clean(cl.billing_address||cl.address,33),clean(cl.billing_postal||cl.postal,33),
    String(amount).padStart(11,'0'),'','',code,paymentPurpose(d),displayDate(d.due_date),
    iban,ref,clean(c.name,33),clean(c.address,33),clean(c.postal,33)];
  const base=fields.join('\n')+'\n';
  const n=upnBytes(base).length;
  const text=base+String(n).padStart(3,'0')+'\n';
  if(upnBytes(text).length>411)throw new Error('UPN QR vsebuje preveč podatkov.');
  return text;
}
async function makeUPNMatrix(d,cl,c,total){
  // Fixed version 15, ECC M, ECI 4 (ISO-8859-2), binary data.
  const mod=await import('https://cdn.jsdelivr.net/npm/nayuki-qr-code-generator@1.8.0/index.js');
  const qr=mod.default;
  return qr.QrCode.encodeSegments([qr.QrSegment.makeEci(4),qr.QrSegment.makeBytes(upnBytes(upnPayload(d,cl,c,total)))],qr.QrCode.Ecc.MEDIUM,15,15,-1,false);
}
function drawUPN(pdf,qr,x,y){
  const size=36,unit=size/(qr.size+8);
  pdf.setFillColor(255);
  pdf.rect(x,y,size,size,'F');
  pdf.setFillColor(0);
  for(let row=0;row<qr.size;row++){
    let col=0;
    while(col<qr.size){
      if(!qr.getModule(col,row)){col++;continue}
      const start=col;
      while(col<qr.size&&qr.getModule(col,row))col++;
      pdf.rect(x+(start+4)*unit,y+(row+4)*unit,(col-start)*unit,unit,'F');
    }
  }
}
function pdfFilename(d){return d.number+'_'+slug(client(d.client_id)?.name||'NAROCNIK')+'.pdf'}
async function previewPdfLayout(){
  const t=today();
  const d={doc_type:'invoice',number:'R-'+t.slice(0,4)+'-0000',year:+t.slice(0,4),seq:0,issue_date:t,due_date:add(t,8),service_from:t,service_to:t,payment_terms:'Plačilo po valuti',purpose_code:'OTHR',purpose:'Predogled oblikovanja',vat_mode:'Običajni DDV',items:[{phase:'DGD',description:'Izdelava projektne dokumentacije',qty:1,unit:'storitev',price:100,discount:5,vat:22}],notes:''};
  try{await makePdf(d,{preview:true})}catch(e){console.error(e);alert('Predogleda ni bilo mogoče izdelati: '+e.message)}
}
async function makePdf(d,{preview=false}={}){
  const c=preview?{...company(),iban:'SI56 0000 0000 0000 000'}:company();
  const cl=preview?{name:'VZORČNI NAROČNIK',address:'Vzorčna ulica 1',postal:'1000 Ljubljana'}:client(d.client_id);
  const pr=preview?{project_no:'TEST-01',name:'Vzorčni projekt',order_no:'01'}:project(d.project_id);
  if(!cl){alert('Izberi naročnika.');return false}
  const ads=preview?[]:addenda.filter(a=>a.project_id===d.project_id),s=calc(d.items,d.vat_mode,c.vat_registered);
  const paid=d.payment_terms==='Plačano';
  let qr=null;
  try{
    if(!paid)qr=await makeUPNMatrix(d,cl,c,s.total);
  }catch(e){
    console.error(e);
    alert('PDF ni bil izdan: UPN QR kode ni bilo mogoče ustvariti. '+e.message);
    return false;
  }
  const pdf=new jspdf.jsPDF({unit:'mm',format:'a4'});
  let faces;
  try{faces=await loadDocumentFonts(pdf);if(!faces)return false}catch(e){alert('Pisav za PDF ni bilo mogoče naložiti: '+e.message);return false}
  if(preview&&faces.bold!=='Eina03Bold'){alert('Predogled ni ustvarjen: pisava Eina 03 Bold ni bila uspešno vdelana. Preveri naloženo datoteko TTF.');return false}
  const normal=()=>pdf.setFont(faces.normal,'normal'),bold=()=>pdf.setFont(faces.bold,faces.boldStyle);
  const rule=(y,x1=20,x2=190)=>{pdf.setDrawColor(205);pdf.setLineWidth(.18);pdf.line(x1,y,x2,y)};
  const text=(v,x,y,options={})=>pdf.text(String(v??''),x,y,options);
  const label=(v,x,y)=>{normal();pdf.setFontSize(7.5);pdf.setTextColor(0);text(v,x,y);pdf.setTextColor(0)};
  const section=(v,x,y,size=9)=>{bold();pdf.setFontSize(size);pdf.setTextColor(0);text(v,x,y)};
  const para=(v,x,y,width,step=4.4)=>{
    const lines=pdf.splitTextToSize(String(v??''),width);
    pdf.text(lines,x,y);
    return y+Math.max(1,lines.length)*step;
  };
  pdf.setTextColor(0);
  const logo=await assetData(c.logo_url);
  let logoDrawn=false;
  if(logo)try{
    const prop=pdf.getImageProperties(logo),scale=Math.min(53/prop.width,15/prop.height);
    pdf.addImage(logo,logo.startsWith('data:image/jpeg')?'JPEG':'PNG',20,13,prop.width*scale,prop.height*scale,undefined,'FAST');logoDrawn=true;
  }catch(e){console.warn(e)}
  if(!logoDrawn){
    let brand=false;
    try{brand=await loadBrandFont(pdf)}catch(e){console.warn(e)}
    if(brand)pdf.setFont('TwCenMT','bold');else bold();
    pdf.setFontSize(20);text('MONOMO',20,20);
    pdf.setFontSize(10);text('arhitekti',20,26);
  }
  const title=d.doc_type==='invoice'?'RAČUN':'PREDRAČUN';
  bold();pdf.setFontSize(d.doc_type==='invoice'?42:32);
  if(pdf.getTextWidth(title)>82)pdf.setFontSize(pdf.getFontSize()*82/pdf.getTextWidth(title));
  text(title,190,24,{align:'right'});
  normal();pdf.setFontSize(13);text(d.number,190,32,{align:'right'});
  // Common baseline grid (5 mm); both columns are measured as a single row.
  const grid=5,L=20,R=108,EDGE=190;
  const snap=v=>Math.ceil(v/grid)*grid;
  const row=(baseline,left,right)=>{
    const draw=(cell)=>{
      if(!cell||!cell.value)return 0;
      (cell.bold?bold:normal)();pdf.setFontSize(cell.size||8.7);
      const lines=pdf.splitTextToSize(String(cell.value),cell.width);
      const stride=cell.size>=13?10:grid;
      lines.forEach((v,i)=>text(v,cell.x,baseline+i*stride,cell.align?{align:cell.align}:{}));
      return Math.max(grid,(lines.length-1)*stride+grid);
    };
    return baseline+Math.max(grid,draw(left),...(right||[]).map(draw));
  };
  const leftCell=(value,size=8.7,isBold=false,width=78)=>({value,x:L,width,size,bold:isBold});
  const rightCells=(key,value,size=8.7,isBold=false)=>[
    {value:key,x:R,width:40,size:8.7},
    {value,x:EDGE,width:40,size,bold:isBold,align:'right'}
  ];
  const delta=days(d.issue_date,d.due_date);
  const period=d.service_from===d.service_to?displayDate(d.service_from):displayDate(d.service_from)+' – '+displayDate(d.service_to);
  const pairs=[['Datum izdaje',displayDate(d.issue_date)],[d.doc_type==='invoice'?'Rok plačila':'Velja do',displayDate(d.due_date)+([8,30].includes(delta)?' ('+delta+' dni)':'')],['Datum opravljene storitve',period],['Kraj izdaje',c.city||'Ljubljana']];
  rule(40);
  section('IZDAJATELJ',L,45,7.2);
  section('PODATKI O DOKUMENTU',R,45,7.2);
  const issuer=[
    leftCell(c.name,11,true),
    leftCell(c.address),
    leftCell(c.postal+', Slovenija'),
    leftCell((c.vat_registered?'ID za DDV: ':'Davčna št.: ')+c.tax),
    leftCell('Matična št.: '+c.reg)
  ];
  let y=50;
  for(let i=0;i<Math.max(issuer.length,pairs.length);i++){
    y=row(y,issuer[i],pairs[i]?rightCells(...pairs[i]):[]);
  }
  rule(y);y+=5;
  section('NAROČNIK',L,y,7.2);
  section('SKLIC / REFERENCA',R,y,7.2);
  y+=10;
  const recipient=[
    leftCell(cl.name,14,true),
    ...[cl.billing_address||cl.address,cl.billing_postal||cl.postal,cl.tax?(String(cl.tax).startsWith('SI')?'ID za DDV: ':'Davčna št.: ')+cl.tax:''].filter(Boolean).map(v=>leftCell(v))
  ];
  const references=[rightCells('Sklic',paymentReference(d),11,true),rightCells('Namen plačila',paymentPurpose(d))];
  for(let i=0;i<Math.max(recipient.length,references.length);i++){
    y=row(y,recipient[i],references[i]||[]);
  }
  if(pr){
    y+=5;
    section('PROJEKT',L,y,7.2);y+=5;
    y=row(y,leftCell(pr.project_no+(pr.name?' – '+pr.name:''),11,true,170),[]);
    const info=[];
    if(pr.contract_no)info.push('Pogodba št. '+pr.contract_no+(pr.contract_date?' z dne '+displayDate(pr.contract_date):''));
    if(pr.order_no)info.push('Naročilnica št. '+pr.order_no+(pr.order_date?' z dne '+displayDate(pr.order_date):''));
    ads.forEach(a=>info.push('Aneks št. '+a.addendum_no+(a.addendum_date?' z dne '+displayDate(a.addendum_date):'')));
    for(const line of info){
      if(y>245){pdf.addPage();y=25}
      y=row(y,leftCell(line,8.7,false,170),[]);
    }
  }
  y=snap(y+5);
  const cols=[20,101,116,135,152,168,190];
  const heads=['Opis','Kol.','EM','Cena/EM','Popust','DDV','Vrednost'];
  const header=()=>{
    y=snap(y);rule(y);y+=5;
    bold();pdf.setFontSize(8.1);pdf.setTextColor(0);
    heads.forEach((v,i)=>text(v,cols[i],y,{align:i?'right':'left'}));
    pdf.setTextColor(0);rule(y+2.5);y+=10;
  };
  const page=()=>{pdf.addPage();y=25;normal();pdf.setFontSize(8);text(title+'  '+d.number,20,15);text('MONOMO',190,15,{align:'right'});rule(19)};
  if(y>230)page();
  header();
  for(const it of d.items){
    const amount=num(it.qty)*num(it.price)*(1-num(it.discount)/100);
    const name=[it.phase,it.description].filter(Boolean).join(' – ')||'Storitev';
    normal();pdf.setFontSize(8.5);
    const lines=pdf.splitTextToSize(name,72);
    let offset=0;
    do{
      const available=Math.floor((245-y)/5)+1;
      if(available<1){page();header();continue}
      const chunk=lines.slice(offset,offset+available);
      normal();pdf.setFontSize(8.7);chunk.forEach((v,i)=>text(v,20,y+i*5));
      if(offset===0){
        [num(it.qty)+'',it.unit,fmt(it.price).replace(' €',''),num(it.discount)+' %',c.vat_registered&&d.vat_mode==='Običajni DDV'?num(it.vat)+' %':'—',fmt(amount).replace(' €','')].forEach((v,i)=>text(v,cols[i+1],y,{align:'right'}));
      }
      y+=Math.max(10,chunk.length*5+5);offset+=chunk.length;
      if(offset<lines.length){page();header()}
    }while(offset<lines.length);
    rule(y-5);
  }
  const taxes=c.vat_registered&&d.vat_mode==='Običajni DDV'?Object.entries(s.by).filter(([r])=>+r>0).map(([r,v])=>['DDV ('+r+' %)',v.vat]):[['DDV',0]];
  if(!taxes.length)taxes.push(['DDV',0]);
  const totals=[['Vrednost pred popustom',s.gross],['Popust',-s.discount],['Osnova brez DDV',s.net],...taxes];
  if(y+totals.length*5+25>250)page();
  normal();pdf.setFontSize(8.5);
  for(const [l,v] of totals){
    text(l,108,y);text((v<0?'− ':'')+fmt(Math.abs(v)),190,y,{align:'right'});y+=5;
  }
  rule(y-2.5,108,190);y+=5;
  bold();pdf.setFontSize(9);text('SKUPAJ ZA PLAČILO',190,y,{align:'right'});
  pdf.setFontSize(27);
  const grand=fmt(s.total);
  if(pdf.getTextWidth(grand)>71)pdf.setFontSize(pdf.getFontSize()*71/pdf.getTextWidth(grand));
  text(grand,190,y+10,{align:'right'});
  y+=15;
  const notes=[];
  if(!c.vat_registered)notes.push('DDV ni obračunan v skladu s 94. členom ZDDV-1.');
  else if(d.vat_mode==='Obrnjena davčna obveznost')notes.push('Obrnjena davčna obveznost (reverse charge).');
  if(d.notes)notes.push(d.notes);
  normal();pdf.setFontSize(8);
  for(const note of notes){
    const lines=pdf.splitTextToSize(String(note),170);
    for(const line of lines){if(y>249)page();normal();pdf.setFontSize(8);text(line,20,y);y+=4.3}
    y+=3;
  }
  if(snap(y+5)+50>270)page();
  y=Math.max(snap(y+5),210);
  rule(y);y+=5;
  section('PLAČILO',20,y,7.2);
  const payTop=y+5;
  if(paid){bold();pdf.setFontSize(12);text('PLAČANO',20,payTop+9)}
  else{
    drawUPN(pdf,qr,20,payTop);
    let yy=payTop+5;
    const pay=[['TRR',c.iban],['Banka',c.bank||''],['Prejemnik',c.name],['Koda namena',d.purpose_code||'OTHR'],['Sklic',paymentReference(d)]];
    for(const [l,v] of pay){
      yy=row(yy,null,rightCells(l,v));
    }
  }
  const sig=await assetData(c.signature_url);
  if(sig)try{const p=pdf.getImageProperties(sig),scale=Math.min(30/p.width,11/p.height);pdf.addImage(sig,sig.startsWith('data:image/jpeg')?'JPEG':'PNG',190-p.width*scale,259,p.width*scale,p.height*scale,undefined,'FAST')}catch(e){console.warn(e)}
  const pages=pdf.getNumberOfPages();
  for(let i=1;i<=pages;i++){
    pdf.setPage(i);rule(274);
    if(preview){bold();pdf.setFontSize(7.5);text('PREDOGLED · NI RAČUN · NE PLAČAJ',20,8);normal();pdf.setFontSize(7);text('Rev. 8 | '+faces.bold+' / '+faces.normal,190,8,{align:'right'});}
    normal();pdf.setFontSize(7.2);
    text('Plačilni pogoji: '+(d.payment_terms||'Plačilo po valuti'),20,279);
    text('Račun pripravila: '+(d.prepared_by||'Mia Crnič'),20,283);
    if(pages>1)text(i+' / '+pages,190,279,{align:'right'});
    pdf.setTextColor(0);pdf.setFontSize(6.7);
    const footer=[c.name,c.address,c.postal,c.email,c.phone,c.website,'Matična: '+c.reg,(c.vat_registered?'ID za DDV':'Davčna št.')+': '+c.tax,'TRR: '+c.iban].filter(Boolean).join('  |  ');
    pdf.text(pdf.splitTextToSize(footer,170),20,288);pdf.setTextColor(0);
  }
  if(preview){
    pdf.setProperties({title:'MONOMO – predogled oblikovanja revizija 8',subject:'Pisave: '+faces.bold+' / '+faces.normal});
    pdf.save('MONOMO_PREDOGLED_rev8.pdf');
    return true;
  }
  const blob=pdf.output('blob'),path=user.id+'/'+companyId+'/'+(d.doc_type==='invoice'?'racuni':'predracuni')+'/'+d.number+'.pdf';
  const up=await sb.storage.from('documents').upload(path,blob,{contentType:'application/pdf',upsert:true});
  if(up.error){alert(up.error.message);return false}
  const finalStatus=paid?'Plačano':'Izdano';
  const {error:saveError}=await sb.from('documents').update({pdf_path:path,status:finalStatus}).eq('id',d.id).eq('user_id',user.id);
  if(saveError){alert('PDF je ustvarjen, vendar povezava ni bila shranjena: '+saveError.message);return false}
  pdf.save(pdfFilename(d));editing.pdf_path=path;editing.status=finalStatus;
  return true;
}
function esc(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))}boot();