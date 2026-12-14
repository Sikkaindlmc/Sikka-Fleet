import React,{useEffect,useMemo,useState} from 'react';
import {Eye,LoaderCircle,RefreshCw,Trash2} from 'lucide-react';

export function AutoFillField({label,value,fieldMeta,children}) {
 const hasValue=String(value??'').trim()!=='';
 const needsReview=Boolean(fieldMeta&&(!hasValue||(fieldMeta.confidence<0.8&&!fieldMeta.edited)));
 return <label className={`vehicle-auto-field${needsReview?' needs-review':''}`}>
  <span className="vehicle-auto-field-label">
   {label}
   <span className="vehicle-auto-field-badges">
    {fieldMeta&&!fieldMeta.edited&&hasValue&&<span className="vehicle-auto-badge auto">Auto-filled</span>}
    {fieldMeta?.edited&&<span className="vehicle-auto-badge edited">Edited</span>}
    {needsReview&&<span className="vehicle-auto-badge verify">Please verify</span>}
   </span>
  </span>
  {children}
 </label>;
}

export function DocumentUploadReview({
 sectionLabel,file,onFileChange,onReRead,onClear,readState={},canAutoRead=false,
 AnimatedButton,children,rangeError
}) {
 const [mobilePanel,setMobilePanel]=useState('fields');
 const previewUrl=useMemo(()=>file?URL.createObjectURL(file):'', [file]);
 useEffect(()=>()=>{if(previewUrl)URL.revokeObjectURL(previewUrl)},[previewUrl]);
 const hasAutoFields=Object.keys(readState.fields||{}).length>0;
 return <div className="vehicle-document-review">
  <div className="vehicle-document-mobile-tabs" role="tablist" aria-label={`${sectionLabel} document and fields`}>
   <button type="button" role="tab" aria-selected={mobilePanel==='fields'} onClick={()=>setMobilePanel('fields')}>Fields</button>
   <button type="button" role="tab" aria-selected={mobilePanel==='preview'} disabled={!file}
    onClick={()=>setMobilePanel('preview')}><Eye size={14}/> View document</button>
  </div>
  <div className={`vehicle-document-fields${mobilePanel==='fields'?' mobile-active':''}`}>
   <fieldset className="vehicle-document-fieldset" disabled={readState.loading}>{children}</fieldset>
   {rangeError&&<div className="vehicle-document-validation-error">{rangeError}</div>}
   <label className="vehicle-document-upload">
    <span>{file?'Replace document':'Upload document'} (PDF, JPG, PNG; max 10 MB)</span>
    <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
     onChange={event=>{
      onFileChange(event.target.files?.[0]||null);
      event.target.value='';
     }}/>
   </label>
   {file&&<div className="vehicle-document-file-name">{file.name}</div>}
   {canAutoRead&&<div className="vehicle-document-auto-actions">
    <AnimatedButton variant="ghost" disabled={!file||readState.loading} onClick={onReRead}>
     {readState.loading?<><LoaderCircle className="vehicle-document-spinner" size={15}/> Reading document...</>:<><RefreshCw size={15}/> Re-read document</>}
    </AnimatedButton>
    <AnimatedButton variant="ghost" disabled={!hasAutoFields||readState.loading} onClick={onClear}>
     <Trash2 size={15}/> Clear auto-filled data
    </AnimatedButton>
   </div>}
   {readState.error&&<div className={`vehicle-document-read-message${readState.wrongType?' warning':''}`} role="status">{readState.error}</div>}
   {readState.warnings?.map((warning,index)=><div className="vehicle-document-read-message warning" key={`${warning.code||'warning'}-${index}`}>{warning.message}</div>)}
  </div>
  <div className={`vehicle-document-preview${mobilePanel==='preview'?' mobile-active':''}`}>
   {file&&previewUrl
    ?file.type==='application/pdf'
     ?<iframe src={previewUrl} title={`${sectionLabel} document preview`}/>
     :<img src={previewUrl} alt={`${sectionLabel} document preview`}/>
    :<div className="vehicle-document-preview-empty">Upload a document to preview it here.</div>}
  </div>
 </div>;
}
