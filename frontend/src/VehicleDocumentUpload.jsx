export function DocumentField({label,children,className='',fieldKey=''}) {
 return <label className={className} data-document-field={fieldKey||undefined}>{label}{children}</label>;
}

export function DocumentUploadFields({file,onFileChange,children,disabled=false,fieldKey='',className='',fieldError=''}) {
 return <div className={`vehicle-document-fields ${className}`}>
  <fieldset className="vehicle-document-fieldset" disabled={disabled}>{children}</fieldset>
  <label className="vehicle-document-upload" data-document-field={fieldKey}>
   <span>{file?'Replace document':'Upload document'} (PDF, JPG, PNG; max 4 MB)</span>
   <input type="file" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
    disabled={disabled}
    onChange={event=>{
     onFileChange(event.target.files?.[0]||null);
     event.target.value='';
    }}/>
  </label>
  {fieldError&&<span className="vehicle-document-validation-error" role="alert">{fieldError}</span>}
  {file&&<div className="vehicle-document-file-name">{file.name}</div>}
 </div>;
}
