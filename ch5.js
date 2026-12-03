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
  // Approved MONOMO composition 16. Coordinates in millimetres.
  const L=20,R=125.6,E=190,W=E-R,grid=5;
  const font=(size,heavy=false)=>{pdf.setFont(heavy?faces.bold:faces.normal,heavy?faces.boldStyle:'normal');pdf.setFontSize(size);pdf.setTextColor(0)};
  const text=(v,x,y,options={})=>pdf.text(String(v??''),x,y,options);
  const measure=(v,size=8.7,heavy=false)=>{font(size,heavy);return pdf.getTextWidth(String(v??''))};
  const linesFor=(v,w,size=8.7,heavy=false)=>{font(size,heavy);return pdf.splitTextToSize(String(v??''),w)};
  const fitText=(v,x,y,w,size,heavy=false,align='left')=>{
    const width=measure(v,size,heavy);if(width>w&&width>0)font(size*w/width,heavy);
    text(v,x,y,{align});
  };
  const section=(v,x,y)=>{font(7.2,true);text(v,x,y)};
  const rule=y=>{pdf.setDrawColor(180);pdf.setLineWidth(.18);pdf.line(L,y,E,y)};
  const snap=v=>Math.ceil(v/grid)*grid;
  // Footer with centred dots, spread to both page axes; wrap long footers.
  const fields=[c.name,c.address,c.postal,c.email,c.phone,c.website,'Matična: '+c.reg,(c.vat_registered?'ID za DDV':'Davčna št.')+': '+c.tax,'TRR: '+c.iban].filter(Boolean).map(String);
  const footerSize=6.7,footerRows=[];let footerRow=[];
  for(const field of fields){
    for(const chunk of linesFor(field,E-L,footerSize)){
      const candidate=[...footerRow,chunk];
      if(footerRow.length&&measure(candidate.join(' · '),footerSize)>E-L){footerRows.push(footerRow);footerRow=[]}
      footerRow.push(chunk);
    }
  }
  if(footerRow.length)footerRows.push(footerRow);
  const footerStart=289.08-Math.max(0,footerRows.length-1)*3.5;
  const contentBottom=Math.min(275,footerStart-8);
  const title=d.doc_type==='invoice'?'RAČUN':'PREDRAČUN';
  const logo=await assetData(c.logo_url);
  let logoDrawn=false;
  if(logo)try{
    const p=pdf.getImageProperties(logo),scale=Math.min(51.81/p.width,12/p.height);
    pdf.addImage(logo,logo.startsWith('data:image/jpeg')?'JPEG':'PNG',L,16.99,p.width*scale,p.height*scale,undefined,'FAST');logoDrawn=true;
  }catch(e){console.warn('Logo PDF',e)}
  if(!logoDrawn){
    if(c.logo_url){alert('Naloženega logotipa ni bilo mogoče prebrati. PDF ni ustvarjen.');return false}
    let brand=false;try{brand=await loadBrandFont(pdf)}catch(e){console.warn(e)}
    font(22,true);if(brand)pdf.setFont('TwCenMT','bold');
    text('MONOMO',L,23.17);
  }
  // Heading and number share the 64.4 mm width of the right-hand band.
  const tracked=(v,y,nominal)=>{
    const chars=Array.from(v);font(nominal,true);
    let widths=chars.map(ch=>pdf.getTextWidth(ch)),total=widths.reduce((a,b)=>a+b,0);
    if(total>W){font(nominal*W/total,true);widths=chars.map(ch=>pdf.getTextWidth(ch));total=widths.reduce((a,b)=>a+b,0)}
    const gap=chars.length>1?(W-total)/(chars.length-1):0;
    let x=R;chars.forEach((ch,i)=>{text(ch,x,y);x+=widths[i]+gap});
  };
  tracked(title,30,d.doc_type==='invoice'?45:34);
  font(29.86,true);
  const numberWidth=pdf.getTextWidth(String(d.number));
  if(numberWidth>0)font(Math.min(32,29.86*W/numberWidth),true);
  text(d.number,E,42,{align:'right'});
  let y=55;
  const page=()=>{pdf.addPage();font(8);text(title+'  '+d.number,L,15);text('MONOMO',E,15,{align:'right'});y=25};
  const ensure=(lastBaseline)=>{if(lastBaseline>contentBottom)page()};
  // Pair label/value on a common baseline, wrapping only when necessary.
  const pairCells=(key,value,size=8.7,heavy=false)=>{
    const labelWidth=Math.min(40,Math.max(14,measure(key,8.7)+.25));
    return [{value:key,x:R,width:labelWidth,size:8.7},{value,x:E,width:W-labelWidth-2.5,size,bold:heavy,align:'right'}];
  };
  const leftCell=(value,size=8.7,heavy=false,width=99)=>({value,x:L,width,size,bold:heavy});
  const preparedCells=cells=>cells.filter(c=>c&&c.value!==null&&c.value!==undefined&&String(c.value)!=='').map(cell=>{
    const size=cell.size||8.7,lines=linesFor(cell.value,cell.width,size,!!cell.bold);
    const stride=size>=13?10:5;
    return {...cell,size,lines,stride,height:(lines.length-1)*stride+5};
  });
  const rowHeight=cells=>Math.max(5,...preparedCells(cells).map(c=>c.height));
  const row=(left,right=[])=>{
    const cells=preparedCells([left,...right]);
    const height=Math.max(5,...cells.map(c=>c.height));
    if(height<=contentBottom-25)ensure(y+height-5);
    for(let offset=0;offset<height;offset+=5){
      if(y>contentBottom)page();
      for(const cell of cells){
        if(offset%cell.stride!==0)continue;
        const line=cell.lines[offset/cell.stride];
        if(line!==undefined){font(cell.size,!!cell.bold);text(line,cell.x,y,cell.align?{align:cell.align}:{})}
      }
      y+=5;
    }
  };
  const delta=days(d.issue_date,d.due_date);
  const period=d.service_from===d.service_to?displayDate(d.service_from):displayDate(d.service_from)+' – '+displayDate(d.service_to);
  const pairs=[['Datum izdaje',displayDate(d.issue_date)],[d.doc_type==='invoice'?'Rok plačila':'Velja do',displayDate(d.due_date)+([8,30].includes(delta)?' ('+delta+' dni)':'')],['Datum opravljene storitve',period],['Kraj izdaje',c.city||'Ljubljana']];
  section('IZDAJATELJ',L,y);section('PODATKI O DOKUMENTU',R,y);y+=5;
  const issuer=[leftCell(c.name,11,true),leftCell(c.address),leftCell(c.postal+', Slovenija'),leftCell((c.vat_registered?'ID za DDV: ':'Davčna št.: ')+c.tax),leftCell('Matična št.: '+c.reg)];
  for(let i=0;i<Math.max(issuer.length,pairs.length);i++)row(issuer[i],pairs[i]?pairCells(...pairs[i]):[]);
  y+=10;ensure(y+10);section('NAROČNIK',L,y);section('SKLIC / REFERENCA',R,y);y+=5;
  const recipient=[leftCell(cl.name,14,true),...[cl.billing_address||cl.address,cl.billing_postal||cl.postal,cl.tax?(String(cl.tax).startsWith('SI')?'ID za DDV: ':'Davčna št.: ')+cl.tax:''].filter(Boolean).map(v=>leftCell(v))];
  const references=[pairCells('Sklic',paymentReference(d),11,true),pairCells('Namen plačila',paymentPurpose(d))];
  for(let i=0;i<Math.max(recipient.length,references.length);i++)row(recipient[i],references[i]||[]);
  if(pr){
    y+=10;ensure(y+10);section('PROJEKT',L,y);y+=5;
    row(leftCell(pr.project_no+(pr.name?' – '+pr.name:''),11,true,170));
    const info=[];
    if(pr.contract_no)info.push('Pogodba št. '+pr.contract_no+(pr.contract_date?' z dne '+displayDate(pr.contract_date):''));
    if(pr.order_no)info.push('Naročilnica št. '+pr.order_no+(pr.order_date?' z dne '+displayDate(pr.order_date):''));
    ads.forEach(a=>info.push('Aneks št. '+a.addendum_no+(a.addendum_date?' z dne '+displayDate(a.addendum_date):'')));
    for(const line of info)row(leftCell(line,8.7,false,170));
  }
  y+=10;
  const cols=[L,101,116,135,152,168,E],heads=['Opis','Kol.','EM','Cena/EM','Popust','DDV','Vrednost'];
  const header=()=>{
    ensure(y+10);font(8.1,true);
    heads.forEach((v,i)=>text(v,cols[i],y,{align:i?'right':'left'}));
    rule(y+3);y+=10;
  };
  header();
  for(const it of d.items){
    const amount=num(it.qty)*num(it.price)*(1-num(it.discount)/100);
    const name=[it.phase,it.description].filter(Boolean).join(' – ')||'Storitev';
    const itemLines=linesFor(name,73,8.7);
    let offset=0;
    while(offset<itemLines.length){
      if(y>contentBottom){page();header()}
      const count=Math.floor((contentBottom-y)/5)+1,chunk=itemLines.slice(offset,offset+count);
      font(8.7);chunk.forEach((v,i)=>text(v,L,y+i*5));
      if(offset===0){
        [num(it.qty)+'',it.unit,fmt(it.price).replace(' €',''),num(it.discount)+' %',c.vat_registered&&d.vat_mode==='Običajni DDV'?num(it.vat)+' %':'—',fmt(amount).replace(' €','')].forEach((v,i)=>fitText(v,cols[i+1],y,cols[i+1]-cols[i]-2,8.7,false,'right'));
      }
      y+=chunk.length*5+5;offset+=chunk.length;
      if(offset<itemLines.length){page();header()}
    }
  }
  const notes=[];
  if(!c.vat_registered)notes.push('DDV ni obračunan v skladu s 94. členom ZDDV-1.');
  else if(d.vat_mode==='Obrnjena davčna obveznost')notes.push('Obrnjena davčna obveznost (reverse charge).');
  if(d.notes)notes.push(d.notes);
  for(const note of notes)row(leftCell(note,8.7,false,170));
  if(notes.length)y+=5;
  const taxes=c.vat_registered&&d.vat_mode==='Običajni DDV'?Object.entries(s.by).filter(([r])=>+r>0).map(([r,v])=>['DDV ('+r+' %)',v.vat]):[['DDV',0]];
  if(!taxes.length)taxes.push(['DDV',0]);
  const totals=[['Vrednost pred popustom',s.gross],['Popust',s.discount],['Osnova brez DDV',s.net],...taxes];
  const totalCells=totals.map(([key,value])=>pairCells(key,fmt(value)));
  const totalHeight=totalCells.reduce((sum,cells)=>sum+rowHeight(cells),0);
  const pay=paid?[]:[['TRR',c.iban],['Banka',c.bank||''],['Prejemnik',c.name],['Koda namena',d.purpose_code||'OTHR'],['Sklic',paymentReference(d)]];
  const payCells=pay.map(([key,value])=>pairCells(key,value));
  const payHeight=payCells.reduce((sum,cells)=>sum+rowHeight(cells),0);
  const captionWidth=36*77/85;
  const captions=paid?['Plačilni pogoji: '+(d.payment_terms||'Plačano')]:['QR KODA ZA PLAČILO','Plačilni pogoji: '+(d.payment_terms||'Plačilo po valuti')];
  let captionSize=6.36;
  const widestCaption=Math.max(...captions.map(v=>measure(v,captionSize)));
  if(widestCaption>captionWidth)captionSize=Math.max(5.5,captionSize*captionWidth/widestCaption);
  const captionLines=captions.flatMap(v=>linesFor(v,captionWidth,captionSize));
  const preparer='Račun pripravila: '+(d.prepared_by||'Mia Crnič'),preparerLines=linesFor(preparer,40,8.7);
  const prepHeight=Math.max(5,preparerLines.length*5);
  const paymentHeight=Math.max(40+(captionLines.length-1)*3.53+2,Math.max(40,5+payHeight+10)+Math.max(8,prepHeight));
  const payAnchor=Math.min(225,Math.floor((contentBottom-paymentHeight)/5)*5);
  if(paymentHeight>contentBottom-25){alert('Plačilni podatki ali podpis so predolgi za predlogo. Preveri nastavitve.');return false}
  // Keep the summary and payment together on the final page whenever possible.
  if(y+totalHeight+20+15>payAnchor)page();
  for(const cells of totalCells)row(null,cells);
  y+=5;ensure(y+15);font(8,true);text('SKUPAJ ZA PLAČILO',E,y,{align:'right'});
  y+=15;fitText(fmt(s.total),E,y,W,28,true,'right');
  let payTop=Math.max(payAnchor,snap(y+15));
  if(payTop+paymentHeight>contentBottom){page();payTop=Math.max(25,payAnchor)}
  if(!paid)drawUPN(pdf,qr,L,payTop);
  else{font(12,true);text('PLAČANO',L,payTop+5)}
  const qrTextX=L+36*4/85,captionY=paid?payTop+12:payTop+40;
  font(captionSize);captionLines.forEach((v,i)=>text(v,qrTextX,captionY+i*3.53));
  y=payTop+5;
  for(const cells of payCells)row(null,cells);
  const prepY=Math.max(payTop+40,y+10);
  font(8.7);preparerLines.forEach((v,i)=>text(v,R,prepY+i*5));
  const sig=await assetData(c.signature_url);
  if(sig)try{
    const p=pdf.getImageProperties(sig),scale=Math.min(22/p.width,15/p.height),h=p.height*scale;
    pdf.addImage(sig,sig.startsWith('data:image/jpeg')?'JPEG':'PNG',E-p.width*scale,prepY-h/2-1,p.width*scale,h,undefined,'FAST');
  }catch(e){console.warn('Podpis PDF',e)}
  const pages=pdf.getNumberOfPages();
  for(let i=1;i<=pages;i++){
    pdf.setPage(i);
    if(preview){font(7,true);text('PREDOGLED · NI RAČUN · NE PLAČAJ',L,8);font(7);text('Rev. 16 | '+faces.bold+' / '+faces.normal,E,8,{align:'right'})}
    if(pages>1){font(6.7);text(i+' / '+pages,E,footerStart-5,{align:'right'})}
    footerRows.forEach((fields,k)=>{
      const fy=footerStart+k*3.5;font(footerSize);
      if(fields.length===1){text(fields[0],L,fy);return}
      const widths=fields.map(v=>pdf.getTextWidth(v)),dot=pdf.getTextWidth('·');
      const gap=(E-L-widths.reduce((a,b)=>a+b,0)-dot*(fields.length-1))/(2*(fields.length-1));
      let x=L;fields.forEach((v,j)=>{text(v,x,fy);x+=widths[j];if(j<fields.length-1){x+=gap;text('·',x,fy);x+=dot+gap}});
    });
  }
  if(preview){
    pdf.setProperties({title:'MONOMO – predogled oblikovanja revizija 16',subject:'Pisave: '+faces.bold+' / '+faces.normal});
    pdf.save('MONOMO_PREDOGLED_rev16.pdf');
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