export function DocumentField({label,children,className=''}) {
 return <label className={className}>{label}{children}</label>;
}

export function DocumentUploadFields({file,onFileChange,children}) {
 return <div className="vehicle-document-fields">
  <fieldset className="vehicle-document-fieldset">{children}</fieldset>
  <label className="vehicle-document-upload">
   <span>{file?'Replace document':'Upload document'} (PDF, JPG, PNG; max 4 MB)</span>
   <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
    onChange={event=>{
     onFileChange(event.target.files?.[0]||null);
     event.target.value='';
    }}/>
  </label>
  {file&&<div className="vehicle-document-file-name">{file.name}</div>}
 </div>;
}
